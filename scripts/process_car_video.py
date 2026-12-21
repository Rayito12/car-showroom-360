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
import contextlib
import json
import math
import re
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path
from typing import Dict, Iterator, List, Optional, Tuple

from PIL import Image

try:
    import cv2  # type: ignore[import-not-found]
except ImportError:
    cv2 = None  # type: ignore[assignment]

try:
    import numpy as np  # type: ignore[import-not-found]
except ImportError:
    np = None  # type: ignore[assignment]

CAR_ID_PATTERN = re.compile(r"^[a-z0-9](?:[a-z0-9_-]{0,126}[a-z0-9])?$")


def validate_car_id(car_id: str) -> str:
    """Validate vehicle slug to prevent path traversal and invalid URL segments."""
    if not isinstance(car_id, str) or not CAR_ID_PATTERN.fullmatch(car_id):
        raise ValueError(
            f"Invalid --car-id {car_id!r}. Use lowercase letters, digits, hyphens, or underscores "
            "(e.g. 'audi-rs6-avant')."
        )
    return car_id


def resolve_safe_car_dir(output_root: Path, car_id: str) -> Path:
    """Resolve <output_root>/<car_id> and enforce containment within output_root."""
    safe_id = validate_car_id(car_id)
    root_resolved = output_root.resolve()
    car_resolved = (root_resolved / safe_id).resolve()
    if not car_resolved.is_relative_to(root_resolved) or car_resolved == root_resolved:
        raise ValueError(f"Resolved car directory escapes output root: {car_resolved}")
    return car_resolved


def evenly_spaced_indices(total_frames: int, num_frames: int) -> List[int]:
    """Compute num_frames evenly spaced 0-based indices across [0, total_frames - 1]."""
    if total_frames < 1:
        raise ValueError("total_frames must be >= 1")
    if num_frames < 1:
        raise ValueError("num_frames must be >= 1")
    if num_frames == 1 or total_frames == 1:
        return [0] * num_frames
    step_span = total_frames - 1
    denom = num_frames - 1
    indices = [int((step_span * i) / denom) for i in range(num_frames)]
    indices[-1] = step_span
    return indices


def _to_rgb_opaque(img: Image.Image, bg_rgb: Tuple[int, int, int] = (0, 0, 0)) -> Image.Image:
    """Convert non-RGB images (including RGBA/LA/transparent P) safely to RGB for JPEG."""
    if img.mode in ("RGBA", "LA") or (img.mode == "P" and "transparency" in img.info):
        rgba = img.convert("RGBA")
        try:
            background = Image.new("RGBA", rgba.size, (*bg_rgb, 255))
            try:
                composited = Image.alpha_composite(background, rgba)
                try:
                    return composited.convert("RGB")
                finally:
                    composited.close()
            finally:
                background.close()
        finally:
            rgba.close()
    return img.convert("RGB")


def _save_pil_image(img: Image.Image, out_path: Path, fmt: str, quality: int) -> None:
    """Save a Pillow Image as optimized JPEG or WebP, safely converting RGBA when writing JPEG."""
    out_path.parent.mkdir(parents=True, exist_ok=True)
    if fmt == "webp":
        img.save(out_path, format="WEBP", quality=quality, method=6)
        return

    if img.mode != "RGB":
        rgb_img = _to_rgb_opaque(img)
        try:
            rgb_img.save(out_path, format="JPEG", quality=quality, optimize=True, progressive=True)
        finally:
            rgb_img.close()
    else:
        img.save(out_path, format="JPEG", quality=quality, optimize=True, progressive=True)


def sharpness_score(bgr_frame: np.ndarray) -> float:
    """Compute Laplacian variance sharpness score (higher = sharper)."""
    if cv2 is None:
        raise RuntimeError("OpenCV (cv2) is required to compute sharpness_score.")
    if bgr_frame is None or bgr_frame.size == 0:
        return 0.0
    if bgr_frame.ndim == 2:
        gray = bgr_frame
    elif bgr_frame.shape[2] == 4:
        gray = cv2.cvtColor(bgr_frame, cv2.COLOR_BGRA2GRAY)
    else:
        gray = cv2.cvtColor(bgr_frame, cv2.COLOR_BGR2GRAY)
    return float(cv2.Laplacian(gray, cv2.CV_64F).var())


