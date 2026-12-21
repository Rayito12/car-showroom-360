#!/usr/bin/env python3
"""
Generate 3 complete demo vehicles for the Interactive 360° Car Showroom:
  1. apex-gtr-coupe   (Obsidian Metallic GT Coupe)
  2. solaris-ev-suv   (Glacier Silver Electric Performance SUV)
  3. veloce-spider-rs (Crimson Metallic Roadster)

Each vehicle gets:
  - 48 studio-lit 3D-projected exterior turntable frames (frame_001.jpg .. frame_048.jpg)
  - Exact 3D->2D projected hotspot keyframes for car.json
  - Exact 3D->2D hero headlight coordinates for Grid & Wheel headlights-on effect
  - High-resolution 2:1 equirectangular interior panorama (cabin_360.jpg)
  - High-resolution detail inspection photos (engine.jpg, trunk.jpg, wheel.jpg, condition.jpg)
"""

from __future__ import annotations

import argparse
import json
import math
import re
import sys
from pathlib import Path
from typing import Dict, List, Optional, Tuple

from PIL import Image, ImageDraw, ImageFilter, ImageOps

try:
    import numpy as np  # type: ignore[import-not-found]
except ImportError:
    np = None  # type: ignore[assignment]

WIDTH = 1280
HEIGHT = 720
NUM_FRAMES = 48
CAR_ID_PATTERN = re.compile(r"^[a-z0-9](?:[a-z0-9_-]{0,126}[a-z0-9])?$")

Vec3 = Tuple[float, float, float]


def project_3d(pt: Vec3, angle_rad: float, w: int = WIDTH, h: int = HEIGHT) -> Tuple[float, float, float]:
    """Project a 3D car-local coordinate onto the 2D studio image plane."""
    if w <= 0 or h <= 0:
        raise ValueError(f"Projection dimensions must be positive (got {w}x{h}).")
    x, y, z = pt
    ca, sa = math.cos(angle_rad), math.sin(angle_rad)
    rx = x * ca - z * sa
    rz = x * sa + z * ca

    # Slight elevated studio camera pitch (~14 deg)
    cp, sp = math.cos(0.24), math.sin(0.24)
    ry = y * cp - rz * sp
    depth = max(0.1, rz * cp + y * sp + 6.15)

    scale = (min(w, h) * 0.96) / depth
    sx = w * 0.5 + rx * scale
    sy = h * 0.63 - ry * scale
    return sx, sy, depth


def shade_color(rgb: Tuple[int, int, int], factor: float) -> Tuple[int, int, int]:
    return (
        max(0, min(255, int(rgb[0] * factor))),
        max(0, min(255, int(rgb[1] * factor))),
        max(0, min(255, int(rgb[2] * factor))),
    )


def make_studio_background(accent_rgb: Tuple[int, int, int]) -> Image.Image:
    """Create a smooth radial dark luxury studio backdrop."""
    if np is None:
        grad = Image.radial_gradient("L")
        try:
            scaled = grad.resize((WIDTH, HEIGHT), Image.Resampling.BICUBIC)
            try:
                inverted = ImageOps.invert(scaled)
                try:
                    spot_rgb = ImageOps.colorize(inverted, black=(10, 13, 19), white=(44, 55, 75))
                    return spot_rgb
                finally:
                    inverted.close()
            finally:
                scaled.close()
        finally:
            grad.close()
    yy, xx = np.mgrid[0:HEIGHT, 0:WIDTH].astype(np.float32)
    nx = (xx - WIDTH * 0.5) / (WIDTH * 0.55)
    ny = (yy - HEIGHT * 0.34) / (HEIGHT * 0.58)
    dist = np.sqrt(nx * nx + ny * ny)
    spot = np.clip(1.0 - dist, 0.0, 1.0) ** 1.75

    # Floor horizon glow
    floor_mask = np.clip((yy - HEIGHT * 0.52) / (HEIGHT * 0.48), 0.0, 1.0)
    floor_spot = np.clip(1.0 - np.abs(xx - WIDTH * 0.5) / (WIDTH * 0.45), 0.0, 1.0) * floor_mask

    r = 10 + spot * 34 + floor_spot * (accent_rgb[0] * 0.08)
    g = 13 + spot * 42 + floor_spot * (accent_rgb[1] * 0.08)
    b = 19 + spot * 56 + floor_spot * (accent_rgb[2] * 0.08)

    arr = np.stack([np.clip(r, 0, 255), np.clip(g, 0, 255), np.clip(b, 0, 255)], axis=-1).astype(np.uint8)
    return Image.fromarray(arr)


