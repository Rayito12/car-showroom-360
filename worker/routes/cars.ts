import { Hono } from 'hono';
import type { CarLifecycleStatus, CarRow, HonoVariables, SubscriptionStatus, TenantRow, UserRow, WorkerEnv } from '../types';
import { requireAuth } from './auth';
import {
  isPrelaunchBlockedEmail,
  sanitizeAllowedDomains,
  sanitizeCtaUrl,
  sanitizeMediaUrl,
} from '../middleware/security';

export function isSubscriptionActive(status: SubscriptionStatus | string): boolean {
  return status === 'active' || status === 'trialing';
}

export function canAccessOwnerEndpoint(role: string | undefined | null): boolean {
  return role === 'owner';
}

export function canAccessDealerVehicleEndpoint(role: string | undefined | null): boolean {
  return role === 'owner' || role === 'customer';
}

export interface PriceUpdateResult {
  priceEur: number;
  previousPriceEur?: number;
  showPriceDrop: boolean;
}

export function resolvePriceUpdate(
  existingPrice: number,
  existingData: Record<string, unknown>,
  patch: { priceEur?: unknown; showPriceDrop?: unknown },
): PriceUpdateResult {
  const prevWasOffer = Boolean(existingData.showPriceDrop);
  const prevOriginal =
    typeof existingData.previousPriceEur === 'number' &&
    Number.isFinite(existingData.previousPriceEur)
      ? existingData.previousPriceEur
      : undefined;

  if (patch.priceEur !== undefined) {
    const rawPrice = typeof patch.priceEur === 'number' ? patch.priceEur : Number.NaN;
    const nextPrice =
      Number.isFinite(rawPrice) && rawPrice >= 0 ? Math.round(rawPrice) : existingPrice;

    if (nextPrice < existingPrice && patch.showPriceDrop === true) {
      const referencePrev =
        prevWasOffer && prevOriginal && prevOriginal > existingPrice
          ? prevOriginal
          : existingPrice;
      return {
        priceEur: nextPrice,
        previousPriceEur: referencePrev,
        showPriceDrop: true,
      };
    }

    if (
      nextPrice === existingPrice &&
      patch.showPriceDrop === true &&
      prevWasOffer &&
      prevOriginal &&
      prevOriginal > existingPrice
    ) {
      return {
        priceEur: existingPrice,
        previousPriceEur: prevOriginal,
        showPriceDrop: true,
      };
    }

    return {
      priceEur: nextPrice,
      previousPriceEur: undefined,
      showPriceDrop: false,
    };
  }

  if (patch.showPriceDrop === false) {
    return {
      priceEur: existingPrice,
      previousPriceEur: undefined,
      showPriceDrop: false,
    };
  }

  const hasValidExistingPromo =
    prevWasOffer && typeof prevOriginal === 'number' && prevOriginal > existingPrice;

  return {
    priceEur: existingPrice,
    previousPriceEur: hasValidExistingPromo ? prevOriginal : undefined,
    showPriceDrop: hasValidExistingPromo,
  };
}

export interface SlotCheckResult {
  allowed: boolean;
  reason?: 'subscription_inactive' | 'slot_limit_reached';
  activeSlots: number;
  maxSlots: number;
}

export function evaluateSlotAllowance(
  subscriptionStatus: SubscriptionStatus | string,
  activeSlots: number,
  maxSlots: number,
  targetStatus: CarLifecycleStatus,
  wasAlreadyActive: boolean,
): SlotCheckResult {
  if (targetStatus !== 'active') {
    return { allowed: true, activeSlots, maxSlots };
  }
  if (!isSubscriptionActive(subscriptionStatus)) {
    return { allowed: false, reason: 'subscription_inactive', activeSlots, maxSlots };
  }
  const projectedSlots = wasAlreadyActive ? activeSlots : activeSlots + 1;
  if (projectedSlots > maxSlots) {
    return { allowed: false, reason: 'slot_limit_reached', activeSlots, maxSlots };
  }
  return { allowed: true, activeSlots: projectedSlots, maxSlots };
}

function safeParseJsonObject(raw: string | null | undefined): Record<string, unknown> {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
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

function sanitizeMediaUrlList(raw: unknown): string[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  return raw.map((u) => sanitizeMediaUrl(u)).filter((u): u is string => u !== null);
}

function sanitizeMediaUrlPattern(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || /[\u0000-\u001F\u007F]/.test(trimmed)) return null;
  const probe = trimmed.replace(/\{index\}/g, '001');
  if (!sanitizeMediaUrl(probe)) return null;
  return trimmed;
}

