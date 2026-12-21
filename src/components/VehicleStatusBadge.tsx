import React from 'react';
import { Tag } from 'lucide-react';
import { computeDiscountPercent, type CarConfig } from '../types/car';
import { useI18n } from '../i18n/I18nContext';

interface VehicleStatusOverlayProps {
  car: CarConfig;
  compact?: boolean;
}

/**
 * Luxury studio overlay for hero vehicle cards:
 * - Sold / Vendido: obsidian translucent glass sash with metallic gold hairline accents
 * - Reserved / Reservado: champagne-gold translucent glass sash with gold indicator dot
 * - Active + Public Price Drop: refined top-right metallic gold Offer badge
 */
export const VehicleStatusOverlay: React.FC<VehicleStatusOverlayProps> = ({
  car,
  compact = false,
}) => {
  const { t } = useI18n();

  if (car.status === 'sold') {
    return (
      <div className="pointer-events-none absolute inset-0 flex items-center justify-center bg-black/30">
        <div
          className={`flex w-full items-center justify-center gap-3 border-y border-white/25 bg-black/75 backdrop-blur-md ${
            compact ? 'py-1.5 px-3' : 'py-2.5 px-4'
          }`}
        >
          <span className="h-px flex-1 max-w-[44px] bg-gradient-to-r from-transparent to-[#c8a24f]/75" aria-hidden="true" />
          <span
            className={`font-light uppercase text-white ${
              compact
                ? 'text-[10px] tracking-[0.26em]'
                : 'text-xs sm:text-sm tracking-[0.34em]'
            }`}
          >
            {t.status.sold}
          </span>
          <span className="h-px flex-1 max-w-[44px] bg-gradient-to-l from-transparent to-[#c8a24f]/75" aria-hidden="true" />
        </div>
      </div>
    );
  }

  if (car.status === 'reserved') {
    return (
      <div className="pointer-events-none absolute inset-0 flex items-center justify-center bg-black/20">
        <div
          className={`flex w-full items-center justify-center gap-2.5 border-y border-[#d4af37]/65 bg-black/68 backdrop-blur-md ${
            compact ? 'py-1.5 px-3' : 'py-2.5 px-4'
          }`}
        >
          <span className="h-1.5 w-1.5 rounded-full bg-[#d4af37] shadow-[0_0_8px_rgba(212,175,55,0.85)]" aria-hidden="true" />
          <span
            className={`font-light uppercase text-[#f3d991] ${
              compact
                ? 'text-[10px] tracking-[0.24em]'
                : 'text-xs sm:text-sm tracking-[0.32em]'
            }`}
          >
            {t.status.reserved}
          </span>
        </div>
      </div>
    );
  }

  const discountPct = car.showPriceDrop
    ? computeDiscountPercent(car.priceEur, car.previousPriceEur)
    : null;

  if (discountPct !== null) {
    return (
      <div className="pointer-events-none absolute top-2.5 right-2.5">
        <span
          className={`inline-flex items-center gap-1 rounded-full border border-[#c8a24f]/75 bg-black/80 font-medium uppercase text-[#f0d890] backdrop-blur-md shadow-lg ${
            compact
              ? 'px-2 py-0.5 text-[9px] tracking-[0.14em]'
              : 'px-2.5 py-1 text-[10px] tracking-[0.18em]'
          }`}
        >
          <Tag className="h-2.5 w-2.5 text-[#d4af37]" aria-hidden="true" />
          {t.pricing.offerBadge} -{discountPct}%
        </span>
      </div>
    );
  }

  return null;
};

interface VehicleStatusPillProps {
  status?: CarConfig['status'];
}

/**
 * Compact inline status pill for vehicle titles, specs side-pane, and 360° viewer HUDs.
 */
export const VehicleStatusPill: React.FC<VehicleStatusPillProps> = ({ status }) => {
  const { t } = useI18n();

  if (status === 'sold') {
    return (
      <span className="inline-flex items-center gap-1.5 rounded-full border border-white/25 bg-black/90 px-3 py-0.5 text-[10px] font-medium uppercase tracking-[0.22em] text-zinc-100">
        <span className="h-1.5 w-1.5 rounded-full bg-[#c8a24f]" aria-hidden="true" />
        {t.status.sold}
      </span>
    );
  }

  if (status === 'reserved') {
    return (
      <span className="inline-flex items-center gap-1.5 rounded-full border border-[#d4af37]/60 bg-[#c8a24f]/15 px-3 py-0.5 text-[10px] font-medium uppercase tracking-[0.22em] text-[#f3d991]">
        <span className="h-1.5 w-1.5 rounded-full bg-[#d4af37]" aria-hidden="true" />
        {t.status.reserved}
      </span>
    );
  }

  return null;
};
