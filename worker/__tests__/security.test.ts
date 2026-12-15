import { describe, expect, it, vi } from 'vitest';
import {
  hmacSha256Hex,
  signJwt,
  verifyImageMagicBytes,
  verifyJwt,
  verifyStripeSignature,
} from '../lib/crypto';
import { buildFrameAncestorsDirective } from '../middleware/security';
import { canAccessOwnerEndpoint, evaluateSlotAllowance, resolvePriceUpdate } from '../routes/cars';
import { normalizeStripeStatus, resolveSlotsFromStripeObject } from '../routes/stripe';
import { runWeeklyMediaCleanup } from '../lib/cleanup';

describe('Worker security primitives', () => {
  it('signs and verifies HS256 JWT sessions and rejects tampered tokens', async () => {
    const secret = 'test-super-secret-key-32-chars!!';
    const token = await signJwt(
      { sub: 'u1', email: 'dealer@madridocasion.es', tenantId: 't1', role: 'owner' },
      secret,
      3600,
    );
    const decoded = await verifyJwt(token, secret);
    expect(decoded?.email).toBe('dealer@madridocasion.es');
    expect(decoded?.tenantId).toBe('t1');

    const bad = await verifyJwt(`${token}tampered`, secret);
    expect(bad).toBeNull();
  });

  it('validates real WebP, JPEG, and PNG magic bytes and rejects spoofed headers', () => {
    const webp = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50]);
    const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0, 0, 0]);
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
    const svg = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"></svg>');

    expect(verifyImageMagicBytes(webp, 'image/webp')).toBe(true);
    expect(verifyImageMagicBytes(jpeg, 'image/jpeg')).toBe(true);
    expect(verifyImageMagicBytes(png, 'image/png')).toBe(true);
    expect(verifyImageMagicBytes(svg, 'image/webp')).toBe(false);
    expect(verifyImageMagicBytes(jpeg, 'image/png')).toBe(false);
  });

  it('verifies Stripe webhook HMAC-SHA256 signature and rejects stale timestamps', async () => {
    const secret = 'whsec_test_12345';
    const payload = JSON.stringify({ id: 'evt_1', type: 'customer.subscription.deleted' });
    const now = Math.floor(Date.now() / 1000);
    const v1 = await hmacSha256Hex(secret, `${now}.${payload}`);

    expect(await verifyStripeSignature(payload, `t=${now},v1=${v1}`, secret)).toBe(true);
    expect(await verifyStripeSignature(payload, `t=${now},v1=wrongsig`, secret)).toBe(false);

    const stale = now - 600;
    const staleSig = await hmacSha256Hex(secret, `${stale}.${payload}`);
    expect(await verifyStripeSignature(payload, `t=${stale},v1=${staleSig}`, secret, 300)).toBe(false);
  });

  it('builds dynamic per-tenant CSP frame-ancestors stripping unsafe origins', () => {
    const csp = buildFrameAncestorsDirective([
      'https://www.madridocasion.es/coches',
      'madridocasion.es',
      'javascript:alert(1)',
      'http://evil.example.com',
    ]);
    expect(csp).toBe("frame-ancestors 'self' https://www.madridocasion.es https://madridocasion.es");
  });

  it('restricts owner-only endpoints strictly to owner role', () => {
    expect(canAccessOwnerEndpoint('owner')).toBe(true);
    expect(canAccessOwnerEndpoint('customer')).toBe(false);
    expect(canAccessOwnerEndpoint('staff')).toBe(false);
    expect(canAccessOwnerEndpoint(null)).toBe(false);
  });
});

