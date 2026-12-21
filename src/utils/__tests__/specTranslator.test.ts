import { describe, expect, it } from 'vitest';
import {
  findFieldsToTranslate,
  mergeLocalizedSpecs,
  type BilingualSpecsState,
  type TranslatableFieldKey,
} from '../specTranslator';

const emptyState: BilingualSpecsState = {
  colorEn: '',
  colorEs: '',
  fuelEn: '',
  fuelEs: '',
  transmissionEn: '',
  transmissionEs: '',
  summaryEn: '',
  summaryEs: '',
};

describe('specTranslator helpers', () => {
  it('selects fields missing in target locale or marked dirty by user edit', () => {
    const state: BilingualSpecsState = {
      ...emptyState,
      colorEs: 'Blanco Glaciar',
      fuelEs: 'Diésel',
      fuelEn: 'Diesel',
      transmissionEs: 'Automático',
      transmissionEn: 'Manual',
    };
    const dirty = new Set<TranslatableFieldKey>(['transmission']);
    expect(findFieldsToTranslate(state, 'es-ES', dirty)).toEqual({
      color: 'Blanco Glaciar',
      transmission: 'Automático',
    });
  });

  it('merges translated fields and falls back to source text if translation missing', () => {
    const state: BilingualSpecsState = {
      ...emptyState,
      colorEs: 'Rojo Intenso',
      fuelEs: 'Híbrido',
      summaryEs: 'Impecable por dentro y por fuera.',
    };
    const merged = mergeLocalizedSpecs(state, 'es-ES', {
      color: 'Deep Red',
      summary: 'Spotless inside and out.',
    });
    expect(merged.colorEn).toBe('Deep Red');
    expect(merged.colorEs).toBe('Rojo Intenso');
    expect(merged.fuelEn).toBe('Híbrido'); // fallback keeps English non-empty
    expect(merged.summaryEn).toBe('Spotless inside and out.');
  });

  it('translates symmetrically from English into Spanish (es-ES)', () => {
    const state: BilingualSpecsState = {
      ...emptyState,
      colorEn: 'Glacier White',
      transmissionEn: 'Automatic',
    };
    const toTranslate = findFieldsToTranslate(state, 'en', new Set());
    expect(toTranslate).toEqual({
      color: 'Glacier White',
      transmission: 'Automatic',
    });
    const merged = mergeLocalizedSpecs(state, 'en', {
      color: 'Blanco Glaciar',
      transmission: 'Automático',
    });
    expect(merged.colorEs).toBe('Blanco Glaciar');
    expect(merged.transmissionEs).toBe('Automático');
  });
});
