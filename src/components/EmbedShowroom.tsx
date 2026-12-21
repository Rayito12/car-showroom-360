import React, { useEffect, useState } from 'react';
import {
  Compass,
  ExternalLink,
  Images,
  Maximize,
  Minimize,
  PauseCircle,
  Rotate3d,
} from 'lucide-react';
import type { CarConfig, ExteriorHotspot, TenantBranding } from '../types/car';
import { formatNumber, useI18n } from '../i18n/I18nContext';
import { ExteriorSpinViewer } from './ExteriorSpinViewer';
import { InteriorPanoramaViewer } from './InteriorPanoramaViewer';
import { PhotoGalleryView } from './PhotoGalleryView';
import { DetailInspectionModal } from './DetailInspectionModal';
import { VehicleStatusPill } from './VehicleStatusBadge';
import { VehiclePriceDisplay } from './VehiclePriceDisplay';

interface EmbedShowroomProps {
  tenantSlug: string;
  carId: string;
}

type EmbedTab = 'exterior' | 'interior' | 'gallery';

function sanitizeSafeHref(raw?: string | null): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed || /[\u0000-\u001f\u007f]/.test(trimmed)) return null;
  if (trimmed.startsWith('/')) {
    return trimmed.startsWith('//') ? null : trimmed;
  }
  try {
    const parsed = new URL(trimmed);
    if (
      parsed.protocol === 'https:' ||
      parsed.protocol === 'http:' ||
      parsed.protocol === 'mailto:' ||
      parsed.protocol === 'tel:'
    ) {
      return parsed.toString();
    }
    return null;
  } catch {
    return null;
  }
}

function sanitizeSafeImageUrl(raw?: string | null): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed || /[\u0000-\u001f\u007f]/.test(trimmed)) return null;
  if (trimmed.startsWith('/')) {
    return trimmed.startsWith('//') ? null : trimmed;
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.toString();
    }
    return null;
  } catch {
    return null;
  }
}

