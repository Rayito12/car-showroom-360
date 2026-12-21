import type { Context, Next } from 'hono';
import type { HonoVariables, WorkerEnv } from '../types';

export interface RateLimitResult {
  allowed: boolean;
  remaining: number;
  retryAfterSec: number;
}

/**
 * Lightweight D1-backed fixed-window rate limiter compatible with Cloudflare Workers Free plan.
 */
export async function checkRateLimit(
  db: D1Database,
  key: string,
  maxRequests: number,
  windowSeconds: number,
  nowSec = Math.floor(Date.now() / 1000),
): Promise<RateLimitResult> {
  const safeMax = Math.max(1, Math.floor(maxRequests));
  const safeWindow = Math.max(1, Math.floor(windowSeconds));
  const nextResetAt = nowSec + safeWindow;

  const row = await db
    .prepare(
      `INSERT INTO rate_limits (key, count, reset_at)
       VALUES (?1, 1, ?2)
       ON CONFLICT(key) DO UPDATE SET
         count = CASE
           WHEN rate_limits.reset_at <= ?3 THEN 1
           WHEN rate_limits.count <= ?4 THEN rate_limits.count + 1
           ELSE rate_limits.count
         END,
         reset_at = CASE
           WHEN rate_limits.reset_at <= ?3 THEN ?2
           ELSE rate_limits.reset_at
         END
       RETURNING count, reset_at`,
    )
    .bind(key, nextResetAt, nowSec, safeMax)
    .first<{ count: number; reset_at: number }>();

  const count = row?.count ?? 1;
  const resetAt = row?.reset_at ?? nextResetAt;
  const allowed = count <= safeMax;

  return {
    allowed,
    remaining: Math.max(0, safeMax - count),
    retryAfterSec: Math.max(1, resetAt - nowSec),
  };
}

export function extractClientIp(request: Request): string {
  const cfIp = request.headers.get('CF-Connecting-IP')?.trim();
  if (cfIp) return cfIp.slice(0, 64);

  const forwarded = request.headers.get('X-Forwarded-For')?.split(',')[0]?.trim();
  if (forwarded) return forwarded.slice(0, 64);

  return 'unknown';
}

export function rateLimitMiddleware(scope: string, maxRequests: number, windowSeconds: number) {
  return async (c: Context<{ Bindings: WorkerEnv; Variables: HonoVariables }>, next: Next) => {
    const ip = extractClientIp(c.req.raw);
    const key = `${scope}:${ip}`;
    let result: RateLimitResult;
    try {
      result = await checkRateLimit(c.env.DB, key, maxRequests, windowSeconds);
    } catch (err) {
      console.error(
        JSON.stringify({
          level: 'error',
          event: 'rate_limit_check_failed',
          scope,
          requestId: c.get('requestId'),
          error: err instanceof Error ? err.message : String(err),
        }),
      );
      return c.json(
        {
          error: 'rate_limiter_unavailable',
          message: 'Service temporarily unavailable. Please try again shortly.',
        },
        503,
      );
    }

    c.header('X-RateLimit-Remaining', String(result.remaining));
    if (!result.allowed) {
      c.header('Retry-After', String(result.retryAfterSec));
      return c.json(
        {
          error: 'rate_limit_exceeded',
          message: 'Too many requests. Please wait before trying again.',
          retryAfterSec: result.retryAfterSec,
        },
        429,
      );
    }
    await next();
  };
}
