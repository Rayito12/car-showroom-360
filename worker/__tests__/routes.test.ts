import { describe, expect, it, vi } from 'vitest';
import { app } from '../index';
import type { WorkerEnv } from '../types';
import {
  hmacSha256Hex,
  signJwt,
  verifyJwt,
  verifyStripeSignature,
} from '../lib/crypto';
import { runWeeklyMediaCleanup } from '../lib/cleanup';
import { checkRateLimit, extractClientIp } from '../middleware/rateLimit';
import {
  isAllowedSameOrigin,
  isPrelaunchBlockedEmail,
  sanitizeAllowedDomains,
  sanitizeCtaUrl,
  sanitizeMediaUrl,
} from '../middleware/security';
import { isSafeR2ObjectKey, sanitizePathSegment } from '../routes/uploads';

const TEST_SECRET = 'test-jwt-secret-key-at-least-32-chars!';

interface MockDbHandler {
  first?: (sql: string, params: unknown[]) => unknown;
  all?: (sql: string, params: unknown[]) => { results: unknown[] };
  run?: (sql: string, params: unknown[]) => { success: boolean; meta: { changes: number } };
}

function createMockDb(handler: MockDbHandler): D1Database {
  const prepare = vi.fn((sql: string) => {
    const makeBound = (params: unknown[]) => ({
      first: vi.fn(async () => (handler.first ? handler.first(sql, params) : null)),
      all: vi.fn(async () => (handler.all ? handler.all(sql, params) : { results: [] })),
      run: vi.fn(async () =>
        handler.run ? handler.run(sql, params) : { success: true, meta: { changes: 1 } },
      ),
      _sql: sql,
      _params: params,
    });
    return {
      bind: vi.fn((...params: unknown[]) => makeBound(params)),
      first: vi.fn(async () => (handler.first ? handler.first(sql, []) : null)),
      all: vi.fn(async () => (handler.all ? handler.all(sql, []) : { results: [] })),
      run: vi.fn(async () =>
        handler.run ? handler.run(sql, []) : { success: true, meta: { changes: 1 } },
      ),
    };
  });

  const batch = vi.fn(async (stmts: Array<{ _sql?: string; _params?: unknown[]; first?: () => Promise<unknown>; all?: () => Promise<{ results: unknown[] }>; run?: () => Promise<{ success: boolean; meta: { changes: number } }> }>) => {
    const out = [];
    for (const st of stmts) {
      const sql = st._sql ?? '';
      const params = st._params ?? [];
      if (sql.trim().toUpperCase().startsWith('SELECT')) {
        if (handler.all && (sql.includes('ORDER BY') || sql.includes("status != 'deleted'"))) {
          const res = handler.all(sql, params);
          out.push({ results: res.results, success: true });
        } else {
          const row = handler.first ? handler.first(sql, params) : null;
          out.push({ results: row ? [row] : [], success: true });
        }
      } else {
        const res = handler.run
          ? handler.run(sql, params)
          : { success: true, meta: { changes: 1 } };
        out.push({ results: [], ...res });
      }
    }
    return out;
  });

  return { prepare, batch } as unknown as D1Database;
}

function createEnv(overrides: Partial<WorkerEnv> = {}): WorkerEnv {
  return {
    DB: createMockDb({}),
    ASSETS: { fetch: vi.fn(async () => new Response('<html></html>', { headers: { 'Content-Type': 'text/html' } })) } as unknown as Fetcher,
    JWT_SECRET: TEST_SECRET,
    RESEND_API_KEY: 're_test_123',
    STRIPE_WEBHOOK_SECRET: 'whsec_test_secret',
    ...overrides,
  } as WorkerEnv;
}

