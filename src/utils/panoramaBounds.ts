import type { InteriorPanoramaBounds } from '../types/car';

export interface ClampedPanoramaPosition {
  /** Normalized yaw in [0, 2π) expected by Photo Sphere Viewer v5 */
  yaw: number;
  /** Signed yaw in [-π, π] used for symmetric bounds and 2D fallback */
  signedYaw: number;
  /** Clamped pitch in radians */
  pitch: number;
}

const TWO_PI = Math.PI * 2;

export function normalizeSignedYaw(rad: number): number {
  if (!Number.isFinite(rad)) return 0;
  return ((((rad + Math.PI) % TWO_PI) + TWO_PI) % TWO_PI) - Math.PI;
}

/**
 * Clamps yaw and pitch against optional partial-panorama bounds.
 * Normalizes yaw into [-π, π] before clamping so PSV v5's [0, 2π) seam
 * wraps cleanly around negative minYaw bounds.
 */
export function clampPanoramaPosition(
  yaw: number,
  pitch: number,
  bounds?: InteriorPanoramaBounds,
): ClampedPanoramaPosition {
  let signedYaw = normalizeSignedYaw(yaw);
  let clampedPitch = Number.isFinite(pitch) ? pitch : 0;

  if (bounds) {
    if (typeof bounds.minYaw === 'number' && Number.isFinite(bounds.minYaw)) {
      signedYaw = Math.max(bounds.minYaw, signedYaw);
    }
    if (typeof bounds.maxYaw === 'number' && Number.isFinite(bounds.maxYaw)) {
      signedYaw = Math.min(bounds.maxYaw, signedYaw);
    }
    if (typeof bounds.minPitch === 'number' && Number.isFinite(bounds.minPitch)) {
      clampedPitch = Math.max(bounds.minPitch, clampedPitch);
    }
    if (typeof bounds.maxPitch === 'number' && Number.isFinite(bounds.maxPitch)) {
      clampedPitch = Math.min(bounds.maxPitch, clampedPitch);
    }
  }

  return {
    yaw: signedYaw < 0 ? signedYaw + TWO_PI : signedYaw,
    signedYaw,
    pitch: clampedPitch,
  };
}
