# APEX 360° — Interactive Car Showroom

A mobile-friendly, production-ready **Interactive 360° Car Showroom** built with **Vite + React + TypeScript + Tailwind CSS + Photo Sphere Viewer**, paired with a local Python walkaround video-to-spin frame extractor (`scripts/process_car_video.py`).

## Features
- **Gran Turismo-Style Garage Selector**:
  - **Wheel Mode (3-Car Turntable)**: Displays the selected center vehicle flanked by the previous and next vehicles with swipe, click, and `←` / `→` keyboard controls, full specs (including **car color**), and real vehicle imagery.
  - **Grid Mode (Headlights ON)**: Selecting a vehicle highlights its studio card and ignites animated LED headlights & volumetric light beams directly over the car's headlights.
- **Exterior 360° Orbit Spin Viewer**: Smooth drag/swipe with momentum inertia, auto-rotate toggle, progressive frame preloading, pinch/wheel zoom-in inspection (`1×–3.5×`) + pan, and frame-tracked pulsing hotspots.
- **360° Interior Panorama Viewer**: Powered by `@photo-sphere-viewer/core`, supporting drag-to-look, pinch/wheel zoom, mobile gyroscope toggle, localized interior markers, and a persistent **Back to Exterior** button.
- **Bilingual EN / ES (España)**: Instant toggle between English and Castilian Spanish (`es-ES`) persisted in `localStorage` and `?lang=es` / `?lang=en`.
- **Discreet Worker Upload Studio (Checklist Mode)**: Accessible via the subtle **Staff Portal** link in the footer (or `Ctrl+Shift+U` / `?staff=1`). Guides staff through every required photo category from **Device** or **Google Drive / Cloud Links**, immediately previews the real car on the Wheel & Grid, and exports a ready-to-drop `.zip` package.
- **Zero-Code Inventory**: Drop any vehicle folder into `public/cars/<car-id>/` and add its ID to `public/cars/index.json`.

---

## Quick Start

```bash
npm install
npm run dev
```

Run tests and production build:
```bash
npm test
npm run build
```

---

## Extracting 48 Spin Frames from a Walkaround Video

Install the Python dependencies once:
```bash
pip install -r scripts/requirements.txt
```

Run the extractor on any walkaround `.mp4` / `.mov` video:
```bash
python3 scripts/process_car_video.py \
  --video walkaround.mp4 \
  --car-id porsche-911-carrera \
  --frames 48 \
  --width 1920 \
  --format jpg \
  --quality 85 \
  --scaffold
```

What this does:
1. Samples a burst window around each of the 48 evenly spaced timestamps and selects the **sharpest frame** (using OpenCV Laplacian variance, with automatic `ffmpeg` fallback).
2. Resizes and optimizes each frame into `public/cars/<car-id>/exterior/frame_001.jpg` … `frame_048.jpg`.
3. With `--scaffold`, creates a starter bilingual `public/cars/<car-id>/car.json` and registers `<car-id>` in `public/cars/index.json`.

---

## Adding a Real Vehicle Manually (Zero Code Edits)

1. Place your vehicle assets in `public/cars/<car-id>/`:
   - `exterior/frame_001.jpg` … `frame_048.jpg`
   - `interior/cabin_360.jpg` (2:1 equirectangular panorama)
   - `details/engine.jpg`, `details/trunk.jpg`, `details/wheel.jpg`, `details/condition.jpg`
   - `car.json` (bilingual specs, color, headlight coordinates, and hotspots)
2. Add `"<car-id>"` to `public/cars/index.json`.
3. **Pro tip — Hotspot Coordinate Picker**: Open the 360° exterior view with `?edit=1` in the URL and click anywhere on the car to copy the exact `"<frame>": [xPct, yPct]` keyframe coordinates straight into `car.json`.
