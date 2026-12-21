import { describe, expect, it } from 'vitest';
import { sanitizeAiProposal, validateAnalyzeImages } from '../routes/ai';

describe('AI photo analysis validation & sanitization', () => {
  it('accepts valid image payloads and normalizes unknown categories', () => {
    const res = validateAnalyzeImages([
      { category: 'exterior', mimeType: 'image/jpeg', data: 'aGVsbG8=' },
      { category: 'weird-cat', mimeType: 'image/webp', data: 'd29ybGQ=' },
    ]);
    expect(res).toEqual([
      { category: 'exterior', mimeType: 'image/jpeg', data: 'aGVsbG8=' },
      { category: 'exterior', mimeType: 'image/webp', data: 'd29ybGQ=' },
    ]);
  });

  it('rejects empty, oversized count, invalid mime, or non-base64 payloads', () => {
    expect(validateAnalyzeImages([])).toBeNull();
    expect(
      validateAnalyzeImages(
        Array.from({ length: 7 }, () => ({
          category: 'exterior',
          mimeType: 'image/jpeg',
          data: 'aGVsbG8=',
        })),
      ),
    ).toBeNull();
    expect(
      validateAnalyzeImages([{ category: 'exterior', mimeType: 'image/svg+xml', data: 'aGVsbG8=' }]),
    ).toBeNull();
    expect(
      validateAnalyzeImages([{ category: 'exterior', mimeType: 'image/jpeg', data: 'not base64!' }]),
    ).toBeNull();
  });

  it('sanitizes Gemini proposal fields and drops invalid or placeholder values', () => {
    const { proposal, detectedFields } = sanitizeAiProposal({
      make: '  Audi  ',
      model: 'Q3 35 TDI',
      year: 2021,
      mileageKm: 54000,
      powerHp: 150,
      colorEn: 'Glacier White',
      colorEs: 'Blanco Glaciar',
      colorHex: '#f1f5f9',
      fuelEn: 'unknown',
      fuelEs: 'N/A',
      transmissionEn: 'Automatic',
      transmissionEs: 'Automático',
      summaryEn: 'Clean white SUV with black leather cabin.',
      summaryEs: 'SUV blanco en muy buen estado con interior negro.',
    });

    expect(proposal.make).toBe('Audi');
    expect(proposal.colorHex).toBe('#F1F5F9');
    expect(proposal.fuelEn).toBeNull();
    expect(proposal.fuelEs).toBeNull();
    expect(detectedFields).toContain('make');
    expect(detectedFields).toContain('colorHex');
    expect(detectedFields).not.toContain('fuelEn');
    expect(detectedFields).not.toContain('fuelEs');
  });

  it('rejects out-of-range numeric values and invalid hex codes', () => {
    const { proposal } = sanitizeAiProposal({
      year: 1850,
      mileageKm: -10,
      powerHp: 9999,
      colorHex: 'white',
    });
    expect(proposal.year).toBeNull();
    expect(proposal.mileageKm).toBeNull();
    expect(proposal.powerHp).toBeNull();
    expect(proposal.colorHex).toBeNull();
  });
});
