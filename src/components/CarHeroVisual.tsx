import React from 'react';
import type { CarConfig } from '../types/car';

interface CarHeroVisualProps {
  car: CarConfig;
  lightsOn: boolean;
  className?: string;
}

const DEFAULT_HEADLIGHTS = [
  { x: 64, y: 58 },
  { x: 36, y: 58 },
];

/**
 * Renders the vehicle's real hero image inside a neutral museum studio frame
 * with overhead softbox sheen, subtle floor reflection, and crisp 6000K LED
 * headlight ignition + volumetric beam wash when selected.
 */
export const CarHeroVisual: React.FC<CarHeroVisualProps> = ({
  car,
  lightsOn,
  className = '',
}) => {
  const anchors = car.headlights && car.headlights.length > 0 ? car.headlights : DEFAULT_HEADLIGHTS;

  return (
    <div
      className={`relative aspect-video w-full overflow-hidden rounded-xl bg-[#0a0a0c] select-none ${className}`}
    >
      <img
        src={car.heroFrame}
        alt={`${car.year} ${car.make} ${car.model}`}
        draggable={false}
        className={`h-full w-full object-cover transition-all duration-700 gt-ease ${
          lightsOn ? 'brightness-110 contrast-[1.06] scale-[1.025]' : 'brightness-[0.82] saturate-90'
        }`}
      />

      {/* Overhead neutral softbox light reflection */}
      <div
        className="pointer-events-none absolute inset-0"
        style={{
          background:
            'radial-gradient(ellipse 65% 32% at 50% 0%, rgba(255,255,255,0.12), transparent 70%)',
        }}
      />

      {/* Subtle studio ground shadow vignette */}
      <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-black/65 via-transparent to-black/10" />

      {/* 6000K Neutral-White Xenon / Laser LED Headlights ON */}
      {lightsOn && (
        <div
          key={`lights-${car.id}`}
          className="pointer-events-none absolute inset-0 overflow-hidden"
          aria-hidden="true"
        >
          {anchors.map((hl, idx) => (
            <React.Fragment key={idx}>
              {/* Soft volumetric light wash onto studio floor */}
              <div
                className="headlight-beam absolute"
                style={{
                  left: `${hl.x}%`,
                  top: `${hl.y}%`,
                  width: '36%',
                  height: '62%',
                  background:
                    'radial-gradient(ellipse 52% 85% at 50% 5%, rgba(248, 250, 252, 0.50) 0%, rgba(226, 232, 240, 0.16) 46%, rgba(255, 255, 255, 0) 82%)',
                  mixBlendMode: 'screen',
                }}
              />
              {/* Crisp 6000K LED DRL core flare */}
              <div
                className="headlight-ignite absolute"
                style={{
                  left: `${hl.x}%`,
                  top: `${hl.y}%`,
                  width: '12%',
                  height: '12%',
                  borderRadius: '9999px',
                  background:
                    'radial-gradient(circle, rgba(255,255,255,1) 0%, rgba(241,245,249,0.88) 30%, rgba(203,213,225,0.28) 62%, rgba(255,255,255,0) 100%)',
                  boxShadow: '0 0 24px 6px rgba(241, 245, 249, 0.72)',
                  mixBlendMode: 'screen',
                }}
              />
              {/* Anamorphic optical lens flare streak */}
              <div
                className="headlight-ignite absolute"
                style={{
                  left: `${hl.x}%`,
                  top: `${hl.y}%`,
                  width: '24%',
                  height: '2px',
                  background:
                    'linear-gradient(90deg, transparent 0%, rgba(255,255,255,0.96) 50%, transparent 100%)',
                  mixBlendMode: 'screen',
                }}
              />
            </React.Fragment>
          ))}
        </div>
      )}
    </div>
  );
};