def build_vehicle_mesh(
    style: str,
    body_rgb: Tuple[int, int, int],
    accent_rgb: Tuple[int, int, int],
) -> List[Tuple[List[Vec3], Tuple[int, int, int], Tuple[int, int, int]]]:
    """Return list of (3D polygon points, fill_rgb, stroke_rgb) for the chosen body style."""
    bw = 0.94 if style == "suv" else 0.90
    cw = 0.78 if style == "suv" else 0.72
    roof_h = 1.48 if style == "suv" else (1.08 if style == "roadster" else 1.24)
    belt_h = 0.92 if style == "suv" else 0.80
    rear_x = -2.08 if style == "suv" else -1.96
    roof_rear_x = -1.55 if style == "suv" else (-0.65 if style == "roadster" else -0.92)
    roof_front_x = 0.32 if style == "suv" else 0.22

    body_dark = shade_color(body_rgb, 0.72)
    body_mid = body_rgb
    body_hi = shade_color(body_rgb, 1.28)
    glass_rgb = (18, 28, 42)
    glass_hi = (36, 54, 78)
    trim_rgb = (20, 24, 32)
    stroke_soft = (110, 122, 140)
    stroke_accent = accent_rgb

    faces: List[Tuple[List[Vec3], Tuple[int, int, int], Tuple[int, int, int]]] = []

    # Side panels & side windows
    for side in (-1.0, 1.0):
        z = side * bw
        cz = side * cw
        faces.append((
            [
                (2.16, 0.28, z),
                (2.04, 0.64, z),
                (0.88, belt_h, z),
                (rear_x, belt_h + 0.06, z),
                (rear_x - 0.14, 0.42, z),
                (-1.86, 0.26, z),
            ],
            body_mid,
            stroke_accent,
        ))
        # Lower rocker skirt
        faces.append((
            [(1.75, 0.22, z * 1.01), (1.75, 0.32, z * 1.01), (-1.70, 0.32, z * 1.01), (-1.70, 0.22, z * 1.01)],
            trim_rgb,
            stroke_soft,
        ))
        # Side greenhouse glass
        faces.append((
            [
                (0.80, belt_h, z * 0.95),
                (roof_front_x, roof_h, cz),
                (roof_rear_x, roof_h - 0.02, cz),
                (rear_x + 0.38, belt_h + 0.05, z * 0.95),
            ],
            glass_rgb,
            (130, 155, 185),
        ))
        # Side mirror
        faces.append((
            [(0.72, belt_h + 0.04, z), (0.64, belt_h + 0.15, z + side * 0.17), (0.54, belt_h + 0.12, z + side * 0.15), (0.62, belt_h + 0.02, z)],
            body_hi,
            stroke_soft,
        ))

    # Hood
    faces.append((
        [(2.04, 0.64, -bw), (2.04, 0.64, bw), (0.88, belt_h, bw), (0.88, belt_h, -bw)],
        body_hi,
        stroke_soft,
    ))
    # Windshield
    faces.append((
        [(0.88, belt_h, -bw * 0.95), (0.88, belt_h, bw * 0.95), (roof_front_x, roof_h, cw), (roof_front_x, roof_h, -cw)],
        glass_hi,
        (160, 185, 215),
    ))
    # Roof (open tinted cabin top for roadster)
    faces.append((
        [(roof_front_x, roof_h, -cw), (roof_front_x, roof_h, cw), (roof_rear_x, roof_h - 0.02, cw), (roof_rear_x, roof_h - 0.02, -cw)],
        (24, 28, 36) if style == "roadster" else body_hi,
        stroke_soft,
    ))
    # Rear glass
    faces.append((
        [(roof_rear_x, roof_h - 0.02, -cw), (roof_rear_x, roof_h - 0.02, cw), (rear_x + 0.30, belt_h + 0.06, bw * 0.92), (rear_x + 0.30, belt_h + 0.06, -bw * 0.92)],
        glass_rgb,
        (130, 155, 185),
    ))
    # Trunk deck
    faces.append((
        [(rear_x + 0.30, belt_h + 0.06, -bw), (rear_x + 0.30, belt_h + 0.06, bw), (rear_x, belt_h + 0.06, bw), (rear_x, belt_h + 0.06, -bw)],
        body_hi,
        stroke_soft,
    ))
    # Front fascia & grille
    faces.append((
        [(2.16, 0.28, -bw), (2.16, 0.28, bw), (2.04, 0.64, bw), (2.04, 0.64, -bw)],
        body_dark,
        stroke_soft,
    ))
    faces.append((
        [(2.15, 0.34, -0.44), (2.15, 0.34, 0.44), (2.11, 0.52, 0.40), (2.11, 0.52, -0.40)],
        (12, 14, 18),
        (75, 85, 100),
    ))
    # Front LED Headlights (left & right)
    faces.append((
        [(2.10, 0.52, 0.48), (2.10, 0.52, 0.85), (2.06, 0.60, 0.82), (2.06, 0.60, 0.48)],
        (235, 244, 255),
        (254, 240, 138),
    ))
    faces.append((
        [(2.10, 0.52, -0.85), (2.10, 0.52, -0.48), (2.06, 0.60, -0.48), (2.06, 0.60, -0.82)],
        (235, 244, 255),
        (254, 240, 138),
    ))
    # Rear fascia & full-width red LED lightbar
    faces.append((
        [(rear_x - 0.14, 0.42, -bw), (rear_x - 0.14, 0.42, bw), (rear_x, belt_h + 0.06, bw), (rear_x, belt_h + 0.06, -bw)],
        body_dark,
        stroke_soft,
    ))
    faces.append((
        [(rear_x - 0.05, 0.66, -0.82), (rear_x - 0.05, 0.66, 0.82), (rear_x - 0.02, 0.74, 0.82), (rear_x - 0.02, 0.74, -0.82)],
        (239, 68, 68),
        (252, 165, 165),
    ))

    # 4 Multi-spoke wheels with brake calipers
    wheel_r = 0.38 if style == "suv" else 0.34
    wheel_coords = [
        (1.34, wheel_r, bw + 0.02),
        (1.34, wheel_r, -(bw + 0.02)),
        (-1.30, wheel_r, bw + 0.02),
        (-1.30, wheel_r, -(bw + 0.02)),
    ]
    for wx, wy, wz in wheel_coords:
        tire: List[Vec3] = []
        rim: List[Vec3] = []
        caliper: List[Vec3] = []
        out_off = 0.025 if wz > 0 else -0.025
        for i in range(18):
            a = (i / 18.0) * math.tau
            tire.append((wx + math.cos(a) * wheel_r, wy + math.sin(a) * wheel_r, wz))
            rim.append((wx + math.cos(a) * (wheel_r * 0.66), wy + math.sin(a) * (wheel_r * 0.66), wz + out_off))
        for i in range(6):
            a = -0.5 + (i / 5.0) * 1.0
            caliper.append((wx + math.cos(a) * (wheel_r * 0.46), wy + math.sin(a) * (wheel_r * 0.46), wz + out_off * 0.9))
        faces.append((tire, (12, 14, 18), (65, 72, 84)))
        faces.append((rim, (165, 175, 190), accent_rgb))
        faces.append((caliper, accent_rgb, (255, 255, 255)))

    return faces


