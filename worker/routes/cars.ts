import { Hono } from 'hono';
import type { CarLifecycleStatus, CarRow, HonoVariables, SubscriptionStatus, TenantRow, UserRow, WorkerEnv } from '../types';
import { requireAuth } from './auth';
import { sanitizeAllowedDomains } from '../middleware/security';

export function isSubscriptionActive(status: SubscriptionStatus | string): boolean {
  return status === 'active' || status === 'trialing';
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
 * Returns tenant branding and active cars (or paused state if subscription is inactive).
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
    });
  }

  const { results } = await c.env.DB.prepare(
    "SELECT * FROM cars WHERE tenant_id = ? AND status = 'active' ORDER BY created_at DESC",
  )
    .bind(tenant.id)
    .all<CarRow>();

  return c.json({
    paused: false,
    tenant: serializeTenantPublic(tenant),
    cars: results.map(serializeCarRow),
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
    "SELECT * FROM cars WHERE tenant_id = ? AND (slug = ? OR id = ?) AND status = 'active'",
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

  const desiredStatus = (
    payload.status === 'sold' || payload.status === 'archived' ? payload.status : 'active'
  ) as CarLifecycleStatus;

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
            ? `Active slot limit reached (${slotCheck.activeSlots}/${slotCheck.maxSlots}). Archive or mark a car Sold, or upgrade your plan.`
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

  const dataJson = JSON.stringify({ ...payload, id: slug, status: desiredStatus });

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
      Number(payload.priceEur ?? 0),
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
 * Supports Active / Sold / Archived status toggles with automatic slot enforcement.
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

  const patch = await c.req.json<Record<string, unknown>>().catch(() => ({} as Record<string, unknown>));
  const nextStatus = (
    patch.status === 'active' || patch.status === 'sold' || patch.status === 'archived'
      ? patch.status
      : existing.status
  ) as CarLifecycleStatus;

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

  const mergedData: Record<string, unknown> = {
    ...(JSON.parse(existing.data_json) as Record<string, unknown>),
    ...patch,
    status: nextStatus,
  };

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
      Number(mergedData.priceEur ?? existing.price_eur),
      Number(mergedData.mileageKm ?? existing.mileage_km),
      JSON.stringify(mergedData),
      existing.id,
    )
    .run();

  return c.json({ ok: true, id: existing.slug, status: nextStatus });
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
 * PATCH /api/dealer/branding
 */
dealerRoutes.patch('/branding', async (c) => {
  const session = c.get('session')!;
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
 * GET /api/dealer/users
 * Lists authorized dealer/customer login emails for the current tenant.
 */
dealerRoutes.get('/users', async (c) => {
  const session = c.get('session')!;
  const { results } = await c.env.DB.prepare(
    'SELECT id, email, role, created_at FROM users WHERE tenant_id = ? ORDER BY created_at ASC',
  )
    .bind(session.tenantId)
    .all<Pick<UserRow, 'id' | 'email' | 'role' | 'created_at'>>();

  return c.json({ users: results });
});

/**
 * POST /api/dealer/users
 * Adds an authorized login email (e.g. a customer or staff member) to the current tenant.
 */
dealerRoutes.post('/users', async (c) => {
  const session = c.get('session')!;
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
  const role = body.role === 'owner' ? 'owner' : 'staff';

  await c.env.DB.prepare('INSERT INTO users (id, tenant_id, email, role) VALUES (?, ?, ?, ?)')
    .bind(id, session.tenantId, email, role)
    .run();

  return c.json({ ok: true, id, email, role }, 201);
});

/**
 * DELETE /api/dealer/users/:id
 * Removes an authorized login email from the current tenant (cannot remove current session user).
 */
dealerRoutes.delete('/users/:id', async (c) => {
  const session = c.get('session')!;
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
