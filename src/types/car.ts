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
  /** URL template containing {index}, e.g. "/cars/apex-gtr-coupe/exterior/frame_{index}.jpg" */
  framePattern: string;
  initialFrame?: number;
  padLength?: number;
  /** Optional explicit array of frame URLs (used for browser-uploaded vehicles) */
  frameUrls?: string[];
}

export interface CarInteriorConfig {
  panoramaUrl: string;
  defaultYaw?: number;
  defaultPitch?: number;
  hotspots: InteriorHotspot[];
}

export interface CarConfig {
  id: string;
  make: string;
  model: string;
  year: number;
  trim?: string;
  priceEur: number;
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
  /** True when added at runtime via Worker Upload Studio */
  isLocalUpload?: boolean;
}

export function getFrameUrl(exterior: CarExteriorConfig, frameIndex1Based: number): string {
  const safeIdx = Math.max(1, Math.min(exterior.frameCount, frameIndex1Based));
  if (exterior.frameUrls && exterior.frameUrls.length > 0) {
    return exterior.frameUrls[safeIdx - 1] ?? exterior.frameUrls[0];
  }
  const pad = exterior.padLength ?? 3;
  const padded = String(safeIdx).padStart(pad, '0');
  return exterior.framePattern.replace('{index}', padded);
}