describe('Subscription slot enforcement, pricing rules & weekly Free-plan R2 cleanup', () => {
  it('enforces max_car_slots and subscription_status on active car publishing while allowing reserved/sold', () => {
    expect(evaluateSlotAllowance('active', 9, 10, 'active', false).allowed).toBe(true);
    const full = evaluateSlotAllowance('active', 10, 10, 'active', false);
    expect(full.allowed).toBe(false);
    expect(full.reason).toBe('slot_limit_reached');

    const paused = evaluateSlotAllowance('canceled', 2, 10, 'active', false);
    expect(paused.allowed).toBe(false);
    expect(paused.reason).toBe('subscription_inactive');

    // Marking a car reserved, sold, or archived is always allowed
    expect(evaluateSlotAllowance('canceled', 10, 10, 'reserved', true).allowed).toBe(true);
    expect(evaluateSlotAllowance('canceled', 10, 10, 'sold', true).allowed).toBe(true);
    expect(evaluateSlotAllowance('canceled', 10, 10, 'archived', true).allowed).toBe(true);
  });

  it('resolves public price drop offers vs silent price updates accurately', () => {
    // 1. Price drop with showPriceDrop: true sets previousPriceEur and showPriceDrop
    const offer1 = resolvePriceUpdate(127850, {}, { priceEur: 115000, showPriceDrop: true });
    expect(offer1).toEqual({ priceEur: 115000, previousPriceEur: 127850, showPriceDrop: true });

    // 2. Second consecutive drop with showPriceDrop: true preserves original higher price
    const offer2 = resolvePriceUpdate(
      115000,
      { previousPriceEur: 127850, showPriceDrop: true },
      { priceEur: 109000, showPriceDrop: true },
    );
    expect(offer2).toEqual({ priceEur: 109000, previousPriceEur: 127850, showPriceDrop: true });

    // 3. Silent price drop clears any previous offer metadata
    const silentDrop = resolvePriceUpdate(
      115000,
      { previousPriceEur: 127850, showPriceDrop: true },
      { priceEur: 109000, showPriceDrop: false },
    );
    expect(silentDrop).toEqual({ priceEur: 109000, previousPriceEur: undefined, showPriceDrop: false });

    // 4. Price increase clears previousPriceEur even if showPriceDrop is true
    const increase = resolvePriceUpdate(
      115000,
      { previousPriceEur: 127850, showPriceDrop: true },
      { priceEur: 132000, showPriceDrop: true },
    );
    expect(increase).toEqual({ priceEur: 132000, previousPriceEur: undefined, showPriceDrop: false });

    // 5. Removing offer badge without changing price clears previousPriceEur
    const clearBadge = resolvePriceUpdate(
      115000,
      { previousPriceEur: 127850, showPriceDrop: true },
      { showPriceDrop: false },
    );
    expect(clearBadge).toEqual({ priceEur: 115000, previousPriceEur: undefined, showPriceDrop: false });
  });

  it('resolves max_car_slots and status from Stripe objects', () => {
    expect(resolveSlotsFromStripeObject({ metadata: { max_car_slots: '25' } })).toBe(25);
    expect(
      resolveSlotsFromStripeObject({ items: { data: [{ price: { nickname: 'Pro Plan' } }] } }),
    ).toBe(30);
    expect(normalizeStripeStatus('past_due')).toBe('past_due');
    expect(normalizeStripeStatus('active')).toBe('active');
  });

  it('batch-deletes all R2 keys for an expired car in a single bucket.delete(keys) call', async () => {
    const deleteFn = vi.fn().mockResolvedValue(undefined);
    const listFn = vi.fn().mockResolvedValue({
      objects: [
        { key: 'tenants/t1/cars/c1/frame_001.webp' },
        { key: 'tenants/t1/cars/c1/frame_002.webp' },
        { key: 'tenants/t1/cars/c1/cabin_360.webp' },
      ],
      truncated: false,
    });

    const mockBucket = { list: listFn, delete: deleteFn } as unknown as R2Bucket;
    const runFn = vi.fn().mockResolvedValue({ success: true });
    const mockDb = {
      prepare: vi.fn().mockReturnValue({
        bind: vi.fn().mockReturnValue({
          all: vi.fn().mockResolvedValue({ results: [{ id: 'c1', tenant_id: 't1' }] }),
          run: runFn,
        }),
      }),
      batch: vi.fn().mockResolvedValue([]),
    } as unknown as D1Database;

    const report = await runWeeklyMediaCleanup(mockDb, mockBucket);
    expect(report.carsChecked).toBe(1);
    expect(report.carsPurged).toBe(1);
    expect(report.objectsDeleted).toBe(3);
    // Crucial Free-plan constraint: ONE single batch delete call for all 3 keys
    expect(deleteFn).toHaveBeenCalledTimes(1);
    expect(deleteFn).toHaveBeenCalledWith([
      'tenants/t1/cars/c1/frame_001.webp',
      'tenants/t1/cars/c1/frame_002.webp',
      'tenants/t1/cars/c1/cabin_360.webp',
    ]);
  });
});
