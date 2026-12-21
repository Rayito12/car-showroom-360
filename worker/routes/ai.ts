import { Hono } from 'hono';
import type { HonoVariables, WorkerEnv } from '../types';
import { requireAuth } from './auth';
import { rateLimitMiddleware } from '../middleware/rateLimit';

const GEMINI_MODEL = 'gemini-2.5-flash';
const MAX_IMAGES = 6;
const MAX_IMAGE_BASE64_CHARS = 1_600_000; // ~1.2 MB decoded
const MAX_BODY_BYTES = 10_000_000;
const ALLOWED_MIME_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);
const ALLOWED_CATEGORIES = new Set(['exterior', 'interior', 'engine', 'trunk', 'wheel', 'condition']);
const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;
const ALLOWED_ROLES = new Set(['owner', 'customer', 'admin', 'dealer']);

export interface AnalyzeImageInput {
  category: string;
  mimeType: string;
  data: string;
}

export interface AiVehicleProposal {
  make: string | null;
  model: string | null;
  year: number | null;
  mileageKm: number | null;
  powerHp: number | null;
  colorEn: string | null;
  colorEs: string | null;
  colorHex: string | null;
  fuelEn: string | null;
  fuelEs: string | null;
  transmissionEn: string | null;
  transmissionEs: string | null;
  summaryEn: string | null;
  summaryEs: string | null;
}

const PROPOSAL_KEYS: Array<keyof AiVehicleProposal> = [
  'make',
  'model',
  'year',
  'mileageKm',
  'powerHp',
  'colorEn',
  'colorEs',
  'colorHex',
  'fuelEn',
  'fuelEs',
  'transmissionEn',
  'transmissionEs',
  'summaryEn',
  'summaryEs',
];

export function validateAnalyzeImages(raw: unknown): AnalyzeImageInput[] | null {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > MAX_IMAGES) {
    return null;
  }

  const out: AnalyzeImageInput[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') return null;
    const rec = item as Record<string, unknown>;
    const rawCat = typeof rec.category === 'string' ? rec.category.trim().toLowerCase() : 'exterior';
    const category = ALLOWED_CATEGORIES.has(rawCat) ? rawCat : 'exterior';
    const mimeType = typeof rec.mimeType === 'string' ? rec.mimeType.trim().toLowerCase() : '';
    const data = typeof rec.data === 'string' ? rec.data.trim() : '';

    if (!ALLOWED_MIME_TYPES.has(mimeType)) return null;
    if (!data || data.length > MAX_IMAGE_BASE64_CHARS) return null;
    if (!/^[A-Za-z0-9+/=]+$/.test(data)) return null;

    out.push({ category, mimeType, data });
  }
  return out;
}

function cleanString(value: unknown, maxLen: number): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.replace(/\s+/g, ' ').trim();
  if (!trimmed) return null;
  const lower = trimmed.toLowerCase();
  if (lower === 'null' || lower === 'unknown' || lower === 'n/a' || lower === 'none') return null;
  return trimmed.slice(0, maxLen);
}

function cleanBoundedInt(value: unknown, min: number, max: number): number | null {
  if (value === null || value === undefined || value === '') return null;
  const n = typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : Number.NaN;
  if (!Number.isFinite(n)) return null;
  const rounded = Math.round(n);
  if (rounded < min || rounded > max) return null;
  return rounded;
}

export function sanitizeAiProposal(raw: unknown): {
  proposal: AiVehicleProposal;
  detectedFields: Array<keyof AiVehicleProposal>;
} {
  const rec = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const maxYear = new Date().getUTCFullYear() + 1;

  const rawHex = cleanString(rec.colorHex, 7);
  const colorHex = rawHex && HEX_COLOR_RE.test(rawHex) ? rawHex.toUpperCase() : null;

  const proposal: AiVehicleProposal = {
    make: cleanString(rec.make, 60),
    model: cleanString(rec.model, 80),
    year: cleanBoundedInt(rec.year, 1950, maxYear),
    mileageKm: cleanBoundedInt(rec.mileageKm, 0, 1_500_000),
    powerHp: cleanBoundedInt(rec.powerHp, 20, 2_000),
    colorEn: cleanString(rec.colorEn, 60),
    colorEs: cleanString(rec.colorEs, 60),
    colorHex,
    fuelEn: cleanString(rec.fuelEn, 60),
    fuelEs: cleanString(rec.fuelEs, 60),
    transmissionEn: cleanString(rec.transmissionEn, 60),
    transmissionEs: cleanString(rec.transmissionEs, 60),
    summaryEn: cleanString(rec.summaryEn, 280),
    summaryEs: cleanString(rec.summaryEs, 280),
  };

  const detectedFields = PROPOSAL_KEYS.filter((key) => proposal[key] !== null);
  return { proposal, detectedFields };
}

