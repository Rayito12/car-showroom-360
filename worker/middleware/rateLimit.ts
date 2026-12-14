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
  const existing = await db
    .prepare('SELECT count, reset_at FROM rate_limits WHERE key = ?')
    .bind(key)
    .first<{ count: number; reset_at: number }>();

  if (!existing || existing.reset_at <= nowSec) {
    const resetAt = nowSec + windowSeconds;
    await db
      .prepare(
        'INSERT INTO rate_limits (key, count, reset_at) VALUES (?, 1, ?) ON CONFLICT(key) DO UPDATE SET count = 1, reset_at = excluded.reset_at',
      )
      .bind(key, resetAt)
      .run();
    return { allowed: true, remaining: Math.max(0, maxRequests - 1), retryAfterSec: windowSeconds };
  }

  if (existing.count >= maxRequests) {
    return {
      allowed: false,
      remaining: 0,
      retryAfterSec: Math.max(1, existing.reset_at - nowSec),
    };
  }

  await db
    .prepare('UPDATE rate_limits SET count = count + 1 WHERE key = ?')
    .bind(key)
    .run();

  return {
    allowed: true,
    remaining: Math.max(0, maxRequests - (existing.count + 1)),
    retryAfterSec: Math.max(1, existing.reset_at - nowSec),
  };
}

export function rateLimitMiddleware(scope: string, maxRequests: number, windowSeconds: number) {
  return async (c: Context<{ Bindings: WorkerEnv; Variables: HonoVariables }>, next: Next) => {
    const ip = c.req.header('CF-Connecting-IP') ?? c.req.header('X-Forwarded-For') ?? 'unknown';
    const key = `${scope}:${ip}`;
    const result = await checkRateLimit(c.env.DB, key, maxRequests, windowSeconds);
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
