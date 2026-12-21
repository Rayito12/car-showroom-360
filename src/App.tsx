import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  CarFront,
  Compass,
  Fuel,
  Gauge,
  Globe,
  Images,
  Lock,
  RotateCcw,
  Zap,
} from 'lucide-react';
import type { CarConfig, ExteriorHotspot } from './types/car';
import { I18nProvider, formatNumber, useI18n } from './i18n/I18nContext';
import { GarageSelector } from './components/GarageSelector';
import { ExteriorSpinViewer } from './components/ExteriorSpinViewer';
import { InteriorPanoramaViewer } from './components/InteriorPanoramaViewer';
import { PhotoGalleryView } from './components/PhotoGalleryView';
import { EmbedShowroom } from './components/EmbedShowroom';
import { DetailInspectionModal } from './components/DetailInspectionModal';
import { WorkerUploadStudio } from './components/WorkerUploadStudio';
import { VehicleStatusPill } from './components/VehicleStatusBadge';
import { VehiclePriceDisplay } from './components/VehiclePriceDisplay';
import { DgtSticker } from './components/DgtSticker';
import { buildUpdatedUrl, resolveInitialScreen, type AppScreen } from './utils/urlRouting';

function parseEmbedPath(): { tenantSlug: string; carId: string } | null {
  if (typeof window === 'undefined') return null;
  const match = window.location.pathname.match(/^\/embed\/([^/]+)\/([^/]+)/);
  if (!match) return null;
  try {
    return {
      tenantSlug: decodeURIComponent(match[1]),
      carId: decodeURIComponent(match[2]),
    };
  } catch {
    return null;
  }
}

function isAbortError(err: unknown): boolean {
  return (
    err !== null &&
    typeof err === 'object' &&
    'name' in err &&
    (err as { name?: unknown }).name === 'AbortError'
  );
}

