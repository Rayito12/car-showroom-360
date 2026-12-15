import { Hono } from 'hono';
import type { CarLifecycleStatus, CarRow, HonoVariables, SubscriptionStatus, TenantRow, UserRow, WorkerEnv } from '../types';
import { requireAuth } from './auth';
import { sanitizeAllowedDomains } from '../middleware/security';

export function isSubscriptionActive(status: SubscriptionStatus | string): boolean {
  return status === 'active' || status === 'trialing';
}

export function canAccessOwnerEndpoint(role: string | undefined | null): boolean {
  return role === 'owner';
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
  const parsed = JSON.parse(row.data_json) as Record<string, unknown>;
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

  const [totalRow, carsRes] = await Promise.all([
    c.env.DB.prepare('SELECT COUNT(*) as totalCount FROM cars WHERE tenant_id = ?')
      .bind(tenant.id)
      .first<{ totalCount: number }>(),
    c.env.DB.prepare(
      `SELECT * FROM cars
       WHERE tenant_id = ? AND status IN ('active', 'reserved', 'sold')
       ORDER BY CASE status WHEN 'active' THEN 0 WHEN 'reserved' THEN 1 WHEN 'sold' THEN 2 ELSE 3 END, created_at DESC`,
    )
      .bind(tenant.id)
      .all<CarRow>(),
  ]);

  return c.json({
    paused: false,
    tenant: serializeTenantPublic(tenant),
    cars: carsRes.results.map(serializeCarRow),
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

/**
 * GET /api/dealer/config
 * Exposes public client configuration (Google Picker API key & OAuth Client ID) for authenticated portal sessions.
 */
dealerRoutes.get('/config', (c) => {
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
  const tenant = await c.env.DB.prepare('SELECT * FROM tenants WHERE id = ?')
    .bind(session.tenantId)
    .first<TenantRow>();

  if (!tenant) return c.json({ error: 'tenant_not_found' }, 404);

  const { results } = await c.env.DB.prepare(
    "SELECT * FROM cars WHERE tenant_id = ? AND status != 'deleted' ORDER BY updated_at DESC",
  )
    .bind(tenant.id)
    .all<CarRow>();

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
      allowedDomains: JSON.parse(tenant.allowed_domains || '[]') as string[],
    },
  });
});

/**
 * POST /api/dealer/cars
 * Enforces `max_car_slots` automatically when publishing an active vehicle.
 */
