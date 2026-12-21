import { describe, expect, it } from 'vitest';
import { resolveHotspotPosition } from '../hotspotInterpolation';
import { normalizeCloudImageUrl, normalizeCloudImageUrls } from '../cloudImport';
import { extractGoogleAppId } from '../googleDrivePicker';
import { resolveLocalizedText } from '../../i18n/I18nContext';
import { computeDiscountPercent, type ExteriorHotspot } from '../../types/car';
import { clampPanoramaPosition } from '../panoramaBounds';

describe('hotspotInterpolation', () => {
  const trackedHotspot: ExteriorHotspot = {
    id: 'engine',
    type: 'detail',
    category: 'engine',
    mode: 'tracked',
    title: 'Engine',
    description: 'Engine bay',
    keyframes: {
      '1': [50, 50],
      '5': [70, 60],
      '47': [40, 46],
    },
  };

  it('returns exact coordinates on a keyframe', () => {
    const pos = resolveHotspotPosition(trackedHotspot, 1, 48);
    expect(pos.visible).toBe(true);
    expect(pos.x).toBe(50);
    expect(pos.y).toBe(50);
  });

  it('linearly interpolates between adjacent keyframes', () => {
    const pos = resolveHotspotPosition(trackedHotspot, 3, 48);
    expect(pos.visible).toBe(true);
    expect(pos.x).toBe(60);
    expect(pos.y).toBe(55);
  });

  it('interpolates cleanly across the 48 -> 1 wrap-around seam', () => {
    const pos = resolveHotspotPosition(trackedHotspot, 48, 48);
    expect(pos.visible).toBe(true);
    expect(pos.x).toBe(45);
    expect(pos.y).toBe(48);
  });

  it('hides hotspot when outside active keyframe span', () => {
    const pos = resolveHotspotPosition(trackedHotspot, 24, 48);
    expect(pos.visible).toBe(false);
  });

  it('respects visibleFrames on pinned hotspots', () => {
    const pinned: ExteriorHotspot = {
      id: 'pin',
      type: 'detail',
      category: 'feature',
      mode: 'pinned',
      position: [30, 40],
      visibleFrames: [10, 20],
      title: 'Pin',
      description: 'Pinned note',
    };
    expect(resolveHotspotPosition(pinned, 15, 48).visible).toBe(true);
    expect(resolveHotspotPosition(pinned, 25, 48).visible).toBe(false);
  });
});

describe('normalizeCloudImageUrl & normalizeCloudImageUrls', () => {
  it('converts Google Drive /file/d/<id>/view, /open, /uc, and thumbnail links to direct image URLs', () => {
    const res = normalizeCloudImageUrl(
      'https://drive.google.com/file/d/1AbCdEfGhIjKlMnOpQrStUvWxYz/view?usp=sharing',
    );
    expect(res?.provider).toBe('google-drive');
    expect(res?.resolvedUrl).toBe('https://lh3.googleusercontent.com/d/1AbCdEfGhIjKlMnOpQrStUvWxYz');

    const openLink = normalizeCloudImageUrl('https://drive.google.com/open?id=1OpenId12345');
    expect(openLink?.provider).toBe('google-drive');
    expect(openLink?.resolvedUrl).toBe('https://lh3.googleusercontent.com/d/1OpenId12345');

    const ucLink = normalizeCloudImageUrl(
      'https://drive.google.com/uc?export=view&id=1UcId12345',
    );
    expect(ucLink?.resolvedUrl).toBe('https://lh3.googleusercontent.com/d/1UcId12345');

    const usercontent = normalizeCloudImageUrl(
      'https://drive.usercontent.google.com/download?id=1UserContentId',
    );
    expect(usercontent?.provider).toBe('google-drive');
    expect(usercontent?.resolvedUrl).toBe('https://lh3.googleusercontent.com/d/1UserContentId');

    const multiAccount = normalizeCloudImageUrl(
      'https://drive.google.com/file/u/0/d/1MultiAcctId_12/view?usp=sharing',
    );
    expect(multiAccount?.provider).toBe('google-drive');
    expect(multiAccount?.resolvedUrl).toBe('https://lh3.googleusercontent.com/d/1MultiAcctId_12');
  });

  it('rejects Google Drive folder links, Docs URLs, and spoofed hostnames', () => {
    expect(
      normalizeCloudImageUrl('https://drive.google.com/drive/folders/1AbCdEfGhIjKlMnOp'),
    ).toBeNull();
    expect(normalizeCloudImageUrl('https://drive.google.com/drive/my-drive')).toBeNull();
    expect(normalizeCloudImageUrl('https://docs.google.com/document/d/123/edit')).toBeNull();
    expect(
      normalizeCloudImageUrl('https://drive.google.com.evil.com/file/d/1AbCd/view'),
    ).toBeNull();
    expect(
      normalizeCloudImageUrl('https://dropbox.com.evil.com/s/abc/car.jpg?dl=0'),
    ).toBeNull();
  });

  it('converts Dropbox ?dl=0 links to ?raw=1 and rejects Dropbox folder shares', () => {
    const res = normalizeCloudImageUrl('https://www.dropbox.com/s/abc/car.jpg?dl=0');
    expect(res?.provider).toBe('dropbox');
    expect(res?.resolvedUrl).toContain('raw=1');
    expect(res?.resolvedUrl).not.toContain('dl=0');

    expect(
      normalizeCloudImageUrl('https://www.dropbox.com/scl/fo/abc123/folder?rlkey=xyz'),
    ).toBeNull();
    expect(normalizeCloudImageUrl('https://www.dropbox.com/sh/abc123/folder')).toBeNull();
  });

  it('rejects non-http URLs, control characters, and URLs with embedded credentials, and handles malformed % sequences safely', () => {
    expect(normalizeCloudImageUrl('javascript:alert(1)')).toBeNull();
    expect(normalizeCloudImageUrl('not a url')).toBeNull();
    expect(normalizeCloudImageUrl('https://user:pass@example.com/car.jpg')).toBeNull();
    expect(normalizeCloudImageUrl('https://example.com/car.jpg\u0000.png')).toBeNull();

    const malformed = normalizeCloudImageUrl('https://example.com/cars/bad%ZZname.jpg');
    expect(malformed?.provider).toBe('direct');
    expect(malformed?.label).toBe('bad%ZZname.jpg');
  });

  it('splits and deduplicates multiple Google Drive, Dropbox, and image URLs while preserving CDN commas', () => {
    const input = [
      'https://drive.google.com/file/d/1FrameOneId/view?usp=sharing',
      'https://drive.google.com/file/d/1FrameTwoId/view?usp=sharing, https://drive.google.com/file/d/1FrameOneId/view',
      'https://www.dropbox.com/s/abc/car.jpg?dl=0',
      'https://www.dropbox.com/s/abc/car.jpg?raw=1',
      'https://res.cloudinary.com/demo/image/upload/w_1200,q_auto/car.jpg,https://example.com/rear.webp',
      'invalid-entry',
    ].join('\n');
    const results = normalizeCloudImageUrls(input);
    expect(results).toHaveLength(5);
    expect(results[0].resolvedUrl).toBe('https://lh3.googleusercontent.com/d/1FrameOneId');
    expect(results[1].resolvedUrl).toBe('https://lh3.googleusercontent.com/d/1FrameTwoId');
    expect(results[2].provider).toBe('dropbox');
    expect(results[3].resolvedUrl).toBe(
      'https://res.cloudinary.com/demo/image/upload/w_1200,q_auto/car.jpg',
    );
    expect(results[4].resolvedUrl).toBe('https://example.com/rear.webp');
  });
});

