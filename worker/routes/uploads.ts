import { Hono } from 'hono';
import type { HonoVariables, WorkerEnv } from '../types';
import {
  ALLOWED_IMAGE_MIMES,
  MAX_UPLOAD_BYTES,
  hmacSha256Hex,
  timingSafeEqual,
  verifyImageMagicBytes,
} from '../lib/crypto';
import { requireAuth } from './auth';
import { canAccessDealerVehicleEndpoint } from './cars';
import { rateLimitMiddleware } from '../middleware/rateLimit';

const PRESIGN_TTL_SECONDS = 300; // 5 minutes
const UPLOAD_SIG_DOMAIN = 'upload-v1';

export const uploadRoutes = new Hono<{ Bindings: WorkerEnv; Variables: HonoVariables }>();

export function sanitizePathSegment(value: string, fallback = 'asset'): string {
  const cleaned = value
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
  return cleaned || fallback;
}

export function isSafeR2ObjectKey(key: string): boolean {
  if (!key || key.length > 300 || !key.startsWith('tenants/')) return false;
  if (key.includes('\\') || key.includes('\0') || key.includes('..')) return false;
  const segments = key.split('/');
  return segments.every((seg) => seg.length > 0 && seg !== '.' && seg !== '..');
}

/**
 * POST /api/uploads/presign
 * Validates MIME type and max file size (5 MB) and returns a short-lived HMAC-signed PUT URL.
 */
uploadRoutes.post(
  '/presign',
  rateLimitMiddleware('uploads-presign', 150, 300),
  requireAuth,
  async (c) => {
    c.header('Cache-Control', 'no-store');
    const session = c.get('session')!;
    if (!canAccessDealerVehicleEndpoint(session.role)) {
      return c.json({ error: 'forbidden', message: 'Dealer portal access required.' }, 403);
    }
    if (!c.env.JWT_SECRET) {
      return c.json({ error: 'server_misconfigured', message: 'JWT_SECRET is missing.' }, 503);
    }

    const body = await c.req
      .json<{
        carId?: unknown;
        filename?: unknown;
        contentType?: unknown;
        sizeBytes?: unknown;
      }>()
      .catch(() => ({
        carId: undefined,
        filename: undefined,
        contentType: undefined,
        sizeBytes: undefined,
      }));

    const contentType = typeof body.contentType === 'string' ? body.contentType.toLowerCase().trim() : '';
    const sizeBytes = Number(body.sizeBytes ?? 0);

    if (!ALLOWED_IMAGE_MIMES.has(contentType)) {
      return c.json(
        {
          error: 'unsupported_media_type',
          message: 'Only image/webp, image/jpeg, and image/png files are allowed.',
        },
        415,
      );
    }

    if (!Number.isFinite(sizeBytes) || sizeBytes <= 0 || sizeBytes > MAX_UPLOAD_BYTES) {
      return c.json(
        {
          error: 'file_too_large',
          message: 'File size must be between 1 byte and 5 MB.',
          maxBytes: MAX_UPLOAD_BYTES,
        },
        413,
      );
    }

    const safeTenantId = sanitizePathSegment(session.tenantId, 'tenant');
    const rawCarId = typeof body.carId === 'string' && body.carId.trim() ? body.carId : crypto.randomUUID();
    const carId = sanitizePathSegment(rawCarId, 'vehicle');
    const ext = contentType === 'image/webp' ? 'webp' : contentType === 'image/png' ? 'png' : 'jpg';
    const rawFilename =
      typeof body.filename === 'string' && body.filename.trim()
        ? body.filename.replace(/\.(webp|jpe?g|png)$/i, '')
        : `asset-${Date.now()}`;
    const baseName = sanitizePathSegment(rawFilename, 'asset');
    const objectKey = `tenants/${safeTenantId}/cars/${carId}/${baseName}-${crypto.randomUUID().slice(0, 8)}.${ext}`;
    const exp = Math.floor(Date.now() / 1000) + PRESIGN_TTL_SECONDS;

    const payloadToSign = `${UPLOAD_SIG_DOMAIN}|${objectKey}|${contentType}|${MAX_UPLOAD_BYTES}|${exp}`;
    const sig = await hmacSha256Hex(c.env.JWT_SECRET, payloadToSign);

    const origin = new URL(c.req.url).origin;
    const uploadUrl = `${origin}/api/uploads/put?key=${encodeURIComponent(objectKey)}&ct=${encodeURIComponent(contentType)}&exp=${exp}&sig=${sig}`;
    const publicUrl = `${origin}/media/${objectKey}`;

    return c.json({
      uploadUrl,
      publicUrl,
      objectKey,
      expiresAt: exp,
      maxBytes: MAX_UPLOAD_BYTES,
      r2Ready: Boolean(c.env.MEDIA_BUCKET),
    });
  },
);

