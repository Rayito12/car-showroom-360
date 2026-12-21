export type TranslatableFieldKey = 'color' | 'fuel' | 'transmission' | 'summary';
export type SupportedLocale = 'en' | 'es-ES';

export interface BilingualSpecsState {
  colorEn: string;
  colorEs: string;
  fuelEn: string;
  fuelEs: string;
  transmissionEn: string;
  transmissionEs: string;
  summaryEn: string;
  summaryEs: string;
}

const TRANSLATABLE_KEYS: TranslatableFieldKey[] = ['color', 'fuel', 'transmission', 'summary'];

function getPair(state: BilingualSpecsState, key: TranslatableFieldKey): { en: string; es: string } {
  switch (key) {
    case 'color':
      return { en: state.colorEn.trim(), es: state.colorEs.trim() };
    case 'fuel':
      return { en: state.fuelEn.trim(), es: state.fuelEs.trim() };
    case 'transmission':
      return { en: state.transmissionEn.trim(), es: state.transmissionEs.trim() };
    case 'summary':
      return { en: state.summaryEn.trim(), es: state.summaryEs.trim() };
  }
}

/**
 * Determines which fields need translation from `sourceLocale` to the opposite locale.
 * Translates any field where the active locale has text AND either:
 * - the opposite locale is empty, OR
 * - the user manually edited the active locale field since the last Auto-scan/translation.
 */
export function findFieldsToTranslate(
  state: BilingualSpecsState,
  sourceLocale: SupportedLocale,
  dirtyFields: ReadonlySet<TranslatableFieldKey>,
): Partial<Record<TranslatableFieldKey, string>> {
  const fields: Partial<Record<TranslatableFieldKey, string>> = {};
  for (const key of TRANSLATABLE_KEYS) {
    const pair = getPair(state, key);
    const sourceVal = sourceLocale === 'es-ES' ? pair.es : pair.en;
    const targetVal = sourceLocale === 'es-ES' ? pair.en : pair.es;
    if (!sourceVal) continue;
    if (!targetVal || dirtyFields.has(key)) {
      fields[key] = sourceVal;
    }
  }
  return fields;
}

/**
 * Merges translated fields into the bilingual state, always ensuring neither locale
 * is left blank when the source locale has text (falls back to source text if missing).
 */
export function mergeLocalizedSpecs(
  state: BilingualSpecsState,
  sourceLocale: SupportedLocale,
  translations: Partial<Record<TranslatableFieldKey, string>> = {},
): BilingualSpecsState {
  const resolvePair = (key: TranslatableFieldKey): { en: string; es: string } => {
    const pair = getPair(state, key);
    const translated = translations[key]?.trim();
    if (sourceLocale === 'es-ES') {
      return {
        es: pair.es,
        en: translated || pair.en || pair.es,
      };
    }
    return {
      en: pair.en,
      es: translated || pair.es || pair.en,
    };
  };

  const color = resolvePair('color');
  const fuel = resolvePair('fuel');
  const transmission = resolvePair('transmission');
  const summary = resolvePair('summary');

  return {
    colorEn: color.en,
    colorEs: color.es,
    fuelEn: fuel.en,
    fuelEs: fuel.es,
    transmissionEn: transmission.en,
    transmissionEs: transmission.es,
    summaryEn: summary.en,
    summaryEs: summary.es,
  };
}

/**
 * Calls the Worker endpoint to translate only the requested vehicle spec fields
 * into the opposite locale. Returns an empty object on failure so publishing
 * still completes cleanly with source-text fallback.
 */
export async function translateVehicleSpecs(
  sourceLocale: SupportedLocale,
  fields: Partial<Record<TranslatableFieldKey, string>>,
  signal?: AbortSignal,
): Promise<Partial<Record<TranslatableFieldKey, string>>> {
  if (Object.keys(fields).length === 0) return {};

  try {
    const res = await fetch('/api/dealer/translate-specs', {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sourceLocale, fields }),
      signal,
    });
    if (!res.ok) return {};
    const data = (await res.json()) as {
      translations?: Partial<Record<TranslatableFieldKey, string>>;
    };
    return data.translations && typeof data.translations === 'object' ? data.translations : {};
  } catch {
    return {};
  }
}
