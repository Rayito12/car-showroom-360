import { Hono } from 'hono';
import type { HonoVariables, SubscriptionStatus, WorkerEnv } from '../types';
import { verifyStripeSignature } from '../lib/crypto';

const MAX_STRIPE_WEBHOOK_BYTES = 1024 * 1024; // 1 MB

interface StripeEventPayload {
  id: string;
  type: string;
  data: {
    object: Record<string, unknown>;
  };
}

/**
 * Resolves `max_car_slots` from Stripe subscription/checkout metadata or plan nickname.
 */
export function resolveSlotsFromStripeObject(obj: Record<string, unknown>, fallback = 10): number {
  const metadata =
    obj.metadata && typeof obj.metadata === 'object' && !Array.isArray(obj.metadata)
      ? (obj.metadata as Record<string, unknown>)
      : {};
  const metaSlots = Number(metadata.max_car_slots);
  if (Number.isFinite(metaSlots) && metaSlots > 0) {
    return Math.floor(metaSlots);
  }

  // Check subscription items -> price -> metadata / nickname
  const items = (obj.items as { data?: Array<{ price?: Record<string, unknown> }> } | undefined)?.data;
  const firstPrice = Array.isArray(items) ? items[0]?.price : undefined;
  if (firstPrice && typeof firstPrice === 'object') {
    const priceMeta =
      firstPrice.metadata && typeof firstPrice.metadata === 'object'
        ? (firstPrice.metadata as Record<string, unknown>)
        : {};
    const priceSlots = Number(priceMeta.max_car_slots);
    if (Number.isFinite(priceSlots) && priceSlots > 0) {
      return Math.floor(priceSlots);
    }
    const nickname = String(firstPrice.nickname ?? '').toLowerCase();
    if (nickname.includes('enterprise')) return 100;
    if (nickname.includes('pro')) return 30;
    if (nickname.includes('starter')) return 10;
  }

  return fallback;
}

export function normalizeStripeStatus(stripeStatus: string | undefined): SubscriptionStatus {
  switch (stripeStatus) {
    case 'active':
      return 'active';
    case 'trialing':
      return 'trialing';
    case 'past_due':
    case 'unpaid':
    case 'incomplete':
      return 'past_due';
    case 'paused':
      return 'paused';
    default:
      return 'canceled';
  }
}

async function readBoundedText(request: Request, maxBytes: number): Promise<string | null> {
  const contentLength = request.headers.get('Content-Length');
  if (contentLength) {
    const declared = Number(contentLength);
    if (Number.isFinite(declared) && declared > maxBytes) {
      return null;
    }
  }
  if (!request.body) {
    return '';
  }
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        return null;
      }
      chunks.push(value);
    }
  } catch (err) {
    await reader.cancel().catch(() => {});
    throw err;
  }
  const combined = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(combined);
}

export const stripeRoutes = new Hono<{ Bindings: WorkerEnv; Variables: HonoVariables }>();

/**
 * POST /api/webhooks/stripe
 * Listens to Stripe subscription lifecycle events and updates D1 tenant slots & status.
 */
stripeRoutes.post('/stripe', async (c) => {
  if (!c.env.STRIPE_WEBHOOK_SECRET) {
    return c.json({ error: 'stripe_webhook_secret_missing' }, 503);
  }

  const rawBody = await readBoundedText(c.req.raw, MAX_STRIPE_WEBHOOK_BYTES);
  if (rawBody === null) {
    return c.json({ error: 'payload_too_large' }, 413);
  }

  const signature = c.req.header('Stripe-Signature') ?? null;

  const valid = await verifyStripeSignature(rawBody, signature, c.env.STRIPE_WEBHOOK_SECRET);
  if (!valid) {
    return c.json({ error: 'invalid_stripe_signature' }, 400);
  }

  let event: StripeEventPayload;
  try {
    event = JSON.parse(rawBody) as StripeEventPayload;
  } catch {
    return c.json({ error: 'invalid_json' }, 400);
  }

  if (
    !event ||
    typeof event !== 'object' ||
    typeof event.type !== 'string' ||
    !event.data ||
    typeof event.data.object !== 'object' ||
    event.data.object === null
  ) {
    return c.json({ error: 'invalid_event_payload' }, 400);
  }

  const obj = event.data.object;

  if (event.type === 'checkout.session.completed') {
    const customerId = typeof obj.customer === 'string' ? obj.customer : null;
    const subscriptionId = typeof obj.subscription === 'string' ? obj.subscription : null;
    const metadata =
      obj.metadata && typeof obj.metadata === 'object' && !Array.isArray(obj.metadata)
        ? (obj.metadata as Record<string, unknown>)
        : {};
    const rawSlug =
      typeof metadata.tenant_slug === 'string'
        ? metadata.tenant_slug.trim()
        : typeof obj.client_reference_id === 'string'
          ? obj.client_reference_id.trim()
          : null;
    const maxSlots = resolveSlotsFromStripeObject(obj, 0);

    if (rawSlug) {
      await c.env.DB.prepare(
        `UPDATE tenants SET
          stripe_customer_id = COALESCE(?, stripe_customer_id),
          stripe_subscription_id = COALESCE(?, stripe_subscription_id),
          subscription_status = 'active',
          max_car_slots = COALESCE(NULLIF(?, 0), max_car_slots),
          updated_at = datetime('now')
         WHERE slug = ? OR id = ?`,
      )
        .bind(customerId, subscriptionId, maxSlots, rawSlug.toLowerCase(), rawSlug)
        .run();
    }
  } else if (event.type === 'customer.subscription.updated') {
    const subscriptionId = typeof obj.id === 'string' ? obj.id : null;
    const customerId = typeof obj.customer === 'string' ? obj.customer : null;
    if (subscriptionId || customerId) {
      const nextStatus = normalizeStripeStatus(typeof obj.status === 'string' ? obj.status : undefined);
      const maxSlots = resolveSlotsFromStripeObject(obj, 0);

      await c.env.DB.prepare(
        `UPDATE tenants SET
          stripe_subscription_id = COALESCE(?, stripe_subscription_id),
          subscription_status = ?,
          max_car_slots = COALESCE(NULLIF(?, 0), max_car_slots),
          updated_at = datetime('now')
         WHERE (stripe_subscription_id = ? AND ? IS NOT NULL)
            OR (stripe_customer_id = ? AND ? IS NOT NULL)`,
      )
        .bind(subscriptionId, nextStatus, maxSlots, subscriptionId, subscriptionId, customerId, customerId)
        .run();
    }
  } else if (event.type === 'customer.subscription.deleted') {
    const subscriptionId = typeof obj.id === 'string' ? obj.id : null;
    const customerId = typeof obj.customer === 'string' ? obj.customer : null;

    if (subscriptionId || customerId) {
      await c.env.DB.prepare(
        `UPDATE tenants SET
          subscription_status = 'canceled',
          updated_at = datetime('now')
         WHERE (stripe_subscription_id = ? AND ? IS NOT NULL)
            OR (stripe_customer_id = ? AND ? IS NOT NULL)`,
      )
        .bind(subscriptionId, subscriptionId, customerId, customerId)
        .run();
    }
  }

  console.log(
    JSON.stringify({
      level: 'info',
      event: 'stripe_webhook_processed',
      stripeEventId: event.id,
      stripeEventType: event.type,
    }),
  );

  return c.json({ received: true });
});
