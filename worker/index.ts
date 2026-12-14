import { Hono } from 'hono';
import type { HonoVariables, TenantRow, WorkerEnv } from './types';
import { applySecurityHeaders } from './middleware/security';
import { authRoutes } from './routes/auth';
import { uploadRoutes } from './routes/uploads';
import { dealerRoutes, publicRoutes } from './routes/cars';
import { stripeRoutes } from './routes/stripe';
import { runWeeklyMediaCleanup } from './lib/cleanup';

const app = new Hono<{ Bindings: WorkerEnv; Variables: HonoVariables }>();

// Structured request ID + default security headers on API/JSON responses
app.use('*', async (c, next) => {
  c.set('requestId', crypto.randomUUID());
  await next();
  if (!c.res.headers.has('X-Content-Type-Options')) {
    applySecurityHeaders(c.res.headers, []);
  }
});

/**
 * GET /health
 * Automated uptime monitoring endpoint verifying D1 database connectivity.
 */
app.get('/health', async (c) => {
  try {
    const row = await c.env.DB.prepare('SELECT 1 AS ok').first<{ ok: number }>();
    if (row?.ok !== 1) {
      return c.json({ status: 'error', db: 'unreachable' }, 503);
    }
    return c.json({
      status: 'ok',
      db: 'connected',
      r2: c.env.MEDIA_BUCKET ? 'connected' : 'not_bound',
      timestamp: new Date().toISOString(),
    });
  } catch (err) {
    console.error(JSON.stringify({ level: 'error', event: 'health_check_failed', error: String(err) }));
    return c.json({ status: 'error', db: 'disconnected' }, 503);
  }
});

/**
 * GET /embed.js
 * Lightweight white-label embed script supporting `<script src=".../embed.js" data-tenant="..." data-car="...">`.
 */
app.get('/embed.js', (c) => {
  const origin = new URL(c.req.url).origin;
  const script = `(function(){
  var s = document.currentScript;
  if(!s) return;
  var tenant = s.getAttribute('data-tenant') || 'madrid-ocasion-vo';
  var car = s.getAttribute('data-car') || '';
  var height = s.getAttribute('data-height') || '620px';
  var wrapper = document.createElement('div');
  wrapper.style.position = 'relative';
  wrapper.style.width = '100%';
  wrapper.style.maxWidth = '1280px';
  wrapper.style.margin = '0 auto';
  wrapper.style.borderRadius = '16px';
  wrapper.style.overflow = 'hidden';
  wrapper.style.background = '#000';
  var iframe = document.createElement('iframe');
  iframe.src = '${origin}/embed/' + encodeURIComponent(tenant) + '/' + encodeURIComponent(car);
  iframe.style.width = '100%';
  iframe.style.height = height;
  iframe.style.border = '0';
  iframe.style.display = 'block';
  iframe.setAttribute('allow', 'fullscreen; gyroscope; accelerometer');
  iframe.setAttribute('allowfullscreen', 'true');
  iframe.setAttribute('loading', 'lazy');
  iframe.setAttribute('title', '360° Interactive Vehicle Showroom');
  wrapper.appendChild(iframe);
  s.parentNode.insertBefore(wrapper, s);
})();`;

  return new Response(script, {
    status: 200,
    headers: {
      'Content-Type': 'application/javascript; charset=utf-8',
      'Cache-Control': 'public, max-age=3600',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'strict-origin-when-cross-origin',
    },
  });
});

/**
 * GET /media/*
 * Streams processed WebP/JPEG/PNG vehicle media directly from Cloudflare R2.
 */
app.get('/media/*', async (c) => {
  if (!c.env.MEDIA_BUCKET) {
    return c.json({ error: 'r2_not_bound' }, 503);
  }
  const key = c.req.path.replace(/^\/media\//, '');
  if (!key || key.includes('..')) {
    return c.json({ error: 'invalid_key' }, 400);
  }
  const obj = await c.env.MEDIA_BUCKET.get(key);
  if (!obj) {
    return c.json({ error: 'not_found' }, 404);
  }
  const headers = new Headers();
  obj.writeHttpMetadata(headers);
  headers.set('ETag', obj.httpEtag);
  headers.set('Cache-Control', 'public, max-age=31536000, immutable');
  headers.set('X-Content-Type-Options', 'nosniff');
  return new Response(obj.body, { headers });
});

// Mount API routes
app.route('/api/auth', authRoutes);
app.route('/api/uploads', uploadRoutes);
app.route('/api/public', publicRoutes);
app.route('/api/dealer', dealerRoutes);
app.route('/api/webhooks', stripeRoutes);

/**
 * Fallback to Static Assets (SPA) with dynamic per-tenant CSP `frame-ancestors`.
 */
app.all('*', async (c) => {
  const assetResponse = await c.env.ASSETS.fetch(c.req.raw);
  const contentType = assetResponse.headers.get('Content-Type') ?? '';

  // Only mutate headers on HTML/document responses; pass static binary/JS/CSS straight through
  if (!contentType.includes('text/html')) {
    const cloned = new Response(assetResponse.body, assetResponse);
    cloned.headers.set('X-Content-Type-Options', 'nosniff');
    return cloned;
  }

  let allowedDomains: string[] = [];
  const embedMatch = c.req.path.match(/^\/embed\/([^/]+)/);
  const tenantSlug = embedMatch?.[1] || c.req.query('tenant');

  if (tenantSlug) {
    try {
      const tenant = await c.env.DB.prepare('SELECT allowed_domains FROM tenants WHERE slug = ?')
        .bind(tenantSlug.toLowerCase())
        .first<Pick<TenantRow, 'allowed_domains'>>();
      if (tenant?.allowed_domains) {
        allowedDomains = JSON.parse(tenant.allowed_domains) as string[];
      }
    } catch {
      allowedDomains = [];
    }
  }

  const secured = new Response(assetResponse.body, assetResponse);
  applySecurityHeaders(secured.headers, allowedDomains);
  return secured;
});

export default {
  fetch: app.fetch,
  async scheduled(_controller: ScheduledController, env: WorkerEnv, ctx: ExecutionContext) {
    ctx.waitUntil(
      runWeeklyMediaCleanup(env.DB, env.MEDIA_BUCKET)
        .then((report) => {
          console.log(JSON.stringify({ level: 'info', event: 'weekly_media_cleanup', ...report }));
        })
        .catch((err) => {
          console.error(JSON.stringify({ level: 'error', event: 'weekly_media_cleanup_failed', error: String(err) }));
        }),
    );
  },
};
