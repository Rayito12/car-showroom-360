export interface WorkerEnv extends Omit<Env, 'MEDIA_BUCKET'> {
  /** Optional until R2 is enabled on the Cloudflare account and bound in wrangler.jsonc */
  MEDIA_BUCKET?: R2Bucket;
  JWT_SECRET?: string;
  RESEND_API_KEY?: string;
  /** Bridges existing Cloudflare secret name typo (missing trailing Y) */
  RESEND_API_KE?: string;
  RESEND_FROM_EMAIL?: string;
  BREVO_API_KEY?: string;
  BREVO_SENDER_EMAIL?: string;
  BREVO_SENDER_NAME?: string;
  STRIPE_SECRET_KEY?: string;
  STRIPE_WEBHOOK_SECRET?: string;
  APP_BASE_URL?: string;
  GOOGLE_API_KEY?: string;
  GOOGLE_CLIENT_ID?: string;
  GEMINI_API_KEY?: string;
}

export type SubscriptionStatus = 'active' | 'trialing' | 'past_due' | 'canceled' | 'paused';
export type CarLifecycleStatus = 'active' | 'reserved' | 'sold' | 'archived' | 'deleted';

export interface TenantRow {
  id: string;
  slug: string;
  name: string;
  logo_url: string | null;
  accent_color: string;
  cta_label: string;
  cta_url: string | null;
  allowed_domains: string;
  stripe_customer_id: string | null;
  stripe_subscription_id: string | null;
  subscription_status: SubscriptionStatus;
  max_car_slots: number;
  created_at: string;
  updated_at: string;
}

export interface UserRow {
  id: string;
  tenant_id: string;
  email: string;
  role: string;
  created_at: string;
}

export interface CarRow {
  id: string;
  tenant_id: string;
  slug: string;
  status: CarLifecycleStatus;
  deleted_at: string | null;
  make: string;
  model: string;
  year: number;
  trim: string | null;
  price_eur: number;
  mileage_km: number;
  power_hp: number;
  weight_kg: number | null;
  color_hex: string | null;
  location: string;
  data_json: string;
  created_at: string;
  updated_at: string;
}

export interface AuthSession {
  sub: string;
  email: string;
  tenantId: string;
  role: string;
  exp: number;
}

export interface HonoVariables {
  session?: AuthSession;
  requestId: string;
}
