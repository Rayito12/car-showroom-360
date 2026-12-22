# Madrid Ocasión VO — 360° Car Showroom Project Rules (`GEMINI.md`)

## Product & UX Rules
- **Minimal Customer Header:** Show only the official **Madrid Ocasión VO** logo (`/logo-madridocasion.png`) and `EN | ES` (Spain, `es-ES`) language toggle in the top header. Do **not** add "360° Showroom" or "Worker Upload" tabs to customer navigation.
- **Showroom Entry:** Customers enter the 360° Exterior/Interior viewer exclusively by clicking **Inspect in 360°** from the Garage.
- **Discreet Staff Portal & Company Footer:** Keep the Worker Upload Studio hidden from normal customer flow; expose it only via the subtle footer **Staff Portal / Acceso Personal** link, `Ctrl+Shift+U`, or `?staff=1`. Include Madrid Ocasión VO contact info (`C/ Valdemorillo 33, Alcorcón, Madrid`, `+34 688 824 146`, `info@madridocasion.es`) in the footer.
- **Garage Selector:** Support both **Gran Turismo 3-Car Wheel Mode** (previous, selected center, next visible simultaneously) and **Grid Mode** (selecting a car highlights it with a crisp metallic gold border and subtle elevation — **do not** add synthetic headlight flare/beam overlays). Always render the vehicle's **real uploaded exterior image** (`heroFrame`) on both Wheel and Grid.
- **Contextual Technical Specs:** Keep the initial Garage view clutter-free; display technical specs (**Power**, **Drivetrain**, **Weight**, **Color with swatch**, Mileage, Fuel, Gearbox, Location) in the contextual side-pane when a vehicle is selected or toggled.
- **Worker Upload Checklist:** Enforce category-by-category photo checklist (Exterior 360°, Interior 360°, Engine Bay, Trunk, Wheels & Brakes, optional Condition Note) with both **Upload from Device** and **Google Drive / Cloud URL** import.
- **Customer vs Owner Roles:** `customer` profiles may only add/delete vehicles, toggle `Available`/`Reserved`/`Sold`, and update offers/prices (`priceEur`, `financedPriceEur`, public Offer vs silent update) and Spanish DGT stickers (`environmentalBadge`); `owner` alone manages users, branding, and ZIP export (keep the Python CLI command box hidden from `WorkerUploadStudio` UI).
- **No Embed Snippets Menu:** Keep White-Label Embed Snippets removed from `DealerSaaSPanel`.
- **Google Drive Picker Config:** Serve `GOOGLE_API_KEY` and `GOOGLE_CLIENT_ID` via authenticated `/api/dealer/config` (never show `.env` setup hints to customers).
- **Garage Specs Pane:** Keep the duplicate **Inspect in 360°** CTA removed from `#garage-specs-pane` (it already lives on the main Garage view) and retain the KPI trio with explicit `km` unit and non-overflowing `KILOMETRAJE` fit.
- **Interior Hotspots Toggle & Off-Image Exterior Hint:** Keep the `Hotspots` show/hide toggle in `InteriorPanoramaViewer` across both HD Cabin Explorer and WebGL/2D panorama modes (auto-closing open marker cards when hidden), and keep the exterior drag/zoom hint inside the bottom floating control dock rather than overlaying the turning car.
- **Upload Studio `Auto-scan` & Single-Language Auto-Translation:** Start all spec inputs empty (`Insert data…` / `Introduce datos…`), label the Gemini Vision analyzer **`Auto-scan`** (never overwriting manually edited fields), show only the active app-language inputs for Color/Fuel/Gearbox/Summary, and auto-translate to the opposite language (`EN` ↔ `es-ES`) on publish/export via `GEMINI_API_KEY`.
- **Cash / Financed Pricing, `Editar oferta`, & DGT Stickers:** Display main cash price (without `Precio al contado` subtitle) alongside optional `Financiado: XX.XXX €`, render circular Spanish DGT environmental stickers (`0`, `ECO`, `C`, `B`), and label the portal edit button **`Edit Offer` / `Editar oferta`**.

