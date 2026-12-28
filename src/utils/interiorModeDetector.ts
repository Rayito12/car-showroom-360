import type { InteriorCabinHotspot, InteriorHotspot } from '../types/car';
import { normalizeSignedYaw } from './panoramaBounds';

export type InteriorRenderMode = 'panorama' | 'cabin-views';

export type InteriorDetectionReason =
  | 'explicit-views'
  | 'gpano-xmp'
  | 'true-equirectangular'
  | 'non-equirectangular-aspect'
  | 'low-resolution'
  | 'blurred-wings';

export interface InteriorImageAnalysis {
  mode: InteriorRenderMode;
  reason: InteriorDetectionReason;
  width: number;
  height: number;
  /** Sharp horizontal region bounds in [0..100]%; [0, 100] unless blurred wings are detected */
  sharpLeftPct: number;
  sharpRightPct: number;
  /** Optional auto-detected vertical pitch clamp (radians) when top/bottom pole caps are flat or synthetic */
  suggestedMinPitch?: number;
  suggestedMaxPitch?: number;
}

const MAX_XMP_SCAN_BYTES = 131_072; // 128 KB header slice covers JPEG/WebP/PNG XMP packets
const MIN_PANORAMA_WIDTH = 1200;
const MIN_EQUIRECT_ASPECT = 1.85;
const MAX_EQUIRECT_ASPECT = 2.15;

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function parseXmpInt(text: string, field: string): number | null {
  const attrRe = new RegExp(`${field}\\s*=\\s*["'](\\d+)["']`, 'i');
  const tagRe = new RegExp(`<[^>\\s]*:?${field}>\\s*(\\d+)\\s*<\\/[^>\\s]*:?${field}>`, 'i');
  const match = text.match(attrRe) ?? text.match(tagRe);
  if (!match) return null;
  const n = Number(match[1]);
  return Number.isFinite(n) && n > 0 ? n : null;
}

/**
 * Checks raw file header bytes for Google Photo Sphere (GPano) equirectangular XMP metadata.
 * Rejects partial panoramas whose cropped width is less than 85% of the full sphere.
 */
