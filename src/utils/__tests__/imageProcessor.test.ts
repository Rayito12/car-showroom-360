import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  MAX_CLIENT_UPLOAD_BYTES,
  computeNormalizedCrop,
  processImageForShowroom,
  revokeBlobUrls,
  revokeProcessedImageVariants,
  uploadBlobToR2,
  validateSourceImageFile,
} from '../imageProcessor';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('Client-side imageProcessor crop geometry & validation', () => {
  it('center-crops wider 4:3/3:2 photos cleanly to 16:9 exterior breakpoints', () => {
    const rect = computeNormalizedCrop(4000, 3000, 1920, 1080);
    expect(rect.outW).toBe(1920);
    expect(rect.outH).toBe(1080);
    expect(rect.sx).toBe(0);
    expect(rect.sw).toBe(4000);
    expect(rect.sh).toBe(2250);
    expect(rect.sy).toBe(375);
  });

  it('center-crops tall portrait images horizontally to 16:9', () => {
    const rect = computeNormalizedCrop(1000, 2000, 1920, 1080);
    expect(rect.outW).toBe(1920);
    expect(rect.outH).toBe(1080);
    expect(rect.sx).toBe(0);
    expect(rect.sw).toBe(1000);
    expect(rect.sh).toBe(563);
    expect(rect.sy).toBe(719);
  });

  it('preserves natural aspect ratio for detail photos capped at maxWidth without upscaling', () => {
    const rect = computeNormalizedCrop(3200, 2400, 1600, null);
    expect(rect.outW).toBe(1600);
    expect(rect.outH).toBe(1200);
    expect(rect.sx).toBe(0);
    expect(rect.sy).toBe(0);

    const small = computeNormalizedCrop(800, 600, 1600, null);
    expect(small.outW).toBe(800);
    expect(small.outH).toBe(600);
  });

  it('rejects zero, negative, and non-finite crop dimensions', () => {
    expect(() => computeNormalizedCrop(0, 100, 1920, 1080)).toThrow(/Invalid source/);
    expect(() => computeNormalizedCrop(1920, -10, 1920, 1080)).toThrow(/Invalid source/);
    expect(() => computeNormalizedCrop(Number.NaN, 100, 1920, 1080)).toThrow(/Invalid source/);
    expect(() => computeNormalizedCrop(1920, 1080, 0, 1080)).toThrow(/Invalid target/);
    expect(() => computeNormalizedCrop(1920, 1080, 1920, 0)).toThrow(/Invalid target/);
  });

  it('validates MIME types, empty files, 25MB cap, and unknown-MIME image extensions', () => {
    const valid = new File([new Uint8Array(100)], 'photo.jpg', { type: 'image/jpeg' });
    expect(validateSourceImageFile(valid)).toBeNull();

    const jpgAlias = new File([new Uint8Array(100)], 'photo.jpg', { type: 'image/jpg' });
    expect(validateSourceImageFile(jpgAlias)).toBeNull();

    const emptyMimeAllowedExt = new File([new Uint8Array(100)], 'frame.webp', { type: '' });
    expect(validateSourceImageFile(emptyMimeAllowedExt)).toBeNull();

    const emptyBytes = new File([new Uint8Array(0)], 'empty.jpg', { type: 'image/jpeg' });
    expect(validateSourceImageFile(emptyBytes)).toContain('empty');

    const badMime = new File([new Uint8Array(100)], 'doc.pdf', { type: 'application/pdf' });
    expect(validateSourceImageFile(badMime)).toContain('Unsupported');

    const badExt = new File([new Uint8Array(100)], 'photo.heic', { type: '' });
    expect(validateSourceImageFile(badExt)).toContain('Unsupported');

    const oversized = {
      name: 'huge.png',
      type: 'image/png',
      size: 26 * 1024 * 1024,
    } as File;
    expect(validateSourceImageFile(oversized)).toContain('25 MB');
  });
});

