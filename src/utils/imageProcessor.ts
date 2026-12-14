export const MAX_CLIENT_UPLOAD_BYTES = 5 * 1024 * 1024; // 5 MB
export const ALLOWED_CLIENT_MIMES = new Set(['image/webp', 'image/jpeg', 'image/png']);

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
  if (!targetH) {
    const scale = Math.min(1, targetW / Math.max(1, srcW));
    return {
      sx: 0,
      sy: 0,
      sw: srcW,
      sh: srcH,
      outW: Math.max(1, Math.round(srcW * scale)),
      outH: Math.max(1, Math.round(srcH * scale)),
    };
  }

  const srcRatio = srcW / Math.max(1, srcH);
  const dstRatio = targetW / targetH;

  let sx = 0;
  let sy = 0;
  let sw = srcW;
  let sh = srcH;

  if (srcRatio > dstRatio) {
    sw = Math.round(srcH * dstRatio);
    sx = Math.round((srcW - sw) / 2);
  } else {
    sh = Math.round(srcW / dstRatio);
    sy = Math.round((srcH - sh) / 2);
  }

  return { sx, sy, sw, sh, outW: targetW, outH: targetH };
}

export function validateSourceImageFile(file: File): string | null {
  if (!ALLOWED_CLIENT_MIMES.has(file.type)) {
    return `Unsupported file format (${file.type || 'unknown'}). Please upload WebP, JPEG, or PNG images.`;
  }
  if (file.size > 25 * 1024 * 1024) {
    return 'Source image exceeds 25 MB browser processing cap.';
  }
  return null;
}

async function encodeCanvasToWebP(
  bitmap: ImageBitmap,
  rect: CropRect,
  quality: number,
): Promise<Blob> {
  if (typeof OffscreenCanvas !== 'undefined') {
    const canvas = new OffscreenCanvas(rect.outW, rect.outH);
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Could not acquire 2D canvas context');
    ctx.drawImage(bitmap, rect.sx, rect.sy, rect.sw, rect.sh, 0, 0, rect.outW, rect.outH);
    try {
      return await canvas.convertToBlob({ type: 'image/webp', quality });
    } catch {
      return await canvas.convertToBlob({ type: 'image/jpeg', quality });
    }
  }

  const canvas = document.createElement('canvas');
  canvas.width = rect.outW;
  canvas.height = rect.outH;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Could not acquire 2D canvas context');
  ctx.drawImage(bitmap, rect.sx, rect.sy, rect.sw, rect.sh, 0, 0, rect.outW, rect.outH);

  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (blob) resolve(blob);
        else reject(new Error('Image encoding failed'));
      },
      'image/webp',
      quality,
    );
  });
}

/**
 * Client-side zero-server-cost image optimizer:
 * - Decodes image via createImageBitmap (automatically strips all EXIF/GPS metadata)
 * - Normalizes aspect ratios (16:9 exterior, 2:1 interior, natural detail)
 * - Encodes to high-quality WebP (84% desktop, 82% mobile, 70% instant hero preview)
 * - Enforces <= 5 MB storage cap before R2 upload
 */
export async function processImageForShowroom(
  file: File,
  role: ImageRole,
  includePreview = false,
): Promise<ProcessedImageVariants> {
  const err = validateSourceImageFile(file);
  if (err) throw new Error(err);

  const bitmap = await createImageBitmap(file);
  try {
    const srcW = bitmap.width;
    const srcH = bitmap.height;

    let desktopRect: CropRect;
    let mobileRect: CropRect | null = null;
    let previewRect: CropRect | null = null;

    if (role === 'exterior') {
      desktopRect = computeNormalizedCrop(srcW, srcH, Math.min(1920, Math.max(1280, srcW)), Math.round(Math.min(1920, Math.max(1280, srcW)) * 9 / 16));
      mobileRect = computeNormalizedCrop(srcW, srcH, 960, 540);
      if (includePreview) {
        previewRect = computeNormalizedCrop(srcW, srcH, 480, 270);
      }
    } else if (role === 'interior') {
      desktopRect = computeNormalizedCrop(srcW, srcH, 2048, 1024);
    } else {
      desktopRect = computeNormalizedCrop(srcW, srcH, 1600, null);
    }

    const desktopBlob = await encodeCanvasToWebP(bitmap, desktopRect, 0.84);
    if (desktopBlob.size > MAX_CLIENT_UPLOAD_BYTES) {
      throw new Error('Processed image still exceeds the 5 MB R2 storage limit.');
    }

    const mobileBlob = mobileRect ? await encodeCanvasToWebP(bitmap, mobileRect, 0.82) : undefined;
    const previewBlob = previewRect ? await encodeCanvasToWebP(bitmap, previewRect, 0.70) : undefined;

    return {
      desktopBlob,
      mobileBlob,
      previewBlob,
      desktopUrl: URL.createObjectURL(desktopBlob),
      mobileUrl: mobileBlob ? URL.createObjectURL(mobileBlob) : undefined,
      previewUrl: previewBlob ? URL.createObjectURL(previewBlob) : undefined,
      mimeType: desktopBlob.type || 'image/webp',
      desktopBytes: desktopBlob.size,
      mobileBytes: mobileBlob?.size,
    };
  } finally {
    bitmap.close();
  }
}

/**
 * Uploads a processed Blob to Cloudflare R2 via the Worker's signed upload flow.
 * Returns null if the user is not authenticated or R2 is not bound yet (caller keeps local preview URL).
 */
export async function uploadBlobToR2(
  blob: Blob,
  carId: string,
  filename: string,
): Promise<string | null> {
  const presignRes = await fetch('/api/uploads/presign', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'include',
    body: JSON.stringify({
      carId,
      filename,
      contentType: blob.type || 'image/webp',
      sizeBytes: blob.size,
    }),
  });

  if (!presignRes.ok) {
    return null;
  }

  const presignData = (await presignRes.json()) as {
    uploadUrl: string;
    publicUrl: string;
    r2Ready: boolean;
  };

  if (!presignData.r2Ready) {
    return null;
  }

  const putRes = await fetch(presignData.uploadUrl, {
    method: 'PUT',
    headers: { 'Content-Type': blob.type || 'image/webp' },
    body: blob,
  });

  if (!putRes.ok) {
    return null;
  }

  return presignData.publicUrl;
}