dealerRoutes.post('/cars', async (c) => {
  const session = c.get('session')!;
  const tenant = await c.env.DB.prepare('SELECT * FROM tenants WHERE id = ?')
    .bind(session.tenantId)
    .first<TenantRow>();

  if (!tenant) return c.json({ error: 'tenant_not_found' }, 404);

  const payload = await c.req.json<Record<string, unknown>>().catch(() => null);
  if (!payload || typeof payload.make !== 'string' || typeof payload.model !== 'string') {
    return c.json({ error: 'invalid_payload', message: 'Vehicle make and model are required.' }, 400);
  }

  const isOwner = canAccessOwnerEndpoint(session.role);
  if (payload.status === 'archived' && !isOwner) {
    return c.json(
      { error: 'forbidden', message: 'Customer profiles cannot archive vehicles.' },
      403,
    );
  }

  const desiredStatus: CarLifecycleStatus =
    payload.status === 'sold' ||
    payload.status === 'reserved' ||
    (payload.status === 'archived' && isOwner)
      ? payload.status
      : 'active';

  const countRow = await c.env.DB.prepare(
    "SELECT COUNT(*) as activeCount FROM cars WHERE tenant_id = ? AND status = 'active'",
  )
    .bind(tenant.id)
    .first<{ activeCount: number }>();

  const slotCheck = evaluateSlotAllowance(
    tenant.subscription_status,
    countRow?.activeCount ?? 0,
    tenant.max_car_slots,
    desiredStatus,
    false,
  );

  if (!slotCheck.allowed) {
    return c.json(
      {
        error: slotCheck.reason,
        message:
          slotCheck.reason === 'slot_limit_reached'
            ? `Active slot limit reached (${slotCheck.activeSlots}/${slotCheck.maxSlots}). Mark a car Sold/Reserved or upgrade your plan.`
            : 'Your subscription is not active. Please update billing to publish vehicles.',
        activeSlots: slotCheck.activeSlots,
        maxSlots: slotCheck.maxSlots,
      },
      403,
    );
  }

  const dbId = crypto.randomUUID();
  const rawSlug =
    typeof payload.id === 'string' && payload.id.trim()
      ? payload.id.trim()
      : `${payload.make}-${payload.model}-${Date.now()}`;
  const slug = rawSlug.toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/(^-|-$)/g, '');

  const priceEur = Number(payload.priceEur ?? 0);
  const cleanPayload: Record<string, unknown> = { ...payload, id: slug, status: desiredStatus };
  const hasValidOffer =
    payload.showPriceDrop === true &&
    typeof payload.previousPriceEur === 'number' &&
    Number.isFinite(payload.previousPriceEur) &&
    payload.previousPriceEur > priceEur;

  if (hasValidOffer) {
    cleanPayload.showPriceDrop = true;
    cleanPayload.previousPriceEur = Math.round(payload.previousPriceEur as number);
  } else {
    delete cleanPayload.showPriceDrop;
    delete cleanPayload.previousPriceEur;
  }

  const dataJson = JSON.stringify(cleanPayload);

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
      String(payload.make),
      String(payload.model),
      Number(payload.year ?? new Date().getFullYear()),
      typeof payload.trim === 'string' ? payload.trim : null,
      priceEur,
      Number(payload.mileageKm ?? 0),
      Number(payload.powerHp ?? 0),
      payload.weightKg ? Number(payload.weightKg) : null,
      typeof payload.colorHex === 'string' ? payload.colorHex : null,
      typeof payload.location === 'string' ? payload.location : 'Madrid, España',
      dataJson,
    )
    .run();

  return c.json({ ok: true, id: slug, dbId, status: desiredStatus }, 201);
});

/**
 * PATCH /api/dealer/cars/:id
 * Supports Active / Reserved / Sold (/ Archived for owners) status toggles and price updates (with optional public Offer badge).
 */