function buildAnalysisPrompt(categories: string[]): string {
  return [
    'You are an automotive cataloging specialist for Madrid Ocasión VO, a used-car dealership in Spain.',
    `Inspect the provided vehicle photos (categories in order: ${categories.join(', ')}).`,
    'Return ONLY a single valid JSON object with these exact keys (use null for any field you cannot determine reliably from the photos):',
    '{',
    '  "make": string | null,',
    '  "model": string | null,',
    '  "year": number | null,',
    '  "mileageKm": number | null,',
    '  "powerHp": number | null,',
    '  "colorEn": string | null,',
    '  "colorEs": string | null,',
    '  "colorHex": string | null,',
    '  "fuelEn": string | null,',
    '  "fuelEs": string | null,',
    '  "transmissionEn": string | null,',
    '  "transmissionEs": string | null,',
    '  "summaryEn": string | null,',
    '  "summaryEs": string | null',
    '}',
    'Rules:',
    '- Be conservative and accurate: do NOT guess mileageKm unless the odometer digits are clearly readable.',
    '- Only set powerHp if the exact model/trim badge or engine bay strongly confirms it.',
    '- Estimate year only if the generation/body style is clear (otherwise null).',
    '- For colorEn / colorEs give natural showroom paint names (e.g. "Mythos Black Metallic" / "Negro Mitos Metalizado" or "Glacier White" / "Blanco Glaciar") and approximate #RRGGBB in colorHex.',
    '- For transmissionEn / transmissionEs inspect the shifter/pedals in interior photos if visible (e.g. "Automatic" / "Automático" or "Manual" / "Manual").',
    '- For fuelEn / fuelEs inspect badges (e.g. TDI, TSI, Hybrid, Electric), cluster tachometer redline, or engine bay if visible.',
    '- Write summaryEn (English) and summaryEs (natural Spain Spanish es-ES) as 1 concise, authentic dealership showroom sentence (max 200 chars each) describing only what is visibly confirmed. Never invent service history, warranty claims, or unseen options.',
  ].join('\n');
}

function parseJsonFromGeminiText(text: string): unknown {
  const trimmed = text.trim();
  const fenced = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  const candidate = fenced ? fenced[1].trim() : trimmed;
  return JSON.parse(candidate);
}

export const aiRoutes = new Hono<{ Bindings: WorkerEnv; Variables: HonoVariables }>();

aiRoutes.use('*', requireAuth);
aiRoutes.use('*', async (c, next) => {
  await next();
  c.header('Cache-Control', 'no-store');
});

aiRoutes.post(
  '/',
  rateLimitMiddleware('ai-analyze', 20, 3600),
  async (c) => {
    const session = c.get('session')!;
    if (!ALLOWED_ROLES.has((session.role || '').toLowerCase())) {
      return c.json({ error: 'forbidden', message: 'Dealer portal access required.' }, 403);
    }

    const apiKey = c.env.GEMINI_API_KEY?.trim();
    if (!apiKey) {
      return c.json(
        {
          error: 'ai_not_configured',
          message: 'AI photo analysis is not configured on this server.',
        },
        503,
      );
    }

    const contentLength = Number(c.req.header('Content-Length') ?? '0');
    if (Number.isFinite(contentLength) && contentLength > MAX_BODY_BYTES) {
      return c.json(
        { error: 'payload_too_large', message: 'Image payload exceeds maximum size.' },
        413,
      );
    }

    const body = await c.req.json<{ images?: unknown }>().catch(() => null);
    const images = validateAnalyzeImages(body?.images);
    if (!images) {
      return c.json(
        {
          error: 'invalid_images',
          message: 'Please provide 1 to 6 valid JPEG, PNG, or WebP images.',
        },
        400,
      );
    }

    const prompt = buildAnalysisPrompt(images.map((img) => img.category));
    const parts = [
      { text: prompt },
      ...images.map((img) => ({
        inline_data: {
          mime_type: img.mimeType,
          data: img.data,
        },
      })),
    ];

    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent`;

    try {
      const upstream = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': apiKey,
        },
        body: JSON.stringify({
          contents: [{ parts }],
          generationConfig: {
            temperature: 0.2,
            maxOutputTokens: 1024,
            responseMimeType: 'application/json',
          },
        }),
      });

      if (!upstream.ok) {
        console.error(
          JSON.stringify({
            level: 'error',
            event: 'gemini_analyze_upstream_error',
            requestId: c.get('requestId'),
            status: upstream.status,
          }),
        );
        return c.json(
          {
            error: 'ai_upstream_error',
            message: 'Unable to analyze photos right now. You can fill in the details manually.',
          },
          502,
        );
      }

      const data = (await upstream.json()) as {
        candidates?: Array<{
          content?: {
            parts?: Array<{ text?: string }>;
          };
        }>;
      };

      const text = data.candidates?.[0]?.content?.parts
        ?.map((p) => (typeof p.text === 'string' ? p.text : ''))
        .join('\n')
        .trim();

      if (!text) {
        return c.json(
          {
            error: 'ai_empty_response',
            message: 'AI returned no readable vehicle details.',
          },
          502,
        );
      }

      let parsed: unknown;
      try {
        parsed = parseJsonFromGeminiText(text);
      } catch {
        return c.json(
          {
            error: 'ai_invalid_json',
            message: 'AI response could not be parsed cleanly.',
          },
          502,
        );
      }

      const { proposal, detectedFields } = sanitizeAiProposal(parsed);
      return c.json({
        model: GEMINI_MODEL,
        proposal,
        detectedFields,
      });
    } catch (err) {
      console.error(
        JSON.stringify({
          level: 'error',
          event: 'gemini_analyze_failed',
          requestId: c.get('requestId'),
          error: err instanceof Error ? err.message : String(err),
        }),
      );
      return c.json(
        {
          error: 'ai_request_failed',
          message: 'AI analysis request failed. You can edit the fields manually.',
        },
        502,
      );
    }
  },
);