describe('processImageForShowroom, canvas fallback & Blob cleanup', () => {
  it('processes exterior image, closes bitmap, zeroes OffscreenCanvas, and falls back to JPEG when WebP returns PNG', async () => {
    const closeSpy = vi.fn();
    vi.stubGlobal('createImageBitmap', vi.fn(async () => ({ width: 1920, height: 1080, close: closeSpy })));

    const createdCanvases: Array<{ width: number; height: number }> = [];
    class FakeOffscreenCanvas {
      width: number;
      height: number;
      constructor(w: number, h: number) {
        this.width = w;
        this.height = h;
        createdCanvases.push(this);
      }
      getContext() {
        return { drawImage: vi.fn() };
      }
      async convertToBlob(opts: { type: string }) {
        // Simulate Safari returning image/png when asked for image/webp
        if (opts.type === 'image/webp') {
          return new Blob([new Uint8Array(64)], { type: 'image/png' });
        }
        return new Blob([new Uint8Array(32)], { type: 'image/jpeg' });
      }
    }
    vi.stubGlobal('OffscreenCanvas', FakeOffscreenCanvas);

    let urlSeq = 0;
    const createSpy = vi.fn(() => `blob:mock-${++urlSeq}`);
    const revokeSpy = vi.fn();
    vi.stubGlobal('URL', { createObjectURL: createSpy, revokeObjectURL: revokeSpy });

    const file = new File([new Uint8Array(100)], 'car.jpg', { type: 'image/jpeg' });
    const result = await processImageForShowroom(file, 'exterior', true);

    expect(result.mimeType).toBe('image/jpeg');
    expect(result.desktopUrl).toBe('blob:mock-1');
    expect(result.mobileUrl).toBe('blob:mock-2');
    expect(result.previewUrl).toBe('blob:mock-3');
    expect(closeSpy).toHaveBeenCalledTimes(1);
    expect(createdCanvases.length).toBe(3);
    expect(createdCanvases.every((c) => c.width === 0 && c.height === 0)).toBe(true);

    revokeProcessedImageVariants(result);
    revokeBlobUrls(['/media/non-blob.webp', 'https://example.com/a.jpg', undefined]);
    expect(revokeSpy).toHaveBeenCalledTimes(3);
  });

  it('handles HTMLCanvasElement WebP->JPEG fallback and cleans up canvas dimensions', async () => {
    const closeSpy = vi.fn();
    vi.stubGlobal('createImageBitmap', vi.fn(async () => ({ width: 1600, height: 1200, close: closeSpy })));
    vi.stubGlobal('OffscreenCanvas', undefined);

    const fakeCanvas = {
      width: 0,
      height: 0,
      getContext: () => ({ drawImage: vi.fn() }),
      toBlob: (cb: (b: Blob | null) => void, mime: string) => {
        if (mime === 'image/webp') {
          cb(null);
        } else {
          cb(new Blob([new Uint8Array(40)], { type: 'image/jpeg' }));
        }
      },
    };
    vi.stubGlobal('document', {
      createElement: vi.fn(() => fakeCanvas),
    });
    vi.stubGlobal('URL', {
      createObjectURL: vi.fn(() => 'blob:html-fallback-1'),
      revokeObjectURL: vi.fn(),
    });

    const file = new File([new Uint8Array(50)], 'detail.png', { type: 'image/png' });
    const result = await processImageForShowroom(file, 'detail', false);
    expect(result.mimeType).toBe('image/jpeg');
    expect(fakeCanvas.width).toBe(0);
    expect(fakeCanvas.height).toBe(0);
    expect(closeSpy).toHaveBeenCalledTimes(1);
  });

  it('throws clear errors on corrupt images and 0x0 decoded bitmaps while closing bitmap', async () => {
    vi.stubGlobal('createImageBitmap', vi.fn().mockRejectedValueOnce(new Error('EncodingError')));
    const badFile = new File([new Uint8Array(10)], 'corrupt.jpg', { type: 'image/jpeg' });
    await expect(processImageForShowroom(badFile, 'detail')).rejects.toThrow(/Unable to decode "corrupt.jpg"/);

    const closeSpy = vi.fn();
    vi.stubGlobal('createImageBitmap', vi.fn(async () => ({ width: 0, height: 0, close: closeSpy })));
    await expect(processImageForShowroom(badFile, 'detail')).rejects.toThrow(/invalid dimensions/);
    expect(closeSpy).toHaveBeenCalledTimes(1);
  });

  it('steps down quality when initial encode exceeds 5MB and revokes partial Blob URLs on URL failure', async () => {
    const closeSpy = vi.fn();
    vi.stubGlobal('createImageBitmap', vi.fn(async () => ({ width: 2048, height: 1024, close: closeSpy })));

    const qualitiesSeen: number[] = [];
    class StepDownCanvas {
      width = 0;
      height = 0;
      getContext() {
        return { drawImage: vi.fn() };
      }
      async convertToBlob(opts: { quality: number }) {
        qualitiesSeen.push(opts.quality);
        const size = opts.quality > 0.75 ? MAX_CLIENT_UPLOAD_BYTES + 10 : 1024;
        return new Blob([new Uint8Array(size)], { type: 'image/webp' });
      }
    }
    vi.stubGlobal('OffscreenCanvas', StepDownCanvas);

    const revokeSpy = vi.fn();
    let callCount = 0;
    vi.stubGlobal('URL', {
      createObjectURL: vi.fn(() => {
        callCount++;
        if (callCount === 2) throw new Error('Out of blob memory');
        return `blob:partial-${callCount}`;
      }),
      revokeObjectURL: revokeSpy,
    });

    const file = new File([new Uint8Array(100)], 'spin.jpg', { type: 'image/jpeg' });
    await expect(processImageForShowroom(file, 'exterior', false)).rejects.toThrow(/Out of blob memory/);
    expect(qualitiesSeen.length).toBeGreaterThanOrEqual(2);
    expect(revokeSpy).toHaveBeenCalledWith('blob:partial-1');
    expect(closeSpy).toHaveBeenCalledTimes(1);
  });
});