def render_frame(
    bg: Image.Image,
    faces: List[Tuple[List[Vec3], Tuple[int, int, int], Tuple[int, int, int]]],
    accent_rgb: Tuple[int, int, int],
    angle_rad: float,
) -> Image.Image:
    img = bg.copy()
    if img.mode != "RGB":
        converted = img.convert("RGB")
        img.close()
        img = converted
    draw = ImageDraw.Draw(img, "RGBA")

    # Studio turntable rings
    for radius, alpha, width in ((2.85, 70, 2), (2.45, 35, 1)):
        pts = [project_3d((math.cos(i / 64 * math.tau) * radius, 0.0, math.sin(i / 64 * math.tau) * radius), angle_rad)[:2] for i in range(64)]
        if len(pts) >= 3:
            draw.polygon(pts, outline=(accent_rgb[0], accent_rgb[1], accent_rgb[2], alpha), width=width)

    # Soft ground contact shadow
    shadow_layer = Image.new("RGBA", (WIDTH, HEIGHT), (0, 0, 0, 0))
    blurred_shadow: Optional[Image.Image] = None
    try:
        sdraw = ImageDraw.Draw(shadow_layer)
        sh_pts = [project_3d((math.cos(i / 36 * math.tau) * 2.25, 0.01, math.sin(i / 36 * math.tau) * 1.12), angle_rad)[:2] for i in range(36)]
        if len(sh_pts) >= 3:
            sdraw.polygon(sh_pts, fill=(0, 0, 0, 155))
        blurred_shadow = shadow_layer.filter(ImageFilter.GaussianBlur(radius=18))
        img.paste(blurred_shadow, (0, 0), blurred_shadow)
    finally:
        if blurred_shadow is not None:
            blurred_shadow.close()
        shadow_layer.close()

    draw = ImageDraw.Draw(img, "RGBA")

    # Sort faces back-to-front (painter's algorithm)
    projected = []
    for pts3d, fill, stroke in faces:
        if not pts3d:
            continue
        p = [project_3d(pt, angle_rad) for pt in pts3d]
        avg_z = sum(pt[2] for pt in p) / len(p)
        projected.append((avg_z, [(pt[0], pt[1]) for pt in p], fill, stroke))

    projected.sort(key=lambda item: item[0], reverse=True)
    for _, pts2d, fill, stroke in projected:
        if len(pts2d) >= 3:
            draw.polygon(pts2d, fill=fill, outline=stroke)

    return img


