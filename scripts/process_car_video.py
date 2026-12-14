#!/usr/bin/env python3
"""
Local Video-to-Spin Frame Extractor for APEX 360° Car Showroom.

Extracts N evenly spaced, sharpest frames from a walkaround video, resizes and
optimizes them for fast web loading (JPEG or WebP), writes them directly into:
    public/cars/<car-id>/exterior/frame_001.<ext> ... frame_048.<ext>

Optional --scaffold flag creates a starter bilingual (EN / ES-ES) car.json and
registers <car-id> inside public/cars/index.json with zero code edits.

Example:
    python3 scripts/process_car_video.py \
        --video walkaround.mp4 \
        --car-id porsche-911-carrera \
        --frames 48 \
        --width 1920 \
        --format jpg \
        --quality 85 \
        --scaffold
"""

from __future__ import annotations

import argparse
import json
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path
from typing import List

import cv2
import numpy as np
from PIL import Image


def sharpness_score(bgr_frame: np.ndarray) -> float:
    """Compute Laplacian variance sharpness score (higher = sharper)."""
    gray = cv2.cvtColor(bgr_frame, cv2.COLOR_BGR2GRAY)
    return float(cv2.Laplacian(gray, cv2.CV_64F).var())


def resize_and_save(bgr_frame: np.ndarray, out_path: Path, max_width: int, fmt: str, quality: int) -> None:
    rgb = cv2.cvtColor(bgr_frame, cv2.COLOR_BGR2RGB)
    img = Image.fromarray(rgb)
    if max_width > 0 and img.width > max_width:
        ratio = max_width / float(img.width)
        new_h = max(1, int(round(img.height * ratio)))
        img = img.resize((max_width, new_h), Image.Resampling.LANCZOS)

    out_path.parent.mkdir(parents=True, exist_ok=True)
    if fmt == "webp":
        img.save(out_path, format="WEBP", quality=quality, method=6)
    else:
        img.save(out_path, format="JPEG", quality=quality, optimize=True, progressive=True)


