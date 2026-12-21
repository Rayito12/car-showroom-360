import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  Compass,
  LayoutGrid,
  Orbit,
  SlidersHorizontal,
  Sparkles,
  X,
} from 'lucide-react';
import type { CarConfig } from '../types/car';
import { formatNumber, useI18n } from '../i18n/I18nContext';
import { CarHeroVisual } from './CarHeroVisual';
import { VehicleStatusPill } from './VehicleStatusBadge';
import { VehiclePriceDisplay } from './VehiclePriceDisplay';
import { DgtSticker } from './DgtSticker';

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
  /** Contextual GT7 side-pane starts closed for a serene, clutter-free initial view */
  const [specsOpen, setSpecsOpen] = useState(false);
  const swipeStartX = useRef<number | null>(null);
  const didSwipeRef = useRef(false);
  const swipeResetTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (swipeResetTimerRef.current !== null) {
        window.clearTimeout(swipeResetTimerRef.current);
        swipeResetTimerRef.current = null;
      }
    };
  }, []);

  const selectedIndex = Math.max(
    0,
    cars.findIndex((c) => c.id === selectedCarId),
  );
  const activeCar = cars[selectedIndex] ?? cars[0];

  const stepSelection = useCallback(
    (delta: number, openContextualSpecs = false) => {
      if (cars.length === 0) return;
      const nextIdx = (selectedIndex + delta + cars.length) % cars.length;
      onSelectCar(cars[nextIdx].id);
      if (openContextualSpecs) setSpecsOpen(true);
    },
    [cars, selectedIndex, onSelectCar],
  );

  // Weighted keyboard navigation in Wheel mode + Escape to close side-pane
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const target = e.target as HTMLElement | null;
      if (e.key === 'Escape' && specsOpen) {
        if (!document.querySelector('[role="dialog"]')) {
          setSpecsOpen(false);
        }
        return;
      }
      if (
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement ||
        target instanceof HTMLSelectElement ||
        target?.isContentEditable
      ) {
        return;
      }
      if (viewMode !== 'wheel') return;

      const onInteractiveControl = Boolean(target?.closest('button, a, [role="button"]'));
      if (e.key === 'ArrowLeft') {
        e.preventDefault();
        stepSelection(-1, true);
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        stepSelection(1, true);
      } else if (e.key === 'Enter' && !onInteractiveControl && activeCar) {
        onInspectCar(activeCar.id);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [viewMode, activeCar, specsOpen, stepSelection, onInspectCar]);

  if (!activeCar) {
    return (
      <div className="mx-auto max-w-xl px-4 py-24 text-center">
        <div className="rounded-3xl border border-[#c8a24f]/25 bg-zinc-950/75 p-10 text-sm tracking-wide text-zinc-400">
          {t.garage.emptyShowroom}
        </div>
      </div>
    );
  }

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
    <div className="relative mx-auto w-full max-w-[1440px] px-4 pb-12 pt-6 sm:px-8 lg:px-10 space-y-8">
      {/* Minimalist GT7 Museum Top Strip */}
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="space-y-1.5">
          <p className="text-[11px] font-medium uppercase tracking-[0.26em] text-zinc-500">
            {t.garage.vehiclesCount(cars.length)}
          </p>
          <h1 className="text-2xl sm:text-3xl font-light tracking-[0.04em] text-white">
            {t.garage.title}
          </h1>
          <p className="text-xs text-zinc-500 tracking-wide">
            {viewMode === 'wheel' ? t.garage.subtitleWheel : t.garage.subtitleGrid}
          </p>
        </div>

        {/* Madrid Ocasión VO Wheel ⇄ Grid Mode Switcher */}
        <div
          role="group"
          aria-label={t.garage.viewModeLabel}
          className="inline-flex items-center rounded-full border border-[#c8a24f]/35 bg-black/80 p-1 backdrop-blur-md"
        >
          <button
            type="button"
            aria-pressed={viewMode === 'wheel'}
            onClick={() => setViewMode('wheel')}
            className={`flex items-center gap-1.5 rounded-full px-4 py-1.5 text-xs font-semibold tracking-wider uppercase transition duration-300 gt-ease cursor-pointer ${
              viewMode === 'wheel'
                ? 'bg-[#c8a24f] text-black shadow-sm'
                : 'text-zinc-400 hover:text-white'
            }`}
          >
            <Orbit className="h-3.5 w-3.5" aria-hidden="true" />
            {t.garage.wheelMode}
          </button>
          <button
            type="button"
            aria-pressed={viewMode === 'grid'}
            onClick={() => setViewMode('grid')}
            className={`flex items-center gap-1.5 rounded-full px-4 py-1.5 text-xs font-semibold tracking-wider uppercase transition duration-300 gt-ease cursor-pointer ${
              viewMode === 'grid'
                ? 'bg-[#c8a24f] text-black shadow-sm'
                : 'text-zinc-400 hover:text-white'
            }`}
          >
            <LayoutGrid className="h-3.5 w-3.5" aria-hidden="true" />
            {t.garage.gridMode}
          </button>
        </div>
      </div>

      {/* Main Content + Contextual GT7 Side-Pane Layout */}
      <div className="relative flex flex-col lg:flex-row items-stretch gap-6">
        {/* Primary Presentation Stage */}
        <div className="flex-1 min-w-0 transition-all duration-500 gt-ease">
          {/* ===================== GT7 3-CAR WHEEL MODE ===================== */}
          {viewMode === 'wheel' && (
            <div
              className="relative overflow-hidden rounded-3xl border border-white/[0.07] bg-zinc-950/60 px-3 py-6 sm:px-8 sm:py-10 backdrop-blur-xl"
              onPointerDown={(e) => {
                if (e.pointerType === 'mouse' && e.button !== 0) return;
                if ((e.target as HTMLElement).closest('button')) return;
                if (swipeResetTimerRef.current !== null) {
                  window.clearTimeout(swipeResetTimerRef.current);
                  swipeResetTimerRef.current = null;
                }
                didSwipeRef.current = false;
                swipeStartX.current = e.clientX;
              }}
              onPointerUp={(e) => {
                if (swipeStartX.current === null) return;
                const dx = e.clientX - swipeStartX.current;
                swipeStartX.current = null;
                if (n > 1 && Math.abs(dx) > 48) {
                  didSwipeRef.current = true;
                  if (swipeResetTimerRef.current !== null) {
                    window.clearTimeout(swipeResetTimerRef.current);
                  }
                  swipeResetTimerRef.current = window.setTimeout(() => {
                    didSwipeRef.current = false;
                    swipeResetTimerRef.current = null;
                  }, 0);
                  stepSelection(dx < 0 ? 1 : -1, true);
                }
              }}
              onPointerCancel={() => {
                swipeStartX.current = null;
                didSwipeRef.current = false;
              }}
            >
              {/* Soft Neutral Overhead Museum Spotlight */}
              <div className="pointer-events-none absolute -top-28 left-1/2 h-80 w-[680px] -translate-x-1/2 rounded-full bg-white/[0.045] blur-3xl" />

              {/* 3 Visible Vehicles on Turntable Arc */}
              <div className="relative flex items-center justify-between gap-2 sm:gap-5 py-2 sm:py-6">
                {n > 1 && (
                  <button
                    type="button"
                    onClick={() => stepSelection(-1, true)}
                    aria-label={t.garage.prevVehicle}
                    className="z-20 flex h-10 w-10 sm:h-11 sm:w-11 shrink-0 items-center justify-center rounded-full border border-[#c8a24f]/30 bg-black/70 text-zinc-300 transition duration-300 gt-ease hover:border-[#c8a24f] hover:text-[#c8a24f] cursor-pointer backdrop-blur"
                  >
                    <ChevronLeft className="h-5 w-5" aria-hidden="true" />
                  </button>
                )}

                <div
                  key={activeCar.id}
                  className="gt-stage-fade grid flex-1 grid-cols-1 md:grid-cols-12 items-center gap-3 sm:gap-6"
                >
                  {wheelSlots.map(({ car, role }) => {
                    const isCenter = role === 'center';
                    const slotColsClass = isCenter
                      ? n === 1
                        ? 'md:col-span-6 md:col-start-4 z-10 scale-100 border border-[#c8a24f]/70 bg-zinc-950/80 p-2 sm:p-2.5 shadow-[0_24px_80px_rgba(0,0,0,0.9)]'
                        : 'md:col-span-6 z-10 scale-100 border border-[#c8a24f]/70 bg-zinc-950/80 p-2 sm:p-2.5 shadow-[0_24px_80px_rgba(0,0,0,0.9)]'
                      : 'hidden md:block md:col-span-3 scale-[0.88] opacity-40 hover:opacity-75 border border-white/[0.06] bg-zinc-950/50 p-1.5';

                    return (
                      <div
                        key={`${role}-${car.id}`}
                        onClick={() => {
                          if (didSwipeRef.current) {
                            didSwipeRef.current = false;
                            return;
                          }
                          if (isCenter) setSpecsOpen(true);
                          else {
                            onSelectCar(car.id);
                            setSpecsOpen(true);
                          }
                        }}
                        role="button"
                        tabIndex={0}
                        aria-label={
                          isCenter
                            ? `${car.year} ${car.make} ${car.model} — ${t.garage.inspect360}`
                            : `${car.year} ${car.make} ${car.model} — ${t.garage.clickToSelect}`
                        }
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            if (isCenter) onInspectCar(car.id);
                            else {
                              onSelectCar(car.id);
                              setSpecsOpen(true);
                            }
                          }
                        }}
                        className={`group relative rounded-2xl transition-all duration-700 gt-ease cursor-pointer outline-none focus-visible:ring-2 focus-visible:ring-[#c8a24f] ${slotColsClass}`}
                      >
                        <CarHeroVisual car={car} lightsOn={isCenter} />

                        {!isCenter && (
                          <div className="mt-2.5 px-1 text-center">
                            <p className="text-[11px] uppercase tracking-[0.16em] text-zinc-500">
                              {car.year} {car.make}
                            </p>
                            <p className="text-xs font-light tracking-wide text-zinc-300 truncate">
                              {car.model}
                            </p>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>

                {n > 1 && (
                  <button
                    type="button"
                    onClick={() => stepSelection(1, true)}
                    aria-label={t.garage.nextVehicle}
                    className="z-20 flex h-10 w-10 sm:h-11 sm:w-11 shrink-0 items-center justify-center rounded-full border border-[#c8a24f]/30 bg-black/70 text-zinc-300 transition duration-300 gt-ease hover:border-[#c8a24f] hover:text-[#c8a24f] cursor-pointer backdrop-blur"
                  >
                    <ChevronRight className="h-5 w-5" aria-hidden="true" />
                  </button>
                )}
              </div>

              {/* Studio Floor Horizon Reflection Line */}
              <div className="mx-auto mt-2 h-px w-3/4 studio-floor-line" />

              {/* Minimalist Pagination Indicators */}
              {n > 1 && (
                <div className="mt-5 flex items-center justify-center gap-2">
                  {cars.map((car, idx) => (
                    <button
                      key={car.id}
                      type="button"
                      onClick={() => {
                        onSelectCar(car.id);
                        setSpecsOpen(true);
                      }}
                      aria-label={`${car.year} ${car.make} ${car.model}`}
                      aria-current={idx === selectedIndex ? 'true' : undefined}
                      className={`h-1 rounded-full transition-all duration-500 gt-ease cursor-pointer ${
                        idx === selectedIndex ? 'w-10 bg-[#c8a24f]' : 'w-2 bg-zinc-700 hover:bg-zinc-500'
                      }`}
                    />
                  ))}
                </div>
              )}

              {/* Unobtrusive Museum Title & Primary Action Bar */}
              <div className="mt-7 flex flex-col sm:flex-row sm:items-end justify-between gap-4 border-t border-[#c8a24f]/20 pt-6">
                <div className="space-y-1">
                  <div className="flex flex-wrap items-center gap-2.5 text-[11px] uppercase tracking-[0.22em] text-zinc-400">
                    <span>{activeCar.year}</span>
                    <span aria-hidden="true">·</span>
                    <span>{activeCar.make}</span>
                    <span aria-hidden="true">·</span>
                    <span className="inline-flex items-center gap-1.5 text-zinc-300">
                      <span
                        className="h-2.5 w-2.5 rounded-full border border-white/30"
                        style={{ backgroundColor: activeCar.colorHex ?? '#52525b' }}
                        aria-hidden="true"
                      />
                      {localize(activeCar.color)}
                    </span>
                    <VehicleStatusPill status={activeCar.status} />
                  </div>
                  <div className="flex items-center gap-3">
                    <h2 className="text-2xl sm:text-3xl font-light tracking-[0.02em] text-white">
                      {activeCar.model}
                    </h2>
                    <DgtSticker badge={activeCar.environmentalBadge} size="md" />
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2.5">
                  <div className="mr-2">
                    <VehiclePriceDisplay car={activeCar} size="md" align="right" />
                  </div>

                  <button
                    type="button"
                    aria-expanded={specsOpen}
                    aria-controls="garage-specs-pane"
                    onClick={() => setSpecsOpen((v) => !v)}
                    className={`inline-flex items-center gap-2 rounded-full border px-4 py-2.5 text-xs font-medium uppercase tracking-[0.14em] transition duration-300 gt-ease cursor-pointer ${
                      specsOpen
                        ? 'border-[#c8a24f] bg-[#c8a24f]/15 text-[#f0d890]'
                        : 'border-[#c8a24f]/40 bg-transparent text-zinc-200 hover:border-[#c8a24f] hover:text-white'
                    }`}
                  >
                    <SlidersHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
                    {specsOpen ? t.garage.hideSpecs : t.garage.specsButton}
                  </button>

                  <button
                    type="button"
                    onClick={() => onInspectCar(activeCar.id)}
                    className="inline-flex items-center gap-2 rounded-full bg-[#c8a24f] px-5 py-2.5 text-xs font-semibold uppercase tracking-[0.16em] text-black shadow-[0_0_28px_rgba(200,162,79,0.28)] transition duration-300 gt-ease hover:bg-[#d4af37] active:scale-[0.98] cursor-pointer"
                  >
                    <Compass className="h-3.5 w-3.5" aria-hidden="true" />
                    {t.garage.inspect360}
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* ===================== GRID MODE ===================== */}
          {viewMode === 'grid' && (
            <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-5">
              {cars.map((car) => {
                const isSelected = car.id === activeCar.id;
                return (
                  <article
                    key={car.id}
                    className={`group relative flex flex-col justify-between rounded-2xl p-4 transition-all duration-500 gt-ease ${
                      isSelected
                        ? 'border border-[#c8a24f] bg-zinc-950/90 shadow-[0_0_40px_rgba(200,162,79,0.14)] -translate-y-1'
                        : 'border border-white/[0.08] bg-zinc-950/70 hover:border-[#c8a24f]/45'
                    }`}
                  >
                    <button
                      type="button"
                      aria-pressed={isSelected}
                      onClick={() => {
                        onSelectCar(car.id);
                        setSpecsOpen(true);
                      }}
                      className="w-full text-left space-y-3 cursor-pointer outline-none focus-visible:ring-2 focus-visible:ring-[#c8a24f] rounded-xl"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <span className="font-mono text-[11px] tracking-[0.18em] text-zinc-500">
                            {car.year}
                          </span>
                          <VehicleStatusPill status={car.status} />
                        </div>
                        <span
                          className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[10px] font-medium uppercase tracking-[0.14em] transition ${
                            isSelected
                              ? 'bg-[#c8a24f]/15 text-[#e5c97b] border border-[#c8a24f]/50'
                              : 'bg-zinc-900/80 text-zinc-500 border border-white/5'
                          }`}
                        >
                          {isSelected && <Sparkles className="h-2.5 w-2.5" aria-hidden="true" />}
                          {isSelected ? t.garage.selectedLightsOn : t.garage.clickToSelect}
                        </span>
                      </div>

                      <CarHeroVisual car={car} lightsOn={isSelected} />

                      <div className="flex items-baseline justify-between gap-2 pt-1">
                        <div className="min-w-0 flex items-center gap-2">
                          <div className="min-w-0">
                            <p className="text-[11px] uppercase tracking-[0.18em] text-zinc-500">
                              {car.make}
                            </p>
                            <h3 className="text-base font-light tracking-wide text-white truncate">
                              {car.model}
                            </h3>
                          </div>
                          <DgtSticker badge={car.environmentalBadge} size="sm" />
                        </div>
                        <div className="shrink-0">
                          <VehiclePriceDisplay car={car} size="sm" align="right" />
                        </div>
                      </div>

                      {/* Subtle Color & Power Line */}
                      <div className="flex items-center justify-between text-xs text-zinc-400">
                        <span className="inline-flex items-center gap-1.5 truncate">
                          <span
                            className="h-2.5 w-2.5 shrink-0 rounded-full border border-white/30"
                            style={{ backgroundColor: car.colorHex ?? '#52525b' }}
                            aria-hidden="true"
                          />
                          <span className="truncate">{localize(car.color)}</span>
                        </span>
                        <span className="shrink-0 font-mono text-zinc-300">
                          {car.powerHp} {locale === 'es-ES' ? 'CV' : 'HP'}
                        </span>
                      </div>
                    </button>

                    <div className="mt-4 pt-3 border-t border-white/[0.07]">
                      <button
                        type="button"
                        onClick={() => {
                          onSelectCar(car.id);
                          onInspectCar(car.id);
                        }}
                        className={`w-full inline-flex items-center justify-center gap-2 rounded-full px-4 py-2 text-xs font-semibold uppercase tracking-[0.14em] transition duration-300 gt-ease cursor-pointer ${
                          isSelected
                            ? 'bg-[#c8a24f] text-black hover:bg-[#d4af37]'
                            : 'bg-white/[0.06] text-zinc-300 hover:bg-[#c8a24f]/20 hover:text-[#f0d890]'
                        }`}
                      >
                        <Compass className="h-3.5 w-3.5" aria-hidden="true" />
                        {t.garage.inspect360}
                      </button>
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </div>

        {/* ===================== CONTEXTUAL GT7 TECHNICAL SPECS SIDE-PANE ===================== */}
        {specsOpen && (
          <aside
            id="garage-specs-pane"
            aria-label={t.garage.specsTitle}
            className="gt-stage-fade w-full lg:w-[340px] shrink-0 rounded-3xl border border-[#c8a24f]/30 bg-black/90 p-6 backdrop-blur-2xl flex flex-col justify-between gap-6"
          >
            <div className="space-y-5">
              <div className="flex items-start justify-between gap-3 border-b border-[#c8a24f]/20 pb-4">
                <div className="space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <p className="text-[10px] uppercase tracking-[0.24em] text-[#c8a24f]">
                      {t.garage.specsTitle}
                    </p>
                    <VehicleStatusPill status={activeCar.status} />
                  </div>
                  <h3 className="text-lg font-light tracking-wide text-white">
                    {activeCar.make} {activeCar.model}
                  </h3>
                  {activeCar.trim && (
                    <p className="text-xs text-zinc-400">{activeCar.trim}</p>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => setSpecsOpen(false)}
                  aria-label={t.garage.hideSpecs}
                  className="rounded-full border border-white/10 p-1.5 text-zinc-400 hover:border-[#c8a24f]/60 hover:text-white transition cursor-pointer"
                >
                  <X className="h-4 w-4" aria-hidden="true" />
                </button>
              </div>

              {/* GT7 Primary Telemetry Trio: Power · Drivetrain · Weight */}
              <div className="grid grid-cols-3 gap-2 text-center">
                <div className="rounded-2xl border border-white/[0.07] bg-white/[0.02] px-1.5 py-3 min-w-0">
                  <div className="text-[9px] uppercase tracking-[0.1em] truncate text-zinc-500">
                    {t.garage.powerLabel}
                  </div>
                  <div className="mt-1 font-mono text-[13px] font-medium text-white whitespace-nowrap">
                    {activeCar.powerHp} {locale === 'es-ES' ? 'CV' : 'HP'}
                  </div>
                </div>
                <div className="rounded-2xl border border-white/[0.07] bg-white/[0.02] px-1.5 py-3 min-w-0">
                  <div className="text-[9px] uppercase tracking-[0.1em] truncate text-zinc-500">
                    {t.garage.weightLabel}
                  </div>
                  <div className="mt-1 font-mono text-[13px] font-medium text-white whitespace-nowrap">
                    {activeCar.weightKg ? `${formatNumber(activeCar.weightKg, locale)} kg` : '—'}
                  </div>
                </div>
                <div className="rounded-2xl border border-white/[0.07] bg-white/[0.02] px-1.5 py-3 min-w-0">
                  <div className="text-[9px] uppercase tracking-[0.1em] truncate text-zinc-500">
                    {t.garage.mileageLabel}
                  </div>
                  <div className="mt-1 font-mono text-[13px] font-medium text-white whitespace-nowrap">
                    {formatNumber(activeCar.mileageKm, locale)} km
                  </div>
                </div>
              </div>

              {/* Structured Hairline Specification Table */}
              <dl className="divide-y divide-white/[0.06] text-xs">
                <div className="flex items-center justify-between py-2.5 gap-3">
                  <dt className="uppercase tracking-[0.14em] text-zinc-500">{t.garage.drivetrainLabel}</dt>
                  <dd className="font-medium text-zinc-200 text-right">
                    {activeCar.drivetrain ? localize(activeCar.drivetrain) : '—'}
                  </dd>
                </div>
                <div className="flex items-center justify-between py-2.5 gap-3">
                  <dt className="uppercase tracking-[0.14em] text-zinc-500">{t.garage.colorLabel}</dt>
                  <dd className="inline-flex items-center gap-2 font-medium text-zinc-200">
                    <span
                      className="h-3 w-3 rounded-full border border-white/30"
                      style={{ backgroundColor: activeCar.colorHex ?? '#52525b' }}
                      aria-hidden="true"
                    />
                    {localize(activeCar.color)}
                  </dd>
                </div>
                <div className="flex items-center justify-between py-2.5 gap-3">
                  <dt className="uppercase tracking-[0.14em] text-zinc-500">{t.garage.fuelLabel}</dt>
                  <dd className="font-medium text-zinc-200 text-right">{localize(activeCar.fuel)}</dd>
                </div>
                <div className="flex items-center justify-between py-2.5 gap-3">
                  <dt className="uppercase tracking-[0.14em] text-zinc-500">{t.garage.transmissionLabel}</dt>
                  <dd className="font-medium text-zinc-200 text-right">
                    {localize(activeCar.transmission)}
                  </dd>
                </div>
                <div className="flex items-center justify-between py-2.5 gap-3">
                  <dt className="uppercase tracking-[0.14em] text-zinc-500">{t.garage.locationLabel}</dt>
                  <dd className="font-medium text-zinc-200 text-right">{activeCar.location}</dd>
                </div>
              </dl>

              <p className="text-xs text-zinc-400 leading-relaxed">
                {localize(activeCar.summary)}
              </p>
            </div>

            <div className="border-t border-[#c8a24f]/20 pt-4">
              <div className="flex items-baseline justify-between gap-3">
                <span className="text-[10px] uppercase tracking-[0.2em] text-zinc-500">EUR</span>
                <VehiclePriceDisplay car={activeCar} size="lg" align="right" showSavings />
              </div>
            </div>
          </aside>
        )}
      </div>
    </div>
  );
};