export function hasEquirectangularXmp(bytes: Uint8Array): boolean {
  if (!bytes || bytes.length === 0) return false;
  const len = Math.min(bytes.length, MAX_XMP_SCAN_BYTES);
  let text = '';
  // Decode in chunks to avoid blowing call-stack argument limits
  const chunkSize = 8192;
  for (let i = 0; i < len; i += chunkSize) {
    const slice = bytes.subarray(i, Math.min(i + chunkSize, len));
    text += String.fromCharCode(...slice);
  }

  const hasProjection =
    /ProjectionType\s*=\s*["']equirectangular["']/i.test(text) ||
    /<[^>\s]*:ProjectionType>\s*equirectangular\s*<\/[^>\s]*:ProjectionType>/i.test(text);
  if (!hasProjection) return false;

  const croppedW = parseXmpInt(text, 'CroppedAreaImageWidthPixels');
  const fullW = parseXmpInt(text, 'FullPanoWidthPixels');
  if (croppedW !== null && fullW !== null) {
    return croppedW / fullW >= 0.85;
  }

  return true;
}

/**
 * Pure classifier deciding whether an interior image is a genuine 360° equirectangular
 * panorama or a rectilinear / blurred-wing cabin photo.
 *
 * When a 2:1 image has smooth blurred filler wings on both left and right edges,
 * also computes tight horizontal crop percentages [sharpLeftPct, sharpRightPct].
 */
export function classifyLuminanceGrid(
  luma: Uint8Array | null,
  w: number,
  h: number,
  origW: number,
  origH: number,
  hasGpanoXmp = false,
): InteriorImageAnalysis {
  if (!Number.isFinite(origW) || !Number.isFinite(origH) || origW <= 0 || origH <= 0) {
    return {
      mode: 'cabin-views',
      reason: 'non-equirectangular-aspect',
      width: 0,
      height: 0,
      sharpLeftPct: 0,
      sharpRightPct: 100,
    };
  }

  if (hasGpanoXmp && origW >= MIN_PANORAMA_WIDTH) {
    return {
      mode: 'panorama',
      reason: 'gpano-xmp',
      width: origW,
      height: origH,
      sharpLeftPct: 0,
      sharpRightPct: 100,
    };
  }

  const ar = origW / origH;
  if (ar < MIN_EQUIRECT_ASPECT || ar > MAX_EQUIRECT_ASPECT) {
    return {
      mode: 'cabin-views',
      reason: 'non-equirectangular-aspect',
      width: origW,
      height: origH,
      sharpLeftPct: 0,
      sharpRightPct: 100,
    };
  }

  if (origW < MIN_PANORAMA_WIDTH) {
    return {
      mode: 'cabin-views',
      reason: 'low-resolution',
      width: origW,
      height: origH,
      sharpLeftPct: 0,
      sharpRightPct: 100,
    };
  }

  if (luma && w >= 64 && h >= 32 && luma.length >= w * h) {
    const yStart = Math.max(1, Math.floor(h * 0.15));
    const yEnd = Math.min(h - 1, Math.ceil(h * 0.85));
    const rowCount = Math.max(1, yEnd - yStart);

    const colCount = w - 2; // x in [1 .. w - 2]
    const colGrad = new Float32Array(colCount);
    for (let x = 1; x < w - 1; x++) {
      let sum = 0;
      for (let y = yStart; y < yEnd; y++) {
        const idx = y * w + x;
        const gx = Math.abs(luma[idx + 1] - luma[idx - 1]);
        const gy = Math.abs(luma[idx + w] - luma[idx - w]);
        sum += gx + gy;
      }
      colGrad[x - 1] = sum / rowCount;
    }

    const cStart = Math.max(0, Math.floor(w * 0.25) - 1);
    const cEnd = Math.min(colCount, Math.ceil(w * 0.75) - 1);
    let centerSum = 0;
    for (let i = cStart; i < cEnd; i++) centerSum += colGrad[i];
    const center = centerSum / Math.max(1, cEnd - cStart);

    const wingLen = Math.max(8, Math.floor(w * 0.1));
    let leftSum = 0;
    for (let i = 0; i < wingLen; i++) leftSum += colGrad[i];
    const leftWing = leftSum / wingLen;

    let rightSum = 0;
    for (let i = colCount - wingLen; i < colCount; i++) rightSum += colGrad[i];
    const rightWing = rightSum / wingLen;

    if (center > 1.0 && leftWing / center < 0.42 && rightWing / center < 0.42) {
      const thresh = center * 0.45;
      const maxScan = Math.floor(w * 0.38);

      let leftX = 0;
      for (let i = 0; i < Math.min(maxScan, colCount); i++) {
        const winStart = Math.max(0, i - 2);
        const winEnd = Math.min(colCount, i + 3);
        let ws = 0;
        for (let j = winStart; j < winEnd; j++) ws += colGrad[j];
        if (ws / Math.max(1, winEnd - winStart) >= thresh) {
          leftX = i + 1;
          break;
        }
      }

      let rightX = w - 1;
      for (let i = colCount - 1; i >= Math.max(0, colCount - maxScan); i--) {
        const winStart = Math.max(0, i - 2);
        const winEnd = Math.min(colCount, i + 3);
        let ws = 0;
        for (let j = winStart; j < winEnd; j++) ws += colGrad[j];
        if (ws / Math.max(1, winEnd - winStart) >= thresh) {
          rightX = i + 1;
          break;
        }
      }

      const sharpLeftPct = Number(clamp((leftX / w) * 100 + 2.5, 5, 30).toFixed(1));
      const sharpRightPct = Number(clamp((rightX / w) * 100 - 2.5, 70, 95).toFixed(1));

      return {
        mode: 'cabin-views',
        reason: 'blurred-wings',
        width: origW,
        height: origH,
        sharpLeftPct,
        sharpRightPct,
      };
    }
  }

  let suggestedMinPitch: number | undefined;
  let suggestedMaxPitch: number | undefined;

  if (luma && w >= 64 && h >= 32 && luma.length >= w * h) {
    // Per-row gradient energy detects smooth/synthetic zenith or nadir caps automatically
    const rowGrad = new Float32Array(h);
    const xStep = Math.max(1, Math.floor(w / 128));
    for (let y = 0; y < h - 1; y++) {
      let sum = 0;
      let samples = 0;
      for (let x = 0; x < w - 1; x += xStep) {
        const idx = y * w + x;
        sum += Math.abs(luma[idx + 1] - luma[idx]) + Math.abs(luma[idx + w] - luma[idx]);
        samples += 1;
      }
      rowGrad[y] = samples > 0 ? sum / samples : 0;
    }

    const hStart = Math.floor(h * 0.35);
    const hEnd = Math.ceil(h * 0.65);
    let hSum = 0;
    for (let y = hStart; y < hEnd; y++) hSum += rowGrad[y];
    const horizonEnergy = hSum / Math.max(1, hEnd - hStart);

    if (horizonEnergy > 2.0) {
      const capThresh = horizonEnergy * 0.14;
      const topLimit = Math.floor(h * 0.42);
      const botLimit = Math.ceil(h * 0.58);
      // Require a solid run of sharp rows to avoid triggering on a tiny highlight
      const runNeed = Math.max(2, Math.floor(h * 0.02));

      let topCapEnd = 0;
      let topRun = 0;
      for (let y = 1; y < topLimit; y++) {
        if (rowGrad[y] >= capThresh) {
          topRun += 1;
          if (topRun >= runNeed) {
            topCapEnd = y - runNeed + 1;
            break;
          }
        } else {
          topRun = 0;
        }
      }

      let botCapStart = h - 1;
      let botRun = 0;
      for (let y = h - 2; y > botLimit; y--) {
        if (rowGrad[y] >= capThresh) {
          botRun += 1;
          if (botRun >= runNeed) {
            botCapStart = y + runNeed - 1;
            break;
          }
        } else {
          botRun = 0;
        }
      }

      // Apply safe pitch clamp (with ~0.30 rad half-FOV margin) whenever a pole cap exceeds 12% of image height
      if (topCapEnd > h * 0.12) {
        const edgePitch = (0.5 - topCapEnd / h) * Math.PI;
        suggestedMaxPitch = Number(clamp(edgePitch - 0.3, -0.1, 1.05).toFixed(2));
      }
      if (h - 1 - botCapStart > h * 0.12) {
        const edgePitch = (0.5 - botCapStart / h) * Math.PI;
        suggestedMinPitch = Number(clamp(edgePitch + 0.3, -1.05, 0.1).toFixed(2));
      }
    }
  }

  return {
    mode: 'panorama',
    reason: 'true-equirectangular',
    width: origW,
    height: origH,
    sharpLeftPct: 0,
    sharpRightPct: 100,
    ...(suggestedMinPitch !== undefined ? { suggestedMinPitch } : {}),
    ...(suggestedMaxPitch !== undefined ? { suggestedMaxPitch } : {}),
  };
}

/**
 * Remaps an equirectangular (yaw, pitch) hotspot into [x%, y%] relative to
 * the cropped sharp interior frame [sharpLeftPct, sharpRightPct].
 */
export function convertSphereHotspotToRectilinear(
  hs: InteriorHotspot,
  sharpLeftPct = 0,
  sharpRightPct = 100,
): InteriorCabinHotspot {
  const signedYaw = normalizeSignedYaw(hs.yaw);
  const rawXPct = (signedYaw / (Math.PI * 2) + 0.5) * 100;
  const span = Math.max(20, sharpRightPct - sharpLeftPct);
  const x = clamp(((rawXPct - sharpLeftPct) / span) * 100, 8, 92);
  const y = clamp((0.5 - (Number.isFinite(hs.pitch) ? hs.pitch : 0) / Math.PI) * 100, 12, 88);

  return {
    id: hs.id,
    x: Number(x.toFixed(1)),
    y: Number(y.toFixed(1)),
    title: hs.title,
    description: hs.description,
  };
}

function rgbaToLuma(data: Uint8ClampedArray, pixelCount: number): Uint8Array {
  const luma = new Uint8Array(pixelCount);
  for (let i = 0, p = 0; i < pixelCount; i++, p += 4) {
    luma[i] = (77 * data[p] + 150 * data[p + 1] + 29 * data[p + 2]) >> 8;
  }
  return luma;
}

/**
 * Draws an image/bitmap into a small canvas and returns a grayscale luminance grid,
 * returning null safely on tainted cross-origin canvases or unsupported environments.
 */
export function extractLuminanceFromSource(
  source: CanvasImageSource,
  w = 256,
  h = 128,
): Uint8Array | null {
  if (typeof OffscreenCanvas !== 'undefined') {
    const canvas = new OffscreenCanvas(w, h);
    try {
      const ctx = canvas.getContext('2d');
      if (ctx && typeof ctx.getImageData === 'function') {
        ctx.drawImage(source, 0, 0, w, h);
        const imgData = ctx.getImageData(0, 0, w, h);
        return rgbaToLuma(imgData.data, w * h);
      }
    } catch {
      return null;
    } finally {
      canvas.width = 0;
      canvas.height = 0;
    }
  }

  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  try {
    const ctx = canvas.getContext('2d');
    if (!ctx || typeof ctx.getImageData !== 'function') return null;
    ctx.drawImage(source, 0, 0, w, h);
    const imgData = ctx.getImageData(0, 0, w, h);
    return rgbaToLuma(imgData.data, w * h);
  } catch {
    return null;
  } finally {
    canvas.width = 0;
    canvas.height = 0;
  }
}

export function analyzeImageElement(
  img: HTMLImageElement,
  hasGpanoXmp = false,
): InteriorImageAnalysis {
  const origW = img.naturalWidth;
  const origH = img.naturalHeight;
  const ar = origH > 0 ? origW / origH : 0;
  const shouldSamplePixels =
    !hasGpanoXmp &&
    origW >= MIN_PANORAMA_WIDTH &&
    ar >= MIN_EQUIRECT_ASPECT &&
    ar <= MAX_EQUIRECT_ASPECT;
  const luma = shouldSamplePixels ? extractLuminanceFromSource(img, 256, 128) : null;
  return classifyLuminanceGrid(luma, 256, 128, origW, origH, hasGpanoXmp);
}

export async function analyzeInteriorFile(
  file: File,
  bitmap: ImageBitmap,
): Promise<InteriorImageAnalysis> {
  let hasGpanoXmp = false;
  try {
    if (typeof file.slice === 'function') {
      const header = await file.slice(0, MAX_XMP_SCAN_BYTES).arrayBuffer();
      hasGpanoXmp = hasEquirectangularXmp(new Uint8Array(header));
    }
  } catch {
    hasGpanoXmp = false;
  }

  const origW = bitmap.width;
  const origH = bitmap.height;
  const ar = origH > 0 ? origW / origH : 0;
  const shouldSamplePixels =
    !hasGpanoXmp &&
    origW >= MIN_PANORAMA_WIDTH &&
    ar >= MIN_EQUIRECT_ASPECT &&
    ar <= MAX_EQUIRECT_ASPECT;
  const luma = shouldSamplePixels ? extractLuminanceFromSource(bitmap, 256, 128) : null;
  return classifyLuminanceGrid(luma, 256, 128, origW, origH, hasGpanoXmp);
}

/**
 * Crops the sharp horizontal region [sharpLeftPct, sharpRightPct] out of an HTMLImageElement
 * into a temporary object URL (caller must revoke it on unmount/change).
 */
export async function cropImageElementToObjectUrl(
  img: HTMLImageElement,
  sharpLeftPct: number,
  sharpRightPct: number,
): Promise<string | null> {
  const natW = img.naturalWidth;
  const natH = img.naturalHeight;
  if (
    !Number.isFinite(natW) ||
    !Number.isFinite(natH) ||
    natW <= 0 ||
    natH <= 0 ||
    (sharpLeftPct <= 0 && sharpRightPct >= 100) ||
    typeof URL === 'undefined' ||
    typeof URL.createObjectURL !== 'function'
  ) {
    return null;
  }

  const sx = clamp(Math.round((sharpLeftPct / 100) * natW), 0, natW - 1);
  const ex = clamp(Math.round((sharpRightPct / 100) * natW), sx + 1, natW);
  const sw = ex - sx;
  if (sw < 64) return null;

  if (typeof OffscreenCanvas !== 'undefined') {
    const canvas = new OffscreenCanvas(sw, natH);
    try {
      const ctx = canvas.getContext('2d');
      if (ctx && typeof canvas.convertToBlob === 'function') {
        ctx.drawImage(img, sx, 0, sw, natH, 0, 0, sw, natH);
        const blob = await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.92 });
        if (blob.size > 0) return URL.createObjectURL(blob);
      }
    } catch {
      return null;
    } finally {
      canvas.width = 0;
      canvas.height = 0;
    }
  }

  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  canvas.width = sw;
  canvas.height = natH;
  try {
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.drawImage(img, sx, 0, sw, natH, 0, 0, sw, natH);
    const blob = await new Promise<Blob | null>((resolve) => {
      try {
        canvas.toBlob((b) => resolve(b), 'image/jpeg', 0.92);
      } catch {
        resolve(null);
      }
    });
    if (blob && blob.size > 0) return URL.createObjectURL(blob);
    return null;
  } catch {
    return null;
  } finally {
    canvas.width = 0;
    canvas.height = 0;
  }
}