def compute_keyframes(pos: Vec3, num_frames: int = NUM_FRAMES) -> Dict[str, List[float]]:
    """Compute exact 2D percentage keyframes for visible frames."""
    if num_frames < 1:
        raise ValueError(f"num_frames must be >= 1 (got {num_frames}).")
    keyframes: Dict[str, List[float]] = {}
    for idx in range(num_frames):
        frame_num = idx + 1
        # Frame 1 starts at front-3/4 angle (0.58 rad) so hero thumbnail shows both headlights!
        angle = 0.58 + (idx / num_frames) * math.tau
        sx, sy, depth = project_3d(pos, angle)
        center_depth = project_3d((0.0, 0.6, 0.0), angle)[2]
        if depth <= center_depth + 0.72:
            keyframes[str(frame_num)] = [
                round((sx / WIDTH) * 100.0, 2),
                round((sy / HEIGHT) * 100.0, 2),
            ]
    return keyframes


def _to_rgb_opaque(img: Image.Image, bg_rgb: Tuple[int, int, int] = (10, 13, 19)) -> Image.Image:
    """Safely flatten RGBA/LA/transparent images onto a dark studio backdrop for JPEG output."""
    if img.mode == "RGB":
        return img.copy()
    if img.mode in ("RGBA", "LA") or (img.mode == "P" and "transparency" in img.info):
        rgba = img.convert("RGBA")
        try:
            bg = Image.new("RGBA", rgba.size, (*bg_rgb, 255))
            try:
                composited = Image.alpha_composite(bg, rgba)
                try:
                    return composited.convert("RGB")
                finally:
                    composited.close()
            finally:
                bg.close()
        finally:
            rgba.close()
    return img.convert("RGB")


def prepare_equirectangular(src: Path, dst: Path) -> None:
    """Convert generated interior panorama to crisp 2:1 equirectangular (2048x1024)."""
    dst.parent.mkdir(parents=True, exist_ok=True)
    with Image.open(src) as opened:
        transposed = ImageOps.exif_transpose(opened)
        rgb = _to_rgb_opaque(transposed)
        if transposed is not opened:
            transposed.close()
        try:
            resized = rgb.resize((2048, 1024), Image.Resampling.LANCZOS)
            try:
                resized.save(dst, "JPEG", quality=88, optimize=True)
            finally:
                resized.close()
        finally:
            rgb.close()


def prepare_detail_photo(src: Path, dst: Path) -> None:
    dst.parent.mkdir(parents=True, exist_ok=True)
    with Image.open(src) as opened:
        transposed = ImageOps.exif_transpose(opened)
        rgb = _to_rgb_opaque(transposed)
        if transposed is not opened:
            transposed.close()
        try:
            rgb.thumbnail((1600, 1000), Image.Resampling.LANCZOS)
            rgb.save(dst, "JPEG", quality=88, optimize=True)
        finally:
            rgb.close()


def _write_studio_placeholder(dst: Path, size: Tuple[int, int], accent_rgb: Tuple[int, int, int]) -> None:
    """Create a dark studio fallback JPEG when an optional demo source image is absent."""
    dst.parent.mkdir(parents=True, exist_ok=True)
    w, h = size
    img = Image.new("RGB", (w, h), (10, 13, 19))
    try:
        draw = ImageDraw.Draw(img, "RGBA")
        draw.ellipse(
            [int(w * 0.12), int(h * 0.14), int(w * 0.88), int(h * 0.86)],
            outline=(accent_rgb[0], accent_rgb[1], accent_rgb[2], 70),
            width=3,
        )
        draw.line([(0, int(h * 0.62)), (w, int(h * 0.62))], fill=(accent_rgb[0], accent_rgb[1], accent_rgb[2], 45), width=2)
        img.save(dst, "JPEG", quality=84, optimize=True)
    finally:
        img.close()