## Visual & Motion Guidelines (Madrid Ocasión VO Studio Aesthetic)
- **Brand Palette (`madridocasion.es`):** Pure black (`#000000`) canvas and dark neutral surfaces (`#050506`, `bg-zinc-950`) with metallic gold (`#c8a24f` / `#d4af37`) primary CTAs, borders, and active indicators, and crisp white (`#ffffff`) typography so each car's paint color pops.
- **Lighting & Reflections:** Subtle overhead softbox sheen and soft gold-tinted floor reflection line; keep vehicle photography authentic without fake headlight glow overlays.
- **Typography & Motion:** Clean sans-serif (`Roboto` / `Inter`) with generous letter-spacing (`tracking-[0.14em..0.26em]`), `font-light` titles, and weighted `cubic-bezier(0.22, 1, 0.36, 1)` transitions.

## Architecture & Technical Guardrails
- **Zero-Code Inventory:** Vehicles live in `public/cars/<car-id>/car.json` + `public/cars/index.json` with inline `{ "en": "...", "es-ES": "..." }` localized fields (plain-string fallback supported).
- **360° Exterior Viewer:** Throttle frame preloading to 2 gentle streams; support manual arrow clicks + drag/swipe inertia (no auto-rotate), pinch/wheel zoom (`1×–3.5×`) + pan, frame-interpolated hotspots (dot center anchored directly at `(x%, y%)` with leftward label flip when `x > 60`), and `?edit=1` coordinate picker.
- **360° Interior Panorama:** Keep `Back to Exterior` and `Gyroscope` buttons at `z-[120]` above Photo Sphere Viewer's loader overlay, and preserve the automatic 2D equirectangular fallback for non-WebGL browsers.
- **Auto Interior Mode Detection & Upload Normalization:** Keep `src/utils/interiorModeDetector.ts` routing only genuine 2:1 equirectangular/GPano panoramas (`>= 1200 px`, sharp edges) to WebGL 360° + Gyroscope (`fisheye: false`, optional `bounds` clamping); route standard, multi-angle, or blurred-wing photos to the zero-distortion HD Cabin Explorer (cropping blurred wings at runtime), and allow multi-file interior uploads preserving natural aspect ratios (`WorkerUploadStudio` + `imageProcessor.ts`).
- **URL Routing & Scroll Reset:** Consume `?staff=1` once and immediately strip it from the address bar, never open Staff Portal when `?car=` is present (`src/utils/urlRouting.ts`), and reset `window.scrollTo(0, 0)` on view changes (`garage` / `showroom` / `staff`).
- **Python Video Extractor:** `scripts/process_car_video.py` uses OpenCV Laplacian-variance sharpest-frame burst selection with `ffmpeg` fallback, Pillow optimization, and `--scaffold`.
- **Additive D1 Migrations:** Apply D1 schema and inventory/seed updates strictly via new additive migration files in `migrations/`; never modify already-applied migrations.
- **Brevo v3 Magic Links & Worker Test Boundary:** Prefer Brevo v3 REST API keys starting with `xkeysib-` (`BREVO_API_KEY` + `BREVO_SENDER_EMAIL`, never base64/SMTP tokens) with Resend fallback, and never import DOM/browser modules (`src/**`) inside `worker/__tests__/**` (`tsconfig.worker.json` excludes DOM globals).

## Deployment (Cloudflare Workers)
- Live URL: `https://car-showroom-360.fl400.workers.dev`
- Always deploy via `CLOUDFLARE_API_TOKEN="$CF_WORKERS_TOKEN" npx --yes wrangler deploy` reusing Worker name `car-showroom-360` with `"keep_vars": true` in `wrangler.jsonc`.
- Verify `npm test && npm run build` passes before pushing or deploying.
- **Cloudflare Workers Free Plan & R2 Cron:** Keep weekly R2 cleanup (`0 3 * * SUN`) using single-call batch `bucket.delete(keys)` (max 15 cars/run) to stay within the 50-subrequest Free plan limit.
- **Pre-Launch Email Guardrail:** Keep `info@madridocasion.es` removed from D1 `users` until explicit market launch approval.