function sanitizeCarMediaFields(data: Record<string, unknown>): void {
  if (typeof data.heroFrame === 'string') {
    const clean = sanitizeMediaUrl(data.heroFrame);
    if (clean) data.heroFrame = clean;
    else delete data.heroFrame;
  }

  if (data.exterior && typeof data.exterior === 'object' && !Array.isArray(data.exterior)) {
    const ext = { ...(data.exterior as Record<string, unknown>) };
    if (typeof ext.framePattern === 'string') {
      const clean = sanitizeMediaUrlPattern(ext.framePattern);
      if (clean) ext.framePattern = clean;
      else delete ext.framePattern;
    }
    if (typeof ext.mobileFramePattern === 'string') {
      const clean = sanitizeMediaUrlPattern(ext.mobileFramePattern);
      if (clean) ext.mobileFramePattern = clean;
      else delete ext.mobileFramePattern;
    }
    if (Array.isArray(ext.frameUrls)) {
      ext.frameUrls = sanitizeMediaUrlList(ext.frameUrls) ?? [];
    }
    if (Array.isArray(ext.mobileFrameUrls)) {
      ext.mobileFrameUrls = sanitizeMediaUrlList(ext.mobileFrameUrls) ?? [];
    }
    if (typeof ext.previewFrameUrl === 'string') {
      const clean = sanitizeMediaUrl(ext.previewFrameUrl);
      if (clean) ext.previewFrameUrl = clean;
      else delete ext.previewFrameUrl;
    }
    data.exterior = ext;
  }

  if (data.interior && typeof data.interior === 'object' && !Array.isArray(data.interior)) {
    const interior = { ...(data.interior as Record<string, unknown>) };
    if (typeof interior.panoramaUrl === 'string') {
      const clean = sanitizeMediaUrl(interior.panoramaUrl);
      if (clean) interior.panoramaUrl = clean;
      else delete interior.panoramaUrl;
    }
    if (Array.isArray(interior.views)) {
      interior.views = interior.views.flatMap((view) => {
        if (!view || typeof view !== 'object' || Array.isArray(view)) return [];
        const v = view as Record<string, unknown>;
        if (typeof v.url !== 'string') return [];
        const clean = sanitizeMediaUrl(v.url);
        if (!clean) return [];
        return [{ ...v, url: clean }];
      });
    }
    data.interior = interior;
  }

  if (Array.isArray(data.hotspots)) {
    data.hotspots = data.hotspots.map((hs) => {
      if (!hs || typeof hs !== 'object' || Array.isArray(hs)) return hs;
      const copy = { ...(hs as Record<string, unknown>) };
      if (typeof copy.image === 'string') {
        const clean = sanitizeMediaUrl(copy.image);
        if (clean) copy.image = clean;
        else delete copy.image;
      }
      return copy;
    });
  }

  if (Array.isArray(data.gallery)) {
    data.gallery = data.gallery
      .map((item) => {
        if (!item || typeof item !== 'object' || Array.isArray(item)) return null;
        const copy = { ...(item as Record<string, unknown>) };
        const clean = sanitizeMediaUrl(copy.url);
        if (!clean) return null;
        copy.url = clean;
        return copy;
      })
      .filter((item): item is Record<string, unknown> => item !== null);
  }
}

function serializeTenantPublic(tenant: TenantRow) {
  return {
    slug: tenant.slug,
    name: tenant.name,
    logoUrl: tenant.logo_url,
    accentColor: tenant.accent_color,
    ctaLabel: tenant.cta_label,
    ctaUrl: tenant.cta_url,
    subscriptionStatus: tenant.subscription_status,
    isActive: isSubscriptionActive(tenant.subscription_status),
  };
}

function serializeCarRow(row: CarRow) {
  const parsed = safeParseJsonObject(row.data_json);
  return {
    ...parsed,
    id: row.slug,
    dbId: row.id,
    status: row.status,
    make: row.make,
    model: row.model,
    year: row.year,
    trim: row.trim ?? undefined,
    priceEur: row.price_eur,
    mileageKm: row.mileage_km,
    powerHp: row.power_hp,
    weightKg: row.weight_kg ?? undefined,
    colorHex: row.color_hex ?? undefined,
    location: row.location,
  };
}

export const publicRoutes = new Hono<{ Bindings: WorkerEnv; Variables: HonoVariables }>();

/**
 * GET /api/public/tenants/:slug
 * Returns tenant branding and public showroom cars (active, reserved, sold).
 */
publicRoutes.get('/tenants/:slug', async (c) => {
  const slug = c.req.param('slug').trim().toLowerCase();
  if (!slug || slug.length > 100) {
    return c.json({ error: 'invalid_tenant_slug' }, 400);
  }

  const tenant = await c.env.DB.prepare('SELECT * FROM tenants WHERE slug = ?')
    .bind(slug)
    .first<TenantRow>();

  if (!tenant) {
    return c.json({ error: 'tenant_not_found' }, 404);
  }

  if (!isSubscriptionActive(tenant.subscription_status)) {
    return c.json({
      paused: true,
      tenant: serializeTenantPublic(tenant),
      cars: [],
      totalTenantCars: 0,
    });
  }

  const [totalBatch, carsBatch] = await c.env.DB.batch([
    c.env.DB.prepare('SELECT COUNT(*) as totalCount FROM cars WHERE tenant_id = ?').bind(tenant.id),
    c.env.DB.prepare(
      `SELECT * FROM cars
       WHERE tenant_id = ? AND status IN ('active', 'reserved', 'sold')
       ORDER BY CASE status WHEN 'active' THEN 0 WHEN 'reserved' THEN 1 WHEN 'sold' THEN 2 ELSE 3 END, created_at DESC`,
    ).bind(tenant.id),
  ]);

  const totalRow = totalBatch.results[0] as { totalCount: number } | undefined;
  const carRows = (carsBatch.results ?? []) as CarRow[];

  return c.json({
    paused: false,
    tenant: serializeTenantPublic(tenant),
    cars: carRows.map(serializeCarRow),
    totalTenantCars: totalRow?.totalCount ?? 0,
  });
});

/**
 * GET /api/public/tenants/:slug/cars/:carId
 * Powers white-label embeds; returns `{ paused: true }` if subscription is inactive.
 */
publicRoutes.get('/tenants/:slug/cars/:carId', async (c) => {
  const slug = c.req.param('slug').trim().toLowerCase();
  const carSlug = c.req.param('carId').trim();
  if (!slug || !carSlug || slug.length > 100 || carSlug.length > 120) {
    return c.json({ error: 'invalid_parameters' }, 400);
  }

  const tenant = await c.env.DB.prepare('SELECT * FROM tenants WHERE slug = ?')
    .bind(slug)
    .first<TenantRow>();

  if (!tenant) {
    return c.json({ error: 'tenant_not_found' }, 404);
  }

  if (!isSubscriptionActive(tenant.subscription_status)) {
    return c.json({
      paused: true,
      tenant: serializeTenantPublic(tenant),
      car: null,
    });
  }

  const carRow = await c.env.DB.prepare(
    "SELECT * FROM cars WHERE tenant_id = ? AND (slug = ? OR id = ?) AND status IN ('active', 'reserved', 'sold')",
  )
    .bind(tenant.id, carSlug, carSlug)
    .first<CarRow>();

  if (!carRow) {
    return c.json({ error: 'car_not_found', tenant: serializeTenantPublic(tenant) }, 404);
  }

  return c.json({
    paused: false,
    tenant: serializeTenantPublic(tenant),
    car: serializeCarRow(carRow),
  });
});