def resize_and_save(bgr_frame: np.ndarray, out_path: Path, max_width: int, fmt: str, quality: int) -> None:
    if cv2 is None:
        raise RuntimeError("OpenCV (cv2) is required to resize_and_save video frames.")
    if bgr_frame is None or bgr_frame.size == 0:
        raise ValueError("Cannot resize and save an empty video frame.")

    if bgr_frame.ndim == 2:
        img = Image.fromarray(cv2.cvtColor(bgr_frame, cv2.COLOR_GRAY2RGB))
    elif bgr_frame.shape[2] == 4:
        img = Image.fromarray(cv2.cvtColor(bgr_frame, cv2.COLOR_BGRA2RGBA))
    else:
        img = Image.fromarray(cv2.cvtColor(bgr_frame, cv2.COLOR_BGR2RGB))

    try:
        if max_width > 0 and img.width > max_width:
            ratio = max_width / float(img.width)
            new_h = max(1, int(round(img.height * ratio)))
            resized = img.resize((max_width, new_h), Image.Resampling.LANCZOS)
            img.close()
            img = resized

        _save_pil_image(img, out_path, fmt, quality)
    finally:
        img.close()


def _validate_extraction_params(num_frames: int, max_width: int, fmt: str, quality: int, burst_window: int) -> None:
    if num_frames < 1:
        raise ValueError(f"--frames must be >= 1 (got {num_frames}).")
    if max_width < 1:
        raise ValueError(f"--width must be >= 1 (got {max_width}).")
    if fmt not in ("jpg", "webp"):
        raise ValueError(f"--format must be 'jpg' or 'webp' (got {fmt!r}).")
    if not (1 <= quality <= 100):
        raise ValueError(f"--quality must be between 1 and 100 (got {quality}).")
    if burst_window < 1:
        raise ValueError(f"--burst-window must be >= 1 (got {burst_window}).")


@contextlib.contextmanager
def _open_video_capture(video_path: Path) -> Iterator["cv2.VideoCapture"]:
    if cv2 is None:
        raise RuntimeError("OpenCV (cv2) is not installed.")
    cap = cv2.VideoCapture(str(video_path))
    try:
        if not cap.isOpened():
            raise RuntimeError(f"OpenCV could not open video: {video_path}")
        yield cap
    finally:
        cap.release()


