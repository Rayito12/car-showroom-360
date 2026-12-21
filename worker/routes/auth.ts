import { Hono } from 'hono';
import { getCookie, setCookie, deleteCookie } from 'hono/cookie';
import type { Context, Next } from 'hono';
import type { HonoVariables, TenantRow, UserRow, WorkerEnv } from '../types';
import { randomToken, sha256Hex, signJwt, verifyJwt } from '../lib/crypto';
import { checkRateLimit, rateLimitMiddleware } from '../middleware/rateLimit';
import { isPrelaunchBlockedEmail } from '../middleware/security';

const SESSION_COOKIE = 'cs360_session';
const MAGIC_LINK_TTL_MINUTES = 15;

function getJwtSecret(env: WorkerEnv): string {
  if (!env.JWT_SECRET) {
    throw new Error('JWT_SECRET is not configured');
  }
  return env.JWT_SECRET;
}

function safeParseAllowedDomains(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string') : [];
  } catch {
    return [];
  }
}

export async function requireAuth(
  c: Context<{ Bindings: WorkerEnv; Variables: HonoVariables }>,
  next: Next,
) {
  const cookieToken = getCookie(c, SESSION_COOKIE);
  const authHeader = c.req.header('Authorization');
  const bearerToken = authHeader?.startsWith('Bearer ') ? authHeader.slice(7).trim() : undefined;
  const token = cookieToken || bearerToken;

  if (!token || !c.env.JWT_SECRET) {
    return c.json({ error: 'unauthorized', message: 'Authentication required.' }, 401);
  }

  const session = await verifyJwt(token, c.env.JWT_SECRET);
  if (!session) {
    return c.json({ error: 'invalid_session', message: 'Session expired or invalid.' }, 401);
  }

  const dbUser = await c.env.DB.prepare('SELECT id, tenant_id, email, role FROM users WHERE id = ?')
    .bind(session.sub)
    .first<UserRow>();

  if (!dbUser || isPrelaunchBlockedEmail(dbUser.email)) {
    return c.json({ error: 'user_revoked', message: 'Your account access has been revoked.' }, 401);
  }

  c.set('session', {
    ...session,
    email: dbUser.email,
    tenantId: dbUser.tenant_id,
    role: dbUser.role,
  });
  await next();
}

export const authRoutes = new Hono<{ Bindings: WorkerEnv; Variables: HonoVariables }>();

/**
 * POST /api/auth/magic-link
 * Generates a single-use 15-min passwordless login token and emails it via Resend API.
 */