def extract_with_opencv(
    video_path: Path,
    exterior_dir: Path,
    num_frames: int,
    max_width: int,
    fmt: str,
    quality: int,
    burst_window: int,
) -> List[Path]:
    cap = cv2.VideoCapture(str(video_path))
    if not cap.isOpened():
        raise RuntimeError(f"OpenCV could not open video: {video_path}")

    total_frames = int(cap.get(cv2.CAP_PROP_FRAME_COUNT))
    if total_frames <= 0:
        # Fallback: count frames sequentially
        frames_buf: List[np.ndarray] = []
        while True:
            ok, frm = cap.read()
            if not ok:
                break
            frames_buf.append(frm)
        cap.release()
        if not frames_buf:
            raise RuntimeError("No readable frames found in video.")
        total_frames = len(frames_buf)
        saved: List[Path] = []
        indices = np.linspace(0, total_frames - 1, num_frames, dtype=int)
        for idx_out, center in enumerate(indices, start=1):
            half = max(0, burst_window // 2)
            lo = max(0, int(center) - half)
            hi = min(total_frames - 1, int(center) + half)
            best_frame = max(frames_buf[lo : hi + 1], key=sharpness_score)
            out_path = exterior_dir / f"frame_{idx_out:03d}.{fmt}"
            resize_and_save(best_frame, out_path, max_width, fmt, quality)
            saved.append(out_path)
        return saved

    targets = np.linspace(0, max(0, total_frames - 1), num_frames, dtype=int)
    half = max(0, burst_window // 2)
    saved_paths: List[Path] = []

    for idx_out, center in enumerate(targets, start=1):
        lo = max(0, int(center) - half)
        hi = min(total_frames - 1, int(center) + half)

        best_frame = None
        best_score = -1.0

        cap.set(cv2.CAP_PROP_POS_FRAMES, lo)
        for _ in range(lo, hi + 1):
            ok, frm = cap.read()
            if not ok or frm is None:
                break
            score = sharpness_score(frm)
            if score > best_score:
                best_score = score
                best_frame = frm

        if best_frame is None:
            cap.set(cv2.CAP_PROP_POS_FRAMES, int(center))
            ok, best_frame = cap.read()
            if not ok or best_frame is None:
                raise RuntimeError(f"Failed to read frame near index {center}")

        out_path = exterior_dir / f"frame_{idx_out:03d}.{fmt}"
        resize_and_save(best_frame, out_path, max_width, fmt, quality)
        saved_paths.append(out_path)
        print(f"  [{idx_out:02d}/{num_frames}] -> {out_path.name} (sharpness={best_score:.1f})")

    cap.release()
    return saved_paths


def extract_with_ffmpeg_fallback(
    video_path: Path,
    exterior_dir: Path,
    num_frames: int,
    max_width: int,
    fmt: str,
    quality: int,
) -> List[Path]:
    ffmpeg_bin = shutil.which("ffmpeg")
    if not ffmpeg_bin:
        raise RuntimeError("OpenCV failed and ffmpeg is not installed on PATH.")

    with tempfile.TemporaryDirectory() as tmp:
        tmp_dir = Path(tmp)
        cmd = [
            ffmpeg_bin,
            "-y",
            "-i",
            str(video_path),
            "-vf",
            f"scale='min({max_width},iw)':-2",
            str(tmp_dir / "raw_%05d.jpg"),
        ]
        subprocess.run(cmd, check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        raw_files = sorted(tmp_dir.glob("raw_*.jpg"))
        if not raw_files:
            raise RuntimeError("ffmpeg extracted zero frames.")

        picks = np.linspace(0, len(raw_files) - 1, num_frames, dtype=int)
        saved: List[Path] = []
        for idx_out, pick in enumerate(picks, start=1):
            out_path = exterior_dir / f"frame_{idx_out:03d}.{fmt}"
            with Image.open(raw_files[int(pick)]) as im:
                im = im.convert("RGB")
                if fmt == "webp":
                    im.save(out_path, format="WEBP", quality=quality, method=6)
                else:
                    im.save(out_path, format="JPEG", quality=quality, optimize=True, progressive=True)
            saved.append(out_path)
        return saved


def scaffold_car_config(output_root: Path, car_id: str, num_frames: int, fmt: str) -> None:
    car_dir = output_root / car_id
    (car_dir / "interior").mkdir(parents=True, exist_ok=True)
    (car_dir / "details").mkdir(parents=True, exist_ok=True)

    car_json_path = car_dir / "car.json"
    if not car_json_path.exists():
        title_model = car_id.replace("-", " ").title()
        starter = {
            "id": car_id,
            "make": title_model.split(" ")[0],
            "model": " ".join(title_model.split(" ")[1:]) or title_model,
            "year": 2025,
            "trim": "Showroom Edition",
            "priceEur": 49900,
            "mileageKm": 12000,
            "powerHp": 280,
            "transmission": {"en": "Automatic", "es-ES": "Automático"},
            "fuel": {"en": "Hybrid", "es-ES": "Híbrido"},
            "color": {"en": "Metallic Grey", "es-ES": "Gris Metalizado"},
            "colorHex": "#64748B",
            "location": "Madrid, España",
            "summary": {
                "en": "Update this description inside car.json.",
                "es-ES": "Actualiza esta descripción dentro de car.json.",
            },
            "heroFrame": f"/cars/{car_id}/exterior/frame_001.{fmt}",
            "headlights": [{"x": 64, "y": 58}, {"x": 36, "y": 58}],
            "exterior": {
                "frameCount": num_frames,
                "framePattern": f"/cars/{car_id}/exterior/frame_{{index}}.{fmt}",
                "initialFrame": 1,
                "padLength": 3,
            },
            "hotspots": [
                {
                    "id": "interior-cabin",
                    "type": "interior",
                    "category": "interior",
                    "mode": "pinned",
                    "position": [52, 42],
                    "title": {"en": "Interior Cabin 360°", "es-ES": "Habitáculo Interior 360°"},
                    "description": {
                        "en": "Enter the 360° interior cabin view.",
                        "es-ES": "Entra en la vista 360° del habitáculo.",
                    },
                }
            ],
            "interior": {
                "panoramaUrl": f"/cars/{car_id}/interior/cabin_360.jpg",
                "defaultYaw": 0.0,
                "defaultPitch": -0.05,
                "hotspots": [
                    {
                        "id": "int-dash",
                        "yaw": 0.0,
                        "pitch": -0.08,
                        "title": {"en": "Dashboard", "es-ES": "Salpicadero"},
                        "description": {
                            "en": "Replace with cabin inspection notes.",
                            "es-ES": "Sustituir con notas de inspección del interior.",
                        },
                    }
                ],
            },
        }
        car_json_path.write_text(json.dumps(starter, indent=2, ensure_ascii=False), encoding="utf-8")
        print(f"Created starter config: {car_json_path}")

    index_path = output_root / "index.json"
    if index_path.exists():
        data = json.loads(index_path.read_text(encoding="utf-8"))
        cars = data.get("cars", [])
    else:
        cars = []
    if car_id not in cars:
        cars.append(car_id)
        index_path.write_text(json.dumps({"cars": cars}, indent=2), encoding="utf-8")
        print(f"Registered '{car_id}' in {index_path}")


def main() -> int:
    parser = argparse.ArgumentParser(
        description="Extract evenly spaced sharp 360° spin frames from a walkaround car video."
    )
    parser.add_argument("--video", required=True, type=Path, help="Input walkaround video file (e.g. walkaround.mp4)")
    parser.add_argument("--car-id", required=True, help="Vehicle slug folder name (e.g. audi-rs6-avant)")
    parser.add_argument("--frames", type=int, default=48, help="Number of evenly spaced frames to extract (default: 48)")
    parser.add_argument("--width", type=int, default=1920, help="Target max width in pixels (default: 1920)")
    parser.add_argument("--format", choices=["jpg", "webp"], default="jpg", help="Output image format (default: jpg)")
    parser.add_argument("--quality", type=int, default=85, help="Output compression quality 1-100 (default: 85)")
    parser.add_argument("--burst-window", type=int, default=5, help="Neighboring frames checked for sharpness (default: 5)")
    parser.add_argument("--output-root", type=Path, default=Path("public/cars"), help="Cars folder root (default: public/cars)")
    parser.add_argument("--scaffold", action="store_true", help="Also scaffold car.json and register in public/cars/index.json")

    args = parser.parse_args()

    if not args.video.exists():
        print(f"Error: video file not found: {args.video}", file=sys.stderr)
        return 1

    exterior_dir = args.output_root / args.car_id / "exterior"
    exterior_dir.mkdir(parents=True, exist_ok=True)

    print(f"Processing '{args.video}' -> {exterior_dir} ({args.frames} frames, max {args.width}px, {args.format.upper()})")
    try:
        saved = extract_with_opencv(
            video_path=args.video,
            exterior_dir=exterior_dir,
            num_frames=args.frames,
            max_width=args.width,
            fmt=args.format,
            quality=args.quality,
            burst_window=args.burst_window,
        )
    except Exception as exc:
        print(f"OpenCV extraction failed ({exc}); attempting ffmpeg fallback...")
        saved = extract_with_ffmpeg_fallback(
            video_path=args.video,
            exterior_dir=exterior_dir,
            num_frames=args.frames,
            max_width=args.width,
            fmt=args.format,
            quality=args.quality,
        )

    print(f"Saved {len(saved)} optimized frames to {exterior_dir}")

    if args.scaffold:
        scaffold_car_config(args.output_root, args.car_id, args.frames, args.format)

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
