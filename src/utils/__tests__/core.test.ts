import { describe, expect, it } from 'vitest';
import { resolveHotspotPosition } from '../hotspotInterpolation';
import { normalizeCloudImageUrl } from '../cloudImport';
import { resolveLocalizedText } from '../../i18n/I18nContext';
import type { ExteriorHotspot } from '../../types/car';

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

describe('normalizeCloudImageUrl', () => {
  it('converts Google Drive /file/d/<id>/view links to direct image URLs', () => {
    const res = normalizeCloudImageUrl(
      'https://drive.google.com/file/d/1AbCdEfGhIjKlMnOpQrStUvWxYz/view?usp=sharing',
    );
    expect(res?.provider).toBe('google-drive');
    expect(res?.resolvedUrl).toBe('https://lh3.googleusercontent.com/d/1AbCdEfGhIjKlMnOpQrStUvWxYz');
  });

  it('converts Dropbox ?dl=0 links to ?raw=1', () => {
    const res = normalizeCloudImageUrl('https://www.dropbox.com/s/abc/car.jpg?dl=0');
    expect(res?.provider).toBe('dropbox');
    expect(res?.resolvedUrl).toContain('raw=1');
  });

  it('rejects non-http URLs', () => {
    expect(normalizeCloudImageUrl('javascript:alert(1)')).toBeNull();
    expect(normalizeCloudImageUrl('not a url')).toBeNull();
  });
});

describe('resolveLocalizedText', () => {
  it('resolves en and es-ES objects and plain-string fallbacks', () => {
    expect(resolveLocalizedText({ en: 'Trunk', 'es-ES': 'Maletero' }, 'es-ES')).toBe('Maletero');
    expect(resolveLocalizedText({ en: 'Trunk', 'es-ES': 'Maletero' }, 'en')).toBe('Trunk');
    expect(resolveLocalizedText('Universal label', 'es-ES')).toBe('Universal label');
  });
});
