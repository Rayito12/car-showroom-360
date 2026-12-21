export type Locale = 'en' | 'es-ES';

export type LocalizedText =
  | string
  | {
      en: string;
      'es-ES': string;
    };

export interface HeadlightAnchor {
  /** Horizontal percentage (0-100) on the hero frame */
  x: number;
  /** Vertical percentage (0-100) on the hero frame */
  y: number;
}

export interface HotspotSpecItem {
  label: LocalizedText;
  value: LocalizedText;
}

export type HotspotType = 'interior' | 'detail' | 'condition';
export type HotspotCategory = 'engine' | 'interior' | 'trunk' | 'wheel' | 'condition' | 'feature';

export interface ExteriorHotspot {
  id: string;
  type: HotspotType;
  category: HotspotCategory;
  mode: 'tracked' | 'pinned';
  severity?: 'minor' | 'moderate' | 'notice';
  title: LocalizedText;
  description: LocalizedText;
  image?: string;
  specs?: HotspotSpecItem[];
  /** Keyframes keyed by 1-based frame number -> [xPct, yPct] */
  keyframes?: Record<string, [number, number]>;
  /** For pinned hotspots: fixed [xPct, yPct] */
  position?: [number, number];
  /** Optional visible frame range for pinned hotspots [startFrame, endFrame] */
  visibleFrames?: [number, number];
}

export interface InteriorHotspot {
  id: string;
  /** Horizontal yaw in radians */
  yaw: number;
  /** Vertical pitch in radians */
  pitch: number;
  title: LocalizedText;
  description: LocalizedText;
}

export interface CarExteriorConfig {
  frameCount: number;
  /** URL template containing {index}, e.g. "/cars/audi-r8-v10-performance/exterior/frame_{index}.jpg" */
  framePattern: string;
  /** Optional mobile breakpoint URL template */
  mobileFramePattern?: string;
  initialFrame?: number;
  padLength?: number;
  /** Optional explicit array of desktop frame URLs (used for uploaded vehicles) */
  frameUrls?: string[];
  /** Optional explicit array of mobile WebP frame URLs */
  mobileFrameUrls?: string[];
  /** Ultra-lightweight hero preview URL for instant zero-blank-screen first paint */
  previewFrameUrl?: string;
}

export interface InteriorCabinHotspot {
  id: string;
  /** Horizontal percentage (0-100) relative to the rendered photo */
  x: number;
  /** Vertical percentage (0-100) relative to the rendered photo */
  y: number;
  title: LocalizedText;
  description: LocalizedText;
}

export interface InteriorCabinView {
  id: string;
  url: string;
  label: LocalizedText;
  hotspots?: InteriorCabinHotspot[];
}

export interface InteriorPanoramaBounds {
  minYaw?: number;
  maxYaw?: number;
  minPitch?: number;
  maxPitch?: number;
  maxFov?: number;
}

export interface CarInteriorConfig {
  panoramaUrl: string;
  defaultYaw?: number;
  defaultPitch?: number;
  hotspots: InteriorHotspot[];
  views?: InteriorCabinView[];
  bounds?: InteriorPanoramaBounds;
}

export interface GalleryPhoto {
  url: string;
  caption?: LocalizedText;
}

export interface TenantBranding {
  slug: string;
  name: string;
  logoUrl?: string | null;
  accentColor: string;
  ctaLabel: string;
  ctaUrl?: string | null;
  allowedDomains?: string[];
  subscriptionStatus?: 'active' | 'trialing' | 'past_due' | 'canceled' | 'paused';
  isActive?: boolean;
  maxCarSlots?: number;
  activeSlots?: number;
}

export type UserRole = 'owner' | 'customer' | 'staff';

export function isOwnerRole(role?: string | null): boolean {
  return role === 'owner';
}

export function computeDiscountPercent(
  priceEur: number,
  previousPriceEur?: number,
): number | null {
  if (
    typeof previousPriceEur !== 'number' ||
    !Number.isFinite(previousPriceEur) ||
    !Number.isFinite(priceEur) ||
    previousPriceEur <= priceEur ||
    priceEur <= 0
  ) {
    return null;
  }
  const pct = Math.round(((previousPriceEur - priceEur) / previousPriceEur) * 100);
  return pct > 0 ? pct : null;
}

export type EnvironmentalBadge = '0' | 'ECO' | 'C' | 'B' | 'NONE';

export interface CarConfig {
  id: string;
  dbId?: string;
  status?: 'active' | 'reserved' | 'sold' | 'archived' | 'deleted';
  make: string;
  model: string;
  year: number;
  trim?: string;
  priceEur: number;
  financedPriceEur?: number;
  previousPriceEur?: number;
  showPriceDrop?: boolean;
  environmentalBadge?: EnvironmentalBadge;
  mileageKm: number;
  powerHp: number;
  drivetrain?: LocalizedText;
  weightKg?: number;
  transmission: LocalizedText;
  fuel: LocalizedText;
  color: LocalizedText;
  colorHex?: string;
  location: string;
  summary: LocalizedText;
  heroFrame: string;
  headlights?: HeadlightAnchor[];
  exterior: CarExteriorConfig;
  hotspots: ExteriorHotspot[];
  interior: CarInteriorConfig;
  gallery?: GalleryPhoto[];
  /** True when added at runtime via Worker Upload Studio */
  isLocalUpload?: boolean;
}

export function getFrameUrl(
  exterior: CarExteriorConfig,
  frameIndex1Based: number,
  preferMobile = false,
): string {
  const count = Math.max(
    1,
    Math.floor(Number.isFinite(exterior.frameCount) ? exterior.frameCount : 1),
  );
  const rawIdx = Number.isFinite(frameIndex1Based) ? Math.round(frameIndex1Based) : 1;
  const safeIdx = Math.max(1, Math.min(count, rawIdx));
  if (preferMobile && exterior.mobileFrameUrls && exterior.mobileFrameUrls.length > 0) {
    return (
      exterior.mobileFrameUrls[safeIdx - 1] ??
      exterior.frameUrls?.[safeIdx - 1] ??
      exterior.mobileFrameUrls[0] ??
      ''
    );
  }
  if (exterior.frameUrls && exterior.frameUrls.length > 0) {
    return exterior.frameUrls[safeIdx - 1] ?? exterior.frameUrls[0] ?? '';
  }
  const pad =
    exterior.padLength != null && Number.isFinite(exterior.padLength)
      ? Math.max(0, Math.floor(exterior.padLength))
      : 3;
  const padded = String(safeIdx).padStart(pad, '0');
  const pattern =
    (preferMobile && exterior.mobileFramePattern ? exterior.mobileFramePattern : exterior.framePattern) ||
    '';
  return pattern.replaceAll('{index}', padded);
}
