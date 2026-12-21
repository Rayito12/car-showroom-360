import { analyzeInteriorFile, type InteriorRenderMode } from './interiorModeDetector';

export const MAX_CLIENT_UPLOAD_BYTES = 5 * 1024 * 1024; // 5 MB
export const ALLOWED_CLIENT_MIMES = new Set(['image/webp', 'image/jpeg', 'image/png']);
const ALLOWED_EXT_RE = /\.(webp|jpe?g|png)$/i;

export type ImageRole = 'exterior' | 'interior' | 'detail';

export interface CropRect {
  sx: number;
  sy: number;
  sw: number;
  sh: number;
  outW: number;
  outH: number;
}

export interface ProcessedImageVariants {
  desktopBlob: Blob;
  mobileBlob?: Blob;
  previewBlob?: Blob;
  desktopUrl: string;
  mobileUrl?: string;
  previewUrl?: string;
  mimeType: string;
  desktopBytes: number;
  mobileBytes?: number;
  detectedInteriorMode?: InteriorRenderMode;
}

export interface UploadBlobOptions {
  signal?: AbortSignal;
  throwOnError?: boolean;
}

function createAbortError(): Error {
  if (typeof DOMException !== 'undefined') {
    return new DOMException('Operation aborted', 'AbortError');
  }
  const err = new Error('Operation aborted');
  err.name = 'AbortError';
  return err;
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw createAbortError();
  }
}

export function revokeBlobUrls(urls: Array<string | undefined | null>): void {
  if (typeof URL === 'undefined' || typeof URL.revokeObjectURL !== 'function') return;
  for (const url of urls) {
    if (typeof url === 'string' && url.startsWith('blob:')) {
      try {
        URL.revokeObjectURL(url);
      } catch {
        // ignore invalid or already-revoked URLs
      }
    }
  }
}

export function revokeProcessedImageVariants(variants?: Partial<ProcessedImageVariants> | null): void {
  if (!variants) return;
  revokeBlobUrls([variants.desktopUrl, variants.mobileUrl, variants.previewUrl]);
}

/**
 * Pure geometry helper computing center-crop source rectangle and target dimensions.
 * - exterior: normalized 16:9 (1920x1080 desktop, 960x540 mobile, 480x270 preview)
 * - interior: normalized 2:1 equirectangular (2048x1024)
 * - detail: preserves aspect ratio capped to maxWidth
 */
export function computeNormalizedCrop(
  srcW: number,
  srcH: number,
  targetW: number,
  targetH: number | null,
): CropRect {
  if (!Number.isFinite(srcW) || !Number.isFinite(srcH) || srcW <= 0 || srcH <= 0) {
    throw new Error('Invalid source image dimensions.');
  }
  if (
    !Number.isFinite(targetW) ||
    targetW <= 0 ||
    (targetH !== null && (!Number.isFinite(targetH) || targetH <= 0))
  ) {
    throw new Error('Invalid target crop dimensions.');
  }

  if (!targetH) {
    const scale = Math.min(1, targetW / srcW);
    return {
      sx: 0,
      sy: 0,
      sw: srcW,
      sh: srcH,
      outW: Math.max(1, Math.round(srcW * scale)),
      outH: Math.max(1, Math.round(srcH * scale)),
    };
  }

  const srcRatio = srcW / srcH;
  const dstRatio = targetW / targetH;

  let sx = 0;
  let sy = 0;
  let sw = srcW;
  let sh = srcH;

  if (srcRatio > dstRatio) {
    sw = Math.max(1, Math.min(srcW, Math.round(srcH * dstRatio)));
    sx = Math.max(0, Math.min(srcW - sw, Math.round((srcW - sw) / 2)));
  } else {
    sh = Math.max(1, Math.min(srcH, Math.round(srcW / dstRatio)));
    sy = Math.max(0, Math.min(srcH - sh, Math.round((srcH - sh) / 2)));
  }

  return {
    sx,
    sy,
    sw,
    sh,
    outW: Math.max(1, Math.round(targetW)),
    outH: Math.max(1, Math.round(targetH)),
  };
}

export function validateSourceImageFile(file: File): string | null {
  const rawType = (file.type ?? '').toLowerCase().split(';')[0].trim();
  const normalizedType = rawType === 'image/jpg' ? 'image/jpeg' : rawType;

  if (normalizedType) {
    if (!ALLOWED_CLIENT_MIMES.has(normalizedType)) {
      return `Unsupported file format (${file.type}). Please upload WebP, JPEG, or PNG images.`;
    }
  } else if (!ALLOWED_EXT_RE.test(file.name ?? '')) {
    return 'Unsupported file format (unknown). Please upload WebP, JPEG, or PNG images.';
  }

  if (!Number.isFinite(file.size) || file.size <= 0) {
    return 'Source image file is empty (0 bytes).';
  }
  if (file.size > 25 * 1024 * 1024) {
    return 'Source image exceeds 25 MB browser processing cap.';
  }
  return null;
}

