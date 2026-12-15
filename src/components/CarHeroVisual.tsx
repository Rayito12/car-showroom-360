import React from 'react';
import type { CarConfig } from '../types/car';
import { VehicleStatusOverlay } from './VehicleStatusBadge';

interface CarHeroVisualProps {
  car: CarConfig;
  lightsOn: boolean;
  className?: string;
}

/**
 * Renders the vehicle's real hero image inside a dark museum studio frame
 * with subtle overhead softbox sheen and clean selection elevation.
 */
export const CarHeroVisual: React.FC<CarHeroVisualProps> = ({
  car,
  lightsOn,
  className = '',
}) => {
  const isSold = car.status === 'sold';

  return (
    <div
      className={`relative aspect-video w-full overflow-hidden rounded-xl bg-black select-none ${className}`}
    >
      <img
        src={car.heroFrame}
        alt={`${car.year} ${car.make} ${car.model}`}
        draggable={false}
        className={`h-full w-full object-cover transition-all duration-700 gt-ease ${
          isSold
            ? 'saturate-[0.55] brightness-[0.78]'
            : lightsOn
              ? 'brightness-105 contrast-[1.03] scale-[1.02]'
              : 'brightness-[0.80] saturate-90'
        }`}
      />

      {/* Overhead neutral softbox light reflection */}
      <div
        className="pointer-events-none absolute inset-0"
        style={{
          background:
            'radial-gradient(ellipse 65% 32% at 50% 0%, rgba(255,255,255,0.09), transparent 70%)',
        }}
      />

      {/* Subtle studio ground shadow vignette */}
      <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-black/55 via-transparent to-black/10" />

      <VehicleStatusOverlay car={car} compact={!lightsOn} />
    </div>
  );
};
