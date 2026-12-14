# Autonomous Operations Checklist (`OPERATIONS.md`)

This guide lets a solo founder run **Madrid Ocasión VO / Car Showroom 360°** autonomously on the **Cloudflare Workers Free Plan** with zero DevOps maintenance.

---

## 1. Required Cloudflare Worker Secrets

Paste these four secrets once into **Cloudflare Dashboard → Workers & Pages → `car-showroom-360` → Settings → Variables and Secrets** (or run `npx wrangler secret put <NAME>`):

| Secret Name | Purpose | Where to get it |
| :--- | :--- | :--- |
| `JWT_SECRET` | Signs dealer magic-link sessions (`HS256`) and HMAC-signed R2 upload URLs | Run `openssl rand -hex 32` |
| `RESEND_API_KEY` | Sends passwordless magic-link sign-in emails | [resend.com/api-keys](https://resend.com/api-keys) |
| `STRIPE_SECRET_KEY` | Stripe account key for billing/checkout integration | Stripe Dashboard → Developers → API Keys |
| `STRIPE_WEBHOOK_SECRET` | Verifies `Stripe-Signature` on `/api/webhooks/stripe` | Stripe Dashboard → Developers → Webhooks |

Optional environment variables (plain text, non-secret):
- `APP_BASE_URL` — e.g. `https://car-showroom-360.fl400.workers.dev` (or your custom domain)
- `RESEND_FROM_EMAIL` — e.g. `Showroom 360° <noreply@madridocasion.es>` (must be a verified domain in Resend)

---

## 2. Enable Cloudflare R2 Media Storage (1-Minute One-Time Setup)

Cloudflare R2 includes **10 GB/month free storage** with zero egress fees:
1. Open **Cloudflare Dashboard → R2 Object Storage** and click **Enable R2**.
2. Create the media bucket:
   ```bash
   npx wrangler r2 bucket create car-showroom-360-media
   ```
3. Uncomment the `r2_buckets` block in `wrangler.jsonc` and push to `main` (GitHub Actions deploys automatically).

---

## 3. Stripe Webhook & Subscription Slot Enforcement

1. In **Stripe Dashboard → Developers → Webhooks**, add endpoint:
   - **URL:** `https://car-showroom-360.fl400.workers.dev/api/webhooks/stripe`
   - **Events to listen for:**
     - `checkout.session.completed`
     - `customer.subscription.updated`
     - `customer.subscription.deleted`
2. Copy the generated signing secret (`whsec_...`) into `STRIPE_WEBHOOK_SECRET`.
3. On each Stripe Price/Product (or Checkout Session), set metadata:
   - `max_car_slots`: e.g. `10` (Starter), `30` (Pro), or `100` (Enterprise)
   - `tenant_slug`: dealer slug (e.g. `madrid-ocasion-vo`) on Checkout Session metadata or `client_reference_id`
4. **Automatic behavior:**
   - Active/trialing subscriptions unlock up to `max_car_slots` active cars.
   - Exceeding the limit returns `403 slot_limit_reached` until a car is marked `Sold`/`Archived` or the plan is upgraded.
   - Canceled/past-due subscriptions automatically switch `/embed/:tenant/:car` to a polite **"Showroom Temporarily Paused"** screen.

---

## 4. GitHub Actions Automatic Deployments

Add two repository secrets in **GitHub → Settings → Secrets and variables → Actions**:
- `CLOUDFLARE_API_TOKEN` (Workers Scripts Edit + D1 Edit + R2 Edit permissions)
- `CLOUDFLARE_ACCOUNT_ID` (`7f03328e3de568279ec88b4c6c881fef`)

Every push to `main` automatically runs `npm run typecheck`, `npm test`, `npm run build`, applies D1 migrations, and deploys to Cloudflare Workers.

---

## 5. Automated Uptime Monitoring & Weekly Cleanup Cron

- **Health Endpoint:** Point UptimeRobot / Better Stack / Cloudflare Health Checks to:
  `https://car-showroom-360.fl400.workers.dev/health`
  Expected HTTP `200` response: `{ "status": "ok", "db": "connected", "r2": "connected" }`.
- **Weekly R2 Cleanup Cron (`0 3 * * SUN` — Sundays 03:00 UTC):**
  Automatically purges R2 folders for cars soft-deleted more than 30 days ago using single-call batch `bucket.delete(keys)` (capped at 15 cars/run to stay well under the Cloudflare Workers Free plan 50-subrequest limit).