function htmlCanvasToBlob(
  canvas: HTMLCanvasElement,
  mimeType: string,
  quality: number,
): Promise<Blob | null> {
  return new Promise<Blob | null>((resolve) => {
    try {
      canvas.toBlob((blob) => resolve(blob), mimeType, quality);
    } catch {
      resolve(null);
    }
  });
}

async function encodeCanvasToWebP(
  bitmap: ImageBitmap,
  rect: CropRect,
  quality: number,
): Promise<Blob> {
  if (typeof OffscreenCanvas !== 'undefined') {
    const canvas = new OffscreenCanvas(rect.outW, rect.outH);
    try {
      const ctx = canvas.getContext('2d');
      if (ctx && typeof canvas.convertToBlob === 'function') {
        ctx.drawImage(bitmap, rect.sx, rect.sy, rect.sw, rect.sh, 0, 0, rect.outW, rect.outH);
        try {
          const webp = await canvas.convertToBlob({ type: 'image/webp', quality });
          if (webp.type === 'image/webp' && webp.size > 0) {
            return webp;
          }
        } catch {
          // Fall back to JPEG below
        }
        const jpeg = await canvas.convertToBlob({ type: 'image/jpeg', quality });
        if (jpeg.size > 0) return jpeg;
        throw new Error('Image encoding failed');
      }
    } finally {
      canvas.width = 0;
      canvas.height = 0;
    }
  }

  if (typeof document === 'undefined') {
    throw new Error('Canvas image encoding is unavailable in this environment.');
  }

  const canvas = document.createElement('canvas');
  canvas.width = rect.outW;
  canvas.height = rect.outH;
  try {
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Could not acquire 2D canvas context');
    ctx.drawImage(bitmap, rect.sx, rect.sy, rect.sw, rect.sh, 0, 0, rect.outW, rect.outH);

    // Browsers that lack WebP canvas encoding silently return image/png per spec; fall back to JPEG.
    const webp = await htmlCanvasToBlob(canvas, 'image/webp', quality);
    if (webp && webp.type === 'image/webp' && webp.size > 0) {
      return webp;
    }

    const jpeg = await htmlCanvasToBlob(canvas, 'image/jpeg', quality);
    if (jpeg && jpeg.size > 0) {
      return jpeg;
    }

    throw new Error('Image encoding failed');
  } finally {
    canvas.width = 0;
    canvas.height = 0;
  }
}

async function encodeWithinSizeCap(
  bitmap: ImageBitmap,
  rect: CropRect,
  initialQuality: number,
  signal?: AbortSignal,
): Promise<Blob> {
  const candidates = Array.from(
    new Set([initialQuality, Math.min(initialQuality, 0.72), Math.min(initialQuality, 0.58)]),
  );

  let lastBlob: Blob | null = null;
  for (const quality of candidates) {
    throwIfAborted(signal);
    const blob = await encodeCanvasToWebP(bitmap, rect, quality);
    lastBlob = blob;
    if (blob.size <= MAX_CLIENT_UPLOAD_BYTES) {
      return blob;
    }
  }

  throw new Error(
    `Processed image (${Math.ceil((lastBlob?.size ?? 0) / (1024 * 1024))} MB) still exceeds the 5 MB R2 storage limit.`,
  );
}

/**
 * Client-side zero-server-cost image optimizer:
 * - Decodes image via createImageBitmap (automatically strips all EXIF/GPS metadata)
 * - Normalizes aspect ratios (16:9 exterior, 2:1 interior, natural detail)
 * - Encodes to high-quality WebP (84% desktop, 82% mobile, 70% instant hero preview) with JPEG fallback
 * - Enforces <= 5 MB storage cap before R2 upload
 */
