import React from 'react';
import { Tag } from 'lucide-react';
import { computeDiscountPercent, type CarConfig } from '../types/car';
import { formatCurrencyEur, useI18n } from '../i18n/I18nContext';

interface VehiclePriceDisplayProps {
  car: CarConfig;
  size?: 'sm' | 'md' | 'lg';
  align?: 'left' | 'right';
  showSavings?: boolean;
  className?: string;
}

export const VehiclePriceDisplay: React.FC<VehiclePriceDisplayProps> = ({
  car,
  size = 'md',
  align = 'left',
  showSavings = false,
  className = '',
}) => {
  const { t, locale } = useI18n();
  const safePrice = Number.isFinite(car.priceEur) ? car.priceEur : 0;
  const financedPrice =
    typeof car.financedPriceEur === 'number' &&
    Number.isFinite(car.financedPriceEur) &&
    car.financedPriceEur > 0
      ? car.financedPriceEur
      : null;
  const discountPct = car.showPriceDrop
    ? computeDiscountPercent(safePrice, car.previousPriceEur)
    : null;

  const priceSizeClass =
    size === 'sm'
      ? 'text-sm'
      : size === 'lg'
        ? 'text-2xl'
        : 'text-lg sm:text-xl';

  const alignClass = align === 'right' ? 'items-end text-right' : 'items-start text-left';
  const hasOffer = discountPct !== null && Boolean(car.previousPriceEur);

  if (!hasOffer && financedPrice === null) {
    return (
      <span className={`font-mono font-medium tracking-tight text-[#e5c97b] ${priceSizeClass} ${className}`}>
        {formatCurrencyEur(safePrice, locale)}
      </span>
    );
  }

  const savingsEur = hasOffer && car.previousPriceEur ? car.previousPriceEur - safePrice : 0;

  return (
    <div className={`inline-flex flex-col ${alignClass} gap-0.5 ${className}`}>
      {hasOffer && car.previousPriceEur && (
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="inline-flex items-center gap-1 rounded-full border border-[#c8a24f]/65 bg-[#c8a24f]/15 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-[0.14em] text-[#f3d991]">
            <Tag className="h-2.5 w-2.5" aria-hidden="true" />
            {t.pricing.offerBadge} -{discountPct}%
          </span>
          <span className="font-mono text-xs text-zinc-500 line-through">
            {formatCurrencyEur(car.previousPriceEur, locale)}
          </span>
        </div>
      )}

      <div className={`flex flex-wrap items-baseline gap-x-2.5 gap-y-0.5 ${align === 'right' ? 'justify-end' : 'justify-start'}`}>
        <span
          className={`font-mono font-medium tracking-tight text-[#e5c97b] ${
            financedPrice !== null && size !== 'sm'
              ? 'rounded-lg bg-[#c8a24f]/12 px-2 py-0.5 ring-1 ring-[#c8a24f]/30'
              : ''
          } ${priceSizeClass}`}
        >
          {formatCurrencyEur(safePrice, locale)}
        </span>
        {financedPrice !== null && (
          <span className="text-[11px] sm:text-xs font-medium text-zinc-200 whitespace-nowrap">
            {t.pricing.financedLabel}:{' '}
            <span className="font-mono text-white">
              {formatCurrencyEur(financedPrice, locale)}
            </span>
          </span>
        )}
      </div>

      {financedPrice !== null && (
        <span className="text-[10px] uppercase tracking-[0.1em] text-zinc-400">
          {t.pricing.cashLabel}
        </span>
      )}

      {showSavings && savingsEur > 0 && (
        <span className="text-[11px] tracking-wide text-[#c8a24f]">
          {t.pricing.saveLabel} {formatCurrencyEur(savingsEur, locale)}
        </span>
      )}
    </div>
  );
};
