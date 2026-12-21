import React, { useEffect, useState } from 'react';
import { CarFront } from 'lucide-react';
import { getFrameUrl, type CarConfig } from '../types/car';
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
  const fallbackFrame = car.exterior.previewFrameUrl || getFrameUrl(car.exterior, 1);
  const [srcIndex, setSrcIndex] = useState(0);

  const candidates = [car.heroFrame, fallbackFrame].filter(
    (url, idx, arr): url is string => Boolean(url) && arr.indexOf(url) === idx,
  );
  const activeSrc = candidates[srcIndex] ?? '';

  useEffect(() => {
    setSrcIndex(0);
  }, [car.id, car.heroFrame, fallbackFrame]);

  return (
    <div
      className={`relative aspect-video w-full overflow-hidden rounded-xl bg-black select-none ${className}`}
    >
      {activeSrc ? (
        <img
          src={activeSrc}
          alt={`${car.year} ${car.make} ${car.model}`}
          draggable={false}
          onError={() => setSrcIndex((prev) => prev + 1)}
          className={`h-full w-full object-cover transition-all duration-700 gt-ease ${
            isSold
              ? 'saturate-[0.55] brightness-[0.78]'
              : lightsOn
                ? 'brightness-105 contrast-[1.03] scale-[1.02]'
                : 'brightness-[0.80] saturate-90'
          }`}
        />
      ) : (
        <div className="flex h-full w-full flex-col items-center justify-center gap-2 bg-zinc-950 text-zinc-500">
          <CarFront className="h-8 w-8 text-[#c8a24f]/60" aria-hidden="true" />
          <span className="px-3 text-center text-[11px] uppercase tracking-[0.16em] text-zinc-400">
            {car.make} {car.model}
          </span>
        </div>
      )}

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