def _resolve_safe_car_dir(cars_root: Path, car_id: str) -> Path:
    if not CAR_ID_PATTERN.fullmatch(car_id):
        raise ValueError(f"Invalid vehicle id {car_id!r}")
    root_resolved = cars_root.resolve()
    car_resolved = (root_resolved / car_id).resolve()
    if not car_resolved.is_relative_to(root_resolved) or car_resolved == root_resolved:
        raise ValueError(f"Unsafe vehicle directory outside {root_resolved}: {car_resolved}")
    return car_resolved


def main() -> int:
    parser = argparse.ArgumentParser(description="Generate demo vehicle 360° assets and JSON configs.")
    parser.add_argument("--repo-root", type=Path, required=True)
    parser.add_argument("--artifact-dir", type=Path, required=True)
    args = parser.parse_args()

    if not args.repo_root.exists() or not args.repo_root.is_dir():
        print(f"Error: --repo-root does not exist or is not a directory: {args.repo_root}", file=sys.stderr)
        return 1
    if not args.artifact_dir.exists() or not args.artifact_dir.is_dir():
        print(f"Error: --artifact-dir does not exist or is not a directory: {args.artifact_dir}", file=sys.stderr)
        return 1

    cars_root = (args.repo_root / "public" / "cars").resolve()
    cars_root.mkdir(parents=True, exist_ok=True)
    artifact_root = args.artifact_dir.resolve()

    # Locate generated AI images from artifact dir (restrict to regular files inside artifact_dir)
    def find_latest(prefix: str) -> Optional[Path]:
        candidates: List[Path] = []
        for ext in ("jpg", "jpeg", "png", "webp"):
            for match in args.artifact_dir.glob(f"{prefix}*.{ext}"):
                try:
                    resolved = match.resolve()
                except OSError:
                    continue
                if resolved.is_relative_to(artifact_root) and resolved.is_file():
                    candidates.append(resolved)
        candidates.sort()
        return candidates[-1] if candidates else None

    cabin_src = find_latest("demo_cabin_360")
    engine_src = find_latest("demo_engine_bay")
    trunk_src = find_latest("demo_trunk_space")
    wheel_src = find_latest("demo_wheel_brake")
    cond_src = find_latest("demo_condition_paint")

    vehicles = [
        {
            "id": "apex-gtr-coupe",
            "make": "Apex",
            "model": "GT-R Studio Coupe",
            "year": 2025,
            "trim": "Carbon Performance",
            "priceEur": 74900,
            "mileageKm": 14200,
            "powerHp": 410,
            "drivetrain": {"en": "Rear-Wheel Drive (RWD)", "es-ES": "Tracción trasera (RWD)"},
            "weightKg": 1580,
            "transmission": {"en": "8-Speed Dual-Clutch", "es-ES": "Automático doble embrague 8 vel."},
            "fuel": {"en": "Plug-in Hybrid", "es-ES": "Híbrido enchufable"},
            "color": {"en": "Obsidian Metallic", "es-ES": "Negro Obsidiana Metalizado"},
            "colorHex": "#1F2937",
            "location": "Madrid, España",
            "summary": {
                "en": "Single-owner Obsidian Metallic GT coupe with full official dealership history, carbon-ceramic brakes, and Alcantara sport interior.",
                "es-ES": "Coupé GT de único propietario en Negro Obsidiana Metalizado con historial oficial completo, frenos carbocerámicos e interior deportivo en Alcantara.",
            },
            "style": "coupe",
            "body_rgb": (36, 46, 62),
            "accent_rgb": (229, 169, 60),
        },
        {
            "id": "solaris-ev-suv",
            "make": "Solaris",
            "model": "E-Cross GT AWD",
            "year": 2025,
            "trim": "Dual Motor Long Range",
            "priceEur": 68400,
            "mileageKm": 6800,
            "powerHp": 520,
            "drivetrain": {"en": "Dual-Motor AWD (4x4)", "es-ES": "Tracción total dual (AWD)"},
            "weightKg": 2140,
            "transmission": {"en": "Single-Speed AWD", "es-ES": "Automático tracción total"},
            "fuel": {"en": "100% Electric (610 km WLTP)", "es-ES": "100% Eléctrico (610 km WLTP)"},
            "color": {"en": "Glacier Silver Metallic", "es-ES": "Plata Glaciar Metalizado"},
            "colorHex": "#94A3B8",
            "location": "Barcelona, España",
            "summary": {
                "en": "Demonstrator electric performance SUV in Glacier Silver with panoramic glass roof, air suspension, and 270 kW ultra-fast charging.",
                "es-ES": "SUV eléctrico de altas prestaciones en Plata Glaciar con techo panorámico, suspensión neumática y carga ultrarrápida de 270 kW.",
            },
            "style": "suv",
            "body_rgb": (106, 118, 134),
            "accent_rgb": (56, 189, 248),
        },
        {
            "id": "veloce-spider-rs",
            "make": "Veloce",
            "model": "Spider RS V8",
            "year": 2024,
            "trim": "Atelier Edition",
            "priceEur": 92500,
            "mileageKm": 9450,
            "powerHp": 495,
            "drivetrain": {"en": "Rear-Wheel Drive (RWD)", "es-ES": "Tracción trasera (RWD)"},
            "weightKg": 1465,
            "transmission": {"en": "7-Speed PDK Automatic", "es-ES": "Automático secuencial 7 vel."},
            "fuel": {"en": "Petrol V8", "es-ES": "Gasolina V8"},
            "color": {"en": "Crimson Metallic", "es-ES": "Rojo Carmesí Metalizado"},
            "colorHex": "#991B1B",
            "location": "Valencia, España",
            "summary": {
                "en": "Collector-grade Crimson Metallic V8 roadster with titanium exhaust, forged 20-inch wheels, and zero track use.",
                "es-ES": "Roadster V8 en Rojo Carmesí Metalizado de colección con escape de titanio, llantas forjadas de 20 pulgadas y mantenimiento al día.",
            },
            "style": "roadster",
            "body_rgb": (132, 32, 38),
            "accent_rgb": (245, 158, 11),
        },
    ]

    index_ids: List[str] = []
    try:
        for v in vehicles:
            car_id = str(v["id"])
            index_ids.append(car_id)
            car_dir = _resolve_safe_car_dir(cars_root, car_id)
            ext_dir = car_dir / "exterior"
            ext_dir.mkdir(parents=True, exist_ok=True)

            bg = make_studio_background(v["accent_rgb"])
            try:
                faces = build_vehicle_mesh(v["style"], v["body_rgb"], v["accent_rgb"])

                print(f"Rendering {NUM_FRAMES} frames for {car_id}...")
                for idx in range(NUM_FRAMES):
                    angle = 0.58 + (idx / NUM_FRAMES) * math.tau
                    frame_img = render_frame(bg, faces, v["accent_rgb"], angle)
                    try:
                        if frame_img.mode != "RGB":
                            rgb_frame = _to_rgb_opaque(frame_img)
                            try:
                                rgb_frame.save(ext_dir / f"frame_{idx + 1:03d}.jpg", "JPEG", quality=86, optimize=True)
                            finally:
                                rgb_frame.close()
                        else:
                            frame_img.save(ext_dir / f"frame_{idx + 1:03d}.jpg", "JPEG", quality=86, optimize=True)
                    finally:
                        frame_img.close()
            finally:
                bg.close()

            # Copy/prepare high-res interior panorama and detail photos (with fallback placeholders)
            cabin_dst = car_dir / "interior" / "cabin_360.jpg"
            if cabin_src:
                prepare_equirectangular(cabin_src, cabin_dst)
            else:
                print(f"Warning: demo_cabin_360 not found in {args.artifact_dir}; writing fallback panorama for {car_id}.", file=sys.stderr)
                _write_studio_placeholder(cabin_dst, (2048, 1024), v["accent_rgb"])

            detail_sources = [
                (engine_src, "demo_engine_bay", car_dir / "details" / "engine.jpg"),
                (trunk_src, "demo_trunk_space", car_dir / "details" / "trunk.jpg"),
                (wheel_src, "demo_wheel_brake", car_dir / "details" / "wheel.jpg"),
                (cond_src, "demo_condition_paint", car_dir / "details" / "condition.jpg"),
            ]
            for src_path, prefix_name, dst_path in detail_sources:
                if src_path:
                    prepare_detail_photo(src_path, dst_path)
                else:
                    print(f"Warning: {prefix_name} not found in {args.artifact_dir}; writing fallback detail image {dst_path.name}.", file=sys.stderr)
                    _write_studio_placeholder(dst_path, (1600, 1000), v["accent_rgb"])

            # Compute exact headlight coordinates on Frame 1 (hero frame at 0.58 rad)
            hl_left = project_3d((2.08, 0.56, 0.66), 0.58)
            hl_right = project_3d((2.08, 0.56, -0.66), 0.58)

            car_json = {
                "id": car_id,
                "status": "active",
                "make": v["make"],
                "model": v["model"],
                "year": v["year"],
                "trim": v["trim"],
                "priceEur": v["priceEur"],
                "mileageKm": v["mileageKm"],
                "powerHp": v["powerHp"],
                "drivetrain": v["drivetrain"],
                "weightKg": v["weightKg"],
                "transmission": v["transmission"],
                "fuel": v["fuel"],
                "color": v["color"],
                "colorHex": v["colorHex"],
                "location": v["location"],
                "summary": v["summary"],
                "heroFrame": f"/cars/{car_id}/exterior/frame_001.jpg",
                "headlights": [
                    {"x": round((hl_left[0] / WIDTH) * 100.0, 2), "y": round((hl_left[1] / HEIGHT) * 100.0, 2)},
                    {"x": round((hl_right[0] / WIDTH) * 100.0, 2), "y": round((hl_right[1] / HEIGHT) * 100.0, 2)},
                ],
                "exterior": {
                    "frameCount": NUM_FRAMES,
                    "framePattern": f"/cars/{car_id}/exterior/frame_{{index}}.jpg",
                    "initialFrame": 1,
                    "padLength": 3,
                },
                "hotspots": [
                    {
                        "id": "interior-cabin",
                        "type": "interior",
                        "category": "interior",
                        "mode": "tracked",
                        "title": {"en": "Interior Cabin 360°", "es-ES": "Habitáculo Interior 360°"},
                        "description": {
                            "en": "Step inside the full interactive 360° panoramic cabin.",
                            "es-ES": "Entra en la vista panorámica 360° interactiva del habitáculo.",
                        },
                        "keyframes": compute_keyframes((0.05, 0.96, 0.88)),
                    },
                    {
                        "id": "engine-bay",
                        "type": "detail",
                        "category": "engine",
                        "mode": "tracked",
                        "title": {"en": "Engine Bay / Under Hood", "es-ES": "Capó / Vano Motor"},
                        "description": {
                            "en": "Spotless engine compartment with full official dealership maintenance records, fresh fluids, and zero leaks detected during our 150-point inspection.",
                            "es-ES": "Vano motor impecable con todas las revisiones oficiales al día, líquidos recién cambiados y cero fugas tras nuestra inspección de 150 puntos.",
                        },
                        "image": f"/cars/{car_id}/details/engine.jpg",
                        "specs": [
                            {"label": {"en": "Power", "es-ES": "Potencia"}, "value": {"en": f"{v['powerHp']} HP", "es-ES": f"{v['powerHp']} CV"}},
                            {"label": {"en": "Service History", "es-ES": "Historial"}, "value": {"en": "100% Official Dealer", "es-ES": "100% Servicio Oficial"}},
                        ],
                        "keyframes": compute_keyframes((1.55, 0.74, 0.0)),
                    },
                    {
                        "id": "wheel-brake",
                        "type": "detail",
                        "category": "wheel",
                        "mode": "tracked",
                        "title": {"en": "Wheel & Brake Detail", "es-ES": "Llantas y Frenos"},
                        "description": {
                            "en": "20-inch forged satin alloy wheels paired with 6-piston ceramic calipers and Michelin Pilot Sport 4S tires at 85% remaining tread.",
                            "es-ES": "Llantas forjadas de 20 pulgadas en acabado satinado con pinzas cerámicas de 6 pistones y neumáticos Michelin Pilot Sport 4S al 85% de vida útil.",
                        },
                        "image": f"/cars/{car_id}/details/wheel.jpg",
                        "specs": [
                            {"label": {"en": "Wheel Size", "es-ES": "Medida"}, "value": {"en": "20\" Forged", "es-ES": "20\" Forjadas"}},
                            {"label": {"en": "Tread Remaining", "es-ES": "Dibujo restante"}, "value": "85% (6.8 mm)"},
                        ],
                        "keyframes": compute_keyframes((1.34, 0.36, 0.94)),
                    },
                    {
                        "id": "trunk-space",
                        "type": "detail",
                        "category": "trunk",
                        "mode": "tracked",
                        "title": {"en": "Trunk Space", "es-ES": "Maletero"},
                        "description": {
                            "en": "Hands-free electric tailgate opening to a clean, carpeted 420-litre luggage bay with 40/20/40 folding rear backrests.",
                            "es-ES": "Portón eléctrico manos libres con acceso a un maletero impecable de 420 litros y respaldos traseros abatibles 40/20/40.",
                        },
                        "image": f"/cars/{car_id}/details/trunk.jpg",
                        "specs": [
                            {"label": {"en": "Capacity", "es-ES": "Capacidad"}, "value": "420 L"},
                            {"label": {"en": "Tailgate", "es-ES": "Portón"}, "value": {"en": "Power Hands-Free", "es-ES": "Eléctrico manos libres"}},
                        ],
                        "keyframes": compute_keyframes((-1.78, 0.84, 0.0)),
                    },
                    {
                        "id": "condition-note",
                        "type": "condition",
                        "category": "condition",
                        "severity": "minor",
                        "mode": "tracked",
                        "title": {"en": "Condition Note — Front Lip", "es-ES": "Nota de Estado — Paragolpes"},
                        "description": {
                            "en": "Full transparency: minor 3 mm stone chip on the lower front bumper edge, professionally touched up and sealed with clearcoat.",
                            "es-ES": "Transparencia total: pequeño chinazo de 3 mm en el borde inferior del paragolpes delantero, retocado y sellado profesionalmente.",
                        },
                        "image": f"/cars/{car_id}/details/condition.jpg",
                        "keyframes": compute_keyframes((2.08, 0.34, 0.35)),
                    },
                ],
                "interior": {
                    "panoramaUrl": f"/cars/{car_id}/interior/cabin_360.jpg",
                    "defaultYaw": 0.0,
                    "defaultPitch": -0.05,
                    "hotspots": [
                        {
                            "id": "int-odometer",
                            "yaw": -0.18,
                            "pitch": -0.10,
                            "title": {"en": "Digital Cluster & Odometer", "es-ES": "Cuadro Digital y Kilometraje"},
                            "description": {
                                "en": f"12.3-inch configurable OLED cluster displaying {v['mileageKm']:,} verified kilometres with zero warning codes.",
                                "es-ES": f"Cuadro OLED configurable de 12,3 pulgadas mostrando {v['mileageKm']:,} km certificados sin avisos ni fallos.",
                            },
                        },
                        {
                            "id": "int-infotainment",
                            "yaw": 0.22,
                            "pitch": -0.08,
                            "title": {"en": "Infotainment & Navigation", "es-ES": "Infoentretenimiento y Navegación"},
                            "description": {
                                "en": "14-inch HD touchscreen with wireless Apple CarPlay, Android Auto, real-time European traffic, and 360° surround cameras.",
                                "es-ES": "Pantalla táctil HD de 14 pulgadas con Apple CarPlay y Android Auto inalámbricos, tráfico europeo en tiempo real y cámaras 360°.",
                            },
                        },
                        {
                            "id": "int-seats",
                            "yaw": 2.95,
                            "pitch": -0.18,
                            "title": {"en": "Rear Seats & Upholstery", "es-ES": "Plazas Traseras y Tapicería"},
                            "description": {
                                "en": "Unmarked Nappa leather and Alcantara upholstery with ISOFIX anchors and dual-zone rear climate vents.",
                                "es-ES": "Tapicería impecable en cuero Nappa y Alcantara con anclajes ISOFIX y salidas de climatización traseras.",
                            },
                        },
                        {
                            "id": "int-sunroof",
                            "yaw": 0.05,
                            "pitch": 0.72,
                            "title": {"en": "Panoramic Glass Roof", "es-ES": "Techo Panorámico de Cristal"},
                            "description": {
                                "en": "Acoustic UV-tinted panoramic glass roof with electric sunshade.",
                                "es-ES": "Techo panorámico de cristal acústico con filtro UV y cortinilla eléctrica.",
                            },
                        },
                    ],
                },
            }

            (car_dir / "car.json").write_text(json.dumps(car_json, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")

        (cars_root / "index.json").write_text(json.dumps({"cars": index_ids}, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
        print(f"Done! Generated {len(index_ids)} complete demo vehicles in {cars_root}")
        return 0
    except Exception as exc:
        print(f"Error generating demo assets: {exc}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