describe('computeDiscountPercent & extractGoogleAppId', () => {
  it('computes rounded discount percentages only for valid price reductions', () => {
    expect(computeDiscountPercent(90000, 100000)).toBe(10);
    expect(computeDiscountPercent(115000, 127850)).toBe(10);
    expect(computeDiscountPercent(100000, 100000)).toBeNull();
    expect(computeDiscountPercent(110000, 100000)).toBeNull();
    expect(computeDiscountPercent(0, 100000)).toBeNull();
    expect(computeDiscountPercent(90000, undefined)).toBeNull();
  });

  it('extracts numeric Google Cloud project number appId from OAuth Client ID', () => {
    expect(extractGoogleAppId('262356809544-abc123def456.apps.googleusercontent.com')).toBe(
      '262356809544',
    );
    expect(extractGoogleAppId('  9988776655-xyz.apps.googleusercontent.com  ')).toBe('9988776655');
    expect(extractGoogleAppId('not-a-numeric-prefix.apps.googleusercontent.com')).toBeNull();
    expect(extractGoogleAppId('')).toBeNull();
  });
});

describe('resolveLocalizedText', () => {
  it('resolves en and es-ES objects and plain-string fallbacks', () => {
    expect(resolveLocalizedText({ en: 'Trunk', 'es-ES': 'Maletero' }, 'es-ES')).toBe('Maletero');
    expect(resolveLocalizedText({ en: 'Trunk', 'es-ES': 'Maletero' }, 'en')).toBe('Trunk');
    expect(resolveLocalizedText('Universal label', 'es-ES')).toBe('Universal label');
  });
});

describe('clampPanoramaPosition', () => {
  const bounds = { minYaw: -0.95, maxYaw: 0.95, minPitch: -0.35, maxPitch: 0.35 };

  it('clamps PSV [0, 2pi) wrap-around yaw across the 0 / 2pi seam properly', () => {
    // 2pi - 0.5 corresponds to signed yaw -0.5, which is inside [-0.95, 0.95]
    const insideNeg = clampPanoramaPosition(Math.PI * 2 - 0.5, 0, bounds);
    expect(insideNeg.signedYaw).toBeCloseTo(-0.5, 5);
    expect(insideNeg.yaw).toBeCloseTo(Math.PI * 2 - 0.5, 5);

    // 2pi - 1.4 corresponds to signed yaw -1.4, which must clamp to -0.95
    const beyondNeg = clampPanoramaPosition(Math.PI * 2 - 1.4, 0, bounds);
    expect(beyondNeg.signedYaw).toBeCloseTo(-0.95, 5);
    expect(beyondNeg.yaw).toBeCloseTo(Math.PI * 2 - 0.95, 5);

    // +1.6 must clamp to +0.95
    const beyondPos = clampPanoramaPosition(1.6, 0, bounds);
    expect(beyondPos.signedYaw).toBeCloseTo(0.95, 5);
    expect(beyondPos.yaw).toBeCloseTo(0.95, 5);
  });

  it('clamps pitch bounds and guards non-finite values', () => {
    const clamped = clampPanoramaPosition(0, 0.8, bounds);
    expect(clamped.pitch).toBeCloseTo(0.35, 5);
    expect(clampPanoramaPosition(0, -0.9, bounds).pitch).toBeCloseTo(-0.35, 5);

    const safe = clampPanoramaPosition(Number.NaN, Number.POSITIVE_INFINITY, bounds);
    expect(safe.signedYaw).toBe(0);
    expect(safe.yaw).toBe(0);
    expect(safe.pitch).toBe(0);
  });
});
