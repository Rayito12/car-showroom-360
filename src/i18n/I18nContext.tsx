import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import type { Locale, LocalizedText } from '../types/car';
import { en } from './en';
import { esES } from './es-ES';

const STORAGE_KEY = 'car-showroom-360:locale';

// Compile-time structural parity guard between `en` and `esES` dictionaries
type DeepWiden<T> = T extends (...args: infer A) => string
  ? (...args: A) => string
  : T extends Record<string, unknown>
    ? { readonly [K in keyof T]: DeepWiden<T[K]> }
    : string;

const _assertEnMatchesEs: DeepWiden<typeof esES> = en;
const _assertEsMatchesEn: DeepWiden<typeof en> = esES;
void _assertEnMatchesEs;
void _assertEsMatchesEn;

export function resolveLocalizedText(value: LocalizedText | undefined, locale: Locale): string {
  if (!value) return '';
  if (typeof value === 'string') return value;
  return value[locale] || value.en || value['es-ES'] || '';
}

export function formatCurrencyEur(amount: number, locale: Locale): string {
  return new Intl.NumberFormat(locale === 'es-ES' ? 'es-ES' : 'en-IE', {
    style: 'currency',
    currency: 'EUR',
    maximumFractionDigits: 0,
  }).format(amount);
}

export function formatNumber(n: number, locale: Locale): string {
  return new Intl.NumberFormat(locale === 'es-ES' ? 'es-ES' : 'en-US').format(n);
}

interface I18nContextValue {
  locale: Locale;
  setLocale: (next: Locale) => void;
  t: typeof en | typeof esES;
  localize: (value: LocalizedText | undefined) => string;
}

const I18nContext = createContext<I18nContextValue | null>(null);

function detectInitialLocale(): Locale {
  if (typeof window === 'undefined') return 'en';
  try {
    const params = new URLSearchParams(window.location.search);
    const queryLang = params.get('lang')?.toLowerCase();
    if (queryLang === 'es' || queryLang === 'es-es') return 'es-ES';
    if (queryLang === 'en') return 'en';

    const saved = window.localStorage.getItem(STORAGE_KEY);
    if (saved === 'en' || saved === 'es-ES') return saved;
  } catch {
    // ignore storage/URL errors in restricted iframe or private contexts
  }

  return typeof navigator !== 'undefined' && navigator.language?.toLowerCase().startsWith('es')
    ? 'es-ES'
    : 'en';
}

export const I18nProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [locale, setLocaleState] = useState<Locale>(detectInitialLocale);

  const setLocale = useCallback((next: Locale) => {
    setLocaleState(next);
    try {
      window.localStorage.setItem(STORAGE_KEY, next);
      const url = new URL(window.location.href);
      url.searchParams.set('lang', next === 'es-ES' ? 'es' : 'en');
      window.history.replaceState({}, '', url.toString());
    } catch {
      // ignore storage errors in restricted contexts
    }
  }, []);

  useEffect(() => {
    document.documentElement.lang = locale;
  }, [locale]);

  const value = useMemo<I18nContextValue>(
    () => ({
      locale,
      setLocale,
      t: locale === 'es-ES' ? esES : en,
      localize: (v) => resolveLocalizedText(v, locale),
    }),
    [locale, setLocale],
  );

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
};

export function useI18n(): I18nContextValue {
  const ctx = useContext(I18nContext);
  if (!ctx) throw new Error('useI18n must be used within I18nProvider');
  return ctx;
}
