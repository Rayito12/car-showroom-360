import React from 'react';
import type { EnvironmentalBadge } from '../types/car';
import { useI18n } from '../i18n/I18nContext';

interface DgtStickerProps {
  badge?: EnvironmentalBadge | null;
  size?: 'sm' | 'md' | 'lg';
  className?: string;
}

const SIZE_MAP = {
  sm: 30,
  md: 38,
  lg: 46,
} as const;

/**
 * Renders the circular Spanish DGT environmental/pollution sticker
 * (0 Emisiones blue, ECO green/blue, C green, B yellow).
 * Renders nothing for unset or 'NONE' badges.
 */
export const DgtSticker: React.FC<DgtStickerProps> = ({
  badge,
  size = 'md',
  className = '',
}) => {
  const { t } = useI18n();
  if (!badge || badge === 'NONE') return null;

  const px = SIZE_MAP[size];
  const labelText =
    badge === '0'
      ? t.dgt.label0
      : badge === 'ECO'
        ? t.dgt.labelEco
        : badge === 'C'
          ? t.dgt.labelC
          : t.dgt.labelB;

  const uid = `dgt-${badge}-${size}`;

  return (
    <span
      className={`inline-flex shrink-0 items-center justify-center rounded-full shadow-md ring-1 ring-white/15 ${className}`}
      title={labelText}
      aria-label={labelText}
      role="img"
    >
      <svg
        width={px}
        height={px}
        viewBox="0 0 64 64"
        xmlns="http://www.w3.org/2000/svg"
        aria-hidden="true"
      >
        <defs>
          <clipPath id={uid}>
            <circle cx="32" cy="32" r="30" />
          </clipPath>
        </defs>

        <g clipPath={`url(#${uid})`}>
          {badge === '0' && (
            <>
              <circle cx="32" cy="32" r="31" fill="#0077c8" />
              <circle cx="32" cy="32" r="27" fill="none" stroke="#ffffff" strokeWidth="1.2" opacity="0.55" />
            </>
          )}
          {badge === 'ECO' && (
            <>
              <rect x="0" y="0" width="32" height="64" fill="#3fa535" />
              <rect x="32" y="0" width="32" height="64" fill="#0077c8" />
              <circle cx="32" cy="32" r="27" fill="none" stroke="#ffffff" strokeWidth="1.2" opacity="0.45" />
            </>
          )}
          {badge === 'C' && (
            <>
              <circle cx="32" cy="32" r="31" fill="#46a33e" />
              <circle cx="32" cy="32" r="27" fill="none" stroke="#1f2937" strokeWidth="1" opacity="0.25" />
            </>
          )}
          {badge === 'B' && (
            <>
              <circle cx="32" cy="32" r="31" fill="#f5c400" />
              <circle cx="32" cy="32" r="27" fill="none" stroke="#1f2937" strokeWidth="1" opacity="0.25" />
            </>
          )}

          {/* White center badge band resembling official Spanish DGT decal */}
          <rect x="34" y="19" width="21" height="21" rx="2.5" fill="#ffffff" opacity="0.96" />
          <rect x="37" y="22" width="15" height="9" rx="1" fill="#18181b" opacity="0.82" />
          <rect x="37" y="33" width="15" height="1.8" fill="#18181b" opacity="0.6" />
          <rect x="37" y="36" width="10" height="1.8" fill="#18181b" opacity="0.5" />

          {/* Main DGT letter/number */}
          {badge === 'ECO' ? (
            <text
              x="21"
              y="36"
              textAnchor="middle"
              fill="#111827"
              fontFamily="Roboto, Inter, Arial, sans-serif"
              fontWeight="900"
              fontSize="13.5"
              letterSpacing="-0.5"
            >
              ECO
            </text>
          ) : (
            <text
              x="21"
              y="40"
              textAnchor="middle"
              fill={badge === '0' ? '#ffffff' : '#111827'}
              fontFamily="Roboto, Inter, Arial, sans-serif"
              fontWeight="900"
              fontSize="28"
            >
              {badge}
            </text>
          )}

          {/* Bottom DGT micro-mark */}
          <text
            x="32"
            y="53"
            textAnchor="middle"
            fill={badge === '0' ? '#e0f2fe' : '#111827'}
            fontFamily="Roboto, Inter, Arial, sans-serif"
            fontWeight="800"
            fontSize="7.5"
            letterSpacing="0.8"
          >
            DGT
          </text>
        </g>

        <circle cx="32" cy="32" r="30.5" fill="none" stroke="rgba(255,255,255,0.22)" strokeWidth="1" />
      </svg>
    </span>
  );
};
