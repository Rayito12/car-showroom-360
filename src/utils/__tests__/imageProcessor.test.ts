import { describe, expect, it } from 'vitest';
import { computeNormalizedCrop } from '../imageProcessor';

describe('Client-side imageProcessor crop geometry', () => {
  it('center-crops wider 4:3/3:2 photos cleanly to 16:9 exterior breakpoints', () => {
    const rect = computeNormalizedCrop(4000, 3000, 1920, 1080);
    expect(rect.outW).toBe(1920);
    expect(rect.outH).toBe(1080);
    expect(rect.sx).toBe(0);
    expect(rect.sw).toBe(4000);
    expect(rect.sh).toBe(2250);
    expect(rect.sy).toBe(375);
  });

  it('preserves natural aspect ratio for detail photos capped at maxWidth', () => {
    const rect = computeNormalizedCrop(3200, 2400, 1600, null);
    expect(rect.outW).toBe(1600);
    expect(rect.outH).toBe(1200);
    expect(rect.sx).toBe(0);
    expect(rect.sy).toBe(0);
  });
});