authRoutes.post('/magic-link', rateLimitMiddleware('auth-magic-link', 5, 900), async (c) => {
  c.header('Cache-Control', 'no-store');
  const body = await c.req.json<{ email?: string }>().catch(() => ({ email: undefined }));
  const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';

  if (!email || email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return c.json({ error: 'invalid_email', message: 'Please provide a valid email address.' }, 400);
  }

  // Per-email rate limit before DB user lookup prevents inbox bombing without leaking account existence
  const emailKey = `auth-magic-link-email:${await sha256Hex(email)}`;
  try {
    const emailLimit = await checkRateLimit(c.env.DB, emailKey, 5, 900);
    if (!emailLimit.allowed) {
      c.header('Retry-After', String(emailLimit.retryAfterSec));
      return c.json(
        {
          error: 'rate_limit_exceeded',
          message: 'Too many requests. Please wait before trying again.',
          retryAfterSec: emailLimit.retryAfterSec,
        },
        429,
      );
    }
  } catch (err) {
    console.error(
      JSON.stringify({
        level: 'error',
        event: 'magic_link_email_ratelimit_failed',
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

  // Pre-launch guardrail: never generate or send magic links for blocked accounts
  if (isPrelaunchBlockedEmail(email)) {
    return c.json({
      ok: true,
      message: 'If this dealer email is registered, a magic sign-in link has been sent.',
    });
  }

  const brevoApiKey = c.env.BREVO_API_KEY?.trim();
  const brevoSenderEmail = c.env.BREVO_SENDER_EMAIL?.trim();
  const brevoSenderName = c.env.BREVO_SENDER_NAME?.trim() || 'Showroom 360°';
  const useBrevo = Boolean(brevoApiKey && brevoSenderEmail);
  const resendApiKey = c.env.RESEND_API_KEY || c.env.RESEND_API_KE;
  if ((!useBrevo && !resendApiKey) || !c.env.JWT_SECRET) {
    console.log(
      JSON.stringify({
        level: 'warn',
        event: 'magic_link_auth_not_configured',
        hasBrevoKey: Boolean(brevoApiKey),
        hasBrevoSender: Boolean(brevoSenderEmail),
        hasResendKey: Boolean(resendApiKey),
        hasJwtSecret: Boolean(c.env.JWT_SECRET),
      }),
    );
    return c.json(
      {
        error: 'email_not_configured',
        message: 'Email provider is not configured yet (set BREVO_API_KEY + BREVO_SENDER_EMAIL or RESEND_API_KEY).',
      },
      503,
    );
  }

  const user = await c.env.DB.prepare('SELECT id, tenant_id, email, role FROM users WHERE email = ?')
    .bind(email)
    .first<UserRow>();

  // Always return generic 200 to prevent account enumeration
  if (!user) {
    return c.json({
      ok: true,
      message: 'If this dealer email is registered, a magic sign-in link has been sent.',
    });
  }

  let baseUrl: string | null = null;
  if (c.env.APP_BASE_URL) {
    try {
      const parsedBase = new URL(c.env.APP_BASE_URL);
      if (parsedBase.protocol === 'https:' || parsedBase.protocol === 'http:') {
        baseUrl = parsedBase.origin.replace(/\/$/, '');
      }
    } catch {
      // Ignore malformed APP_BASE_URL and fall back to request origin
    }
    if (!baseUrl) {
      console.warn(
        JSON.stringify({
          level: 'warn',
          event: 'malformed_app_base_url',
          requestId: c.get('requestId'),
        }),
      );
    }
  }
  if (!baseUrl) {
    try {
      baseUrl = new URL(c.req.url).origin.replace(/\/$/, '');
    } catch {
      return c.json(
        { error: 'server_misconfigured', message: 'Invalid application base URL.' },
        500,
      );
    }
  }

  const rawToken = randomToken(32);
  const tokenHash = await sha256Hex(rawToken);
  const linkId = crypto.randomUUID();
  const expiresAt = new Date(Date.now() + MAGIC_LINK_TTL_MINUTES * 60 * 1000).toISOString();

  await c.env.DB.prepare(
    'INSERT INTO magic_links (id, email, token_hash, expires_at) VALUES (?, ?, ?, ?)',
  )
    .bind(linkId, email, tokenHash, expiresAt)
    .run();

  const verifyUrl = `${baseUrl}/api/auth/verify?token=${encodeURIComponent(rawToken)}`;
  const subject = 'Your Dealer Studio Sign-In Link (Valid 15 min)';
  const htmlContent = `
        <div style="font-family:sans-serif;background:#000;color:#fff;padding:32px;border-radius:12px;max-width:480px;margin:0 auto;">
          <h2 style="color:#c8a24f;margin-top:0;">Dealer Studio Sign-In</h2>
          <p style="color:#d4d4d8;line-height:1.6;">Click the button below to access your 360° Car Showroom studio. This link expires in ${MAGIC_LINK_TTL_MINUTES} minutes and can only be used once.</p>
          <p style="margin:24px 0;">
            <a href="${verifyUrl}" style="display:inline-block;background:#c8a24f;color:#000;font-weight:700;padding:12px 24px;border-radius:999px;text-decoration:none;">Sign In to Dealer Studio</a>
          </p>
          <p style="color:#71717a;font-size:12px;">If you did not request this email, you can safely ignore it.</p>
        </div>
      `;

  const provider = useBrevo ? 'brevo' : 'resend';
  let emailResp: Response;
  try {
    if (useBrevo) {
      emailResp = await fetch('https://api.brevo.com/v3/smtp/email', {
        method: 'POST',
        headers: {
          'api-key': brevoApiKey!,
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        signal: AbortSignal.timeout(10_000),
        body: JSON.stringify({
          sender: { name: brevoSenderName, email: brevoSenderEmail! },
          to: [{ email }],
          subject,
          htmlContent,
        }),
      });
    } else {
      const fromAddress = c.env.RESEND_FROM_EMAIL || 'Showroom 360° <onboarding@resend.dev>';
      emailResp = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${resendApiKey}`,
          'Content-Type': 'application/json',
        },
        signal: AbortSignal.timeout(10_000),
        body: JSON.stringify({
          from: fromAddress,
          to: [email],
          subject,
          html: htmlContent,
        }),
      });
    }
  } catch (err) {
    await c.env.DB.prepare('DELETE FROM magic_links WHERE id = ?').bind(linkId).run().catch(() => {});
    console.error(
      JSON.stringify({
        level: 'error',
        event: `${provider}_fetch_failed`,
        requestId: c.get('requestId'),
        error: err instanceof Error ? err.message : String(err),
      }),
    );
    return c.json({ error: 'email_send_failed', message: 'Could not send magic link email.' }, 502);
  }

  if (!emailResp.ok) {
    await c.env.DB.prepare('DELETE FROM magic_links WHERE id = ?').bind(linkId).run().catch(() => {});
    const errText = await emailResp.text().catch(() => 'unknown');
    console.error(
      JSON.stringify({
        level: 'error',
        event: `${provider}_send_failed`,
        requestId: c.get('requestId'),
        status: emailResp.status,
        detail: errText.slice(0, 200),
      }),
    );
    return c.json({ error: 'email_send_failed', message: 'Could not send magic link email.' }, 502);
  }

  return c.json({
    ok: true,
    message: 'If this dealer email is registered, a magic sign-in link has been sent.',
  });
});

/**
 * GET /api/auth/verify?token=...
 * Consumes single-use magic link, sets HttpOnly JWT cookie, and redirects to Dealer Studio.
 */
authRoutes.get('/verify', rateLimitMiddleware('auth-verify', 20, 900), async (c) => {
  c.header('Cache-Control', 'no-store');
  const token = c.req.query('token');
  if (!token || token.length < 16 || token.length > 256) {
    return c.json({ error: 'missing_token' }, 400);
  }

  if (!c.env.JWT_SECRET) {
    return c.json({ error: 'server_misconfigured' }, 503);
  }

  const tokenHash = await sha256Hex(token);
  const link = await c.env.DB.prepare(
    'SELECT id, email, expires_at, used_at FROM magic_links WHERE token_hash = ?',
  )
    .bind(tokenHash)
    .first<{ id: string; email: string; expires_at: string; used_at: string | null }>();

  const expiresMs = link ? new Date(link.expires_at).getTime() : Number.NaN;
  if (!link || link.used_at || Number.isNaN(expiresMs) || expiresMs <= Date.now()) {
    return c.html(
      '<html><body style="background:#000;color:#fff;font-family:sans-serif;padding:40px;text-align:center;"><h2>Sign-in link expired or already used</h2><p><a href="/?staff=1" style="color:#c8a24f;">Request a new magic link</a></p></body></html>',
      400,
    );
  }

  if (isPrelaunchBlockedEmail(link.email)) {
    return c.html(
      '<html><body style="background:#000;color:#fff;font-family:sans-serif;padding:40px;text-align:center;"><h2>Account access disabled</h2><p><a href="/?staff=1" style="color:#c8a24f;">Return to login</a></p></body></html>',
      403,
    );
  }

  // Atomic single-use update prevents concurrent replay of the same magic link token
  const consumeResult = await c.env.DB.prepare(
    "UPDATE magic_links SET used_at = datetime('now') WHERE id = ? AND used_at IS NULL",
  )
    .bind(link.id)
    .run();

  if (!consumeResult.meta.changes) {
    return c.html(
      '<html><body style="background:#000;color:#fff;font-family:sans-serif;padding:40px;text-align:center;"><h2>Sign-in link expired or already used</h2><p><a href="/?staff=1" style="color:#c8a24f;">Request a new magic link</a></p></body></html>',
      400,
    );
  }

  const user = await c.env.DB.prepare('SELECT id, tenant_id, email, role FROM users WHERE email = ?')
    .bind(link.email)
    .first<UserRow>();

  if (!user || isPrelaunchBlockedEmail(user.email)) {
    return c.json({ error: 'user_not_found' }, 404);
  }

  const jwt = await signJwt(
    {
      sub: user.id,
      email: user.email,
      tenantId: user.tenant_id,
      role: user.role,
    },
    getJwtSecret(c.env),
  );

  const isSecure = new URL(c.req.url).protocol === 'https:';
  setCookie(c, SESSION_COOKIE, jwt, {
    httpOnly: true,
    secure: isSecure,
    sameSite: 'Lax',
    path: '/',
    maxAge: 60 * 60 * 24 * 7,
  });

  return c.redirect('/?staff=1', 302);
});

/**
 * GET /api/auth/me
 */
authRoutes.get('/me', requireAuth, async (c) => {
  c.header('Cache-Control', 'no-store');
  const session = c.get('session')!;
  const tenant = await c.env.DB.prepare('SELECT * FROM tenants WHERE id = ?')
    .bind(session.tenantId)
    .first<TenantRow>();

  if (!tenant) {
    return c.json({ error: 'tenant_not_found' }, 404);
  }

  const slotRow = await c.env.DB.prepare(
    "SELECT COUNT(*) as activeCount FROM cars WHERE tenant_id = ? AND status = 'active'",
  )
    .bind(tenant.id)
    .first<{ activeCount: number }>();

  return c.json({
    user: {
      id: session.sub,
      email: session.email,
      role: session.role,
    },
    tenant: {
      id: tenant.id,
      slug: tenant.slug,
      name: tenant.name,
      logoUrl: tenant.logo_url,
      accentColor: tenant.accent_color,
      ctaLabel: tenant.cta_label,
      ctaUrl: tenant.cta_url,
      allowedDomains: safeParseAllowedDomains(tenant.allowed_domains),
      subscriptionStatus: tenant.subscription_status,
      maxCarSlots: tenant.max_car_slots,
      activeSlots: slotRow?.activeCount ?? 0,
    },
  });
});

/**
 * POST /api/auth/logout
 */
authRoutes.post('/logout', (c) => {
  c.header('Cache-Control', 'no-store');
  const isSecure = new URL(c.req.url).protocol === 'https:';
  deleteCookie(c, SESSION_COOKIE, {
    path: '/',
    httpOnly: true,
    secure: isSecure,
    sameSite: 'Lax',
  });
  return c.json({ ok: true });
});