export const dealerRoutes = new Hono<{ Bindings: WorkerEnv; Variables: HonoVariables }>();
dealerRoutes.use('*', requireAuth);
dealerRoutes.use('*', async (c, next) => {
  await next();
  c.header('Cache-Control', 'no-store');
});

/**
 * GET /api/dealer/config
 * Exposes public client configuration (Google Picker API key & OAuth Client ID) for authenticated portal sessions.
 */
dealerRoutes.get('/config', (c) => {
  const session = c.get('session')!;
  if (!canAccessDealerVehicleEndpoint(session.role)) {
    return c.json({ error: 'forbidden', message: 'Dealer portal access required.' }, 403);
  }
  return c.json({
    googleApiKey: c.env.GOOGLE_API_KEY ?? '',
    googleClientId: c.env.GOOGLE_CLIENT_ID ?? '',
  });
});

/**
 * GET /api/dealer/cars
 */
dealerRoutes.get('/cars', async (c) => {
  const session = c.get('session')!;
  if (!canAccessDealerVehicleEndpoint(session.role)) {
    return c.json({ error: 'forbidden', message: 'Dealer portal access required.' }, 403);
  }

  const [tenantBatch, carsBatch] = await c.env.DB.batch([
    c.env.DB.prepare('SELECT * FROM tenants WHERE id = ?').bind(session.tenantId),
    c.env.DB.prepare(
      "SELECT * FROM cars WHERE tenant_id = ? AND status != 'deleted' ORDER BY updated_at DESC",
    ).bind(session.tenantId),
  ]);

  const tenant = tenantBatch.results[0] as TenantRow | undefined;
  if (!tenant) return c.json({ error: 'tenant_not_found' }, 404);

  const results = (carsBatch.results ?? []) as CarRow[];
  const activeSlots = results.filter((r) => r.status === 'active').length;

  return c.json({
    cars: results.map(serializeCarRow),
    slots: {
      active: activeSlots,
      max: tenant.max_car_slots,
      subscriptionStatus: tenant.subscription_status,
    },
    branding: {
      slug: tenant.slug,
      name: tenant.name,
      logoUrl: tenant.logo_url,
      accentColor: tenant.accent_color,
      ctaLabel: tenant.cta_label,
      ctaUrl: tenant.cta_url,
      allowedDomains: safeParseAllowedDomains(tenant.allowed_domains),
    },
  });
});

/**
 * POST /api/dealer/cars
 * Enforces `max_car_slots` automatically when publishing an active vehicle.
 */
