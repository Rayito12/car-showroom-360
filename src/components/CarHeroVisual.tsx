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
 * Renders the vehicle's real hero image (from car.heroFrame — works identically for
 * demo vehicles and worker-uploaded real car photos) with an interactive
 * Headlights-ON LED flare & volumetric beam overlay when selected.
 */
export const CarHeroVisual: React.FC<CarHeroVisualProps> = ({
  car,
  lightsOn,
  className = '',
}) => {
  const anchors = car.headlights && car.headlights.length > 0 ? car.headlights : DEFAULT_HEADLIGHTS;

  return (
    <div
      className={`relative aspect-video w-full overflow-hidden rounded-xl bg-[#0b0e14] select-none ${className}`}
    >
      <img
        src={car.heroFrame}
        alt={`${car.year} ${car.make} ${car.model}`}
        draggable={false}
        className={`h-full w-full object-cover transition-all duration-500 ${
          lightsOn ? 'brightness-110 contrast-105 scale-[1.02]' : 'brightness-90'
        }`}
      />

      {/* Subtle studio vignette */}
      <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-black/55 via-transparent to-black/15" />

      {/* Headlights ON LED ignition glow + volumetric forward beams */}
      {lightsOn && (
        <div
          key={`lights-${car.id}`}
          className="pointer-events-none absolute inset-0 overflow-hidden"
          aria-hidden="true"
        >
          {anchors.map((hl, idx) => (
            <React.Fragment key={idx}>
              {/* Volumetric light cone projecting onto studio floor */}
              <div
                className="headlight-beam absolute"
                style={{
                  left: `${hl.x}%`,
                  top: `${hl.y}%`,
                  width: '34%',
                  height: '58%',
                  background:
                    'radial-gradient(ellipse 55% 85% at 50% 6%, rgba(254, 249, 195, 0.52) 0%, rgba(253, 224, 71, 0.16) 45%, rgba(254, 249, 195, 0) 80%)',
                  mixBlendMode: 'screen',
                }}
              />
              {/* Bright LED DRL core flare */}
              <div
                className="headlight-ignite absolute"
                style={{
                  left: `${hl.x}%`,
                  top: `${hl.y}%`,
                  width: '13%',
                  height: '13%',
                  borderRadius: '9999px',
                  background:
                    'radial-gradient(circle, rgba(255,255,255,0.98) 0%, rgba(254,249,195,0.88) 28%, rgba(251,191,36,0.32) 60%, rgba(251,191,36,0) 100%)',
                  boxShadow: '0 0 22px 6px rgba(254, 243, 199, 0.72)',
                  mixBlendMode: 'screen',
                }}
              />
              {/* Horizontal crisp anamorphic LED flare streak */}
              <div
                className="headlight-ignite absolute"
                style={{
                  left: `${hl.x}%`,
                  top: `${hl.y}%`,
                  width: '22%',
                  height: '2.5px',
                  background:
                    'linear-gradient(90deg, transparent 0%, rgba(255,255,255,0.95) 50%, transparent 100%)',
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