/**
 * PUT /api/uploads/put
 * Verifies signed upload parameters, enforces strict 5 MB byte limit while streaming,
 * validates real image magic bytes, and writes directly into Cloudflare R2.
 */
uploadRoutes.put('/put', rateLimitMiddleware('uploads-put', 150, 300), async (c) => {
  c.header('Cache-Control', 'no-store');
  if (!c.env.JWT_SECRET) {
    return c.json({ error: 'server_misconfigured' }, 503);
  }
  if (!c.env.MEDIA_BUCKET) {
    return c.json(
      {
        error: 'r2_not_bound',
        message: 'Cloudflare R2 bucket (MEDIA_BUCKET) is not bound yet. See OPERATIONS.md.',
      },
      503,
    );
  }

  const contentLengthHeader = c.req.header('Content-Length');
  if (contentLengthHeader) {
    const declaredLength = Number(contentLengthHeader);
    if (Number.isFinite(declaredLength) && declaredLength > MAX_UPLOAD_BYTES) {
      return c.json(
        {
          error: 'file_too_large',
          message: 'Upload rejected: file exceeds the 5 MB maximum limit.',
        },
        413,
      );
    }
  }

  const key = c.req.query('key') ?? '';
  const ct = (c.req.query('ct') ?? '').toLowerCase().trim();
  const expStr = c.req.query('exp') ?? '';
  const exp = /^\d+$/.test(expStr) ? Number(expStr) : Number.NaN;
  const sig = c.req.query('sig') ?? '';

  if (
    !isSafeR2ObjectKey(key) ||
    !ALLOWED_IMAGE_MIMES.has(ct) ||
    !Number.isSafeInteger(exp) ||
    exp < Math.floor(Date.now() / 1000)
  ) {
    return c.json({ error: 'invalid_or_expired_upload_url' }, 403);
  }

  const expectedSig = await hmacSha256Hex(
    c.env.JWT_SECRET,
    `${UPLOAD_SIG_DOMAIN}|${key}|${ct}|${MAX_UPLOAD_BYTES}|${exp}`,
  );
  if (!(await timingSafeEqual(sig, expectedSig))) {
    return c.json({ error: 'invalid_upload_signature' }, 403);
  }

  const rawBody = c.req.raw.body;
  if (!rawBody) {
    return c.json({ error: 'empty_body' }, 400);
  }

  // Stream with strict hard cap so spoofed Content-Length cannot bypass 5 MB limit
  const reader = rawBody.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      totalBytes += value.byteLength;
      if (totalBytes > MAX_UPLOAD_BYTES) {
        await reader.cancel().catch(() => {});
        return c.json(
          {
            error: 'file_too_large',
            message: 'Upload rejected: file exceeds the 5 MB maximum limit.',
          },
          413,
        );
      }
      chunks.push(value);
    }
  } catch (err) {
    await reader.cancel().catch(() => {});
    console.error(
      JSON.stringify({
        level: 'error',
        event: 'upload_stream_read_failed',
        requestId: c.get('requestId'),
        error: err instanceof Error ? err.message : String(err),
      }),
    );
    return c.json({ error: 'upload_stream_interrupted' }, 400);
  }

  if (totalBytes === 0) {
    return c.json({ error: 'empty_body' }, 400);
  }

  const combined = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }

  if (!verifyImageMagicBytes(combined, ct)) {
    return c.json(
      {
        error: 'invalid_image_signature',
        message: 'Uploaded file header does not match allowed image format (WebP/JPEG/PNG).',
      },
      415,
    );
  }

  await c.env.MEDIA_BUCKET.put(key, combined, {
    httpMetadata: {
      contentType: ct,
      cacheControl: 'public, max-age=31536000, immutable',
    },
  });

  return c.json({
    ok: true,
    objectKey: key,
    sizeBytes: totalBytes,
    publicUrl: `${new URL(c.req.url).origin}/media/${key}`,
  });
});
