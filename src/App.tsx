import React, { useEffect, useState } from 'react';
import { ArrowLeft, CarFront, Compass, Fuel, Gauge, Globe, Lock, Zap } from 'lucide-react';
import type { CarConfig, ExteriorHotspot } from './types/car';
import { I18nProvider, formatCurrencyEur, formatNumber, useI18n } from './i18n/I18nContext';
import { GarageSelector } from './components/GarageSelector';
import { ExteriorSpinViewer } from './components/ExteriorSpinViewer';
import { InteriorPanoramaViewer } from './components/InteriorPanoramaViewer';
import { DetailInspectionModal } from './components/DetailInspectionModal';
import { WorkerUploadStudio } from './components/WorkerUploadStudio';

type AppScreen = 'garage' | 'showroom' | 'staff';

const ShowroomShell: React.FC = () => {
  const { t, locale, setLocale, localize } = useI18n();

  const [cars, setCars] = useState<CarConfig[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [screen, setScreen] = useState<AppScreen>(() => {
    if (typeof window === 'undefined') return 'garage';
    const params = new URLSearchParams(window.location.search);
    if (params.get('staff') === '1') return 'staff';
    if (params.get('inspect') === '1') return 'showroom';
    return 'garage';
  });

  const [selectedCarId, setSelectedCarId] = useState<string>('');
  const [showroomMode, setShowroomMode] = useState<'exterior' | 'interior'>('exterior');
  const [currentFrame, setCurrentFrame] = useState(1);
  const [activeHotspot, setActiveHotspot] = useState<ExteriorHotspot | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  // Load inventory dynamically from public/cars/index.json + public/cars/<id>/car.json
  useEffect(() => {
    let cancelled = false;
    async function loadInventory() {
      try {
        const indexRes = await fetch('/cars/index.json');
        if (!indexRes.ok) throw new Error('Failed to load /cars/index.json');
        const indexData = (await indexRes.json()) as { cars: string[] };

        const configs = await Promise.all(
          indexData.cars.map(async (id) => {
            const res = await fetch(`/cars/${id}/car.json`);
            if (!res.ok) throw new Error(`Failed to load /cars/${id}/car.json`);
            return (await res.json()) as CarConfig;
          }),
        );

        if (cancelled) return;
        setCars(configs);

        const params = new URLSearchParams(window.location.search);
        const queryCar = params.get('car');
        const initialCar = configs.find((c) => c.id === queryCar) ?? configs[0];
        if (initialCar) {
          setSelectedCarId(initialCar.id);
          setCurrentFrame(initialCar.exterior.initialFrame ?? 1);
        }
      } catch (err) {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : 'Unable to load vehicle inventory');
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    }

    loadInventory();
    return () => {
      cancelled = true;
    };
  }, []);

  // Reset scroll to top whenever switching views so top controls are always visible
  useEffect(() => {
    window.scrollTo({ top: 0, behavior: 'auto' });
  }, [screen]);

  // Discreet keyboard shortcut Ctrl+Shift+U for dealership staff
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === 'u') {
        e.preventDefault();
        setScreen((prev) => (prev === 'staff' ? 'garage' : 'staff'));
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const activeCar = cars.find((c) => c.id === selectedCarId) ?? cars[0];

  const handleSelectCar = (carId: string) => {
    setSelectedCarId(carId);
    try {
      const url = new URL(window.location.href);
      url.searchParams.set('car', carId);
      window.history.replaceState({}, '', url.toString());
    } catch {
      // ignore
    }
  };

  const handleInspectCar = (carId: string) => {
    const target = cars.find((c) => c.id === carId);
    handleSelectCar(carId);
    setCurrentFrame(target?.exterior.initialFrame ?? 1);
    setShowroomMode('exterior');
    setActiveHotspot(null);
    setScreen('showroom');
  };

  const handleAddUploadedCar = (newCar: CarConfig) => {
    setCars((prev) => [newCar, ...prev]);
    setSelectedCarId(newCar.id);
    setScreen('garage');
    setToast(t.staff.publishedNotice);
    setTimeout(() => setToast(null), 4500);
  };

  return (
    <div className="studio-backdrop flex min-h-screen flex-col text-zinc-100">
      {/* Clean Customer-Facing Header (No Showroom tab, No loud Worker Upload tab) */}
      <header className="sticky top-0 z-30 border-b border-white/10 bg-[#090B0E]/85 backdrop-blur-xl">
        <div className="mx-auto flex h-16 max-w-7xl items-center justify-between gap-3 px-4 sm:px-6 lg:px-8">
          <button
            type="button"
            onClick={() => {
              setScreen('garage');
              setActiveHotspot(null);
            }}
            className="flex items-center gap-3 text-left cursor-pointer group"
          >
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-amber-400 text-zinc-950 font-black text-xs tracking-tighter shadow-[0_0_20px_rgba(251,191,36,0.35)]">
              360°
            </div>
            <div>
              <div className="text-sm font-extrabold tracking-wider text-white group-hover:text-amber-300 transition">
                {t.brand.name}
              </div>
              <div className="hidden sm:block text-[11px] text-zinc-400">
                {t.brand.tagline}
              </div>
            </div>
          </button>

          {/* EN / ES (España) Language Switcher */}
          <div className="flex items-center gap-2">
            <Globe className="hidden sm:block h-4 w-4 text-zinc-400" />
            <div className="inline-flex overflow-hidden rounded-xl border border-white/10 bg-zinc-900/90 p-0.5">
              <button
                type="button"
                onClick={() => setLocale('en')}
                className={`rounded-lg px-2.5 py-1 text-xs font-semibold transition cursor-pointer ${
                  locale === 'en'
                    ? 'bg-amber-400 text-zinc-950'
                    : 'text-zinc-400 hover:text-white'
                }`}
              >
                EN
              </button>
              <button
                type="button"
                onClick={() => setLocale('es-ES')}
                className={`rounded-lg px-2.5 py-1 text-xs font-semibold transition cursor-pointer ${
                  locale === 'es-ES'
                    ? 'bg-amber-400 text-zinc-950'
                    : 'text-zinc-400 hover:text-white'
                }`}
              >
                ES
              </button>
            </div>
          </div>
        </div>
      </header>

      {/* Live Notification Toast */}
      {toast && (
        <div className="mx-auto mt-4 max-w-2xl px-4">
          <div className="rounded-2xl border border-emerald-400/40 bg-emerald-950/70 px-4 py-2.5 text-xs font-medium text-emerald-200 shadow-lg backdrop-blur">
            {toast}
          </div>
        </div>
      )}

      {/* Main Content */}
      <main className="flex-1">
        {loading && (
          <div className="flex min-h-[60vh] items-center justify-center">
            <div className="flex items-center gap-3 rounded-2xl border border-white/10 bg-zinc-950/80 px-5 py-3 text-sm text-zinc-300">
              <CarFront className="h-5 w-5 animate-pulse text-amber-400" />
              Loading showroom...
            </div>
          </div>
        )}

        {!loading && error && (
          <div className="mx-auto max-w-lg px-4 py-20 text-center">
            <p className="rounded-2xl border border-rose-500/30 bg-rose-950/40 p-5 text-sm text-rose-200">
              {error}
            </p>
          </div>
        )}

        {!loading && !error && screen === 'garage' && (
          <GarageSelector
            cars={cars}
            selectedCarId={selectedCarId}
            onSelectCar={handleSelectCar}
            onInspectCar={handleInspectCar}
          />
        )}

        {!loading && !error && screen === 'showroom' && activeCar && (
          <div className="mx-auto w-full max-w-7xl px-4 pb-10 pt-4 sm:px-6 lg:px-8 space-y-4">
            {/* Showroom Vehicle Bar */}
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-3">
                <button
                  type="button"
                  onClick={() => {
                    setScreen('garage');
                    setActiveHotspot(null);
                  }}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-white/10 bg-zinc-900/90 px-3.5 py-2 text-xs font-semibold text-zinc-200 hover:border-amber-400/60 hover:text-amber-300 transition cursor-pointer"
                >
                  <ArrowLeft className="h-3.5 w-3.5" />
                  {t.showroom.backToGarage}
                </button>
                <div>
                  <h1 className="text-base sm:text-xl font-bold text-white leading-tight">
                    {activeCar.year} {activeCar.make} {activeCar.model}
                  </h1>
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-zinc-400 mt-0.5">
                    <span className="inline-flex items-center gap-1.5 text-zinc-200">
                      <span
                        className="h-2.5 w-2.5 rounded-full border border-white/30"
                        style={{ backgroundColor: activeCar.colorHex ?? '#475569' }}
                      />
                      {localize(activeCar.color)}
                    </span>
                    <span className="inline-flex items-center gap-1">
                      <Zap className="h-3 w-3 text-amber-400" />
                      {activeCar.powerHp} {locale === 'es-ES' ? 'CV' : 'HP'}
                    </span>
                    <span className="inline-flex items-center gap-1">
                      <Gauge className="h-3 w-3 text-sky-400" />
                      {formatNumber(activeCar.mileageKm, locale)} km
                    </span>
                    <span className="inline-flex items-center gap-1">
                      <Fuel className="h-3 w-3 text-emerald-400" />
                      {localize(activeCar.fuel)}
                    </span>
                  </div>
                </div>
              </div>

              <div className="flex items-center gap-3">
                <span className="font-mono text-lg sm:text-xl font-bold text-amber-300">
                  {formatCurrencyEur(activeCar.priceEur, locale)}
                </span>
                <div className="inline-flex rounded-xl border border-white/10 bg-zinc-900/90 p-1">
                  <button
                    type="button"
                    onClick={() => setShowroomMode('exterior')}
                    className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition cursor-pointer ${
                      showroomMode === 'exterior'
                        ? 'bg-amber-400 text-zinc-950'
                        : 'text-zinc-400 hover:text-white'
                    }`}
                  >
                    {t.showroom.exterior360}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setActiveHotspot(null);
                      setShowroomMode('interior');
                    }}
                    className={`inline-flex items-center gap-1 rounded-lg px-3 py-1.5 text-xs font-semibold transition cursor-pointer ${
                      showroomMode === 'interior'
                        ? 'bg-amber-400 text-zinc-950'
                        : 'text-zinc-400 hover:text-white'
                    }`}
                  >
                    <Compass className="h-3.5 w-3.5" />
                    {t.showroom.interior360}
                  </button>
                </div>
              </div>
            </div>

            {showroomMode === 'exterior' ? (
              <ExteriorSpinViewer
                car={activeCar}
                frame={currentFrame}
                onFrameChange={setCurrentFrame}
                onEnterInterior={() => {
                  setActiveHotspot(null);
                  setShowroomMode('interior');
                }}
                onSelectHotspot={setActiveHotspot}
                isModalOpen={Boolean(activeHotspot)}
              />
            ) : (
              <InteriorPanoramaViewer
                car={activeCar}
                onBackToExterior={() => setShowroomMode('exterior')}
              />
            )}
          </div>
        )}

        {screen === 'staff' && (
          <WorkerUploadStudio
            onAddCar={handleAddUploadedCar}
            onExit={() => setScreen('garage')}
          />
        )}
      </main>

      {/* Subtle Footer with Discreet Staff Portal Trigger */}
      <footer className="border-t border-white/5 bg-[#07090c]/80">
        <div className="mx-auto flex max-w-7xl items-center justify-between px-4 py-4 sm:px-6 lg:px-8 text-xs text-zinc-600">
          <span>© {new Date().getFullYear()} {t.brand.name}</span>
          {screen !== 'staff' && (
            <button
              type="button"
              onClick={() => setScreen('staff')}
              title="Ctrl+Shift+U"
              className="inline-flex items-center gap-1.5 text-zinc-600 transition hover:text-zinc-300 cursor-pointer"
            >
              <Lock className="h-3 w-3" />
              <span>{t.staff.footerTrigger}</span>
            </button>
          )}
        </div>
      </footer>

      {/* High-Resolution Detail Inspection Modal */}
      <DetailInspectionModal
        hotspot={activeHotspot}
        onClose={() => setActiveHotspot(null)}
      />
    </div>
  );
};

export const App: React.FC = () => (
  <I18nProvider>
    <ShowroomShell />
  </I18nProvider>
);

export default App;