export async function processImageForShowroom(
  file: File,
  role: ImageRole,
  includePreview = false,
  signal?: AbortSignal,
  forceRectilinearInterior = false,
): Promise<ProcessedImageVariants> {
  throwIfAborted(signal);

  const err = validateSourceImageFile(file);
  if (err) throw new Error(err);

  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    throw new Error(
      `Unable to decode "${file.name}". The file may be corrupted or not a valid WebP/JPEG/PNG image.`,
    );
  }

  try {
    throwIfAborted(signal);

    const srcW = bitmap.width;
    const srcH = bitmap.height;
    if (!Number.isFinite(srcW) || !Number.isFinite(srcH) || srcW <= 0 || srcH <= 0) {
      throw new Error(`Image "${file.name}" has invalid dimensions (${srcW}x${srcH}).`);
    }

    let desktopRect: CropRect;
    let mobileRect: CropRect | null = null;
    let previewRect: CropRect | null = null;
    let detectedInteriorMode: InteriorRenderMode | undefined;

    if (role === 'exterior') {
      const targetW = Math.min(1920, Math.max(1280, srcW));
      desktopRect = computeNormalizedCrop(srcW, srcH, targetW, Math.round((targetW * 9) / 16));
      mobileRect = computeNormalizedCrop(srcW, srcH, 960, 540);
      if (includePreview) {
        previewRect = computeNormalizedCrop(srcW, srcH, 480, 270);
      }
    } else if (role === 'interior') {
      if (forceRectilinearInterior) {
        detectedInteriorMode = 'cabin-views';
        desktopRect = computeNormalizedCrop(srcW, srcH, 1600, null);
      } else {
        const analysis = await analyzeInteriorFile(file, bitmap);
        throwIfAborted(signal);
        detectedInteriorMode = analysis.mode;
        desktopRect =
          analysis.mode === 'panorama'
            ? computeNormalizedCrop(srcW, srcH, 2048, 1024)
            : computeNormalizedCrop(srcW, srcH, 1600, null);
      }
    } else {
      desktopRect = computeNormalizedCrop(srcW, srcH, 1600, null);
    }

    const desktopBlob = await encodeWithinSizeCap(bitmap, desktopRect, 0.84, signal);
    const mobileBlob = mobileRect
      ? await encodeWithinSizeCap(bitmap, mobileRect, 0.82, signal)
      : undefined;
    const previewBlob = previewRect
      ? await encodeWithinSizeCap(bitmap, previewRect, 0.7, signal)
      : undefined;

    throwIfAborted(signal);

    let desktopUrl: string | undefined;
    let mobileUrl: string | undefined;
    let previewUrl: string | undefined;

    try {
      desktopUrl = URL.createObjectURL(desktopBlob);
      mobileUrl = mobileBlob ? URL.createObjectURL(mobileBlob) : undefined;
      previewUrl = previewBlob ? URL.createObjectURL(previewBlob) : undefined;

      return {
        desktopBlob,
        mobileBlob,
        previewBlob,
        desktopUrl,
        mobileUrl,
        previewUrl,
        mimeType: desktopBlob.type || 'image/webp',
        desktopBytes: desktopBlob.size,
        mobileBytes: mobileBlob?.size,
        detectedInteriorMode,
      };
    } catch (urlErr) {
      revokeBlobUrls([desktopUrl, mobileUrl, previewUrl]);
      throw urlErr;
    }
  } finally {
    bitmap.close();
  }
}

async function readJsonSafe<T>(res: Response): Promise<T | null> {
  const ct = res.headers?.get?.('content-type') ?? '';
  if (ct && !ct.toLowerCase().includes('application/json')) {
    return null;
  }
  try {
    return (await res.json()) as T;
  } catch {
    return null;
  }
}

async function sleepWithAbort(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return;
  throwIfAborted(signal);
  await new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(createAbortError());
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * Uploads a processed Blob to Cloudflare R2 via the Worker's signed upload flow.
 * Returns null if the user is not authenticated (unless throwOnError is set) or R2 is not bound yet.
 */
export async function uploadBlobToR2(
  blob: Blob,
  carId: string,
  filename: string,
  options?: UploadBlobOptions,
): Promise<string | null> {
  const signal = options?.signal;
  const throwOnError = Boolean(options?.throwOnError);

  throwIfAborted(signal);

  if (blob.size <= 0 || blob.size > MAX_CLIENT_UPLOAD_BYTES) {
    if (throwOnError) {
      throw new Error(`Upload "${filename}" size (${blob.size} bytes) is outside allowed bounds.`);
    }
    return null;
  }

  const presignRes = await fetch('/api/uploads/presign', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'include',
    signal,
    body: JSON.stringify({
      carId,
      filename,
      contentType: blob.type || 'image/webp',
      sizeBytes: blob.size,
    }),
  });

  if (!presignRes.ok) {
    if (!throwOnError) return null;
    if (presignRes.status === 401) {
      throw new Error('Session expired while preparing upload. Please sign in again.');
    }
    const errBody = await readJsonSafe<{ message?: string }>(presignRes);
    throw new Error(
      errBody?.message || `Failed to prepare upload for "${filename}" (HTTP ${presignRes.status}).`,
    );
  }

  const presignData = await readJsonSafe<{
    uploadUrl?: string;
    publicUrl?: string;
    r2Ready?: boolean;
  }>(presignRes);

  if (!presignData || !presignData.uploadUrl || !presignData.publicUrl) {
    return null;
  }

  if (!presignData.r2Ready) {
    return null;
  }

  let lastStatus = 0;
  let lastMessage: string | undefined;
  let lastError: unknown = null;

  for (let attempt = 0; attempt < 2; attempt++) {
    throwIfAborted(signal);
    if (attempt > 0) {
      await sleepWithAbort(400, signal);
    }

    try {
      const putRes = await fetch(presignData.uploadUrl, {
        method: 'PUT',
        headers: { 'Content-Type': blob.type || 'image/webp' },
        body: blob,
        signal,
      });

      if (putRes.ok) {
        return presignData.publicUrl;
      }

      lastStatus = putRes.status;
      const errBody = await readJsonSafe<{ message?: string }>(putRes);
      lastMessage = errBody?.message;

      // Retry once only on transient server/rate-limit errors
      if (putRes.status < 500 && putRes.status !== 429) {
        break;
      }
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') {
        throw err;
      }
      lastError = err;
    }
  }

  if (!throwOnError) {
    return null;
  }

  if (lastStatus > 0) {
    throw new Error(lastMessage || `Upload failed for "${filename}" (HTTP ${lastStatus}).`);
  }
  throw lastError instanceof Error
    ? lastError
    : new Error(`Network error uploading "${filename}" to storage.`);
}
