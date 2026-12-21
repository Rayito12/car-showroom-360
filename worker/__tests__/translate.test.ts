import { describe, expect, it } from 'vitest';
import { sanitizeTranslationResult, validateTranslateRequest } from '../routes/translate';

describe('translate-specs validation & sanitization', () => {
  it('accepts valid es-ES -> en request and strips blank/unknown keys', () => {
    const req = validateTranslateRequest({
      sourceLocale: 'es-ES',
      fields: {
        color: '  Negro Mitos Metalizado  ',
        fuel: 'Diésel',
        transmission: '   ',
        summary: 'SUV en perfecto estado.',
        ignored: 'should drop',
      },
    });
    expect(req).toEqual({
      sourceLocale: 'es-ES',
      targetLocale: 'en',
      fields: {
        color: 'Negro Mitos Metalizado',
        fuel: 'Diésel',
        summary: 'SUV en perfecto estado.',
      },
    });
  });

  it('derives es-ES target when sourceLocale is en', () => {
    const req = validateTranslateRequest({
      sourceLocale: 'en',
      fields: { fuel: 'Gasoline' },
    });
    expect(req?.targetLocale).toBe('es-ES');
  });

  it('rejects invalid locales or empty fields', () => {
    expect(validateTranslateRequest({ sourceLocale: 'fr', fields: { fuel: 'Diesel' } })).toBeNull();
    expect(validateTranslateRequest({ sourceLocale: 'en', fields: {} })).toBeNull();
    expect(validateTranslateRequest({ sourceLocale: 'en', fields: { color: '   ' } })).toBeNull();
  });

  it('sanitizes translation output to only requested keys with max length bounds', () => {
    const out = sanitizeTranslationResult(
      {
        color: 'Mythos Black Metallic',
        fuel: 'Diesel',
        summary: 'A'.repeat(400),
      },
      ['color', 'summary'],
    );
    expect(out.color).toBe('Mythos Black Metallic');
    expect(out.fuel).toBeUndefined();
    expect(out.summary?.length).toBe(280);
  });
});