dealerRoutes.patch('/cars/:id', async (c) => {
  const session = c.get('session')!;
  const carKey = c.req.param('id');

  const [tenant, existing] = await Promise.all([
    c.env.DB.prepare('SELECT * FROM tenants WHERE id = ?').bind(session.tenantId).first<TenantRow>(),
    c.env.DB.prepare('SELECT * FROM cars WHERE tenant_id = ? AND (id = ? OR slug = ?)')
      .bind(session.tenantId, carKey, carKey)
      .first<CarRow>(),
  ]);

  if (!tenant) return c.json({ error: 'tenant_not_found' }, 404);
  if (!existing || existing.status === 'deleted') return c.json({ error: 'car_not_found' }, 404);

  const isOwner = canAccessOwnerEndpoint(session.role);
  const rawPatch = await c.req.json<Record<string, unknown>>().catch(() => ({} as Record<string, unknown>));

  if (rawPatch.status === 'archived' && !isOwner) {
    return c.json(
      { error: 'forbidden', message: 'Customer profiles cannot archive vehicles.' },
      403,
    );
  }

  const nextStatus: CarLifecycleStatus =
    rawPatch.status === 'active' ||
    rawPatch.status === 'reserved' ||
    rawPatch.status === 'sold' ||
    (rawPatch.status === 'archived' && isOwner)
      ? rawPatch.status
      : existing.status;

  if (nextStatus === 'active' && existing.status !== 'active') {
    const countRow = await c.env.DB.prepare(
      "SELECT COUNT(*) as activeCount FROM cars WHERE tenant_id = ? AND status = 'active'",
    )
      .bind(tenant.id)
      .first<{ activeCount: number }>();

    const slotCheck = evaluateSlotAllowance(
      tenant.subscription_status,
      countRow?.activeCount ?? 0,
      tenant.max_car_slots,
      'active',
      false,
    );

    if (!slotCheck.allowed) {
      return c.json(
        {
          error: slotCheck.reason,
          message: `Cannot reactivate car: active slot limit reached (${slotCheck.activeSlots}/${slotCheck.maxSlots}).`,
          activeSlots: slotCheck.activeSlots,
          maxSlots: slotCheck.maxSlots,
        },
        403,
      );
    }
  }

  const existingData = JSON.parse(existing.data_json) as Record<string, unknown>;
  const scopedPatch: Record<string, unknown> = isOwner
    ? { ...rawPatch }
    : {
        ...(rawPatch.status !== undefined ? { status: nextStatus } : {}),
        ...(rawPatch.priceEur !== undefined ? { priceEur: rawPatch.priceEur } : {}),
        ...(rawPatch.showPriceDrop !== undefined ? { showPriceDrop: rawPatch.showPriceDrop } : {}),
      };

  const priceResult = resolvePriceUpdate(existing.price_eur, existingData, {
    priceEur: scopedPatch.priceEur,
    showPriceDrop: scopedPatch.showPriceDrop,
  });

  const mergedData: Record<string, unknown> = {
    ...existingData,
    ...scopedPatch,
    status: nextStatus,
    priceEur: priceResult.priceEur,
  };

  if (priceResult.showPriceDrop && priceResult.previousPriceEur !== undefined) {
    mergedData.showPriceDrop = true;
    mergedData.previousPriceEur = priceResult.previousPriceEur;
  } else {
    delete mergedData.showPriceDrop;
    delete mergedData.previousPriceEur;
  }

  await c.env.DB.prepare(
    `UPDATE cars SET
      status = ?,
      price_eur = ?,
      mileage_km = ?,
      data_json = ?,
      updated_at = datetime('now')
     WHERE id = ?`,
  )
    .bind(
      nextStatus,
      priceResult.priceEur,
      Number(mergedData.mileageKm ?? existing.mileage_km),
      JSON.stringify(mergedData),
      existing.id,
    )
    .run();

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
  const carKey = c.req.param('id');

  const result = await c.env.DB.prepare(
    `UPDATE cars
     SET status = 'deleted', deleted_at = datetime('now'), updated_at = datetime('now')
     WHERE tenant_id = ? AND (id = ? OR slug = ?)`,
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
      name?: string;
      logoUrl?: string;
      accentColor?: string;
      ctaLabel?: string;
      ctaUrl?: string;
      allowedDomains?: string[];
    }>()
    .catch(() => ({
      name: undefined,
      logoUrl: undefined,
      accentColor: undefined,
      ctaLabel: undefined,
      ctaUrl: undefined,
      allowedDomains: undefined,
    }));

  const existing = await c.env.DB.prepare('SELECT * FROM tenants WHERE id = ?')
    .bind(session.tenantId)
    .first<TenantRow>();

  if (!existing) return c.json({ error: 'tenant_not_found' }, 404);

  const safeAccent =
    body.accentColor && /^#[0-9a-fA-F]{6}$/.test(body.accentColor)
      ? body.accentColor
      : existing.accent_color;
  const safeDomains = Array.isArray(body.allowedDomains)
    ? sanitizeAllowedDomains(body.allowedDomains)
    : (JSON.parse(existing.allowed_domains || '[]') as string[]);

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
      body.name?.trim() || existing.name,
      body.logoUrl !== undefined ? body.logoUrl.trim() || null : existing.logo_url,
      safeAccent,
      body.ctaLabel?.trim() || existing.cta_label,
      body.ctaUrl !== undefined ? body.ctaUrl.trim() || null : existing.cta_url,
      JSON.stringify(safeDomains),
      existing.id,
    )
    .run();

  return c.json({
    ok: true,
    branding: {
      name: body.name?.trim() || existing.name,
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
    .json<{ email?: string; role?: string }>()
    .catch(() => ({ email: undefined, role: undefined }));

  const email = body.email?.trim().toLowerCase() ?? '';
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return c.json({ error: 'invalid_email', message: 'Please provide a valid email address.' }, 400);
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

  await c.env.DB.prepare('INSERT INTO users (id, tenant_id, email, role) VALUES (?, ?, ?, ?)')
    .bind(id, session.tenantId, email, role)
    .run();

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

  const body = await c.req.json<{ role?: string }>().catch(() => ({ role: undefined }));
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

  await c.env.DB.prepare('DELETE FROM users WHERE id = ? AND tenant_id = ?')
    .bind(targetId, session.tenantId)
    .run();

  return c.json({ ok: true });
});
