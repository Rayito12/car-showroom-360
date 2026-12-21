import { Hono } from 'hono';
import type { HonoVariables, WorkerEnv } from '../types';
import { requireAuth } from './auth';
import { rateLimitMiddleware } from '../middleware/rateLimit';

const GEMINI_MODEL = 'gemini-2.5-flash';
const ALLOWED_ROLES = new Set(['owner', 'customer', 'admin', 'dealer']);
const ALLOWED_LOCALES = new Set(['en', 'es-ES']);

export type TranslatableFieldKey = 'color' | 'fuel' | 'transmission' | 'summary';
export type SupportedLocale = 'en' | 'es-ES';

const FIELD_MAX_LEN: Record<TranslatableFieldKey, number> = {
  color: 60,
  fuel: 60,
  transmission: 60,
  summary: 280,
};

const FIELD_KEYS: TranslatableFieldKey[] = ['color', 'fuel', 'transmission', 'summary'];

export interface TranslateSpecsRequest {
  sourceLocale: SupportedLocale;
  targetLocale: SupportedLocale;
  fields: Partial<Record<TranslatableFieldKey, string>>;
}

function cleanText(value: unknown, maxLen: number): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.replace(/\s+/g, ' ').trim();
  if (!trimmed) return null;
  return trimmed.slice(0, maxLen);
}

export function validateTranslateRequest(raw: unknown): TranslateSpecsRequest | null {
  if (!raw || typeof raw !== 'object') return null;
  const rec = raw as Record<string, unknown>;
  const rawLocale = typeof rec.sourceLocale === 'string' ? rec.sourceLocale.trim() : '';
  if (!ALLOWED_LOCALES.has(rawLocale)) return null;
  const sourceLocale = rawLocale as SupportedLocale;
  const targetLocale: SupportedLocale = sourceLocale === 'es-ES' ? 'en' : 'es-ES';

  if (!rec.fields || typeof rec.fields !== 'object') return null;
  const rawFields = rec.fields as Record<string, unknown>;

  const fields: Partial<Record<TranslatableFieldKey, string>> = {};
  for (const key of FIELD_KEYS) {
    const cleaned = cleanText(rawFields[key], FIELD_MAX_LEN[key]);
    if (cleaned) fields[key] = cleaned;
  }

  if (Object.keys(fields).length === 0) return null;
  return { sourceLocale, targetLocale, fields };
}

export function sanitizeTranslationResult(
  raw: unknown,
  requestedKeys: TranslatableFieldKey[],
): Partial<Record<TranslatableFieldKey, string>> {
  const rec = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const out: Partial<Record<TranslatableFieldKey, string>> = {};
  for (const key of requestedKeys) {
    const cleaned = cleanText(rec[key], FIELD_MAX_LEN[key]);
    if (cleaned) out[key] = cleaned;
  }
  return out;
}

function buildTranslatePrompt(req: TranslateSpecsRequest): string {
  const fromLang = req.sourceLocale === 'es-ES' ? 'Spanish (Spain, es-ES)' : 'English';
  const toLang = req.targetLocale === 'es-ES' ? 'Spanish (Spain, es-ES)' : 'English';

  return [
    `You are an automotive translator for Madrid Ocasión VO, a used-car dealership in Spain.`,
    `Translate the provided vehicle specification fields from ${fromLang} to ${toLang}.`,
    'Use natural, concise dealership automotive terminology (for Spain Spanish use terms like "Gasolina", "Diésel", "Híbrido", "Eléctrico", "Automático", "Manual", "Metalizado").',
    'Keep proper brand/model names, trim badges, and numbers unchanged.',
    'Return ONLY a single valid JSON object containing the exact same keys as the input:',
    JSON.stringify(req.fields),
  ].join('\n');
}

function parseJsonFromGeminiText(text: string): unknown {
  const trimmed = text.trim();
  const fenced = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  const candidate = fenced ? fenced[1].trim() : trimmed;
  return JSON.parse(candidate);
}

export const translateRoutes = new Hono<{ Bindings: WorkerEnv; Variables: HonoVariables }>();

translateRoutes.use('*', requireAuth);
translateRoutes.use('*', async (c, next) => {
  await next();
  c.header('Cache-Control', 'no-store');
});

translateRoutes.post(
  '/',
  rateLimitMiddleware('ai-translate', 30, 3600),
  async (c) => {
    const session = c.get('session')!;
    if (!ALLOWED_ROLES.has((session.role || '').toLowerCase())) {
      return c.json({ error: 'forbidden', message: 'Dealer portal access required.' }, 403);
    }

    const apiKey = c.env.GEMINI_API_KEY?.trim();
    if (!apiKey) {
      return c.json(
        { error: 'ai_not_configured', message: 'Auto-translation is not configured on this server.' },
        503,
      );
    }

    const body = await c.req.json().catch(() => null);
    const reqData = validateTranslateRequest(body);
    if (!reqData) {
      return c.json(
        { error: 'invalid_request', message: 'Provide a valid sourceLocale and at least one field to translate.' },
        400,
      );
    }

    const requestedKeys = Object.keys(reqData.fields) as TranslatableFieldKey[];
    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent`;

    try {
      const upstream = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': apiKey,
        },
        signal: AbortSignal.timeout(12_000),
        body: JSON.stringify({
          contents: [{ parts: [{ text: buildTranslatePrompt(reqData) }] }],
          generationConfig: {
            temperature: 0.1,
            maxOutputTokens: 512,
            responseMimeType: 'application/json',
          },
        }),
      });

      if (!upstream.ok) {
        console.error(
          JSON.stringify({
            level: 'error',
            event: 'gemini_translate_upstream_error',
            requestId: c.get('requestId'),
            status: upstream.status,
          }),
        );
        return c.json({ error: 'ai_upstream_error', message: 'Unable to translate specs right now.' }, 502);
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
        return c.json({ error: 'ai_empty_response', message: 'Translation returned an empty response.' }, 502);
      }

      let parsed: unknown;
      try {
        parsed = parseJsonFromGeminiText(text);
      } catch {
        return c.json({ error: 'ai_invalid_json', message: 'Translation response could not be parsed.' }, 502);
      }

      const translations = sanitizeTranslationResult(parsed, requestedKeys);
      return c.json({
        model: GEMINI_MODEL,
        sourceLocale: reqData.sourceLocale,
        targetLocale: reqData.targetLocale,
        translations,
      });
    } catch (err) {
      console.error(
        JSON.stringify({
          level: 'error',
          event: 'gemini_translate_failed',
          requestId: c.get('requestId'),
          error: err instanceof Error ? err.message : String(err),
        }),
      );
      return c.json({ error: 'ai_request_failed', message: 'Translation request failed.' }, 502);
    }
  },
);