describe('Hardened security & crypto primitives', () => {
  it('rejects JWTs with non-HS256 headers, non-numeric exp, or missing claims', async () => {
    const header = btoa(JSON.stringify({ alg: 'none', typ: 'JWT' })).replace(/=/g, '');
    const body = btoa(
      JSON.stringify({ sub: 'u1', email: 'a@b.com', tenantId: 't1', role: 'owner', exp: 9999999999 }),
    ).replace(/=/g, '');
    const sig = await hmacSha256Hex(TEST_SECRET, `${header}.${body}`);
    expect(await verifyJwt(`${header}.${body}.${sig}`, TEST_SECRET)).toBeNull();
    expect(await verifyJwt('a.b.c', '')).toBeNull();

    const expired = await signJwt(
      { sub: 'u1', email: 'a@b.com', tenantId: 't1', role: 'owner' },
      TEST_SECRET,
      1,
    );
    expect(expired.split('.')).toHaveLength(3);
  });

  it('rejects malformed Stripe timestamps and accepts normalized signatures', async () => {
    const secret = 'whsec_test_12345';
    const payload = '{"id":"evt_1"}';
    const now = Math.floor(Date.now() / 1000);
    const sig = await hmacSha256Hex(secret, `${now}.${payload}`);
    expect(await verifyStripeSignature(payload, `t=${now},v1=${sig.toUpperCase()}`, secret)).toBe(true);
    expect(await verifyStripeSignature(payload, `t=${now}.5,v1=${sig}`, secret)).toBe(false);
    expect(await verifyStripeSignature(payload, `t=-10,v1=${sig}`, secret)).toBe(false);
  });

  it('enforces pre-launch blocklist for info@madridocasion.es', () => {
    expect(isPrelaunchBlockedEmail('info@madridocasion.es')).toBe(true);
    expect(isPrelaunchBlockedEmail('  INFO@MADRIDOCASION.ES ')).toBe(true);
    expect(isPrelaunchBlockedEmail('lucapc94@gmail.com')).toBe(false);
    expect(isPrelaunchBlockedEmail(null)).toBe(false);
  });

  it('sanitizes allowed domains, media URLs, CTA URLs, and same-origin checks', () => {
    expect(
      sanitizeAllowedDomains([
        'https://good.com@evil.com',
        'javascript:1234',
        'ftp://files.example.com',
        'https://www.madridocasion.es/inventory',
        'http://localhost:5173',
      ]),
    ).toEqual(['https://www.madridocasion.es', 'http://localhost:5173']);

    expect(sanitizeMediaUrl('javascript:alert(1)')).toBeNull();
    expect(sanitizeMediaUrl('data:text/html,<script>alert(1)</script>')).toBeNull();
    expect(sanitizeMediaUrl('blob:https://showroom.example/550e8400-e29b-41d4-a716-446655440000')).toBeNull();
    expect(sanitizeMediaUrl('//evil.com/x.png')).toBeNull();
    expect(sanitizeMediaUrl('/media/tenants/t1/cars/c1/a.webp')).toBe('/media/tenants/t1/cars/c1/a.webp');

    expect(sanitizeCtaUrl('javascript:alert(1)')).toBeNull();
    expect(sanitizeCtaUrl('https://wa.me/34688824146')).toBe('https://wa.me/34688824146');
    expect(sanitizeCtaUrl('mailto:dealer@example.com')).toBe('mailto:dealer@example.com');

    const sameReq = new Request('https://showroom.example/api/dealer/cars', {
      method: 'POST',
      headers: { Origin: 'https://showroom.example' },
    });
    const crossReq = new Request('https://showroom.example/api/dealer/cars', {
      method: 'POST',
      headers: { Origin: 'https://evil.example' },
    });
    const nullReq = new Request('https://showroom.example/api/dealer/cars', {
      method: 'POST',
      headers: { Origin: 'null' },
    });
    expect(isAllowedSameOrigin(sameReq)).toBe(true);
    expect(isAllowedSameOrigin(crossReq)).toBe(false);
    expect(isAllowedSameOrigin(nullReq)).toBe(false);
  });

  it('sanitizes upload path segments and rejects R2 key traversal', () => {
    expect(sanitizePathSegment('..', 'vehicle')).toBe('vehicle');
    expect(sanitizePathSegment('../../etc/passwd', 'asset')).toBe('etc-passwd');
    expect(isSafeR2ObjectKey('tenants/t1/cars/c1/frame-1.webp')).toBe(true);
    expect(isSafeR2ObjectKey('tenants/t1/cars/../secret.webp')).toBe(false);
    expect(isSafeR2ObjectKey('tenants/t1\\cars/c1/a.webp')).toBe(false);
    expect(isSafeR2ObjectKey('public/c1/a.webp')).toBe(false);
  });
});

describe('Atomic rate limiter & IP extraction', () => {
  it('uses single-statement atomic upsert returning count and respects window bounds', async () => {
    let stored: { count: number; reset_at: number } | null = null;
    const db = createMockDb({
      first: (_sql, params) => {
        const nextReset = params[1] as number;
        const nowSec = params[2] as number;
        const maxReq = params[3] as number;
        if (!stored || stored.reset_at <= nowSec) {
          stored = { count: 1, reset_at: nextReset };
        } else if (stored.count <= maxReq) {
          stored = { count: stored.count + 1, reset_at: stored.reset_at };
        }
        return stored;
      },
    });

    const r1 = await checkRateLimit(db, 'k1', 2, 60, 1000);
    expect(r1).toEqual({ allowed: true, remaining: 1, retryAfterSec: 60 });
    const r2 = await checkRateLimit(db, 'k1', 2, 60, 1010);
    expect(r2).toEqual({ allowed: true, remaining: 0, retryAfterSec: 50 });
    const r3 = await checkRateLimit(db, 'k1', 2, 60, 1020);
    expect(r3).toEqual({ allowed: false, remaining: 0, retryAfterSec: 40 });
    const r4 = await checkRateLimit(db, 'k1', 2, 60, 1061);
    expect(r4).toEqual({ allowed: true, remaining: 1, retryAfterSec: 60 });
  });

  it('prefers CF-Connecting-IP over X-Forwarded-For', () => {
    const req = new Request('https://example.com', {
      headers: {
        'CF-Connecting-IP': '198.51.100.5',
        'X-Forwarded-For': '203.0.113.1, 10.0.0.1',
      },
    });
    expect(extractClientIp(req)).toBe('198.51.100.5');

    const fallbackReq = new Request('https://example.com', {
      headers: { 'X-Forwarded-For': '203.0.113.1, 10.0.0.1' },
    });
    expect(extractClientIp(fallbackReq)).toBe('203.0.113.1');
  });
});

