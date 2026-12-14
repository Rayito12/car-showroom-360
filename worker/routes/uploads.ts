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
import { rateLimitMiddleware } from '../middleware/rateLimit';

const PRESIGN_TTL_SECONDS = 300; // 5 minutes

export const uploadRoutes = new Hono<{ Bindings: WorkerEnv; Variables: HonoVariables }>();

function sanitizePathSegment(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9._-]/g, '-').replace(/-+/g, '-').slice(0, 80);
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
    const session = c.get('session')!;
    if (!c.env.JWT_SECRET) {
      return c.json({ error: 'server_misconfigured', message: 'JWT_SECRET is missing.' }, 503);
    }

    const body = await c.req
      .json<{
        carId?: string;
        filename?: string;
        contentType?: string;
        sizeBytes?: number;
      }>()
      .catch(() => ({
        carId: undefined,
        filename: undefined,
        contentType: undefined,
        sizeBytes: undefined,
      }));

    const contentType = body.contentType?.toLowerCase().trim() ?? '';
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

    const carId = sanitizePathSegment(body.carId || crypto.randomUUID());
    const ext = contentType === 'image/webp' ? 'webp' : contentType === 'image/png' ? 'png' : 'jpg';
    const baseName = sanitizePathSegment(body.filename || `asset-${Date.now()}`).replace(/\.(webp|jpe?g|png)$/i, '');
    const objectKey = `tenants/${session.tenantId}/cars/${carId}/${baseName}-${crypto.randomUUID().slice(0, 8)}.${ext}`;
    const exp = Math.floor(Date.now() / 1000) + PRESIGN_TTL_SECONDS;

    const payloadToSign = `${objectKey}|${contentType}|${MAX_UPLOAD_BYTES}|${exp}`;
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

  const key = c.req.query('key') ?? '';
  const ct = c.req.query('ct') ?? '';
  const exp = Number(c.req.query('exp') ?? '0');
  const sig = c.req.query('sig') ?? '';

  if (!key || !ALLOWED_IMAGE_MIMES.has(ct) || !Number.isFinite(exp) || exp < Math.floor(Date.now() / 1000)) {
    return c.json({ error: 'invalid_or_expired_upload_url' }, 403);
  }

  const expectedSig = await hmacSha256Hex(c.env.JWT_SECRET, `${key}|${ct}|${MAX_UPLOAD_BYTES}|${exp}`);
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

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    totalBytes += value.byteLength;
    if (totalBytes > MAX_UPLOAD_BYTES) {
      await reader.cancel();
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