describe('uploadBlobToR2', () => {
  it('returns null when r2Ready is false', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        new Response(
          JSON.stringify({
            uploadUrl: 'https://example.com/put',
            publicUrl: 'https://example.com/media/a.webp',
            r2Ready: false,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      ),
    );

    const url = await uploadBlobToR2(new Blob([new Uint8Array(10)], { type: 'image/webp' }), 'car-1', 'a.webp');
    expect(url).toBeNull();
  });

  it('retries transient 503 PUT once and throws on 401 when throwOnError is true', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            uploadUrl: 'https://example.com/put',
            publicUrl: 'https://example.com/media/a.webp',
            r2Ready: true,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      )
      .mockResolvedValueOnce(new Response('retry me', { status: 503 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ ok: true }), { status: 200 }));

    vi.stubGlobal('fetch', fetchMock);

    const publicUrl = await uploadBlobToR2(
      new Blob([new Uint8Array(10)], { type: 'image/webp' }),
      'car-1',
      'a.webp',
      { throwOnError: true },
    );
    expect(publicUrl).toBe('https://example.com/media/a.webp');
    expect(fetchMock).toHaveBeenCalledTimes(3);

    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(JSON.stringify({ error: 'unauthorized' }), { status: 401 })),
    );
    await expect(
      uploadBlobToR2(new Blob([new Uint8Array(10)], { type: 'image/webp' }), 'car-1', 'a.webp', {
        throwOnError: true,
      }),
    ).rejects.toThrow(/Session expired/);
  });

  it('auto-detects interior mode: preserves 4:3 photo aspect ratio and normalizes true 2:1 panorama', async () => {
    const dimsCreated: Array<{ width: number; height: number }> = [];
    class TrackingCanvas {
      width: number;
      height: number;
      constructor(w: number, h: number) {
        this.width = w;
        this.height = h;
        dimsCreated.push({ width: w, height: h });
      }
      getContext() {
        return { drawImage: vi.fn() };
      }
      async convertToBlob() {
        return new Blob([new Uint8Array(128)], { type: 'image/webp' });
      }
    }
    vi.stubGlobal('OffscreenCanvas', TrackingCanvas);
    let seq = 0;
    vi.stubGlobal('URL', {
      createObjectURL: vi.fn(() => `blob:int-${++seq}`),
      revokeObjectURL: vi.fn(),
    });

    // 1. Standard 4:3 phone interior photo -> cabin-views, keeps 1280x960 (no 2:1 crop)
    vi.stubGlobal(
      'createImageBitmap',
      vi.fn(async () => ({ width: 1280, height: 960, close: vi.fn() })),
    );
    const phonePhoto = new File([new Uint8Array(64)], 'cabin.jpg', { type: 'image/jpeg' });
    const phoneRes = await processImageForShowroom(phonePhoto, 'interior');
    expect(phoneRes.detectedInteriorMode).toBe('cabin-views');
    expect(dimsCreated[0]).toEqual({ width: 1280, height: 960 });

    // 2. True 2:1 GPano equirectangular panorama -> panorama, normalized 2048x1024
    dimsCreated.length = 0;
    const gpanoBytes = new TextEncoder().encode(
      '<GPano:ProjectionType>equirectangular</GPano:ProjectionType>',
    );
    vi.stubGlobal(
      'createImageBitmap',
      vi.fn(async () => ({ width: 4096, height: 2048, close: vi.fn() })),
    );
    const panoFile = new File([gpanoBytes], 'pano360.jpg', { type: 'image/jpeg' });
    const panoRes = await processImageForShowroom(panoFile, 'interior');
    expect(panoRes.detectedInteriorMode).toBe('panorama');
    expect(dimsCreated[0]).toEqual({ width: 2048, height: 1024 });

    // 3. Multi-file upload override forces rectilinear cabin-views even for 2:1 image
    dimsCreated.length = 0;
    const forcedRes = await processImageForShowroom(panoFile, 'interior', false, undefined, true);
    expect(forcedRes.detectedInteriorMode).toBe('cabin-views');
    expect(dimsCreated[0]).toEqual({ width: 1600, height: 800 });
  });
});