export const EmbedShowroom: React.FC<EmbedShowroomProps> = ({ tenantSlug, carId }) => {
  const { t, locale } = useI18n();
  const [loading, setLoading] = useState(true);
  const [paused, setPaused] = useState(false);
  const [tenant, setTenant] = useState<TenantBranding | null>(null);
  const [car, setCar] = useState<CarConfig | null>(null);
  const [errorKey, setErrorKey] = useState<'notFound' | 'loadError' | null>(null);

  const [mode, setMode] = useState<EmbedTab>('exterior');
  const [frame, setFrame] = useState(1);
  const [activeHotspot, setActiveHotspot] = useState<ExteriorHotspot | null>(null);
  const [isFullscreen, setIsFullscreen] = useState(false);

  useEffect(() => {
    const onFsChange = () => setIsFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener('fullscreenchange', onFsChange);
    return () => document.removeEventListener('fullscreenchange', onFsChange);
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;

    setLoading(true);
    setPaused(false);
    setErrorKey(null);
    setCar(null);
    setTenant(null);
    setMode('exterior');
    setFrame(1);
    setActiveHotspot(null);

    async function loadEmbed() {
      try {
        const res = await fetch(
          `/api/public/tenants/${encodeURIComponent(tenantSlug)}/cars/${encodeURIComponent(carId)}`,
          { signal },
        );

        if (res.ok) {
          const data = (await res.json()) as {
            paused: boolean;
            tenant: TenantBranding;
            car: CarConfig | null;
          };
          if (signal.aborted) return;
          setTenant(data.tenant);
          if (data.paused) {
            setPaused(true);
            setLoading(false);
            return;
          }
          if (data.car) {
            setCar(data.car);
            setFrame(data.car.exterior.initialFrame ?? 1);
            setLoading(false);
            return;
          }
        }

        // Fallback to static inventory for default tenant demo cars before D1 upload
        if (tenantSlug === 'madrid-ocasion-vo' && carId) {
          const staticRes = await fetch(`/cars/${encodeURIComponent(carId)}/car.json`, { signal });
          if (staticRes.ok) {
            const staticCar = (await staticRes.json()) as CarConfig;
            if (signal.aborted) return;
            setTenant((prev) =>
              prev ?? {
                slug: 'madrid-ocasion-vo',
                name: 'Madrid Ocasión VO',
                logoUrl: '/logo-madridocasion.png',
                accentColor: '#c8a24f',
                ctaLabel: '',
                ctaUrl: 'https://wa.me/34688824146',
                isActive: true,
              },
            );
            setCar(staticCar);
            setFrame(staticCar.exterior.initialFrame ?? 1);
            setLoading(false);
            return;
          }
        }

        if (!signal.aborted) {
          setErrorKey('notFound');
          setLoading(false);
        }
      } catch {
        if (!signal.aborted) {
          setErrorKey('loadError');
          setLoading(false);
        }
      }
    }

    void loadEmbed();
    return () => {
      controller.abort();
    };
  }, [tenantSlug, carId]);

  const accent = tenant?.accentColor || '#c8a24f';
  const safeCtaUrl = sanitizeSafeHref(tenant?.ctaUrl);
  const safeLogoUrl = sanitizeSafeImageUrl(tenant?.logoUrl);
  const resolvedCtaLabel =
    tenant?.ctaLabel?.trim() ||
    (locale === 'es-ES' ? 'Contactar / Pedir Prueba' : 'Contact / Book Test Drive');

  if (loading) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-black text-xs uppercase tracking-[0.2em] text-zinc-400">
        {t.embed.loading}
      </div>
    );
  }

  if (paused) {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center bg-black px-6 text-center text-white">
        <div className="max-w-md space-y-4 rounded-3xl border border-white/10 bg-zinc-950 p-8 shadow-2xl">
          {safeLogoUrl && (
            <img
              src={safeLogoUrl}
              alt={tenant?.name ?? ''}
              className="mx-auto h-10 w-auto object-contain"
            />
          )}
          <PauseCircle className="mx-auto h-10 w-10 text-zinc-400" aria-hidden="true" />
          <h1 className="text-lg font-medium tracking-wide text-white">
            {locale === 'es-ES'
              ? 'Exposición 360° temporalmente pausada'
              : '360° Showroom Temporarily Paused'}
          </h1>
          <p className="text-xs leading-relaxed text-zinc-400">
            {locale === 'es-ES'
              ? `Esta vista interactiva de ${tenant?.name ?? 'este concesionario'} no está disponible en este momento. Contacta con el concesionario para ver el vehículo.`
              : `This interactive 360° showroom for ${tenant?.name ?? 'this dealership'} is currently paused. Please contact the dealership directly for vehicle details.`}
          </p>
          {safeCtaUrl && (
            <a
              href={safeCtaUrl}
              target="_blank"
              rel="noopener noreferrer"
              style={{ backgroundColor: accent }}
              className="inline-flex items-center gap-2 rounded-full px-5 py-2.5 text-xs font-semibold uppercase tracking-[0.14em] text-black"
            >
              {resolvedCtaLabel}
              <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
            </a>
          )}
        </div>
      </div>
    );
  }

  if (errorKey || !car) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-black px-6 text-sm text-zinc-400">
        {errorKey ? t.embed[errorKey] : t.embed.unavailable}
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-black text-white flex flex-col justify-between p-3 sm:p-5 gap-4">
      {/* Compact White-Label Top Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-white/10 bg-zinc-950/90 px-4 py-3">
        <div className="flex items-center gap-3 min-w-0">
          {safeLogoUrl ? (
            <img
              src={safeLogoUrl}
              alt={tenant?.name ?? ''}
              className="h-8 w-auto max-w-[140px] object-contain"
            />
          ) : (
            <span className="text-xs font-semibold uppercase tracking-[0.2em]" style={{ color: accent }}>
              {tenant?.name}
            </span>
          )}
          <div className="min-w-0 border-l border-white/15 pl-3">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="truncate text-sm sm:text-base font-medium text-white">
                {car.year} {car.make} {car.model}
              </h1>
              <VehicleStatusPill status={car.status} />
            </div>
            <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-zinc-400">
              <span>
                {formatNumber(car.mileageKm, locale)} km · {car.powerHp}{' '}
                {locale === 'es-ES' ? 'CV' : 'HP'}
              </span>
              <span aria-hidden="true">·</span>
              <VehiclePriceDisplay car={car} size="sm" />
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {/* 3-Way Mode Switcher */}
          <div className="inline-flex rounded-full border border-white/15 bg-black p-0.5 text-[11px]">
            <button
              type="button"
              aria-pressed={mode === 'exterior'}
              onClick={() => setMode('exterior')}
              style={mode === 'exterior' ? { backgroundColor: accent, color: '#000' } : undefined}
              className={`inline-flex items-center gap-1 rounded-full px-3 py-1 font-semibold uppercase tracking-wider transition cursor-pointer ${
                mode === 'exterior' ? '' : 'text-zinc-400 hover:text-white'
              }`}
            >
              <Rotate3d className="h-3 w-3" aria-hidden="true" />
              360°
            </button>
            <button
              type="button"
              aria-pressed={mode === 'interior'}
              onClick={() => {
                setActiveHotspot(null);
                setMode('interior');
              }}
              style={mode === 'interior' ? { backgroundColor: accent, color: '#000' } : undefined}
              className={`inline-flex items-center gap-1 rounded-full px-3 py-1 font-semibold uppercase tracking-wider transition cursor-pointer ${
                mode === 'interior' ? '' : 'text-zinc-400 hover:text-white'
              }`}
            >
              <Compass className="h-3 w-3" aria-hidden="true" />
              {t.showroom.interior360}
            </button>
            <button
              type="button"
              aria-pressed={mode === 'gallery'}
              onClick={() => {
                setActiveHotspot(null);
                setMode('gallery');
              }}
              style={mode === 'gallery' ? { backgroundColor: accent, color: '#000' } : undefined}
              className={`inline-flex items-center gap-1 rounded-full px-3 py-1 font-semibold uppercase tracking-wider transition cursor-pointer ${
                mode === 'gallery' ? '' : 'text-zinc-400 hover:text-white'
              }`}
            >
              <Images className="h-3 w-3" aria-hidden="true" />
              {t.showroom.gallery}
            </button>
          </div>

          {safeCtaUrl && (
            <a
              href={safeCtaUrl}
              target="_blank"
              rel="noopener noreferrer"
              style={{ backgroundColor: accent }}
              className="inline-flex items-center gap-1.5 rounded-full px-4 py-1.5 text-xs font-semibold uppercase tracking-wider text-black hover:opacity-90 transition"
            >
              {resolvedCtaLabel}
              <ExternalLink className="h-3 w-3" aria-hidden="true" />
            </a>
          )}

          <button
            type="button"
            onClick={() => {
              if (document.fullscreenElement) document.exitFullscreen?.().catch(() => {});
              else document.documentElement.requestFullscreen?.().catch(() => {});
            }}
            aria-label={isFullscreen ? t.showroom.exitFullscreen : t.showroom.fullscreen}
            aria-pressed={isFullscreen}
            className="rounded-full border border-white/15 bg-black p-1.5 text-zinc-300 hover:text-white cursor-pointer"
          >
            {isFullscreen ? (
              <Minimize className="h-3.5 w-3.5" aria-hidden="true" />
            ) : (
              <Maximize className="h-3.5 w-3.5" aria-hidden="true" />
            )}
          </button>
        </div>
      </div>

      {/* Viewer Stage */}
      <div className="flex-1">
        {mode === 'exterior' && (
          <ExteriorSpinViewer
            car={car}
            frame={frame}
            onFrameChange={setFrame}
            onEnterInterior={() => {
              setActiveHotspot(null);
              setMode('interior');
            }}
            onSelectHotspot={setActiveHotspot}
            isModalOpen={Boolean(activeHotspot)}
          />
        )}
        {mode === 'interior' && (
          <InteriorPanoramaViewer car={car} onBackToExterior={() => setMode('exterior')} />
        )}
        {mode === 'gallery' && <PhotoGalleryView car={car} />}
      </div>

      <DetailInspectionModal hotspot={activeHotspot} onClose={() => setActiveHotspot(null)} />
    </div>
  );
};
