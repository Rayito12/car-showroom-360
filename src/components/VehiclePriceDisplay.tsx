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

  if (discountPct !== null && car.previousPriceEur) {
    const savingsEur = car.previousPriceEur - safePrice;
    return (
      <div className={`inline-flex flex-col ${alignClass} ${className}`}>
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="inline-flex items-center gap-1 rounded-full border border-[#c8a24f]/65 bg-[#c8a24f]/15 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-[0.14em] text-[#f3d991]">
            <Tag className="h-2.5 w-2.5" aria-hidden="true" />
            {t.pricing.offerBadge} -{discountPct}%
          </span>
          <span className="font-mono text-xs text-zinc-500 line-through">
            {formatCurrencyEur(car.previousPriceEur, locale)}
          </span>
        </div>
        <span className={`font-mono font-medium tracking-tight text-[#e5c97b] ${priceSizeClass}`}>
          {formatCurrencyEur(safePrice, locale)}
        </span>
        {showSavings && savingsEur > 0 && (
          <span className="text-[11px] tracking-wide text-[#c8a24f]">
            {t.pricing.saveLabel} {formatCurrencyEur(savingsEur, locale)}
          </span>
        )}
      </div>
    );
  }

  return (
    <span className={`font-mono font-medium tracking-tight text-[#e5c97b] ${priceSizeClass} ${className}`}>
      {formatCurrencyEur(safePrice, locale)}
    </span>
  );
};
