import React, { useEffect, useRef, useState } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  Compass,
  Fuel,
  Gauge,
  LayoutGrid,
  MapPin,
  Orbit,
  Sparkles,
  Zap,
} from 'lucide-react';
import type { CarConfig } from '../types/car';
import { formatCurrencyEur, formatNumber, useI18n } from '../i18n/I18nContext';
import { CarHeroVisual } from './CarHeroVisual';

interface GarageSelectorProps {
  cars: CarConfig[];
  selectedCarId: string;
  onSelectCar: (carId: string) => void;
  onInspectCar: (carId: string) => void;
}

export const GarageSelector: React.FC<GarageSelectorProps> = ({
  cars,
  selectedCarId,
  onSelectCar,
  onInspectCar,
}) => {
  const { t, locale, localize } = useI18n();
  const [viewMode, setViewMode] = useState<'wheel' | 'grid'>('wheel');
  const swipeStartX = useRef<number | null>(null);

  const selectedIndex = Math.max(
    0,
    cars.findIndex((c) => c.id === selectedCarId),
  );
  const activeCar = cars[selectedIndex] ?? cars[0];

  const stepSelection = (delta: number) => {
    if (cars.length === 0) return;
    const nextIdx = (selectedIndex + delta + cars.length) % cars.length;
    onSelectCar(cars[nextIdx].id);
  };

  // Keyboard ← / → support in Gran Turismo Wheel mode
  useEffect(() => {
    if (viewMode !== 'wheel') return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      if (e.key === 'ArrowLeft') stepSelection(-1);
      if (e.key === 'ArrowRight') stepSelection(1);
      if (e.key === 'Enter' && activeCar) onInspectCar(activeCar.id);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [viewMode, selectedIndex, cars, activeCar]);

  if (!activeCar) return null;

  const n = cars.length;
  const prevCar = cars[(selectedIndex - 1 + n) % n];
  const nextCar = cars[(selectedIndex + 1) % n];
  const wheelSlots =
    n === 1
      ? [{ car: activeCar, role: 'center' as const }]
      : [
          { car: prevCar, role: 'prev' as const },
          { car: activeCar, role: 'center' as const },
          { car: nextCar, role: 'next' as const },
        ];

  return (
    <div className="mx-auto w-full max-w-7xl px-4 pb-10 pt-5 sm:px-6 lg:px-8 space-y-6">
      {/* Garage Subheader & Mode Toggle */}
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2 text-xs uppercase tracking-[0.2em] text-amber-400/90 font-semibold">
            <span>{t.garage.vehiclesCount(cars.length)}</span>
          </div>
          <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-white">
            {t.garage.title}
          </h1>
          <p className="text-xs sm:text-sm text-zinc-400">
            {viewMode === 'wheel' ? t.garage.subtitleWheel : t.garage.subtitleGrid}
          </p>
        </div>

        {/* Wheel ⇄ Grid View Mode Switcher */}
        <div className="inline-flex items-center rounded-xl border border-white/10 bg-zinc-900/80 p-1 backdrop-blur">
          <button
            type="button"
            onClick={() => setViewMode('wheel')}
            className={`flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-semibold transition cursor-pointer ${
              viewMode === 'wheel'
                ? 'bg-amber-400 text-zinc-950 shadow'
                : 'text-zinc-400 hover:text-white'
            }`}
          >
            <Orbit className="h-3.5 w-3.5" />
            {t.garage.wheelMode}
          </button>
          <button
            type="button"
            onClick={() => setViewMode('grid')}
            className={`flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-semibold transition cursor-pointer ${
              viewMode === 'grid'
                ? 'bg-amber-400 text-zinc-950 shadow'
                : 'text-zinc-400 hover:text-white'
            }`}
          >
            <LayoutGrid className="h-3.5 w-3.5" />
            {t.garage.gridMode}
          </button>
        </div>
      </div>

      {/* ===================== GRAN TURISMO 3-CAR WHEEL MODE ===================== */}
      {viewMode === 'wheel' && (
        <div
          className="relative overflow-hidden rounded-3xl border border-white/10 bg-zinc-950/75 p-4 sm:p-8 shadow-2xl backdrop-blur"
          onPointerDown={(e) => {
            swipeStartX.current = e.clientX;
          }}
          onPointerUp={(e) => {
            if (swipeStartX.current === null) return;
            const dx = e.clientX - swipeStartX.current;
            swipeStartX.current = null;
            if (Math.abs(dx) > 48) {
              stepSelection(dx < 0 ? 1 : -1);
            }
          }}
        >
          {/* Ambient overhead studio spotlight */}
          <div className="pointer-events-none absolute -top-24 left-1/2 h-72 w-[560px] -translate-x-1/2 rounded-full bg-amber-400/10 blur-3xl" />

          {/* 3-Car Turntable Wheel Row */}
          <div className="relative flex items-center justify-between gap-2 sm:gap-4 py-2 sm:py-4">
            <button
              type="button"
              onClick={() => stepSelection(-1)}
              aria-label="Previous vehicle"
              className="z-20 flex h-10 w-10 sm:h-12 sm:w-12 shrink-0 items-center justify-center rounded-full border border-white/15 bg-zinc-900/90 text-zinc-200 transition hover:border-amber-400/70 hover:text-amber-300 cursor-pointer shadow-lg"
            >
              <ChevronLeft className="h-5 w-5 sm:h-6 sm:w-6" />
            </button>

            <div className="grid flex-1 grid-cols-1 md:grid-cols-12 items-center gap-3 sm:gap-5">
              {wheelSlots.map(({ car, role }) => {
                const isCenter = role === 'center';
                return (
                  <div
                    key={`${role}-${car.id}`}
                    onClick={() => {
                      if (isCenter) onInspectCar(car.id);
                      else onSelectCar(car.id);
                    }}
                    role="button"
                    tabIndex={0}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        if (isCenter) onInspectCar(car.id);
                        else onSelectCar(car.id);
                      }
                    }}
                    className={`group relative rounded-2xl transition-all duration-500 cursor-pointer outline-none ${
                      isCenter
                        ? 'md:col-span-6 z-10 scale-100 border-2 border-amber-400/80 bg-zinc-900/90 p-2.5 sm:p-3 shadow-[0_0_50px_rgba(245,158,11,0.18)]'
                        : 'hidden md:block md:col-span-3 scale-90 opacity-50 hover:opacity-80 border border-white/10 bg-zinc-900/45 p-2'
                    }`}
                  >
                    <CarHeroVisual car={car} lightsOn={isCenter} />

                    <div className="mt-2.5 flex items-center justify-between gap-2 px-1">
                      <div className="min-w-0">
                        <p className="text-xs font-medium text-zinc-400">{car.year} {car.make}</p>
                        <p className={`font-semibold truncate ${isCenter ? 'text-sm sm:text-base text-white' : 'text-xs text-zinc-200'}`}>
                          {car.model}
                        </p>
                      </div>
                      <span className={`shrink-0 font-mono font-bold ${isCenter ? 'text-sm text-amber-300' : 'text-xs text-zinc-400'}`}>
                        {formatCurrencyEur(car.priceEur, locale)}
                      </span>
                    </div>

                    {isCenter && (
                      <div className="pointer-events-none absolute top-4 left-4 flex items-center gap-1.5 rounded-full border border-amber-400/40 bg-zinc-950/80 px-2.5 py-1 text-[11px] font-semibold uppercase tracking-wider text-amber-300 backdrop-blur">
                        <Sparkles className="h-3 w-3" />
                        {t.garage.selectedLightsOn}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>

            <button
              type="button"
              onClick={() => stepSelection(1)}
              aria-label="Next vehicle"
              className="z-20 flex h-10 w-10 sm:h-12 sm:w-12 shrink-0 items-center justify-center rounded-full border border-white/15 bg-zinc-900/90 text-zinc-200 transition hover:border-amber-400/70 hover:text-amber-300 cursor-pointer shadow-lg"
            >
              <ChevronRight className="h-5 w-5 sm:h-6 sm:w-6" />
            </button>
          </div>

          {/* Mobile prev/next indicator dots */}
          <div className="mt-3 flex items-center justify-center gap-2">
            {cars.map((car, idx) => (
              <button
                key={car.id}
                type="button"
                onClick={() => onSelectCar(car.id)}
                aria-label={car.model}
                className={`h-1.5 rounded-full transition-all cursor-pointer ${
                  idx === selectedIndex ? 'w-8 bg-amber-400' : 'w-2 bg-zinc-700 hover:bg-zinc-500'
                }`}
              />
            ))}
          </div>

          {/* Gran Turismo Bottom Spec Bar & Primary Inspect CTA */}
          <div className="mt-6 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-5 border-t border-white/10 pt-6">
            <div className="space-y-2.5 min-w-0">
              <div className="flex flex-wrap items-center gap-2.5">
                <span className="rounded-md bg-amber-400/15 px-2 py-0.5 font-mono text-xs font-semibold text-amber-300">
                  {activeCar.year}
                </span>
                <h2 className="text-xl sm:text-2xl font-bold tracking-tight text-white">
                  {activeCar.make} {activeCar.model}
                </h2>
                {activeCar.trim && (
                  <span className="text-xs text-zinc-400">· {activeCar.trim}</span>
                )}
              </div>

              <p className="max-w-2xl text-xs sm:text-sm text-zinc-400 leading-relaxed">
                {localize(activeCar.summary)}
              </p>

              {/* Full Specs including Car Color */}
              <div className="flex flex-wrap items-center gap-2 pt-1 text-xs">
                <span className="inline-flex items-center gap-1.5 rounded-lg border border-white/10 bg-zinc-900/80 px-2.5 py-1.5 text-zinc-200">
                  <span
                    className="h-3 w-3 rounded-full border border-white/30 shadow-inner"
                    style={{ backgroundColor: activeCar.colorHex ?? '#475569' }}
                  />
                  <span className="text-zinc-400">{t.garage.colorLabel}:</span>
                  <strong className="font-medium text-white">{localize(activeCar.color)}</strong>
                </span>
                <span className="inline-flex items-center gap-1.5 rounded-lg border border-white/10 bg-zinc-900/80 px-2.5 py-1.5 text-zinc-200">
                  <Zap className="h-3.5 w-3.5 text-amber-400" />
                  {activeCar.powerHp} {locale === 'es-ES' ? 'CV' : 'HP'}
                </span>
                <span className="inline-flex items-center gap-1.5 rounded-lg border border-white/10 bg-zinc-900/80 px-2.5 py-1.5 text-zinc-200">
                  <Gauge className="h-3.5 w-3.5 text-sky-400" />
                  {formatNumber(activeCar.mileageKm, locale)} km
                </span>
                <span className="inline-flex items-center gap-1.5 rounded-lg border border-white/10 bg-zinc-900/80 px-2.5 py-1.5 text-zinc-200">
                  <Fuel className="h-3.5 w-3.5 text-emerald-400" />
                  {localize(activeCar.fuel)}
                </span>
                <span className="inline-flex items-center gap-1.5 rounded-lg border border-white/10 bg-zinc-900/80 px-2.5 py-1.5 text-zinc-200">
                  <MapPin className="h-3.5 w-3.5 text-zinc-400" />
                  {activeCar.location}
                </span>
              </div>
            </div>

            <div className="flex flex-row lg:flex-col items-center lg:items-end justify-between gap-3 shrink-0">
              <div className="text-left lg:text-right">
                <div className="font-mono text-2xl sm:text-3xl font-bold text-white">
                  {formatCurrencyEur(activeCar.priceEur, locale)}
                </div>
                <div className="text-xs text-zinc-400">{localize(activeCar.transmission)}</div>
              </div>
              <button
                type="button"
                onClick={() => onInspectCar(activeCar.id)}
                className="inline-flex items-center gap-2 rounded-xl bg-amber-400 px-5 py-3 text-sm font-bold text-zinc-950 shadow-[0_0_30px_rgba(251,191,36,0.3)] transition hover:bg-amber-300 active:scale-[0.98] cursor-pointer"
              >
                <Compass className="h-4 w-4" />
                {t.garage.inspect360}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ===================== GRID MODE (HEADLIGHTS ON WHEN SELECTED) ===================== */}
      {viewMode === 'grid' && (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-5">
          {cars.map((car) => {
            const isSelected = car.id === selectedCarId;
            return (
              <article
                key={car.id}
                onClick={() => onSelectCar(car.id)}
                className={`group relative flex flex-col justify-between rounded-2xl p-4 transition-all duration-300 cursor-pointer ${
                  isSelected
                    ? 'border-2 border-amber-400 bg-zinc-900/95 shadow-[0_0_45px_rgba(245,158,11,0.2)] -translate-y-1'
                    : 'border border-white/10 bg-zinc-950/75 hover:border-white/25'
                }`}
              >
                <div className="space-y-3">
                  {/* Top Status Pill */}
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono text-xs text-zinc-400">{car.year}</span>
                    <span
                      className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-semibold transition ${
                        isSelected
                          ? 'bg-amber-400/20 text-amber-300 border border-amber-400/40'
                          : 'bg-zinc-900 text-zinc-500 border border-white/5'
                      }`}
                    >
                      {isSelected && <Sparkles className="h-3 w-3" />}
                      {isSelected ? t.garage.selectedLightsOn : t.garage.clickToSelect}
                    </span>
                  </div>

                  {/* Real Vehicle Image with Headlights ON when Selected */}
                  <CarHeroVisual car={car} lightsOn={isSelected} />

                  {/* Title & Price */}
                  <div className="flex items-start justify-between gap-2 pt-1">
                    <div className="min-w-0">
                      <p className="text-xs text-zinc-400">{car.make}</p>
                      <h3 className="text-base font-bold text-white truncate">{car.model}</h3>
                    </div>
                    <span className="shrink-0 font-mono text-base font-bold text-amber-300">
                      {formatCurrencyEur(car.priceEur, locale)}
                    </span>
                  </div>

                  {/* Specs including Car Color */}
                  <div className="flex flex-wrap items-center gap-1.5 text-xs text-zinc-300">
                    <span className="inline-flex items-center gap-1.5 rounded-md bg-white/5 px-2 py-1">
                      <span
                        className="h-2.5 w-2.5 rounded-full border border-white/30"
                        style={{ backgroundColor: car.colorHex ?? '#475569' }}
                      />
                      {localize(car.color)}
                    </span>
                    <span className="rounded-md bg-white/5 px-2 py-1">
                      {car.powerHp} {locale === 'es-ES' ? 'CV' : 'HP'}
                    </span>
                    <span className="rounded-md bg-white/5 px-2 py-1">
                      {formatNumber(car.mileageKm, locale)} km
                    </span>
                    <span className="rounded-md bg-white/5 px-2 py-1">
                      {localize(car.fuel)}
                    </span>
                  </div>
                </div>

                {/* Action Button revealed when selected */}
                <div className="mt-4 pt-3 border-t border-white/10">
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onSelectCar(car.id);
                      onInspectCar(car.id);
                    }}
                    className={`w-full inline-flex items-center justify-center gap-2 rounded-xl px-4 py-2.5 text-xs font-bold transition cursor-pointer ${
                      isSelected
                        ? 'bg-amber-400 text-zinc-950 shadow-lg hover:bg-amber-300'
                        : 'bg-white/5 text-zinc-300 hover:bg-white/10 hover:text-white'
                    }`}
                  >
                    <Compass className="h-4 w-4" />
                    {t.garage.inspect360}
                  </button>
                </div>
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
};