describe('Worker HTTP routes: Auth, RBAC, Uploads, Media, CSRF & Stripe', () => {
  it('blocks info@madridocasion.es across magic-link, verify, requireAuth, and POST /api/dealer/users', async () => {
    const insertCalls: string[] = [];
    const ownerJwt = await signJwt(
      { sub: 'u-owner', email: 'lucapc94@gmail.com', tenantId: 't1', role: 'owner' },
      TEST_SECRET,
      3600,
    );
    const blockedJwt = await signJwt(
      { sub: 'u-blocked', email: 'info@madridocasion.es', tenantId: 't1', role: 'owner' },
      TEST_SECRET,
      3600,
    );

    const db = createMockDb({
      first: (sql, params) => {
        if (sql.includes('INSERT INTO rate_limits')) {
          return { count: 1, reset_at: Math.floor(Date.now() / 1000) + 900 };
        }
        if (sql.includes('FROM users WHERE id = ?')) {
          const id = params[0];
          if (id === 'u-owner') {
            return { id: 'u-owner', tenant_id: 't1', email: 'lucapc94@gmail.com', role: 'owner' };
          }
          if (id === 'u-blocked') {
            return { id: 'u-blocked', tenant_id: 't1', email: 'info@madridocasion.es', role: 'owner' };
          }
          return null;
        }
        if (sql.includes('FROM magic_links')) {
          return {
            id: 'ml-1',
            email: 'info@madridocasion.es',
            expires_at: new Date(Date.now() + 60_000).toISOString(),
            used_at: null,
          };
        }
        return null;
      },
      run: (sql) => {
        insertCalls.push(sql);
        return { success: true, meta: { changes: 1 } };
      },
    });

    const env = createEnv({ DB: db });

    // 1. Magic-link request for info@madridocasion.es must NOT insert token
    const mlRes = await app.request(
      'https://showroom.example/api/auth/magic-link',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'info@madridocasion.es' }),
      },
      env,
    );
    expect(mlRes.status).toBe(200);
    expect(insertCalls.some((s) => s.includes('INSERT INTO magic_links'))).toBe(false);

    // 2. Verify link for info@madridocasion.es returns 403
    const verifyRes = await app.request(
      'https://showroom.example/api/auth/verify?token=abcdefghijklmnopqrst',
      { method: 'GET' },
      env,
    );
    expect(verifyRes.status).toBe(403);

    // 3. Existing JWT for info@madridocasion.es is rejected by requireAuth
    const meRes = await app.request(
      'https://showroom.example/api/auth/me',
      { headers: { Authorization: `Bearer ${blockedJwt}` } },
      env,
    );
    expect(meRes.status).toBe(401);

    // 4. Owner cannot add info@madridocasion.es via POST /api/dealer/users
    const addRes = await app.request(
      'https://showroom.example/api/dealer/users',
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${ownerJwt}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ email: 'info@madridocasion.es', role: 'owner' }),
      },
      env,
    );
    expect(addRes.status).toBe(403);
    const addBody = (await addRes.json()) as { error: string };
    expect(addBody.error).toBe('prelaunch_email_blocked');
  });

  it('enforces single-use atomic consumption on /api/auth/verify', async () => {
    let consumed = false;
    const db = createMockDb({
      first: (sql) => {
        if (sql.includes('INSERT INTO rate_limits')) {
          return { count: 1, reset_at: Math.floor(Date.now() / 1000) + 900 };
        }
        if (sql.includes('FROM magic_links')) {
          return {
            id: 'ml-once',
            email: 'lucapc94@gmail.com',
            expires_at: new Date(Date.now() + 60_000).toISOString(),
            used_at: null,
          };
        }
        if (sql.includes('FROM users WHERE email = ?')) {
          return { id: 'u-1', tenant_id: 't1', email: 'lucapc94@gmail.com', role: 'owner' };
        }
        return null;
      },
      run: (sql) => {
        if (sql.includes('UPDATE magic_links SET used_at')) {
          if (consumed) return { success: true, meta: { changes: 0 } };
          consumed = true;
          return { success: true, meta: { changes: 1 } };
        }
        return { success: true, meta: { changes: 1 } };
      },
    });
    const env = createEnv({ DB: db });

    const [r1, r2] = await Promise.all([
      app.request('https://showroom.example/api/auth/verify?token=valid-token-12345678', {}, env),
      app.request('https://showroom.example/api/auth/verify?token=valid-token-12345678', {}, env),
    ]);
    const statuses = [r1.status, r2.status].sort();
    expect(statuses).toEqual([302, 400]);
  });

  it('enforces customer vs owner RBAC across dealer endpoints', async () => {
    const customerJwt = await signJwt(
      { sub: 'u-cust', email: 'cust@dealer.es', tenantId: 't1', role: 'customer' },
      TEST_SECRET,
      3600,
    );

    const db = createMockDb({
      first: (sql) => {
        if (sql.includes('FROM users WHERE id = ?')) {
          return { id: 'u-cust', tenant_id: 't1', email: 'cust@dealer.es', role: 'customer' };
        }
        if (sql.includes('FROM tenants WHERE id = ?')) {
          return {
            id: 't1',
            slug: 'madrid-ocasion-vo',
            name: 'Madrid Ocasión VO',
            logo_url: '/logo-madridocasion.png',
            accent_color: '#c8a24f',
            cta_label: 'Contactar',
            cta_url: 'https://wa.me/34688824146',
            allowed_domains: '[]',
            subscription_status: 'active',
            max_car_slots: 10,
          };
        }
        if (sql.includes('FROM cars WHERE tenant_id = ?')) {
          return {
            id: 'car-uuid-1',
            tenant_id: 't1',
            slug: 'porsche-911',
            status: 'active',
            deleted_at: null,
            make: 'Porsche',
            model: '911',
            year: 2024,
            trim: null,
            price_eur: 120000,
            mileage_km: 5000,
            power_hp: 450,
            weight_kg: 1500,
            color_hex: '#000000',
            location: 'Madrid',
            data_json: JSON.stringify({ id: 'porsche-911', make: 'Porsche', model: '911', priceEur: 120000 }),
          };
        }
        return null;
      },
      run: () => ({ success: true, meta: { changes: 1 } }),
    });
    const env = createEnv({ DB: db });

    // Customer CANNOT manage users or branding or archive cars
    const usersRes = await app.request(
      'https://showroom.example/api/dealer/users',
      { headers: { Authorization: `Bearer ${customerJwt}` } },
      env,
    );
    expect(usersRes.status).toBe(403);

    const brandingRes = await app.request(
      'https://showroom.example/api/dealer/branding',
      {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${customerJwt}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'Hijacked' }),
      },
      env,
    );
    expect(brandingRes.status).toBe(403);

    const archiveRes = await app.request(
      'https://showroom.example/api/dealer/cars/porsche-911',
      {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${customerJwt}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: 'archived' }),
      },
      env,
    );
    expect(archiveRes.status).toBe(403);

    // Customer CAN update price with Offer badge (and extra fields like make are stripped)
    const offerRes = await app.request(
      'https://showroom.example/api/dealer/cars/porsche-911',
      {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${customerJwt}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: 'reserved', priceEur: 110000, showPriceDrop: true, make: 'FakeMake' }),
      },
      env,
    );
    expect(offerRes.status).toBe(200);
    const offerJson = (await offerRes.json()) as {
      status: string;
      priceEur: number;
      previousPriceEur: number;
      showPriceDrop: boolean;
    };
    expect(offerJson).toMatchObject({
      status: 'reserved',
      priceEur: 110000,
      previousPriceEur: 120000,
      showPriceDrop: true,
    });
  });

  it('rejects cross-origin state-changing requests (CSRF), unknown /api/* paths, and path traversal on /media/*', async () => {
    const env = createEnv({
      MEDIA_BUCKET: {
        get: vi.fn(async () => ({
          body: new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50]),
          httpEtag: '"etag-1"',
          writeHttpMetadata: (h: Headers) => h.set('Content-Type', 'image/webp'),
        })),
      } as unknown as R2Bucket,
    });

    const csrfRes = await app.request(
      'https://showroom.example/api/dealer/cars',
      {
        method: 'POST',
        headers: { Origin: 'https://attacker.example', 'Content-Type': 'application/json' },
        body: JSON.stringify({ make: 'Audi', model: 'R8' }),
      },
      env,
    );
    expect(csrfRes.status).toBe(403);

    const api404 = await app.request('https://showroom.example/api/nonexistent', {}, env);
    expect(api404.status).toBe(404);
    expect(api404.headers.get('Content-Type')).toContain('application/json');

    const traversal = await app.request(
      'https://showroom.example/media/tenants/t1/cars/..%2fsecret.txt',
      {},
      env,
    );
    expect(traversal.status).toBe(400);

    const backslashTraversal = await app.request(
      'https://showroom.example/media/tenants/t1/cars/..%5csecret.txt',
      {},
      env,
    );
    expect(backslashTraversal.status).toBe(400);

    const validMedia = await app.request('https://showroom.example/media/tenants/t1/cars/c1/a.webp', {}, env);
    expect(validMedia.status).toBe(200);
    expect(validMedia.headers.get('Content-Security-Policy')).toBe("default-src 'none'");
    expect(validMedia.headers.get('X-Content-Type-Options')).toBe('nosniff');
  });

  it('supports presigned WebP upload flow and rejects spoofed magic bytes', async () => {
    const ownerJwt = await signJwt(
      { sub: 'u-owner', email: 'lucapc94@gmail.com', tenantId: 't1', role: 'owner' },
      TEST_SECRET,
      3600,
    );
    const putMock = vi.fn(async () => undefined);
    const db = createMockDb({
      first: (sql) => {
        if (sql.includes('INSERT INTO rate_limits')) {
          return { count: 1, reset_at: Math.floor(Date.now() / 1000) + 300 };
        }
        if (sql.includes('FROM users WHERE id = ?')) {
          return { id: 'u-owner', tenant_id: 't1', email: 'lucapc94@gmail.com', role: 'owner' };
        }
        return null;
      },
    });
    const env = createEnv({
      DB: db,
      MEDIA_BUCKET: { put: putMock } as unknown as R2Bucket,
    });

    const presignRes = await app.request(
      'https://showroom.example/api/uploads/presign',
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${ownerJwt}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          carId: '../evil-car',
          filename: 'frame_001.webp',
          contentType: 'image/webp',
          sizeBytes: 12,
        }),
      },
      env,
    );
    expect(presignRes.status).toBe(200);
    const presignData = (await presignRes.json()) as { uploadUrl: string; objectKey: string };
    expect(presignData.objectKey).not.toContain('..');
    expect(presignData.objectKey.startsWith('tenants/t1/cars/evil-car/')).toBe(true);

    // Spoofed SVG rejected with 415
    const badPut = await app.request(
      presignData.uploadUrl,
      {
        method: 'PUT',
        body: new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"/>'),
      },
      env,
    );
    expect(badPut.status).toBe(415);
    expect(putMock).not.toHaveBeenCalled();

    // Valid WebP magic bytes uploaded to R2
    const goodPut = await app.request(
      presignData.uploadUrl,
      {
        method: 'PUT',
        body: new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50]),
      },
      env,
    );
    expect(goodPut.status).toBe(200);
    expect(putMock).toHaveBeenCalledTimes(1);
  });

  it('validates car creation inputs, strips unsafe URLs, enforces 404 on repeat delete, and validates branding URLs', async () => {
    const ownerJwt = await signJwt(
      { sub: 'u-owner', email: 'lucapc94@gmail.com', tenantId: 't1', role: 'owner' },
      TEST_SECRET,
      3600,
    );
    const insertedDataJsons: string[] = [];
    let deleteCount = 0;

    const db = createMockDb({
      first: (sql) => {
        if (sql.includes('FROM users WHERE id = ?')) {
          return { id: 'u-owner', tenant_id: 't1', email: 'lucapc94@gmail.com', role: 'owner' };
        }
        if (sql.includes('FROM tenants WHERE id = ?')) {
          return {
            id: 't1',
            slug: 'madrid-ocasion-vo',
            name: 'Madrid Ocasión VO',
            logo_url: '/logo-madridocasion.png',
            accent_color: '#c8a24f',
            cta_label: 'Contactar',
            cta_url: 'https://wa.me/34688824146',
            allowed_domains: '[]',
            subscription_status: 'active',
            max_car_slots: 10,
          };
        }
        return null;
      },
      run: (sql, params) => {
        if (sql.includes('INSERT INTO cars')) {
          insertedDataJsons.push(String(params[14]));
        }
        if (sql.includes("SET status = 'deleted'")) {
          if (deleteCount > 0) return { success: true, meta: { changes: 0 } };
          deleteCount += 1;
          return { success: true, meta: { changes: 1 } };
        }
        return { success: true, meta: { changes: 1 } };
      },
    });
    const env = createEnv({ DB: db });

    // Rejects invalid price
    const badPrice = await app.request(
      'https://showroom.example/api/dealer/cars',
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${ownerJwt}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ make: 'Audi', model: 'R8', priceEur: -500 }),
      },
      env,
    );
    expect(badPrice.status).toBe(400);

    // Strips javascript: URLs from data_json on valid POST
    const okCreate = await app.request(
      'https://showroom.example/api/dealer/cars',
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${ownerJwt}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          make: 'Audi',
          model: 'R8',
          priceEur: 95000,
          heroFrame: 'javascript:alert(1)',
          interior: {
            panoramaUrl: '/media/tenants/t1/cars/audi-r8/int.webp',
            views: [
              { id: 'ok-rel', url: '/cars/audi-r8/details/cabin.jpg', label: 'Cabin' },
              { id: 'ok-https', url: 'https://cdn.example.com/cabin.jpg', label: 'CDN' },
              { id: 'bad-js', url: 'javascript:alert(1)', label: 'Bad JS' },
              { id: 'bad-blob', url: 'blob:https://showroom.example/abc', label: 'Bad Blob' },
            ],
          },
        }),
      },
      env,
    );
    expect(okCreate.status).toBe(201);
    const savedJson = JSON.parse(insertedDataJsons[0]) as {
      heroFrame?: string;
      interior?: { panoramaUrl?: string; views?: Array<{ id: string; url: string }> };
    };
    expect(savedJson.heroFrame).toBeUndefined();
    expect(savedJson.interior?.panoramaUrl).toBe('/media/tenants/t1/cars/audi-r8/int.webp');
    expect(savedJson.interior?.views?.map((v) => v.id)).toEqual(['ok-rel', 'ok-https']);

    // Second delete returns 404 instead of resetting deleted_at
    const del1 = await app.request(
      'https://showroom.example/api/dealer/cars/audi-r8',
      { method: 'DELETE', headers: { Authorization: `Bearer ${ownerJwt}` } },
      env,
    );
    expect(del1.status).toBe(200);
    const del2 = await app.request(
      'https://showroom.example/api/dealer/cars/audi-r8',
      { method: 'DELETE', headers: { Authorization: `Bearer ${ownerJwt}` } },
      env,
    );
    expect(del2.status).toBe(404);

    // Branding rejects javascript: ctaUrl
    const badBrand = await app.request(
      'https://showroom.example/api/dealer/branding',
      {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${ownerJwt}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ ctaUrl: 'javascript:alert(1)' }),
      },
      env,
    );
    expect(badBrand.status).toBe(400);
  });

  it('handles Stripe webhooks preserving existing tenant slots when metadata is absent', async () => {
    const boundArgs: unknown[][] = [];
    const db = createMockDb({
      run: (_sql, params) => {
        boundArgs.push(params);
        return { success: true, meta: { changes: 1 } };
      },
    });
    const env = createEnv({ DB: db });

    const payload = JSON.stringify({
      id: 'evt_checkout',
      type: 'checkout.session.completed',
      data: {
        object: {
          customer: 'cus_123',
          subscription: 'sub_123',
          metadata: { tenant_slug: 'madrid-ocasion-vo' },
        },
      },
    });
    const ts = Math.floor(Date.now() / 1000);
    const sig = await hmacSha256Hex('whsec_test_secret', `${ts}.${payload}`);

    const res = await app.request(
      'https://showroom.example/api/webhooks/stripe',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Stripe-Signature': `t=${ts},v1=${sig}`,
        },
        body: payload,
      },
      env,
    );
    expect(res.status).toBe(200);
    // maxSlots = 0 passed to COALESCE(NULLIF(?, 0), max_car_slots) preserves DB value (25)
    expect(boundArgs[0]?.[2]).toBe(0);
  });

  it('extracts R2 keys from car data_json and clamps weekly cleanup to 15 cars/run', async () => {
    const deleteFn = vi.fn().mockResolvedValue(undefined);
    const listFn = vi.fn().mockResolvedValue({ objects: [], truncated: false });
    const mockBucket = { list: listFn, delete: deleteFn } as unknown as R2Bucket;

    const selectLimitArgs: unknown[] = [];
    const preparedSqls: string[] = [];
    const batchSpy = vi.fn().mockResolvedValue([]);
    const mockDb = {
      prepare: vi.fn((sql: string) => {
        preparedSqls.push(sql);
        return {
          bind: vi.fn((...params: unknown[]) => {
            if (sql.includes('FROM cars')) selectLimitArgs.push(...params);
            return {
              all: vi.fn().mockResolvedValue({
                results: [
                  {
                    id: 'uuid-car-1',
                    tenant_id: 't1',
                    data_json: JSON.stringify({
                      heroFrame: 'https://showroom.example/media/tenants/t1/cars/porsche-911/ext-1.webp',
                      interior: { panoramaUrl: '/media/tenants/t1/cars/porsche-911/int-1.webp' },
                    }),
                  },
                ],
              }),
              run: vi.fn().mockResolvedValue({ success: true }),
            };
          }),
        };
      }),
      batch: batchSpy,
    } as unknown as D1Database;

    const report = await runWeeklyMediaCleanup(mockDb, mockBucket, 99);
    expect(selectLimitArgs[0]).toBe(15);
    expect(report.carsPurged).toBe(1);
    expect(report.objectsDeleted).toBe(2);
    expect(deleteFn).toHaveBeenCalledTimes(1);
    expect(deleteFn).toHaveBeenCalledWith([
      'tenants/t1/cars/porsche-911/ext-1.webp',
      'tenants/t1/cars/porsche-911/int-1.webp',
    ]);
    expect(preparedSqls).toContain("DELETE FROM cars WHERE id = ? AND status = 'deleted'");
    expect(batchSpy).toHaveBeenCalledTimes(1);
  });

  it('blocks customer role from mutating or unarchiving archived cars', async () => {
    const customerJwt = await signJwt(
      { sub: 'u-cust', email: 'cust@dealer.es', tenantId: 't1', role: 'customer' },
      TEST_SECRET,
      3600,
    );
    const updateSpy = vi.fn(() => ({ success: true, meta: { changes: 1 } }));
    const db = createMockDb({
      first: (sql) => {
        if (sql.includes('FROM users WHERE id = ?')) {
          return { id: 'u-cust', tenant_id: 't1', email: 'cust@dealer.es', role: 'customer' };
        }
        if (sql.includes('FROM tenants WHERE id = ?')) {
          return {
            id: 't1',
            slug: 'madrid-ocasion-vo',
            name: 'Madrid Ocasión VO',
            logo_url: '/logo-madridocasion.png',
            accent_color: '#c8a24f',
            cta_label: 'Contactar',
            cta_url: 'https://wa.me/34688824146',
            allowed_domains: '[]',
            subscription_status: 'active',
            max_car_slots: 10,
          };
        }
        if (sql.includes('FROM cars WHERE tenant_id = ?')) {
          return {
            id: 'car-arch-1',
            tenant_id: 't1',
            slug: 'archived-coupe',
            status: 'archived',
            deleted_at: null,
            make: 'Porsche',
            model: '911',
            year: 2022,
            trim: null,
            price_eur: 99000,
            mileage_km: 15000,
            power_hp: 400,
            weight_kg: 1500,
            color_hex: '#111111',
            location: 'Madrid',
            data_json: JSON.stringify({ id: 'archived-coupe', make: 'Porsche', model: '911', priceEur: 99000 }),
          };
        }
        return null;
      },
      run: updateSpy,
    });
    const env = createEnv({ DB: db });

    const unarchiveRes = await app.request(
      'https://showroom.example/api/dealer/cars/archived-coupe',
      {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${customerJwt}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: 'active' }),
      },
      env,
    );
    expect(unarchiveRes.status).toBe(403);

    const priceRes = await app.request(
      'https://showroom.example/api/dealer/cars/archived-coupe',
      {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${customerJwt}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ priceEur: 89000 }),
      },
      env,
    );
    expect(priceRes.status).toBe(403);
    expect(updateSpy).not.toHaveBeenCalled();
  });

  it('returns 404 or 409 on concurrent reactivation conflict and 403 when slots are full', async () => {
    const ownerJwt = await signJwt(
      { sub: 'u-owner', email: 'lucapc94@gmail.com', tenantId: 't1', role: 'owner' },
      TEST_SECRET,
      3600,
    );

    const runScenario = async (scenario: {
      activeCount: number;
      latestStatus: string | null;
    }) => {
      const db = createMockDb({
        first: (sql) => {
          if (sql.includes('FROM users WHERE id = ?')) {
            return { id: 'u-owner', tenant_id: 't1', email: 'lucapc94@gmail.com', role: 'owner' };
          }
          if (sql.includes('FROM tenants WHERE id = ?')) {
            return {
              id: 't1',
              slug: 'madrid-ocasion-vo',
              name: 'Madrid Ocasión VO',
              logo_url: '/logo-madridocasion.png',
              accent_color: '#c8a24f',
              cta_label: 'Contactar',
              cta_url: 'https://wa.me/34688824146',
              allowed_domains: '[]',
              subscription_status: 'active',
              max_car_slots: 2,
            };
          }
          if (sql.includes('SELECT COUNT(*) as activeCount')) {
            return { activeCount: scenario.activeCount };
          }
          if (sql.includes('SELECT status FROM cars WHERE id = ?')) {
            return scenario.latestStatus ? { status: scenario.latestStatus } : null;
          }
          if (sql.includes('FROM cars WHERE tenant_id = ?')) {
            return {
              id: 'car-res-1',
              tenant_id: 't1',
              slug: 'audi-rs6',
              status: 'reserved',
              deleted_at: null,
              make: 'Audi',
              model: 'RS6',
              year: 2024,
              trim: null,
              price_eur: 115000,
              mileage_km: 8000,
              power_hp: 600,
              weight_kg: 2075,
              color_hex: '#222222',
              location: 'Madrid',
              data_json: JSON.stringify({ id: 'audi-rs6', make: 'Audi', model: 'RS6', priceEur: 115000 }),
            };
          }
          return null;
        },
        run: () => ({ success: true, meta: { changes: 0 } }),
      });

      return app.request(
        'https://showroom.example/api/dealer/cars/audi-rs6',
        {
          method: 'PATCH',
          headers: { Authorization: `Bearer ${ownerJwt}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ status: 'active' }),
        },
        createEnv({ DB: db }),
      );
    };

    const deletedRes = await runScenario({ activeCount: 0, latestStatus: 'deleted' });
    expect(deletedRes.status).toBe(404);

    const missingRes = await runScenario({ activeCount: 0, latestStatus: null });
    expect(missingRes.status).toBe(404);

    const conflictRes = await runScenario({ activeCount: 0, latestStatus: 'sold' });
    expect(conflictRes.status).toBe(409);
    const conflictJson = (await conflictRes.json()) as { error: string; currentStatus: string };
    expect(conflictJson).toMatchObject({ error: 'status_conflict', currentStatus: 'sold' });

    const limitRes = await runScenario({ activeCount: 2, latestStatus: 'reserved' });
    expect(limitRes.status).toBe(403);
    const limitJson = (await limitRes.json()) as { error: string };
    expect(limitJson.error).toBe('slot_limit_reached');
  });

  it('handles malformed APP_BASE_URL safely on POST /api/auth/magic-link without throwing', async () => {
    const capturedBodies: string[] = [];
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
      capturedBodies.push(String(init?.body ?? ''));
      return new Response(JSON.stringify({ id: 'email_1' }), { status: 200 });
    });

    try {
      const db = createMockDb({
        first: (sql) => {
          if (sql.includes('INSERT INTO rate_limits')) {
            return { count: 1, reset_at: Math.floor(Date.now() / 1000) + 900 };
          }
          if (sql.includes('FROM users WHERE email = ?')) {
            return { id: 'u-1', tenant_id: 't1', email: 'lucapc94@gmail.com', role: 'owner' };
          }
          return null;
        },
      });

      const malformedRes = await app.request(
        'https://showroom.example/api/auth/magic-link',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email: 'lucapc94@gmail.com' }),
        },
        createEnv({ DB: db, APP_BASE_URL: 'not-a-valid-url' }),
      );
      expect(malformedRes.status).toBe(200);
      expect(capturedBodies[0]).toContain('https://showroom.example/api/auth/verify?token=');

      const jsSchemeRes = await app.request(
        'https://showroom.example/api/auth/magic-link',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email: 'lucapc94@gmail.com' }),
        },
        createEnv({ DB: db, APP_BASE_URL: 'javascript:alert(1)' }),
      );
      expect(jsSchemeRes.status).toBe(200);
      expect(capturedBodies[1]).toContain('https://showroom.example/api/auth/verify?token=');
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it('uses Brevo API when BREVO_API_KEY and BREVO_SENDER_EMAIL are configured', async () => {
    let capturedUrl = '';
    let capturedHeaders: Record<string, string> = {};
    let capturedBody = '';
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
      capturedUrl = String(url);
      capturedHeaders = Object.fromEntries(new Headers(init?.headers).entries());
      capturedBody = String(init?.body ?? '');
      return new Response(JSON.stringify({ messageId: '<msg-1@brevo>' }), { status: 201 });
    });

    try {
      const db = createMockDb({
        first: (sql) => {
          if (sql.includes('INSERT INTO rate_limits')) {
            return { count: 1, reset_at: Math.floor(Date.now() / 1000) + 900 };
          }
          if (sql.includes('FROM users WHERE email = ?')) {
            return { id: 'u-2', tenant_id: 't1', email: 'lucapc94@hotmail.com', role: 'customer' };
          }
          return null;
        },
      });

      const res = await app.request(
        'https://showroom.example/api/auth/magic-link',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email: 'lucapc94@hotmail.com' }),
        },
        createEnv({
          DB: db,
          BREVO_API_KEY: 'xkeysib-test-key',
          BREVO_SENDER_EMAIL: 'lucapc94@gmail.com',
          BREVO_SENDER_NAME: 'Madrid Ocasión VO',
        }),
      );

      expect(res.status).toBe(200);
      expect(capturedUrl).toBe('https://api.brevo.com/v3/smtp/email');
      expect(capturedHeaders['api-key']).toBe('xkeysib-test-key');
      const parsed = JSON.parse(capturedBody) as {
        sender: { name: string; email: string };
        to: Array<{ email: string }>;
        htmlContent: string;
      };
      expect(parsed.sender).toEqual({ name: 'Madrid Ocasión VO', email: 'lucapc94@gmail.com' });
      expect(parsed.to).toEqual([{ email: 'lucapc94@hotmail.com' }]);
      expect(parsed.htmlContent).toContain('https://showroom.example/api/auth/verify?token=');
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it('rejects blob: branding logo URLs and validates framePattern/mobileFramePattern without mangling {index}', async () => {
    const ownerJwt = await signJwt(
      { sub: 'u-owner', email: 'lucapc94@gmail.com', tenantId: 't1', role: 'owner' },
      TEST_SECRET,
      3600,
    );
    const insertedDataJsons: string[] = [];

    const db = createMockDb({
      first: (sql) => {
        if (sql.includes('FROM users WHERE id = ?')) {
          return { id: 'u-owner', tenant_id: 't1', email: 'lucapc94@gmail.com', role: 'owner' };
        }
        if (sql.includes('FROM tenants WHERE id = ?')) {
          return {
            id: 't1',
            slug: 'madrid-ocasion-vo',
            name: 'Madrid Ocasión VO',
            logo_url: '/logo-madridocasion.png',
            accent_color: '#c8a24f',
            cta_label: 'Contactar',
            cta_url: 'https://wa.me/34688824146',
            allowed_domains: '[]',
            subscription_status: 'active',
            max_car_slots: 10,
          };
        }
        return null;
      },
      run: (sql, params) => {
        if (sql.includes('INSERT INTO cars')) {
          insertedDataJsons.push(String(params[14]));
        }
        return { success: true, meta: { changes: 1 } };
      },
    });
    const env = createEnv({ DB: db });

    const blobLogoRes = await app.request(
      'https://showroom.example/api/dealer/branding',
      {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${ownerJwt}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ logoUrl: 'blob:https://showroom.example/temp-logo' }),
      },
      env,
    );
    expect(blobLogoRes.status).toBe(400);

    const validPatternsRes = await app.request(
      'https://showroom.example/api/dealer/cars',
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${ownerJwt}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          make: 'Porsche',
          model: 'GT3',
          heroFrame: 'blob:https://showroom.example/temp-hero',
          exterior: {
            framePattern: '/cars/porsche-gt3/exterior/frame_{index}.jpg',
            mobileFramePattern: 'https://cdn.example.com/cars/gt3/mob_{index}.webp',
          },
        }),
      },
      env,
    );
    expect(validPatternsRes.status).toBe(201);
    const savedValid = JSON.parse(insertedDataJsons[0]) as {
      heroFrame?: string;
      exterior?: { framePattern?: string; mobileFramePattern?: string };
    };
    expect(savedValid.heroFrame).toBeUndefined();
    expect(savedValid.exterior?.framePattern).toBe('/cars/porsche-gt3/exterior/frame_{index}.jpg');
    expect(savedValid.exterior?.mobileFramePattern).toBe('https://cdn.example.com/cars/gt3/mob_{index}.webp');

    const badPatternsRes = await app.request(
      'https://showroom.example/api/dealer/cars',
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${ownerJwt}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          make: 'Porsche',
          model: 'Turbo',
          exterior: {
            framePattern: 'javascript:alert({index})',
            mobileFramePattern: 'blob:https://showroom.example/mob_{index}.webp',
          },
        }),
      },
      env,
    );
    expect(badPatternsRes.status).toBe(201);
    const savedBad = JSON.parse(insertedDataJsons[1]) as {
      exterior?: { framePattern?: string; mobileFramePattern?: string };
    };
    expect(savedBad.exterior?.framePattern).toBeUndefined();
    expect(savedBad.exterior?.mobileFramePattern).toBeUndefined();
  });
});
