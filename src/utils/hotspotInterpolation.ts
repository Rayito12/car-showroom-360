import type { ExteriorHotspot } from '../types/car';

export interface ResolvedHotspotPosition {
  visible: boolean;
  x: number;
  y: number;
  opacity: number;
}

/**
 * Resolves a hotspot's (x%, y%, opacity, visible) for a given 1-based frame index.
 * - `pinned` hotspots stay at `position` (optionally gated by `visibleFrames`).
 * - `tracked` hotspots interpolate linearly between nearby keyframes (including wrap-around
 *   across the frameCount -> 1 seam) and hide cleanly when no keyframes are within `maxGap`.
 */
export function resolveHotspotPosition(
  hotspot: ExteriorHotspot,
  frame: number,
  frameCount: number,
  maxGap = 6,
): ResolvedHotspotPosition {
  if (!Number.isFinite(frameCount) || frameCount < 1 || !Number.isFinite(frame)) {
    return { visible: false, x: 50, y: 50, opacity: 0 };
  }

  if (hotspot.mode === 'pinned') {
    const [x, y] =
      Array.isArray(hotspot.position) &&
      hotspot.position.length >= 2 &&
      Number.isFinite(hotspot.position[0]) &&
      Number.isFinite(hotspot.position[1])
        ? hotspot.position
        : [50, 50];
    if (hotspot.visibleFrames) {
      const [start, end] = hotspot.visibleFrames;
      const inRange =
        start <= end
          ? frame >= start && frame <= end
          : frame >= start || frame <= end;
      return { visible: inRange, x, y, opacity: inRange ? 1 : 0 };
    }
    return { visible: true, x, y, opacity: 1 };
  }

  const kf = hotspot.keyframes;
  if (!kf) return { visible: false, x: 50, y: 50, opacity: 0 };

  const exact = kf[String(frame)];
  if (
    Array.isArray(exact) &&
    exact.length >= 2 &&
    Number.isFinite(exact[0]) &&
    Number.isFinite(exact[1])
  ) {
    return { visible: true, x: exact[0], y: exact[1], opacity: 1 };
  }

  const keys = Object.keys(kf)
    .map((k) => Number(k))
    .filter((n) => {
      if (!Number.isFinite(n) || n < 1 || n > frameCount) return false;
      const pt = kf[String(n)];
      return Array.isArray(pt) && pt.length >= 2 && Number.isFinite(pt[0]) && Number.isFinite(pt[1]);
    })
    .sort((a, b) => a - b);

  if (keys.length === 0) {
    return { visible: false, x: 50, y: 50, opacity: 0 };
  }

  // Find closest keyframe before and after in circular frame space [1..frameCount]
  let prevKey: number | null = null;
  let prevDist = Infinity;
  let nextKey: number | null = null;
  let nextDist = Infinity;

  for (const k of keys) {
    const back = (frame - k + frameCount) % frameCount;
    if (back > 0 && back < prevDist) {
      prevDist = back;
      prevKey = k;
    }
    const fwd = (k - frame + frameCount) % frameCount;
    if (fwd > 0 && fwd < nextDist) {
      nextDist = fwd;
      nextKey = k;
    }
  }

  if (prevKey === null || nextKey === null) {
    return { visible: false, x: 50, y: 50, opacity: 0 };
  }

  const span = prevDist + nextDist;
  if (span > maxGap) {
    return { visible: false, x: 50, y: 50, opacity: 0 };
  }

  const t = prevDist / span;
  const p1 = kf[String(prevKey)];
  const p2 = kf[String(nextKey)];
  if (
    !Array.isArray(p1) ||
    !Array.isArray(p2) ||
    p1.length < 2 ||
    p2.length < 2 ||
    !Number.isFinite(p1[0]) ||
    !Number.isFinite(p1[1]) ||
    !Number.isFinite(p2[0]) ||
    !Number.isFinite(p2[1])
  ) {
    return { visible: false, x: 50, y: 50, opacity: 0 };
  }

  return {
    visible: true,
    x: Number((p1[0] + (p2[0] - p1[0]) * t).toFixed(2)),
    y: Number((p1[1] + (p2[1] - p1[1]) * t).toFixed(2)),
    opacity: 1,
  };
}
