import { describe, expect, it } from 'vitest';
import { buildUpdatedUrl, resolveInitialScreen } from '../urlRouting';

describe('resolveInitialScreen', () => {
  it('defaults to garage for empty and car-only links', () => {
    expect(resolveInitialScreen('')).toBe('garage');
    expect(resolveInitialScreen('?car=audi-q3-35-tdi')).toBe('garage');
  });

  it('opens showroom when inspect=1 is present', () => {
    expect(resolveInitialScreen('?car=audi-q3-35-tdi&inspect=1')).toBe('showroom');
    expect(resolveInitialScreen('?staff=1&car=audi-q3-35-tdi&inspect=1')).toBe('showroom');
  });

  it('never opens staff portal when a car param is present (prevents leaked staff links)', () => {
    expect(resolveInitialScreen('?staff=1&car=audi-q3-35-tdi')).toBe('garage');
  });

  it('still opens staff portal for direct /?staff=1 and magic-link redirects', () => {
    expect(resolveInitialScreen('?staff=1')).toBe('staff');
  });
});

describe('buildUpdatedUrl', () => {
  it('strips staff param by default and preserves unrelated params', () => {
    const updated = buildUpdatedUrl('https://showroom.example/?staff=1&lang=es-ES&car=old', {
      carId: 'audi-q3-35-tdi',
      inspect: true,
    });
    expect(updated).toBe('https://showroom.example/?lang=es-ES&car=audi-q3-35-tdi&inspect=1');
  });

  it('removes inspect and staff when returning to garage', () => {
    const updated = buildUpdatedUrl(
      'https://showroom.example/?staff=1&car=audi-q3-35-tdi&inspect=1&lang=en',
      { inspect: false, stripStaff: true },
    );
    expect(updated).toBe('https://showroom.example/?car=audi-q3-35-tdi&lang=en');
  });

  it('removes car param when carId is null', () => {
    const updated = buildUpdatedUrl('https://showroom.example/?car=audi-q3-35-tdi&lang=es-ES', {
      carId: null,
      inspect: false,
    });
    expect(updated).toBe('https://showroom.example/?lang=es-ES');
  });

  it('retains staff param only when stripStaff is explicitly false', () => {
    const updated = buildUpdatedUrl('https://showroom.example/?staff=1&lang=es-ES', {
      stripStaff: false,
    });
    expect(updated).toBe('https://showroom.example/?staff=1&lang=es-ES');
  });
});
