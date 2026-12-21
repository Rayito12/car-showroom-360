import { describe, expect, it } from 'vitest';
import { selectAnalysisSamples } from '../aiDraftAnalyzer';

describe('selectAnalysisSamples', () => {
  it('selects up to 6 diverse images prioritizing hero, interior, rear, engine, wheel, trunk', () => {
    const mk = (tag: string) => new Blob([tag], { type: 'image/jpeg' });
    const samples = selectAnalysisSamples({
      exterior: [mk('ext1'), mk('ext2'), mk('ext3')],
      interior: [mk('int1'), mk('int2')],
      engine: [mk('eng1')],
      wheel: [mk('whl1')],
      trunk: [mk('trk1')],
      condition: [mk('cnd1')],
    });
    expect(samples).toHaveLength(6);
    expect(samples.map((s) => s.category)).toEqual([
      'exterior',
      'interior',
      'exterior',
      'engine',
      'wheel',
      'trunk',
    ]);
  });
});
