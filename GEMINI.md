# APEX 360° Car Showroom — Project Rules (`GEMINI.md`)

## Product & UX Rules
- **Minimal Customer Header:** Show only the brand logo and `EN | ES` (Spain, `es-ES`) language toggle in the top header. Do **not** add "360° Showroom" or "Worker Upload" tabs to customer navigation.
- **Showroom Entry:** Customers enter the 360° Exterior/Interior viewer exclusively by clicking **Inspect in 360°** from the Garage.
- **Discreet Staff Portal:** Keep the Worker Upload Studio hidden from normal customer flow; expose it only via the subtle footer **Staff Portal / Acceso Personal** link, `Ctrl+Shift+U`, or `?staff=1`.
- **Garage Selector:** Support both **Gran Turismo 3-Car Wheel Mode** (previous, selected center, next visible simultaneously) and **Grid Mode** (selecting a car highlights it and ignites its headlights ON). Always render the vehicle's **real uploaded exterior image** (`heroFrame`) on both Wheel and Grid.
- **Contextual Technical Specs:** Keep the initial Garage view clutter-free; display technical specs (**Power**, **Drivetrain**, **Weight**, **Color with swatch**, Mileage, Fuel, Gearbox, Location) in the contextual side-pane when a vehicle is selected or toggled.
- **Worker Upload Checklist:** Enforce category-by-category photo checklist (Exterior 360°, Interior 360°, Engine Bay, Trunk, Wheels & Brakes, optional Condition Note) with both **Upload from Device** and **Google Drive / Cloud URL** import.

## Visual & Motion Guidelines (Gran Turismo 7 Museum Aesthetic)
- **Monochromatic Studio Palette:** Use neutral obsidian/graphite/white surfaces (`#09090b`, `#111215`, `border-white/10`) so each car's paint color pops.
- **Lighting & Reflections:** Neutral overhead softbox highlights, subtle floor reflection line, and crisp `6000K` white Xenon/LED headlight flares + floor beam wash.
- **Typography & Motion:** Clean sans-serif with generous letter-spacing (`tracking-[0.14em..0.26em]`), `font-light` titles, and weighted `cubic-bezier(0.22, 1, 0.36, 1)` transitions.

## Architecture & Technical Guardrails
- **Zero-Code Inventory:** Vehicles live in `public/cars/<car-id>/car.json` + `public/cars/index.json` with inline `{ "en": "...", "es-ES": "..." }` localized fields (plain-string fallback supported).
- **360° Exterior Viewer:** Throttle frame preloading to 2 gentle streams; support drag/swipe inertia, auto-rotate, pinch/wheel zoom (`1×–3.5×`) + pan, frame-interpolated hotspots, and `?edit=1` coordinate picker.
- **360° Interior Panorama:** Keep `Back to Exterior` and `Gyroscope` buttons at `z-[120]` above Photo Sphere Viewer's loader overlay, and preserve the automatic 2D equirectangular fallback for non-WebGL browsers.
- **Scroll Reset:** Reset `window.scrollTo(0, 0)` on view changes (`garage` / `showroom` / `staff`).
- **Python Video Extractor:** `scripts/process_car_video.py` uses OpenCV Laplacian-variance sharpest-frame burst selection with `ffmpeg` fallback, Pillow optimization, and `--scaffold`.

## Deployment (Cloudflare Workers)
- Live URL: `https://car-showroom-360.fl400.workers.dev`
- Always deploy via `CLOUDFLARE_API_TOKEN="$CF_WORKERS_TOKEN" npx --yes wrangler deploy` reusing Worker name `car-showroom-360` with `"keep_vars": true` in `wrangler.jsonc`.
- Verify `npm test && npm run build` passes before pushing or deploying.
