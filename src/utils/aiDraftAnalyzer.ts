export type AiCategoryId = 'exterior' | 'interior' | 'engine' | 'trunk' | 'wheel' | 'condition';

export interface AiVehicleProposal {
  make: string | null;
  model: string | null;
  year: number | null;
  mileageKm: number | null;
  powerHp: number | null;
  colorEn: string | null;
  colorEs: string | null;
  colorHex: string | null;
  fuelEn: string | null;
  fuelEs: string | null;
  transmissionEn: string | null;
  transmissionEs: string | null;
  summaryEn: string | null;
  summaryEs: string | null;
}

export type AiProposalField = keyof AiVehicleProposal;

export interface AiAnalyzeResponse {
  model: string;
  proposal: AiVehicleProposal;
  detectedFields: AiProposalField[];
}

export interface CategoryBlobCandidate {
  category: AiCategoryId;
  blob: Blob;
}

const MAX_ANALYSIS_IMAGES = 6;
const THUMB_MAX_DIM = 768;
const THUMB_QUALITY = 0.74;

/**
 * Picks up to 6 diverse image blobs across uploaded categories so Gemini sees
 * exterior angles (hero + rear), cabin/dash, engine bay, wheels, and trunk.
 */
export function selectAnalysisSamples(
  byCategory: Partial<Record<AiCategoryId, Blob[]>>,
): CategoryBlobCandidate[] {
  const samples: CategoryBlobCandidate[] = [];
  const push = (category: AiCategoryId, blob?: Blob) => {
    if (!blob || samples.length >= MAX_ANALYSIS_IMAGES) return;
    samples.push({ category, blob });
  };

  const ext = byCategory.exterior ?? [];
  const int = byCategory.interior ?? [];
  push('exterior', ext[0]);
  push('interior', int[0]);
  if (ext.length > 1) {
    push('exterior', ext[ext.length - 1]);
  }
  push('engine', byCategory.engine?.[0]);
  push('wheel', byCategory.wheel?.[0]);
  push('trunk', byCategory.trunk?.[0]);
  if (int.length > 1) {
    push('interior', int[1]);
  }
  push('condition', byCategory.condition?.[0]);

  return samples;
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = typeof reader.result === 'string' ? reader.result : '';
      const comma = result.indexOf(',');
      if (comma < 0) {
        reject(new Error('Failed to encode image thumbnail.'));
        return;
      }
      resolve(result.slice(comma + 1));
    };
    reader.onerror = () => reject(reader.error ?? new Error('Failed to read image blob.'));
    reader.readAsDataURL(blob);
  });
}

async function encodeThumbnailJpeg(blob: Blob): Promise<{ mimeType: string; data: string }> {
  if (typeof createImageBitmap !== 'function' || typeof document === 'undefined') {
    const data = await blobToBase64(blob);
    return { mimeType: blob.type || 'image/jpeg', data };
  }

  let bitmap: ImageBitmap | null = null;
  try {
    bitmap = await createImageBitmap(blob);
    const scale = Math.min(1, THUMB_MAX_DIM / Math.max(bitmap.width, bitmap.height, 1));
    const targetW = Math.max(1, Math.round(bitmap.width * scale));
    const targetH = Math.max(1, Math.round(bitmap.height * scale));

    const canvas = document.createElement('canvas');
    canvas.width = targetW;
    canvas.height = targetH;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('Canvas 2D context unavailable');
    }
    ctx.drawImage(bitmap, 0, 0, targetW, targetH);

    const jpegBlob = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob(
        (b) => (b ? resolve(b) : reject(new Error('JPEG encoding failed'))),
        'image/jpeg',
        THUMB_QUALITY,
      );
    });
    const data = await blobToBase64(jpegBlob);
    return { mimeType: 'image/jpeg', data };
  } finally {
    bitmap?.close();
  }
}

export async function analyzeUploadedCarPhotos(
  byCategory: Partial<Record<AiCategoryId, Blob[]>>,
  signal?: AbortSignal,
): Promise<AiAnalyzeResponse> {
  const samples = selectAnalysisSamples(byCategory);
  if (samples.length === 0) {
    throw new Error('Upload at least one photo before running AI detection.');
  }

  const images = await Promise.all(
    samples.map(async (sample) => {
      const encoded = await encodeThumbnailJpeg(sample.blob);
      return {
        category: sample.category,
        mimeType: encoded.mimeType,
        data: encoded.data,
      };
    }),
  );

  const res = await fetch('/api/dealer/analyze-photos', {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ images }),
    signal,
  });

  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as { error?: string; message?: string } | null;
    const err = new Error(body?.message || `AI analysis failed (${res.status}).`) as Error & {
      code?: string;
      status?: number;
    };
    err.code = body?.error;
    err.status = res.status;
    throw err;
  }

  return (await res.json()) as AiAnalyzeResponse;
}