def _extract_opencv_sequential(
    video_path: Path,
    staging_dir: Path,
    total_frames: int,
    num_frames: int,
    max_width: int,
    fmt: str,
    quality: int,
    burst_window: int,
) -> List[Path]:
    """Single-pass streaming extraction for videos lacking CAP_PROP_FRAME_COUNT metadata."""
    targets = evenly_spaced_indices(total_frames, num_frames)
    half = max(0, burst_window // 2)

    windows: List[Tuple[int, int, int]] = []
    frame_to_targets: Dict[int, List[int]] = {}
    closing_at: Dict[int, List[int]] = {}

    for target_idx, center in enumerate(targets):
        lo = max(0, center - half)
        hi = min(total_frames - 1, center + half)
        windows.append((target_idx + 1, lo, hi))
        for f_idx in range(lo, hi + 1):
            frame_to_targets.setdefault(f_idx, []).append(target_idx)
        closing_at.setdefault(hi, []).append(target_idx)

    best_scores: List[float] = [-1.0] * num_frames
    best_frames: Dict[int, np.ndarray] = {}
    staged_paths: List[Optional[Path]] = [None] * num_frames

    with _open_video_capture(video_path) as cap:
        for f_idx in range(total_frames):
            if not cap.grab():
                break

            watching = frame_to_targets.get(f_idx)
            if watching:
                ok, frm = cap.retrieve()
                if ok and frm is not None and frm.size > 0:
                    score = sharpness_score(frm)
                    for target_idx in watching:
                        if score > best_scores[target_idx]:
                            best_scores[target_idx] = score
                            best_frames[target_idx] = frm

            closing = closing_at.get(f_idx)
            if closing:
                for target_idx in closing:
                    best_frm = best_frames.pop(target_idx, None)
                    if best_frm is None:
                        raise RuntimeError(f"Failed to retrieve readable frame for target #{target_idx + 1}")
                    idx_out = windows[target_idx][0]
                    out_path = staging_dir / f"frame_{idx_out:03d}.{fmt}"
                    resize_and_save(best_frm, out_path, max_width, fmt, quality)
                    staged_paths[target_idx] = out_path
                    print(f"  [{idx_out:02d}/{num_frames}] -> {out_path.name} (sharpness={best_scores[target_idx]:.1f})")

    if any(p is None for p in staged_paths):
        raise RuntimeError("Video ended unexpectedly before all requested frames were extracted.")

    return [p for p in staged_paths if p is not None]


def extract_with_opencv(
    video_path: Path,
    exterior_dir: Path,
    num_frames: int,
    max_width: int,
    fmt: str,
    quality: int,
    burst_window: int,
) -> List[Path]:
    _validate_extraction_params(num_frames, max_width, fmt, quality, burst_window)
    if cv2 is None:
        raise RuntimeError("OpenCV (cv2) is not installed.")

    exterior_dir.mkdir(parents=True, exist_ok=True)
    total_frames = 0
    use_sequential = False

    with _open_video_capture(video_path) as cap:
        raw_count = cap.get(cv2.CAP_PROP_FRAME_COUNT)
        if isinstance(raw_count, (int, float)) and math.isfinite(raw_count) and raw_count > 0:
            total_frames = int(raw_count)
        else:
            # Fallback: count frames sequentially with grab() (O(1) memory, avoids full-video RAM buffering)
            while cap.grab():
                total_frames += 1
            if total_frames <= 0:
                raise RuntimeError("No readable frames found in video.")
            use_sequential = True

        if total_frames < num_frames:
            print(
                f"Warning: video has {total_frames} frame(s), fewer than requested {num_frames}; "
                "nearest frames will repeat.",
                file=sys.stderr,
            )

        if not use_sequential:
            with tempfile.TemporaryDirectory(prefix=".tmp_frames_", dir=exterior_dir) as tmp:
                staging_dir = Path(tmp)
                targets = evenly_spaced_indices(total_frames, num_frames)
                half = max(0, burst_window // 2)
                staged: List[Path] = []

                for idx_out, center in enumerate(targets, start=1):
                    lo = max(0, center - half)
                    hi = min(total_frames - 1, center + half)

                    best_frame = None
                    best_score = -1.0

                    cap.set(cv2.CAP_PROP_POS_FRAMES, lo)
                    for _ in range(lo, hi + 1):
                        ok, frm = cap.read()
                        if not ok or frm is None or frm.size == 0:
                            break
                        score = sharpness_score(frm)
                        if score > best_score:
                            best_score = score
                            best_frame = frm

                    if best_frame is None:
                        cap.set(cv2.CAP_PROP_POS_FRAMES, center)
                        ok, frm = cap.read()
                        if ok and frm is not None and frm.size > 0:
                            best_frame = frm
                            best_score = sharpness_score(frm)

                    # Guard against containers whose CAP_PROP_FRAME_COUNT slightly exceeds readable EOF
                    if best_frame is None and idx_out > 1 and lo > 0:
                        for back in range(1, min(16, lo + 1)):
                            cap.set(cv2.CAP_PROP_POS_FRAMES, lo - back)
                            ok, frm = cap.read()
                            if ok and frm is not None and frm.size > 0:
                                best_frame = frm
                                best_score = sharpness_score(frm)
                                break

                    if best_frame is None:
                        raise RuntimeError(f"Failed to read frame near index {center}")

                    out_path = staging_dir / f"frame_{idx_out:03d}.{fmt}"
                    resize_and_save(best_frame, out_path, max_width, fmt, quality)
                    staged.append(out_path)
                    print(f"  [{idx_out:02d}/{num_frames}] -> {out_path.name} (sharpness={best_score:.1f})")

                final_paths: List[Path] = []
                for staged_file in staged:
                    dest = exterior_dir / staged_file.name
                    staged_file.replace(dest)
                    final_paths.append(dest)
                return final_paths

    # Sequential extraction path (first capture is now released)
    with tempfile.TemporaryDirectory(prefix=".tmp_frames_", dir=exterior_dir) as tmp:
        staging_dir = Path(tmp)
        staged = _extract_opencv_sequential(
            video_path=video_path,
            staging_dir=staging_dir,
            total_frames=total_frames,
            num_frames=num_frames,
            max_width=max_width,
            fmt=fmt,
            quality=quality,
            burst_window=burst_window,
        )
        final_paths = []
        for staged_file in staged:
            dest = exterior_dir / staged_file.name
            staged_file.replace(dest)
            final_paths.append(dest)
        return final_paths


def extract_with_ffmpeg_fallback(
    video_path: Path,
    exterior_dir: Path,
    num_frames: int,
    max_width: int,
    fmt: str,
    quality: int,
) -> List[Path]:
    _validate_extraction_params(num_frames, max_width, fmt, quality, burst_window=1)

    ffmpeg_bin = shutil.which("ffmpeg")
    if not ffmpeg_bin:
        raise RuntimeError("OpenCV failed and ffmpeg is not installed on PATH.")

    exterior_dir.mkdir(parents=True, exist_ok=True)
    safe_video_arg = str(video_path.resolve())

    with tempfile.TemporaryDirectory() as tmp:
        tmp_dir = Path(tmp)
        cmd = [
            ffmpeg_bin,
            "-nostdin",
            "-hide_banner",
            "-loglevel",
            "error",
            "-y",
            "-i",
            safe_video_arg,
            "-vf",
            f"scale='min({max_width},iw)':-2",
            "-q:v",
            "2",
            str(tmp_dir / "raw_%05d.jpg"),
        ]
        try:
            proc = subprocess.run(
                cmd,
                check=False,
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                text=True,
                errors="replace",
                timeout=600,
            )
        except subprocess.TimeoutExpired as exc:
            raise RuntimeError("ffmpeg timed out after 600s while extracting frames.") from exc
        except OSError as exc:
            raise RuntimeError(f"Failed to execute ffmpeg: {exc}") from exc

        if proc.returncode != 0:
            err_detail = (proc.stderr or proc.stdout or "").strip()
            tail = err_detail.splitlines()[-1] if err_detail else "no stderr output"
            raise RuntimeError(f"ffmpeg exited with status {proc.returncode}: {tail}")

        raw_files = sorted(tmp_dir.glob("raw_*.jpg"))
        if not raw_files:
            raise RuntimeError("ffmpeg extracted zero readable frames.")

        if len(raw_files) < num_frames:
            print(
                f"Warning: ffmpeg extracted {len(raw_files)} frame(s), fewer than requested {num_frames}; "
                "nearest frames will repeat.",
                file=sys.stderr,
            )

        picks = evenly_spaced_indices(len(raw_files), num_frames)
        with tempfile.TemporaryDirectory(prefix=".tmp_frames_", dir=exterior_dir) as stage_tmp:
            staging_dir = Path(stage_tmp)
            staged: List[Path] = []
            for idx_out, pick in enumerate(picks, start=1):
                out_path = staging_dir / f"frame_{idx_out:03d}.{fmt}"
                with Image.open(raw_files[pick]) as im:
                    _save_pil_image(im, out_path, fmt, quality)
                staged.append(out_path)
                print(f"  [{idx_out:02d}/{num_frames}] -> {out_path.name} (ffmpeg)")

            final_paths: List[Path] = []
            for staged_file in staged:
                dest = exterior_dir / staged_file.name
                staged_file.replace(dest)
                final_paths.append(dest)
            return final_paths


def scaffold_car_config(output_root: Path, car_id: str, num_frames: int, fmt: str) -> None:
    car_dir = resolve_safe_car_dir(output_root, car_id)
    (car_dir / "interior").mkdir(parents=True, exist_ok=True)
    (car_dir / "details").mkdir(parents=True, exist_ok=True)

    car_json_path = car_dir / "car.json"
    if not car_json_path.exists():
        title_model = car_id.replace("-", " ").replace("_", " ").strip().title()
        parts = [p for p in title_model.split(" ") if p]
        make = parts[0] if parts else "Custom"
        model = " ".join(parts[1:]) if len(parts) > 1 else (title_model or car_id)
        starter = {
            "id": car_id,
            "status": "active",
            "make": make,
            "model": model,
            "year": 2025,
            "trim": "Showroom Edition",
            "priceEur": 49900,
            "mileageKm": 12000,
            "powerHp": 280,
            "drivetrain": {"en": "All-Wheel Drive (AWD)", "es-ES": "Tracción total (AWD)"},
            "weightKg": 1650,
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
        car_json_path.write_text(json.dumps(starter, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
        print(f"Created starter config: {car_json_path}")
    else:
        print(f"Existing config preserved: {car_json_path}")

    index_path = output_root.resolve() / "index.json"
    if index_path.exists():
        raw_index = index_path.read_text(encoding="utf-8").strip()
        if raw_index:
            try:
                data = json.loads(raw_index)
            except json.JSONDecodeError as exc:
                raise RuntimeError(f"Invalid JSON in {index_path}: {exc}") from exc
            if not isinstance(data, dict) or not isinstance(data.get("cars"), list):
                raise RuntimeError(f"Expected {{\"cars\": [...]}} object in {index_path}")
            cars = [str(c) for c in data["cars"]]
        else:
            cars = []
    else:
        cars = []

    if car_id not in cars:
        cars.append(car_id)
        index_path.write_text(json.dumps({"cars": cars}, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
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

    try:
        _validate_extraction_params(args.frames, args.width, args.format, args.quality, args.burst_window)
        if args.output_root.exists() and not args.output_root.is_dir():
            raise ValueError(f"--output-root is not a directory: {args.output_root}")
        car_dir = resolve_safe_car_dir(args.output_root, args.car_id)
    except ValueError as exc:
        print(f"Error: {exc}", file=sys.stderr)
        return 1

    if not args.video.exists() or not args.video.is_file():
        print(f"Error: video file not found or is not a regular file: {args.video}", file=sys.stderr)
        return 1

    if args.video.stat().st_size == 0:
        print(f"Error: video file is empty (0 bytes): {args.video}", file=sys.stderr)
        return 1

    exterior_dir = car_dir / "exterior"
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
        print(f"OpenCV extraction failed ({exc}); attempting ffmpeg fallback...", file=sys.stderr)
        try:
            saved = extract_with_ffmpeg_fallback(
                video_path=args.video,
                exterior_dir=exterior_dir,
                num_frames=args.frames,
                max_width=args.width,
                fmt=args.format,
                quality=args.quality,
            )
        except Exception as fb_exc:
            print(f"Error: video extraction failed: {fb_exc}", file=sys.stderr)
            return 1

    print(f"Saved {len(saved)} optimized frames to {exterior_dir}")

    if args.scaffold:
        try:
            scaffold_car_config(args.output_root, args.car_id, len(saved), args.format)
        except Exception as exc:
            print(f"Error: failed to scaffold car config: {exc}", file=sys.stderr)
            return 1

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