dealerRoutes.post('/cars', async (c) => {
  const session = c.get('session')!;
  if (!canAccessDealerVehicleEndpoint(session.role)) {
    return c.json({ error: 'forbidden', message: 'Dealer portal access required.' }, 403);
  }

  const tenant = await c.env.DB.prepare('SELECT * FROM tenants WHERE id = ?')
    .bind(session.tenantId)
    .first<TenantRow>();

  if (!tenant) return c.json({ error: 'tenant_not_found' }, 404);

  const payload = await c.req.json<Record<string, unknown>>().catch(() => null);
  const make = typeof payload?.make === 'string' ? payload.make.trim() : '';
  const model = typeof payload?.model === 'string' ? payload.model.trim() : '';
  if (!payload || !make || !model || make.length > 100 || model.length > 100) {
    return c.json({ error: 'invalid_payload', message: 'Vehicle make and model are required.' }, 400);
  }

  const isOwner = canAccessOwnerEndpoint(session.role);
  if (payload.status === 'archived' && !isOwner) {
    return c.json(
      { error: 'forbidden', message: 'Customer profiles cannot archive vehicles.' },
      403,
    );
  }

  if (
    payload.status !== undefined &&
    payload.status !== 'active' &&
    payload.status !== 'reserved' &&
    payload.status !== 'sold' &&
    payload.status !== 'archived'
  ) {
    return c.json({ error: 'invalid_status', message: 'Invalid vehicle status.' }, 400);
  }

  const desiredStatus: CarLifecycleStatus =
    payload.status === 'sold' ||
    payload.status === 'reserved' ||
    (payload.status === 'archived' && isOwner)
      ? payload.status
      : 'active';

  const rawPrice = payload.priceEur === undefined ? 0 : Number(payload.priceEur);
  if (!Number.isFinite(rawPrice) || rawPrice < 0) {
    return c.json({ error: 'invalid_price', message: 'Price must be a valid non-negative number.' }, 400);
  }
  const priceEur = Math.round(rawPrice);

  const rawYear = payload.year === undefined ? new Date().getFullYear() : Number(payload.year);
  if (!Number.isFinite(rawYear) || rawYear < 1900 || rawYear > 2100) {
    return c.json({ error: 'invalid_year', message: 'Vehicle year must be between 1900 and 2100.' }, 400);
  }
  const year = Math.round(rawYear);

  const rawMileage = payload.mileageKm === undefined ? 0 : Number(payload.mileageKm);
  if (!Number.isFinite(rawMileage) || rawMileage < 0) {
    return c.json({ error: 'invalid_mileage', message: 'Mileage must be a non-negative number.' }, 400);
  }
  const mileageKm = Math.round(rawMileage);

  const rawPower = payload.powerHp === undefined ? 0 : Number(payload.powerHp);
  if (!Number.isFinite(rawPower) || rawPower < 0) {
    return c.json({ error: 'invalid_power', message: 'Power must be a non-negative number.' }, 400);
  }
  const powerHp = Math.round(rawPower);

  let weightKg: number | null = null;
  if (payload.weightKg !== undefined && payload.weightKg !== null && payload.weightKg !== '') {
    const rawWeight = Number(payload.weightKg);
    if (!Number.isFinite(rawWeight) || rawWeight <= 0) {
      return c.json({ error: 'invalid_weight', message: 'Weight must be a positive number.' }, 400);
    }
    weightKg = Math.round(rawWeight);
  }

  const colorHex =
    typeof payload.colorHex === 'string' && /^#[0-9a-fA-F]{6}$/.test(payload.colorHex.trim())
      ? payload.colorHex.trim()
      : null;

  const trim = typeof payload.trim === 'string' ? payload.trim.trim().slice(0, 140) || null : null;
  const location =
    typeof payload.location === 'string' && payload.location.trim()
      ? payload.location.trim().slice(0, 140)
      : 'Madrid, España';

  const dbId = crypto.randomUUID();
  const rawSlug =
    typeof payload.id === 'string' && payload.id.trim()
      ? payload.id.trim()
      : `${make}-${model}-${Date.now()}`;
  const slug =
    rawSlug.toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/(^-|-$)/g, '').slice(0, 100) ||
    `car-${dbId.slice(0, 8)}`;

  const cleanPayload: Record<string, unknown> = {
    ...payload,
    id: slug,
    status: desiredStatus,
    make,
    model,
    year,
    priceEur,
    mileageKm,
    powerHp,
    location,
  };
  delete cleanPayload.dbId;
  delete cleanPayload.tenant_id;
  delete cleanPayload.tenantId;
  delete cleanPayload.deleted_at;
  if (weightKg !== null) cleanPayload.weightKg = weightKg;
  else delete cleanPayload.weightKg;
  if (colorHex) cleanPayload.colorHex = colorHex;
  else delete cleanPayload.colorHex;
  if (trim) cleanPayload.trim = trim;
  else delete cleanPayload.trim;

  sanitizeCarMediaFields(cleanPayload);

  if (
    payload.showPriceDrop === true &&
    typeof payload.previousPriceEur === 'number' &&
    Number.isFinite(payload.previousPriceEur) &&
    payload.previousPriceEur > priceEur
  ) {
    cleanPayload.showPriceDrop = true;
    cleanPayload.previousPriceEur = Math.round(payload.previousPriceEur);
  } else {
    delete cleanPayload.showPriceDrop;
    delete cleanPayload.previousPriceEur;
  }

  if (
    typeof payload.financedPriceEur === 'number' &&
    Number.isFinite(payload.financedPriceEur) &&
    payload.financedPriceEur > 0
  ) {
    cleanPayload.financedPriceEur = Math.round(payload.financedPriceEur);
  } else {
    delete cleanPayload.financedPriceEur;
  }

  const allowedEnvBadges = new Set(['0', 'ECO', 'C', 'B', 'NONE']);
  if (
    typeof payload.environmentalBadge === 'string' &&
    allowedEnvBadges.has(payload.environmentalBadge) &&
    payload.environmentalBadge !== 'NONE'
  ) {
    cleanPayload.environmentalBadge = payload.environmentalBadge;
  } else {
    delete cleanPayload.environmentalBadge;
  }

  const dataJson = JSON.stringify(cleanPayload);

  try {
    if (desiredStatus === 'active') {
      // Atomic conditional insert enforces subscription status & slot limit without TOCTOU races
      const insertResult = await c.env.DB.prepare(
        `INSERT INTO cars (
          id, tenant_id, slug, status, make, model, year, trim,
          price_eur, mileage_km, power_hp, weight_kg, color_hex, location, data_json
        )
        SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
        WHERE (SELECT subscription_status FROM tenants WHERE id = ?) IN ('active', 'trialing')
          AND (SELECT COUNT(*) FROM cars WHERE tenant_id = ? AND status = 'active') < (SELECT max_car_slots FROM tenants WHERE id = ?)`,
      )
        .bind(
          dbId,
          tenant.id,
          slug,
          desiredStatus,
          make,
          model,
          year,
          trim,
          priceEur,
          mileageKm,
          powerHp,
          weightKg,
          colorHex,
          location,
          dataJson,
          tenant.id,
          tenant.id,
          tenant.id,
        )
        .run();

      if (!insertResult.meta.changes) {
        const [latestTenant, countRow] = await Promise.all([
          c.env.DB.prepare('SELECT subscription_status, max_car_slots FROM tenants WHERE id = ?')
            .bind(tenant.id)
            .first<Pick<TenantRow, 'subscription_status' | 'max_car_slots'>>(),
          c.env.DB.prepare("SELECT COUNT(*) as activeCount FROM cars WHERE tenant_id = ? AND status = 'active'")
            .bind(tenant.id)
            .first<{ activeCount: number }>(),
        ]);
        if (!latestTenant) return c.json({ error: 'tenant_not_found' }, 404);

        const slotCheck = evaluateSlotAllowance(
          latestTenant.subscription_status,
          countRow?.activeCount ?? 0,
          latestTenant.max_car_slots,
          'active',
          false,
        );
        return c.json(
          {
            error: slotCheck.reason ?? 'slot_limit_reached',
            message:
              slotCheck.reason === 'subscription_inactive'
                ? 'Your subscription is not active. Please update billing to publish vehicles.'
                : `Active slot limit reached (${slotCheck.activeSlots}/${slotCheck.maxSlots}). Mark a car Sold/Reserved or upgrade your plan.`,
            activeSlots: slotCheck.activeSlots,
            maxSlots: slotCheck.maxSlots,
          },
          403,
        );
      }
    } else {
      await c.env.DB.prepare(
        `INSERT INTO cars (
          id, tenant_id, slug, status, make, model, year, trim,
          price_eur, mileage_km, power_hp, weight_kg, color_hex, location, data_json
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
        .bind(
          dbId,
          tenant.id,
          slug,
          desiredStatus,
          make,
          model,
          year,
          trim,
          priceEur,
          mileageKm,
          powerHp,
          weightKg,
          colorHex,
          location,
          dataJson,
        )
        .run();
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (msg.includes('UNIQUE constraint failed')) {
      return c.json(
        { error: 'duplicate_car_id', message: 'A vehicle with this ID already exists.' },
        409,
      );
    }
    throw err;
  }

  return c.json({ ok: true, id: slug, dbId, status: desiredStatus }, 201);
});

/**
 * PATCH /api/dealer/cars/:id
 * Supports Active / Reserved / Sold (/ Archived for owners) status toggles and price updates (with optional public Offer badge).
 */
dealerRoutes.patch('/cars/:id', async (c) => {
  const session = c.get('session')!;
  if (!canAccessDealerVehicleEndpoint(session.role)) {
    return c.json({ error: 'forbidden', message: 'Dealer portal access required.' }, 403);
  }
  const carKey = c.req.param('id');

  const [tenantBatch, carBatch] = await c.env.DB.batch([
    c.env.DB.prepare('SELECT * FROM tenants WHERE id = ?').bind(session.tenantId),
    c.env.DB.prepare('SELECT * FROM cars WHERE tenant_id = ? AND (id = ? OR slug = ?)')
      .bind(session.tenantId, carKey, carKey),
  ]);

  const tenant = tenantBatch.results[0] as TenantRow | undefined;
  const existing = carBatch.results[0] as CarRow | undefined;

  if (!tenant) return c.json({ error: 'tenant_not_found' }, 404);
  if (!existing || existing.status === 'deleted') return c.json({ error: 'car_not_found' }, 404);

  const isOwner = canAccessOwnerEndpoint(session.role);
  if (existing.status === 'archived' && !isOwner) {
    return c.json(
      { error: 'forbidden', message: 'Customer profiles cannot modify or unarchive archived vehicles.' },
      403,
    );
  }
  const rawPatch = await c.req.json<Record<string, unknown>>().catch(() => null);
  if (!rawPatch || typeof rawPatch !== 'object' || Array.isArray(rawPatch)) {
    return c.json({ error: 'invalid_payload', message: 'Invalid JSON request body.' }, 400);
  }

  if (rawPatch.status === 'archived' && !isOwner) {
    return c.json(
      { error: 'forbidden', message: 'Customer profiles cannot archive vehicles.' },
      403,
    );
  }

  if (
    rawPatch.status !== undefined &&
    rawPatch.status !== 'active' &&
    rawPatch.status !== 'reserved' &&
    rawPatch.status !== 'sold' &&
    rawPatch.status !== 'archived'
  ) {
    return c.json({ error: 'invalid_status', message: 'Invalid vehicle status.' }, 400);
  }

  if (
    rawPatch.priceEur !== undefined &&
    (typeof rawPatch.priceEur !== 'number' || !Number.isFinite(rawPatch.priceEur) || rawPatch.priceEur < 0)
  ) {
    return c.json({ error: 'invalid_price', message: 'Price must be a valid non-negative number.' }, 400);
  }

  if (rawPatch.showPriceDrop !== undefined && typeof rawPatch.showPriceDrop !== 'boolean') {
    return c.json({ error: 'invalid_payload', message: 'showPriceDrop must be a boolean.' }, 400);
  }

  const nextStatus: CarLifecycleStatus =
    rawPatch.status === 'active' ||
    rawPatch.status === 'reserved' ||
    rawPatch.status === 'sold' ||
    (rawPatch.status === 'archived' && isOwner)
      ? rawPatch.status
      : existing.status;

  const existingData = safeParseJsonObject(existing.data_json);

  let scopedPatch: Record<string, unknown>;
  if (isOwner) {
    scopedPatch = { ...rawPatch };
    delete scopedPatch.id;
    delete scopedPatch.dbId;
    delete scopedPatch.tenant_id;
    delete scopedPatch.tenantId;
    delete scopedPatch.deleted_at;
    if (scopedPatch.mileageKm !== undefined) {
      const m = Number(scopedPatch.mileageKm);
      if (!Number.isFinite(m) || m < 0) {
        return c.json({ error: 'invalid_mileage', message: 'Mileage must be a non-negative number.' }, 400);
      }
      scopedPatch.mileageKm = Math.round(m);
    }
    if (scopedPatch.year !== undefined) {
      const y = Number(scopedPatch.year);
      if (!Number.isFinite(y) || y < 1900 || y > 2100) {
        return c.json({ error: 'invalid_year', message: 'Year must be between 1900 and 2100.' }, 400);
      }
      scopedPatch.year = Math.round(y);
    }
    if (scopedPatch.powerHp !== undefined) {
      const p = Number(scopedPatch.powerHp);
      if (!Number.isFinite(p) || p < 0) {
        return c.json({ error: 'invalid_power', message: 'Power must be a non-negative number.' }, 400);
      }
      scopedPatch.powerHp = Math.round(p);
    }
    if (scopedPatch.weightKg !== undefined && scopedPatch.weightKg !== null) {
      const w = Number(scopedPatch.weightKg);
      if (!Number.isFinite(w) || w <= 0) {
        return c.json({ error: 'invalid_weight', message: 'Weight must be a positive number.' }, 400);
      }
      scopedPatch.weightKg = Math.round(w);
    }
    if (scopedPatch.colorHex !== undefined && scopedPatch.colorHex !== null) {
      if (typeof scopedPatch.colorHex !== 'string' || !/^#[0-9a-fA-F]{6}$/.test(scopedPatch.colorHex.trim())) {
        delete scopedPatch.colorHex;
      } else {
        scopedPatch.colorHex = scopedPatch.colorHex.trim();
      }
    }
  } else {
    // Customer role may ONLY toggle Available/Reserved/Sold and update price / offer badge / financed price / DGT sticker
    scopedPatch = {
      ...(rawPatch.status !== undefined ? { status: nextStatus } : {}),
      ...(rawPatch.priceEur !== undefined ? { priceEur: rawPatch.priceEur } : {}),
      ...(rawPatch.financedPriceEur !== undefined ? { financedPriceEur: rawPatch.financedPriceEur } : {}),
      ...(rawPatch.environmentalBadge !== undefined ? { environmentalBadge: rawPatch.environmentalBadge } : {}),
      ...(rawPatch.showPriceDrop !== undefined ? { showPriceDrop: rawPatch.showPriceDrop } : {}),
    };
  }

  const priceResult = resolvePriceUpdate(existing.price_eur, existingData, {
    priceEur: scopedPatch.priceEur,
    showPriceDrop: scopedPatch.showPriceDrop,
  });

  const mergedData: Record<string, unknown> = {
    ...existingData,
    ...scopedPatch,
    id: existing.slug,
    status: nextStatus,
    priceEur: priceResult.priceEur,
  };
  delete mergedData.dbId;
  delete mergedData.tenant_id;
  delete mergedData.tenantId;
  delete mergedData.deleted_at;

  if (scopedPatch.financedPriceEur !== undefined) {
    if (
      typeof scopedPatch.financedPriceEur === 'number' &&
      Number.isFinite(scopedPatch.financedPriceEur) &&
      scopedPatch.financedPriceEur > 0
    ) {
      mergedData.financedPriceEur = Math.round(scopedPatch.financedPriceEur);
    } else {
      delete mergedData.financedPriceEur;
    }
  }

  if (scopedPatch.environmentalBadge !== undefined) {
    const allowedEnvBadges = new Set(['0', 'ECO', 'C', 'B', 'NONE']);
    if (
      typeof scopedPatch.environmentalBadge === 'string' &&
      allowedEnvBadges.has(scopedPatch.environmentalBadge) &&
      scopedPatch.environmentalBadge !== 'NONE'
    ) {
      mergedData.environmentalBadge = scopedPatch.environmentalBadge;
    } else {
      delete mergedData.environmentalBadge;
    }
  }

  if (isOwner) {
    sanitizeCarMediaFields(mergedData);
  }

  if (priceResult.showPriceDrop && priceResult.previousPriceEur !== undefined) {
    mergedData.showPriceDrop = true;
    mergedData.previousPriceEur = priceResult.previousPriceEur;
  } else {
    delete mergedData.showPriceDrop;
    delete mergedData.previousPriceEur;
  }

  const nextMake = typeof mergedData.make === 'string' && mergedData.make.trim() ? mergedData.make.trim() : existing.make;
  const nextModel = typeof mergedData.model === 'string' && mergedData.model.trim() ? mergedData.model.trim() : existing.model;
  const nextYear = typeof mergedData.year === 'number' && Number.isFinite(mergedData.year) ? Math.round(mergedData.year) : existing.year;
  const nextTrim = typeof mergedData.trim === 'string' ? mergedData.trim.trim() || null : existing.trim;
  const nextMileage = typeof mergedData.mileageKm === 'number' && Number.isFinite(mergedData.mileageKm) ? Math.round(mergedData.mileageKm) : existing.mileage_km;
  const nextPower = typeof mergedData.powerHp === 'number' && Number.isFinite(mergedData.powerHp) ? Math.round(mergedData.powerHp) : existing.power_hp;
  const nextWeight = typeof mergedData.weightKg === 'number' && Number.isFinite(mergedData.weightKg) ? Math.round(mergedData.weightKg) : existing.weight_kg;
  const nextColorHex = typeof mergedData.colorHex === 'string' ? mergedData.colorHex : existing.color_hex;
  const nextLocation = typeof mergedData.location === 'string' && mergedData.location.trim() ? mergedData.location.trim() : existing.location;
  const serializedData = JSON.stringify(mergedData);

  if (nextStatus === 'active' && existing.status !== 'active') {
    // Atomic conditional update prevents concurrent reactivation from bypassing max_car_slots
    const updateRes = await c.env.DB.prepare(
      `UPDATE cars SET
        status = ?,
        price_eur = ?,
        mileage_km = ?,
        make = ?,
        model = ?,
        year = ?,
        trim = ?,
        power_hp = ?,
        weight_kg = ?,
        color_hex = ?,
        location = ?,
        data_json = ?,
        updated_at = datetime('now')
       WHERE id = ? AND tenant_id = ? AND status = ?
         AND (SELECT subscription_status FROM tenants WHERE id = ?) IN ('active', 'trialing')
         AND (SELECT COUNT(*) FROM cars WHERE tenant_id = ? AND status = 'active') < (SELECT max_car_slots FROM tenants WHERE id = ?)`,
    )
      .bind(
        nextStatus,
        priceResult.priceEur,
        nextMileage,
        nextMake,
        nextModel,
        nextYear,
        nextTrim,
        nextPower,
        nextWeight,
        nextColorHex,
        nextLocation,
        serializedData,
        existing.id,
        tenant.id,
        existing.status,
        tenant.id,
        tenant.id,
        tenant.id,
      )
      .run();

    if (!updateRes.meta.changes) {
      const [latestTenant, countRow, latestCar] = await Promise.all([
        c.env.DB.prepare('SELECT subscription_status, max_car_slots FROM tenants WHERE id = ?')
          .bind(tenant.id)
          .first<Pick<TenantRow, 'subscription_status' | 'max_car_slots'>>(),
        c.env.DB.prepare("SELECT COUNT(*) as activeCount FROM cars WHERE tenant_id = ? AND status = 'active'")
          .bind(tenant.id)
          .first<{ activeCount: number }>(),
        c.env.DB.prepare('SELECT status FROM cars WHERE id = ? AND tenant_id = ?')
          .bind(existing.id, tenant.id)
          .first<Pick<CarRow, 'status'>>(),
      ]);

      if (!latestTenant) return c.json({ error: 'tenant_not_found' }, 404);

      const slotCheck = evaluateSlotAllowance(
        latestTenant.subscription_status,
        countRow?.activeCount ?? 0,
        latestTenant.max_car_slots,
        'active',
        false,
      );
      if (slotCheck.allowed) {
        if (!latestCar || latestCar.status === 'deleted') {
          return c.json({ error: 'car_not_found' }, 404);
        }
        return c.json(
          {
            error: 'status_conflict',
            message: 'Vehicle status changed concurrently. Please refresh and try again.',
            currentStatus: latestCar.status,
          },
          409,
        );
      }
      return c.json(
        {
          error: slotCheck.reason ?? 'slot_limit_reached',
          message:
            slotCheck.reason === 'subscription_inactive'
              ? 'Your subscription is not active. Please update billing to reactivate vehicles.'
              : `Cannot reactivate car: active slot limit reached (${slotCheck.activeSlots}/${slotCheck.maxSlots}).`,
          activeSlots: slotCheck.activeSlots,
          maxSlots: slotCheck.maxSlots,
        },
        403,
      );
    }
  } else {
    const updateRes = await c.env.DB.prepare(
      `UPDATE cars SET
        status = ?,
        price_eur = ?,
        mileage_km = ?,
        make = ?,
        model = ?,
        year = ?,
        trim = ?,
        power_hp = ?,
        weight_kg = ?,
        color_hex = ?,
        location = ?,
        data_json = ?,
        updated_at = datetime('now')
       WHERE id = ? AND tenant_id = ? AND status != 'deleted'`,
    )
      .bind(
        nextStatus,
        priceResult.priceEur,
        nextMileage,
        nextMake,
        nextModel,
        nextYear,
        nextTrim,
        nextPower,
        nextWeight,
        nextColorHex,
        nextLocation,
        serializedData,
        existing.id,
        tenant.id,
      )
      .run();

    if (!updateRes.meta.changes) {
      return c.json({ error: 'car_not_found' }, 404);
    }
  }

  return c.json({
    ok: true,
    id: existing.slug,
    status: nextStatus,
    priceEur: priceResult.priceEur,
    previousPriceEur: priceResult.previousPriceEur,
    showPriceDrop: priceResult.showPriceDrop,
  });
});

/**
 * DELETE /api/dealer/cars/:id
 * Soft-deletes car (`status = 'deleted'`, `deleted_at = now`). Weekly cron purges R2 after 30 days.
 */
dealerRoutes.delete('/cars/:id', async (c) => {
  const session = c.get('session')!;
  if (!canAccessDealerVehicleEndpoint(session.role)) {
    return c.json({ error: 'forbidden', message: 'Dealer portal access required.' }, 403);
  }
  const carKey = c.req.param('id');

  const result = await c.env.DB.prepare(
    `UPDATE cars
     SET status = 'deleted', deleted_at = datetime('now'), updated_at = datetime('now')
     WHERE tenant_id = ? AND (id = ? OR slug = ?) AND status != 'deleted'`,
  )
    .bind(session.tenantId, carKey, carKey)
    .run();

  if (!result.meta.changes) {
    return c.json({ error: 'car_not_found' }, 404);
  }

  return c.json({ ok: true, scheduledPurgeDays: 30 });
});

/**
 * PATCH /api/dealer/branding (Owner only)
 */
dealerRoutes.patch('/branding', async (c) => {
  const session = c.get('session')!;
  if (!canAccessOwnerEndpoint(session.role)) {
    return c.json({ error: 'forbidden', message: 'Owner role required.' }, 403);
  }

  const body = await c.req
    .json<{
      name?: unknown;
      logoUrl?: unknown;
      accentColor?: unknown;
      ctaLabel?: unknown;
      ctaUrl?: unknown;
      allowedDomains?: unknown;
    }>()
    .catch(() => null);

  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return c.json({ error: 'invalid_payload', message: 'Invalid JSON request body.' }, 400);
  }

  const existing = await c.env.DB.prepare('SELECT * FROM tenants WHERE id = ?')
    .bind(session.tenantId)
    .first<TenantRow>();

  if (!existing) return c.json({ error: 'tenant_not_found' }, 404);

  const safeName =
    typeof body.name === 'string' && body.name.trim()
      ? body.name.trim().slice(0, 120)
      : existing.name;

  let nextLogoUrl = existing.logo_url;
  if (body.logoUrl !== undefined) {
    if (body.logoUrl === null || (typeof body.logoUrl === 'string' && body.logoUrl.trim() === '')) {
      nextLogoUrl = null;
    } else {
      const cleanLogo = sanitizeMediaUrl(body.logoUrl);
      if (!cleanLogo) {
        return c.json({ error: 'invalid_logo_url', message: 'Invalid logo URL.' }, 400);
      }
      nextLogoUrl = cleanLogo;
    }
  }

  const safeAccent =
    typeof body.accentColor === 'string' && /^#[0-9a-fA-F]{6}$/.test(body.accentColor.trim())
      ? body.accentColor.trim()
      : existing.accent_color;

  const safeCtaLabel =
    typeof body.ctaLabel === 'string' && body.ctaLabel.trim()
      ? body.ctaLabel.trim().slice(0, 120)
      : existing.cta_label;

  let nextCtaUrl = existing.cta_url;
  if (body.ctaUrl !== undefined) {
    if (body.ctaUrl === null || (typeof body.ctaUrl === 'string' && body.ctaUrl.trim() === '')) {
      nextCtaUrl = null;
    } else {
      const cleanCta = sanitizeCtaUrl(body.ctaUrl);
      if (!cleanCta) {
        return c.json({ error: 'invalid_cta_url', message: 'Invalid CTA URL.' }, 400);
      }
      nextCtaUrl = cleanCta;
    }
  }

  const safeDomains = Array.isArray(body.allowedDomains)
    ? sanitizeAllowedDomains(body.allowedDomains)
    : safeParseAllowedDomains(existing.allowed_domains);

  await c.env.DB.prepare(
    `UPDATE tenants SET
      name = ?,
      logo_url = ?,
      accent_color = ?,
      cta_label = ?,
      cta_url = ?,
      allowed_domains = ?,
      updated_at = datetime('now')
     WHERE id = ?`,
  )
    .bind(
      safeName,
      nextLogoUrl,
      safeAccent,
      safeCtaLabel,
      nextCtaUrl,
      JSON.stringify(safeDomains),
      existing.id,
    )
    .run();

  return c.json({
    ok: true,
    branding: {
      name: safeName,
      accentColor: safeAccent,
      allowedDomains: safeDomains,
    },
  });
});

/**
 * GET /api/dealer/users (Owner only)
 * Lists authorized dealer/customer login emails for the current tenant.
 */
dealerRoutes.get('/users', async (c) => {
  const session = c.get('session')!;
  if (!canAccessOwnerEndpoint(session.role)) {
    return c.json({ error: 'forbidden', message: 'Owner role required.' }, 403);
  }

  const { results } = await c.env.DB.prepare(
    'SELECT id, email, role, created_at FROM users WHERE tenant_id = ? ORDER BY created_at ASC',
  )
    .bind(session.tenantId)
    .all<Pick<UserRow, 'id' | 'email' | 'role' | 'created_at'>>();

  return c.json({ users: results });
});

/**
 * POST /api/dealer/users (Owner only)
 * Adds an authorized login email (defaults to 'customer' role unless 'owner' is explicitly selected).
 */
dealerRoutes.post('/users', async (c) => {
  const session = c.get('session')!;
  if (!canAccessOwnerEndpoint(session.role)) {
    return c.json({ error: 'forbidden', message: 'Owner role required.' }, 403);
  }

  const body = await c.req
    .json<{ email?: unknown; role?: unknown }>()
    .catch(() => ({ email: undefined, role: undefined }));

  const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
  if (!email || email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return c.json({ error: 'invalid_email', message: 'Please provide a valid email address.' }, 400);
  }

  if (isPrelaunchBlockedEmail(email)) {
    return c.json(
      {
        error: 'prelaunch_email_blocked',
        message: 'This email address is reserved and disabled until market launch.',
      },
      403,
    );
  }

  if (body.role !== undefined && body.role !== 'customer' && body.role !== 'owner') {
    return c.json({ error: 'invalid_role', message: 'Role must be owner or customer.' }, 400);
  }

  const existing = await c.env.DB.prepare('SELECT id FROM users WHERE email = ?')
    .bind(email)
    .first<{ id: string }>();

  if (existing) {
    return c.json(
      { error: 'email_already_exists', message: 'This email is already registered.' },
      409,
    );
  }

  const id = crypto.randomUUID();
  const role = body.role === 'owner' ? 'owner' : 'customer';

  try {
    await c.env.DB.prepare('INSERT INTO users (id, tenant_id, email, role) VALUES (?, ?, ?, ?)')
      .bind(id, session.tenantId, email, role)
      .run();
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (msg.includes('UNIQUE constraint failed')) {
      return c.json(
        { error: 'email_already_exists', message: 'This email is already registered.' },
        409,
      );
    }
    throw err;
  }

  return c.json({ ok: true, id, email, role }, 201);
});

/**
 * PATCH /api/dealer/users/:id (Owner only)
 * Updates a non-self user's role between 'customer' and 'owner'.
 */
dealerRoutes.patch('/users/:id', async (c) => {
  const session = c.get('session')!;
  if (!canAccessOwnerEndpoint(session.role)) {
    return c.json({ error: 'forbidden', message: 'Owner role required.' }, 403);
  }

  const targetId = c.req.param('id');
  if (targetId === session.sub) {
    return c.json(
      {
        error: 'cannot_modify_self_role',
        message: 'You cannot change your own active role.',
      },
      400,
    );
  }

  const body = await c.req.json<{ role?: unknown }>().catch(() => ({ role: undefined }));
  if (body.role !== 'owner' && body.role !== 'customer') {
    return c.json({ error: 'invalid_role', message: 'Role must be owner or customer.' }, 400);
  }

  const result = await c.env.DB.prepare(
    'UPDATE users SET role = ? WHERE id = ? AND tenant_id = ?',
  )
    .bind(body.role, targetId, session.tenantId)
    .run();

  if (!result.meta.changes) {
    return c.json({ error: 'user_not_found' }, 404);
  }

  return c.json({ ok: true, id: targetId, role: body.role });
});

/**
 * DELETE /api/dealer/users/:id (Owner only)
 * Removes an authorized login email from the current tenant (cannot remove current session user).
 */
dealerRoutes.delete('/users/:id', async (c) => {
  const session = c.get('session')!;
  if (!canAccessOwnerEndpoint(session.role)) {
    return c.json({ error: 'forbidden', message: 'Owner role required.' }, 403);
  }

  const targetId = c.req.param('id');

  if (targetId === session.sub) {
    return c.json(
      {
        error: 'cannot_remove_self',
        message: 'You cannot remove your own active login email.',
      },
      400,
    );
  }

  const targetUser = await c.env.DB.prepare(
    'SELECT id, email FROM users WHERE id = ? AND tenant_id = ?',
  )
    .bind(targetId, session.tenantId)
    .first<{ id: string; email: string }>();

  if (!targetUser) {
    return c.json({ error: 'user_not_found' }, 404);
  }

  await c.env.DB.batch([
    c.env.DB.prepare('DELETE FROM magic_links WHERE email = ?').bind(targetUser.email),
    c.env.DB.prepare('DELETE FROM users WHERE id = ? AND tenant_id = ?').bind(
      targetId,
      session.tenantId,
    ),
  ]);

  return c.json({ ok: true });
});
