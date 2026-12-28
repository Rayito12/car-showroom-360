import { describe, expect, it } from 'vitest';
import {
  classifyLuminanceGrid,
  convertSphereHotspotToRectilinear,
  hasEquirectangularXmp,
} from '../interiorModeDetector';

function buildTextBytes(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

/**
 * Generates a 256x128 synthetic luminance grid where pixels in [sharpStart, sharpEnd)
 * alternate sharply (high gradient) and outer wings stay smooth (low gradient).
 */
function buildSyntheticLuma(w: number, h: number, sharpStart: number, sharpEnd: number): Uint8Array {
  const luma = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (x >= sharpStart && x < sharpEnd) {
        // 2x2 high-contrast blocks (avoids central-difference aliasing at period 2)
        luma[y * w + x] = (Math.floor(x / 2) + Math.floor(y / 2)) % 2 === 0 ? 220 : 30;
      } else {
        // Smooth low-gradient blurred filler wing
        luma[y * w + x] = Math.round(90 + (x / w) * 10);
      }
    }
  }
  return luma;
}

describe('hasEquirectangularXmp', () => {
  it('accepts full GPano equirectangular XMP attribute and element syntax', () => {
    const attrXmp = buildTextBytes(
      '<rdf:Description GPano:ProjectionType="equirectangular" GPano:CroppedAreaImageWidthPixels="4096" GPano:FullPanoWidthPixels="4096" />',
    );
    expect(hasEquirectangularXmp(attrXmp)).toBe(true);

    const tagXmp = buildTextBytes(
      '<GPano:ProjectionType>equirectangular</GPano:ProjectionType>',
    );
    expect(hasEquirectangularXmp(tagXmp)).toBe(true);
  });

  it('rejects partial cropped GPano panoramas and plain image headers', () => {
    const partial = buildTextBytes(
      '<rdf:Description GPano:ProjectionType="equirectangular" GPano:CroppedAreaImageWidthPixels="2000" GPano:FullPanoWidthPixels="4096" />',
    );
    expect(hasEquirectangularXmp(partial)).toBe(false);

    const plainJpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46]);
    expect(hasEquirectangularXmp(plainJpeg)).toBe(false);
  });
});

describe('classifyLuminanceGrid', () => {
  it('routes non-2:1 photos (4:3, portrait, 16:9) to cabin-views', () => {
    expect(classifyLuminanceGrid(null, 256, 128, 1280, 960)).toMatchObject({
      mode: 'cabin-views',
      reason: 'non-equirectangular-aspect',
      sharpLeftPct: 0,
      sharpRightPct: 100,
    });
    expect(classifyLuminanceGrid(null, 256, 128, 960, 1280)).toMatchObject({
      mode: 'cabin-views',
      reason: 'non-equirectangular-aspect',
    });
    expect(classifyLuminanceGrid(null, 256, 128, 1600, 900)).toMatchObject({
      mode: 'cabin-views',
      reason: 'non-equirectangular-aspect',
    });
  });

  it('routes low-resolution 2:1 images to cabin-views', () => {
    expect(classifyLuminanceGrid(null, 256, 128, 800, 400)).toMatchObject({
      mode: 'cabin-views',
      reason: 'low-resolution',
    });
  });

  it('detects blurred side wings on padded 2:1 composites and returns tight crop bounds', () => {
    const luma = buildSyntheticLuma(256, 128, 44, 212);
    const result = classifyLuminanceGrid(luma, 256, 128, 2048, 1024);
    expect(result.mode).toBe('cabin-views');
    expect(result.reason).toBe('blurred-wings');
    expect(result.sharpLeftPct).toBeGreaterThan(10);
    expect(result.sharpLeftPct).toBeLessThan(25);
    expect(result.sharpRightPct).toBeGreaterThan(75);
    expect(result.sharpRightPct).toBeLessThan(90);
  });

  it('keeps sharp edge-to-edge 2:1 images in true 360 panorama mode', () => {
    const luma = buildSyntheticLuma(256, 128, 0, 256);
    const result = classifyLuminanceGrid(luma, 256, 128, 2048, 1024);
    expect(result).toMatchObject({
      mode: 'panorama',
      reason: 'true-equirectangular',
      sharpLeftPct: 0,
      sharpRightPct: 100,
    });
  });

  it('auto-clamps pitch when top and bottom pole bands are flat synthetic caps', () => {
    const w = 256;
    const h = 128;
    const luma = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        // Flat top (y < 36) and flat bottom (y > 96), sharp textured ring in middle
        if (y < 36 || y > 96) {
          luma[y * w + x] = 140;
        } else {
          luma[y * w + x] = ((x * 29 + y * 17) & 1) === 0 ? 50 : 210;
        }
      }
    }
    const result = classifyLuminanceGrid(luma, w, h, 4096, 2048);
    expect(result.mode).toBe('panorama');
    expect(result.suggestedMaxPitch).toBeDefined();
    expect(result.suggestedMinPitch).toBeDefined();
    expect(result.suggestedMaxPitch!).toBeLessThan(0.5);
    expect(result.suggestedMinPitch!).toBeGreaterThan(-0.6);
  });

  it('honors GPano XMP override for full equirectangular panoramas >= 1200px', () => {
    const result = classifyLuminanceGrid(null, 256, 128, 4096, 2048, true);
    expect(result).toMatchObject({
      mode: 'panorama',
      reason: 'gpano-xmp',
      sharpLeftPct: 0,
      sharpRightPct: 100,
    });
  });
});

describe('convertSphereHotspotToRectilinear', () => {
  it('remaps spherical (yaw, pitch) into cropped sharp cabin percentages', () => {
    const hs = {
      id: 'int-odometer',
      yaw: -0.3,
      pitch: 0.05,
      title: 'Odometer',
      description: '232,972 km',
    };
    const mapped = convertSphereHotspotToRectilinear(hs, 20, 80);
    // rawXPct = (-0.3 / 2pi + 0.5)*100 ≈ 45.23; within [20, 80] => (25.23/60)*100 ≈ 42.0
    expect(mapped.x).toBeGreaterThan(39);
    expect(mapped.x).toBeLessThan(45);
    expect(mapped.y).toBeGreaterThan(45);
    expect(mapped.y).toBeLessThan(52);
    expect(mapped.id).toBe('int-odometer');
  });

  it('clamps extreme out-of-frame angles safely within [8..92]% x [12..88]%', () => {
    const far = {
      id: 'far',
      yaw: -Math.PI,
      pitch: 1.5,
      title: 'Far',
      description: 'Edge',
    };
    const mapped = convertSphereHotspotToRectilinear(far, 20, 80);
    expect(mapped.x).toBe(8);
    expect(mapped.y).toBe(12);
  });
});