const ShowroomShell: React.FC = () => {
  const { t, locale, setLocale, localize } = useI18n();

  const [cars, setCars] = useState<CarConfig[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [screen, setScreen] = useState<AppScreen>(() =>
    typeof window === 'undefined' ? 'garage' : resolveInitialScreen(window.location.search),
  );

  const [selectedCarId, setSelectedCarId] = useState<string>('');
  const [showroomMode, setShowroomMode] = useState<'exterior' | 'interior' | 'gallery'>('exterior');
  const [currentFrame, setCurrentFrame] = useState(1);
  const [activeHotspot, setActiveHotspot] = useState<ExteriorHotspot | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  const selectedCarIdRef = useRef(selectedCarId);
  selectedCarIdRef.current = selectedCarId;

  const loadErrorTextRef = useRef(t.showroom.loadError);
  loadErrorTextRef.current = t.showroom.loadError;

  const inventoryAbortRef = useRef<AbortController | null>(null);
  const inventoryRequestIdRef = useRef(0);
  const toastTimerRef = useRef<number | null>(null);

  const showToast = useCallback((message: string) => {
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    setToast(message);
    toastTimerRef.current = window.setTimeout(() => {
      toastTimerRef.current = null;
      setToast(null);
    }, 4500);
  }, []);

  const refreshInventory = useCallback(async (isInitial = false): Promise<CarConfig[]> => {
    inventoryAbortRef.current?.abort();
    const controller = new AbortController();
    inventoryAbortRef.current = controller;
    const reqId = ++inventoryRequestIdRef.current;
    const { signal } = controller;

    let configs: CarConfig[] | null = null;

    try {
      try {
        const apiRes = await fetch('/api/public/tenants/madrid-ocasion-vo', { signal });
        if (apiRes.ok) {
          const data = (await apiRes.json()) as {
            paused?: boolean;
            cars?: CarConfig[];
            totalTenantCars?: number;
          };
          if (typeof data.totalTenantCars === 'number' && data.totalTenantCars > 0) {
            configs = Array.isArray(data.cars) ? data.cars : [];
          }
        }
      } catch (err) {
        if (isAbortError(err) || signal.aborted) throw err;
        // Static-only fallback below
      }

      if (!configs) {
        const indexRes = await fetch('/cars/index.json', { signal });
        if (!indexRes.ok) throw new Error('Failed to load /cars/index.json');
        const indexData = (await indexRes.json()) as { cars?: string[] };
        const carIds = Array.isArray(indexData.cars) ? indexData.cars : [];

        configs = await Promise.all(
          carIds.map(async (id) => {
            const res = await fetch(`/cars/${encodeURIComponent(id)}/car.json`, { signal });
            if (!res.ok) throw new Error(`Failed to load /cars/${id}/car.json`);
            return (await res.json()) as CarConfig;
          }),
        );
      }

      const resolvedConfigs = configs;

      if (signal.aborted || reqId !== inventoryRequestIdRef.current) {
        return resolvedConfigs;
      }

      setCars((prev) => {
        const localUploads = prev.filter(
          (c) => c.isLocalUpload && !resolvedConfigs.some((remote) => remote.id === c.id),
        );
        return [...localUploads, ...resolvedConfigs];
      });
      setError(null);

      const params = typeof window !== 'undefined' ? new URLSearchParams(window.location.search) : null;
      const queryCar = params?.get('car') ?? null;
      const prevId = selectedCarIdRef.current;
      const hasPrev = Boolean(prevId && resolvedConfigs.some((c) => c.id === prevId));

      if (!hasPrev) {
        const targetCar = resolvedConfigs.find((c) => c.id === queryCar) ?? resolvedConfigs[0];
        const nextId = targetCar?.id ?? '';
        setSelectedCarId(nextId);
        if (targetCar && (isInitial || nextId !== prevId)) {
          setCurrentFrame(targetCar.exterior.initialFrame ?? 1);
        }
        if (nextId !== prevId) {
          setActiveHotspot(null);
        }
      }

      return resolvedConfigs;
    } finally {
      // Always clear initial loading flag when the latest active request finishes,
      // even if a background refresh superseded loadInitialInventory().
      if (reqId === inventoryRequestIdRef.current) {
        setLoading(false);
      }
    }
  }, []);

  const loadInitialInventory = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      await refreshInventory(true);
    } catch (err) {
      if (isAbortError(err)) return;
      setError(err instanceof Error && err.message ? err.message : loadErrorTextRef.current);
    }
  }, [refreshInventory]);

  // Load inventory from D1 public tenant API with static fallback
  useEffect(() => {
    void loadInitialInventory();
    return () => {
      inventoryAbortRef.current?.abort();
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
        toastTimerRef.current = null;
      }
    };
  }, [loadInitialInventory]);

  const syncBrowserUrl = useCallback(
    (updates: { carId?: string | null; inspect?: boolean; stripStaff?: boolean }) => {
      try {
        const nextUrl = buildUpdatedUrl(window.location.href, updates);
        if (nextUrl !== window.location.href) {
          window.history.replaceState({}, '', nextUrl);
        }
      } catch {
        // ignore
      }
    },
    [],
  );

  // Consume `?staff=1` once on arrival and immediately clear it from the address bar
  // so refreshes, bookmarks, and copied links never leak the Staff Portal URL.
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const params = new URLSearchParams(window.location.search);
    if (params.has('staff')) {
      syncBrowserUrl({ stripStaff: true });
    }
  }, [syncBrowserUrl]);

  // Reset scroll to top whenever switching views so top controls are always visible
  useEffect(() => {
    window.scrollTo(0, 0);
  }, [screen]);

  // Discreet keyboard shortcut Ctrl+Shift+U for dealership staff
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.repeat) return;
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === 'u') {
        e.preventDefault();
        setActiveHotspot(null);
        setScreen((prev) => {
          if (prev === 'staff') {
            syncBrowserUrl({ inspect: false, stripStaff: true });
            return 'garage';
          }
          return 'staff';
        });
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [syncBrowserUrl]);

  const activeCar = cars.find((c) => c.id === selectedCarId) ?? cars[0];

  const handleSelectCar = useCallback(
    (carId: string) => {
      setSelectedCarId(carId);
      syncBrowserUrl({ carId, stripStaff: true });
    },
    [syncBrowserUrl],
  );

  const handleInspectCar = useCallback(
    (carId: string) => {
      const target = cars.find((c) => c.id === carId);
      setSelectedCarId(carId);
      syncBrowserUrl({ carId, inspect: true, stripStaff: true });
      setCurrentFrame(target?.exterior.initialFrame ?? 1);
      setShowroomMode('exterior');
      setActiveHotspot(null);
      setScreen('showroom');
    },
    [cars, syncBrowserUrl],
  );

  const handleAddUploadedCar = useCallback(
    async (newCar: CarConfig) => {
      if (!newCar.isLocalUpload) {
        try {
          const refreshed = await refreshInventory(false);
          if (!refreshed.some((c) => c.id === newCar.id)) {
            setCars((prev) => [newCar, ...prev.filter((c) => c.id !== newCar.id)]);
          }
        } catch (err) {
          if (!isAbortError(err)) {
            setCars((prev) => [newCar, ...prev.filter((c) => c.id !== newCar.id)]);
          }
        }
      } else {
        setCars((prev) => [newCar, ...prev.filter((c) => c.id !== newCar.id)]);
      }
      setSelectedCarId(newCar.id);
      syncBrowserUrl({ carId: newCar.id, inspect: false, stripStaff: true });
      setCurrentFrame(newCar.exterior.initialFrame ?? 1);
      setActiveHotspot(null);
      setScreen('garage');
      showToast(t.staff.publishedNotice);
    },
    [refreshInventory, showToast, syncBrowserUrl, t.staff.publishedNotice],
  );

  const handleInventoryChanged = useCallback(() => {
    void refreshInventory(false).catch(() => {});
  }, [refreshInventory]);

  const handleExitStaff = useCallback(() => {
    syncBrowserUrl({ inspect: false, stripStaff: true });
    setScreen('garage');
  }, [syncBrowserUrl]);

  return (
    <div className="studio-backdrop flex min-h-screen flex-col text-zinc-100">
      {/* Minimalist Madrid Ocasión VO Customer Header (Brand logo + EN/ES only) */}
      <header className="sticky top-0 z-30 border-b border-[#c8a24f]/40 bg-black/90 backdrop-blur-2xl">
        <div className="mx-auto flex h-18 max-w-[1440px] items-center justify-between gap-3 px-4 sm:px-8 lg:px-10">
          <button
            type="button"
            onClick={() => {
              syncBrowserUrl({ inspect: false, stripStaff: true });
              setScreen('garage');
              setActiveHotspot(null);
            }}
            className="flex items-center gap-3 text-left cursor-pointer group"
          >
            <img
              src="/logo-madridocasion.png"
              alt={t.brand.name}
              className="h-10 sm:h-11 w-auto object-contain transition duration-300 group-hover:opacity-85"
            />
            <div className="hidden md:block border-l border-[#c8a24f]/30 pl-3">
              <div className="text-[10px] font-medium uppercase tracking-[0.22em] text-[#c8a24f]">
                Showroom 360°
              </div>
              <div className="text-[11px] tracking-wide text-zinc-400">
                {t.brand.tagline}
              </div>
            </div>
          </button>

          {/* Madrid Ocasión VO EN / ES (España) Language Switcher */}
          <div className="flex items-center gap-2.5">
            <Globe className="hidden sm:block h-3.5 w-3.5 text-[#c8a24f]/70" aria-hidden="true" />
            <div
              role="group"
              aria-label={t.brand.languageSelector}
              className="inline-flex overflow-hidden rounded-full border border-[#c8a24f]/35 bg-black/80 p-0.5"
            >
              <button
                type="button"
                aria-pressed={locale === 'en'}
                onClick={() => setLocale('en')}
                className={`rounded-full px-3 py-1 text-[11px] font-semibold tracking-[0.14em] transition duration-300 gt-ease cursor-pointer ${
                  locale === 'en'
                    ? 'bg-[#c8a24f] text-black'
                    : 'text-zinc-300 hover:text-white'
                }`}
              >
                EN
              </button>
              <button
                type="button"
                aria-pressed={locale === 'es-ES'}
                onClick={() => setLocale('es-ES')}
                className={`rounded-full px-3 py-1 text-[11px] font-semibold tracking-[0.14em] transition duration-300 gt-ease cursor-pointer ${
                  locale === 'es-ES'
                    ? 'bg-[#c8a24f] text-black'
                    : 'text-zinc-300 hover:text-white'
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
        <div role="status" aria-live="polite" className="mx-auto mt-4 max-w-2xl px-4">
          <div className="rounded-full border border-white/20 bg-zinc-900/90 px-5 py-2 text-xs font-medium text-zinc-100 shadow-lg backdrop-blur">
            {toast}
          </div>
        </div>
      )}

      {/* Main Content */}
      <main className="flex-1">
        {loading && screen !== 'staff' && (
          <div className="flex min-h-[60vh] items-center justify-center">
            <div className="flex items-center gap-3 rounded-full border border-white/10 bg-zinc-950/80 px-6 py-3 text-xs uppercase tracking-[0.2em] text-zinc-300">
              <CarFront className="h-4 w-4 animate-pulse text-white" aria-hidden="true" />
              {t.showroom.loadingShowroom}
            </div>
          </div>
        )}

        {!loading && error && screen !== 'staff' && (
          <div className="mx-auto max-w-lg px-4 py-20 text-center space-y-4">
            <p className="rounded-2xl border border-rose-500/30 bg-rose-950/40 p-5 text-sm text-rose-200">
              {error}
            </p>
            <button
              type="button"
              onClick={() => {
                void loadInitialInventory();
              }}
              className="inline-flex items-center gap-2 rounded-full bg-[#c8a24f] px-5 py-2 text-xs font-semibold uppercase tracking-[0.14em] text-black hover:bg-[#d4af37] transition cursor-pointer"
            >
              <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
              {t.showroom.retry}
            </button>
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

        {!loading && !error && screen === 'showroom' && !activeCar && (
          <div className="mx-auto max-w-lg px-4 py-24 text-center space-y-5">
            <p className="rounded-3xl border border-[#c8a24f]/25 bg-zinc-950/75 p-8 text-sm text-zinc-300">
              {t.showroom.emptyVehicle}
            </p>
            <button
              type="button"
              onClick={() => {
                syncBrowserUrl({ inspect: false, stripStaff: true });
                setScreen('garage');
              }}
              className="inline-flex items-center gap-2 rounded-full border border-white/15 bg-zinc-950/80 px-5 py-2.5 text-xs font-medium uppercase tracking-[0.14em] text-zinc-200 hover:border-white/50 hover:text-white transition cursor-pointer"
            >
              <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
              {t.showroom.backToGarage}
            </button>
          </div>
        )}

        {!loading && !error && screen === 'showroom' && activeCar && (
          <div className="mx-auto w-full max-w-[1440px] px-4 pb-10 pt-5 sm:px-8 lg:px-10 space-y-5">
            {/* Minimalist Showroom Vehicle Bar */}
            <div className="flex flex-wrap items-center justify-between gap-4">
              <div className="flex flex-wrap items-center gap-4">
                <button
                  type="button"
                  onClick={() => {
                    syncBrowserUrl({ inspect: false, stripStaff: true });
                    setScreen('garage');
                    setActiveHotspot(null);
                  }}
                  className="inline-flex items-center gap-1.5 rounded-full border border-white/15 bg-zinc-950/80 px-4 py-2 text-xs font-medium uppercase tracking-[0.14em] text-zinc-200 hover:border-white/50 hover:text-white transition duration-300 gt-ease cursor-pointer"
                >
                  <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
                  {t.showroom.backToGarage}
                </button>
                <div>
                  <div className="flex flex-wrap items-center gap-2.5">
                    <h1 className="text-lg sm:text-2xl font-light tracking-[0.02em] text-white leading-tight">
                      {activeCar.year} {activeCar.make} {activeCar.model}
                    </h1>
                    <DgtSticker badge={activeCar.environmentalBadge} size="sm" />
                    <VehicleStatusPill status={activeCar.status} />
                  </div>
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-zinc-400 mt-1">
                    <span className="inline-flex items-center gap-1.5 text-zinc-200">
                      <span
                        className="h-2.5 w-2.5 rounded-full border border-white/30"
                        style={{ backgroundColor: activeCar.colorHex ?? '#52525b' }}
                        aria-hidden="true"
                      />
                      {localize(activeCar.color)}
                    </span>
                    <span className="inline-flex items-center gap-1">
                      <Zap className="h-3 w-3 text-zinc-400" aria-hidden="true" />
                      {activeCar.powerHp} {locale === 'es-ES' ? 'CV' : 'HP'}
                    </span>
                    {activeCar.weightKg && (
                      <span className="font-mono text-zinc-300">
                        {formatNumber(activeCar.weightKg, locale)} kg
                      </span>
                    )}
                    <span className="inline-flex items-center gap-1">
                      <Gauge className="h-3 w-3 text-zinc-400" aria-hidden="true" />
                      {formatNumber(activeCar.mileageKm, locale)} km
                    </span>
                    <span className="inline-flex items-center gap-1">
                      <Fuel className="h-3 w-3 text-zinc-400" aria-hidden="true" />
                      {localize(activeCar.fuel)}
                    </span>
                  </div>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-4">
                <VehiclePriceDisplay car={activeCar} size="md" align="right" />
                <div className="inline-flex rounded-full border border-[#c8a24f]/35 bg-black/80 p-1">
                  <button
                    type="button"
                    aria-pressed={showroomMode === 'exterior'}
                    onClick={() => setShowroomMode('exterior')}
                    className={`rounded-full px-4 py-1.5 text-xs font-semibold uppercase tracking-[0.14em] transition duration-300 gt-ease cursor-pointer ${
                      showroomMode === 'exterior'
                        ? 'bg-[#c8a24f] text-black'
                        : 'text-zinc-400 hover:text-white'
                    }`}
                  >
                    {t.showroom.exterior360}
                  </button>
                  <button
                    type="button"
                    aria-pressed={showroomMode === 'interior'}
                    onClick={() => {
                      setActiveHotspot(null);
                      setShowroomMode('interior');
                    }}
                    className={`inline-flex items-center gap-1.5 rounded-full px-4 py-1.5 text-xs font-semibold uppercase tracking-[0.14em] transition duration-300 gt-ease cursor-pointer ${
                      showroomMode === 'interior'
                        ? 'bg-[#c8a24f] text-black'
                        : 'text-zinc-400 hover:text-white'
                    }`}
                  >
                    <Compass className="h-3.5 w-3.5" aria-hidden="true" />
                    {t.showroom.interior360}
                  </button>
                  <button
                    type="button"
                    aria-pressed={showroomMode === 'gallery'}
                    onClick={() => {
                      setActiveHotspot(null);
                      setShowroomMode('gallery');
                    }}
                    className={`inline-flex items-center gap-1.5 rounded-full px-4 py-1.5 text-xs font-semibold uppercase tracking-[0.14em] transition duration-300 gt-ease cursor-pointer ${
                      showroomMode === 'gallery'
                        ? 'bg-[#c8a24f] text-black'
                        : 'text-zinc-400 hover:text-white'
                    }`}
                  >
                    <Images className="h-3.5 w-3.5" aria-hidden="true" />
                    {t.showroom.gallery}
                  </button>
                </div>
              </div>
            </div>

            {showroomMode === 'exterior' && (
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
            )}
            {showroomMode === 'interior' && (
              <InteriorPanoramaViewer
                car={activeCar}
                onBackToExterior={() => setShowroomMode('exterior')}
              />
            )}
            {showroomMode === 'gallery' && <PhotoGalleryView car={activeCar} />}
          </div>
        )}

        {screen === 'staff' && (
          <WorkerUploadStudio
            onAddCar={handleAddUploadedCar}
            onInventoryChanged={handleInventoryChanged}
            onExit={handleExitStaff}
          />
        )}
      </main>

      {/* Madrid Ocasión VO Footer with Discreet Staff Portal Trigger */}
      <footer className="border-t border-[#d4af37]/30 bg-black">
        <div className="mx-auto flex flex-wrap max-w-[1440px] items-center justify-between gap-3 px-4 py-4 sm:px-8 lg:px-10 text-xs text-zinc-400">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <span className="font-medium text-white">© {new Date().getFullYear()} {t.brand.name}</span>
            <span className="hidden sm:inline text-[#c8a24f]/50" aria-hidden="true">·</span>
            <span className="hidden md:inline text-zinc-500">
              C/ Valdemorillo 33, Alcorcón, Madrid
            </span>
            <span className="hidden md:inline text-[#c8a24f]/50" aria-hidden="true">·</span>
            <a
              href="tel:+34688824146"
              className="text-zinc-400 hover:text-[#c8a24f] transition"
            >
              +34 688 824 146
            </a>
            <span className="hidden sm:inline text-[#c8a24f]/50" aria-hidden="true">·</span>
            <a
              href="mailto:info@madridocasion.es"
              className="hidden sm:inline text-zinc-400 hover:text-[#c8a24f] transition"
            >
              info@madridocasion.es
            </a>
          </div>
          {screen !== 'staff' && (
            <button
              type="button"
              onClick={() => {
                setActiveHotspot(null);
                setScreen('staff');
              }}
              title="Ctrl+Shift+U"
              className="inline-flex items-center gap-1.5 text-zinc-600 transition hover:text-[#c8a24f] cursor-pointer"
            >
              <Lock className="h-3 w-3" aria-hidden="true" />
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

export const App: React.FC = () => {
  const embedParams = parseEmbedPath();
  return (
    <I18nProvider>
      {embedParams ? (
        <EmbedShowroom tenantSlug={embedParams.tenantSlug} carId={embedParams.carId} />
      ) : (
        <ShowroomShell />
      )}
    </I18nProvider>
  );
};

export default App;
