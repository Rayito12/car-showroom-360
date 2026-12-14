import React, { useEffect, useRef, useState } from 'react';
import { Viewer } from '@photo-sphere-viewer/core';
import { MarkersPlugin } from '@photo-sphere-viewer/markers-plugin';
import { GyroscopePlugin } from '@photo-sphere-viewer/gyroscope-plugin';
import { ArrowLeft, Compass, X } from 'lucide-react';
import type { CarConfig, InteriorHotspot } from '../types/car';
import { useI18n } from '../i18n/I18nContext';

interface InteriorPanoramaViewerProps {
  car: CarConfig;
  onBackToExterior: () => void;
}

function isWebGLAvailable(): boolean {
  try {
    const canvas = document.createElement('canvas');
    return Boolean(
      window.WebGLRenderingContext &&
        (canvas.getContext('webgl2') || canvas.getContext('webgl') || canvas.getContext('experimental-webgl')),
    );
  } catch {
    return false;
  }
}

export const InteriorPanoramaViewer: React.FC<InteriorPanoramaViewerProps> = ({
  car,
  onBackToExterior,
}) => {
  const { t, locale, localize } = useI18n();
  const containerRef = useRef<HTMLDivElement | null>(null);
  const viewerRef = useRef<Viewer | null>(null);

  const [useFallback, setUseFallback] = useState<boolean>(() => !isWebGLAvailable());
  const [selectedMarker, setSelectedMarker] = useState<InteriorHotspot | null>(null);
  const [gyroEnabled, setGyroEnabled] = useState(false);
  const [gyroNotice, setGyroNotice] = useState<string | null>(null);

  // Fallback 2D equirectangular drag-to-look state
  const [yaw, setYaw] = useState(car.interior.defaultYaw ?? 0);
  const [pitch, setPitch] = useState(car.interior.defaultPitch ?? -0.05);
  const [fbZoom, setFbZoom] = useState(1);
  const draggingRef = useRef(false);
  const lastRef = useRef({ x: 0, y: 0 });

  useEffect(() => {
    setUseFallback(!isWebGLAvailable());
    setSelectedMarker(null);
  }, [car.id, car.interior.panoramaUrl]);

  useEffect(() => {
    if (useFallback) return;
    const container = containerRef.current;
    if (!container) return;

    let destroyed = false;
    let readyFired = false;

    // If WebGL/PSV stalls for >3.5s (e.g. software renderer blocked), fall back seamlessly
    const watchdog = window.setTimeout(() => {
      if (!destroyed && !readyFired) {
        setUseFallback(true);
      }
    }, 3500);

    let viewer: Viewer | null = null;
    try {
      viewer = new Viewer({
        container,
        panorama: car.interior.panoramaUrl,
        defaultYaw: car.interior.defaultYaw ?? 0,
        defaultPitch: car.interior.defaultPitch ?? -0.05,
        defaultZoomLvl: 45,
        touchmoveTwoFingers: false,
        mousewheelCtrlKey: false,
        navbar: false,
        plugins: [
          [
            MarkersPlugin,
            {
              markers: car.interior.hotspots.map((hs) => ({
                id: hs.id,
                position: { yaw: hs.yaw, pitch: hs.pitch },
                html: `
                  <div style="display:flex;align-items:center;gap:6px;cursor:pointer;transform:translate(-50%,-50%);">
                    <span style="display:inline-block;width:14px;height:14px;border-radius:9999px;background:#f59e0b;border:2px solid #ffffff;box-shadow:0 0 12px rgba(245,158,11,0.8);"></span>
                    <span style="padding:3px 10px;border-radius:9999px;background:rgba(9,11,14,0.88);border:1px solid rgba(255,255,255,0.18);color:#fff;font-size:12px;font-weight:600;white-space:nowrap;backdrop-filter:blur(6px);">
                      ${localize(hs.title)}
                    </span>
                  </div>
                `,
                anchor: 'center center',
              })),
            },
          ],
          [GyroscopePlugin, { absolutePosition: false }],
        ],
      });

      viewer.addEventListener('ready', () => {
        readyFired = true;
        window.clearTimeout(watchdog);
      });

      const markersPlugin = viewer.getPlugin(MarkersPlugin) as MarkersPlugin;
      markersPlugin.addEventListener('select-marker', ({ marker }) => {
        const found = car.interior.hotspots.find((h) => h.id === marker.id);
        if (found) setSelectedMarker(found);
      });

      viewerRef.current = viewer;
    } catch {
      window.clearTimeout(watchdog);
      setUseFallback(true);
    }

    return () => {
      destroyed = true;
      window.clearTimeout(watchdog);
      if (viewer) {
        try {
          viewer.destroy();
        } catch {
          // ignore cleanup errors
        }
      }
      viewerRef.current = null;
    };
  }, [car.id, car.interior.panoramaUrl, locale, useFallback]);

  const toggleGyro = async () => {
    const viewer = viewerRef.current;
    if (!viewer) {
      setGyroNotice(t.showroom.gyroUnsupported);
      setTimeout(() => setGyroNotice(null), 2600);
      return;
    }
    const gyro = viewer.getPlugin(GyroscopePlugin) as GyroscopePlugin | undefined;
    if (!gyro) return;
    try {
      const supported = await gyro.isSupported();
      if (!supported) {
        setGyroNotice(t.showroom.gyroUnsupported);
        setTimeout(() => setGyroNotice(null), 2600);
        return;
      }
      if (gyroEnabled) {
        gyro.stop();
        setGyroEnabled(false);
      } else {
        await gyro.start();
        setGyroEnabled(true);
      }
    } catch {
      setGyroNotice(t.showroom.gyroUnsupported);
      setTimeout(() => setGyroNotice(null), 2600);
    }
  };

  // Compute seamless 360° background offset for fallback equirectangular viewer
  const normYawPct = (((yaw / (Math.PI * 2)) % 1) + 1) % 1;
  const pitchOffsetPct = Math.max(-22, Math.min(22, pitch * 26));

  return (
    <div className="relative h-[66vh] min-h-[420px] w-full overflow-hidden rounded-3xl border border-white/10 bg-[#080a0f] shadow-2xl">
      {!useFallback ? (
        <div ref={containerRef} className="h-full w-full" />
      ) : (
        /* Seamless Interactive 2D Equirectangular Fallback (zero-WebGL safe) */
        <div
          className="relative h-full w-full cursor-grab active:cursor-grabbing touch-none select-none overflow-hidden"
          onPointerDown={(e) => {
            if ((e.target as HTMLElement).closest('button')) return;
            draggingRef.current = true;
            lastRef.current = { x: e.clientX, y: e.clientY };
            e.currentTarget.setPointerCapture(e.pointerId);
          }}
          onPointerMove={(e) => {
            if (!draggingRef.current) return;
            const dx = e.clientX - lastRef.current.x;
            const dy = e.clientY - lastRef.current.y;
            lastRef.current = { x: e.clientX, y: e.clientY };
            setYaw((prev) => prev - dx * 0.005);
            setPitch((prev) => Math.max(-0.7, Math.min(0.7, prev + dy * 0.0035)));
          }}
          onPointerUp={() => {
            draggingRef.current = false;
          }}
          onWheel={(e) => {
            e.preventDefault();
            setFbZoom((z) => Math.max(1, Math.min(2.2, Number((z + (e.deltaY < 0 ? 0.15 : -0.15)).toFixed(2)))));
          }}
        >
          <div
            className="h-full w-full"
            style={{
              backgroundImage: `url(${car.interior.panoramaUrl})`,
              backgroundRepeat: 'repeat-x',
              backgroundSize: `${Math.round(200 * fbZoom)}% auto`,
              backgroundPosition: `${(normYawPct * 100).toFixed(2)}% ${(50 + pitchOffsetPct).toFixed(2)}%`,
            }}
          />

          {/* Interactive Localized Interior Hotspots */}
          {car.interior.hotspots.map((hs) => {
            const relYaw = (((hs.yaw - yaw + Math.PI * 3) % (Math.PI * 2)) - Math.PI);
            const xPct = 50 + (relYaw / (Math.PI * 0.7)) * 50;
            const yPct = 50 - (hs.pitch - pitch) * 48;
            if (xPct < 6 || xPct > 94 || yPct < 10 || yPct > 90) return null;

            return (
              <button
                key={hs.id}
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  setSelectedMarker(hs);
                }}
                style={{ left: `${xPct}%`, top: `${yPct}%` }}
                className="absolute z-20 -translate-x-1/2 -translate-y-1/2 flex items-center gap-1.5 cursor-pointer group"
              >
                <span className="h-4 w-4 rounded-full border-2 border-white bg-amber-500 shadow-lg group-hover:scale-125 transition-transform" />
                <span className="rounded-full border border-white/20 bg-zinc-950/90 px-2.5 py-1 text-xs font-semibold text-white backdrop-blur whitespace-nowrap shadow-lg">
                  {localize(hs.title)}
                </span>
              </button>
            );
          })}
        </div>
      )}

      {/* Persistent Top-Left Back to Exterior Button (z-[120] stays above PSV loader) */}
      <div className="absolute top-4 left-4 z-[120] flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={onBackToExterior}
          className="inline-flex items-center gap-2 rounded-full bg-white px-4 py-2 text-xs font-semibold uppercase tracking-[0.14em] text-zinc-950 shadow-xl transition duration-300 gt-ease hover:bg-zinc-200 cursor-pointer"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          {t.showroom.backToExterior}
        </button>

        <button
          type="button"
          onClick={toggleGyro}
          className={`inline-flex items-center gap-1.5 rounded-full border px-3.5 py-2 text-xs font-medium uppercase tracking-[0.12em] backdrop-blur transition cursor-pointer ${
            gyroEnabled
              ? 'border-white bg-white/20 text-white'
              : 'border-white/15 bg-zinc-950/80 text-zinc-200 hover:border-white/35'
          }`}
        >
          <Compass className="h-3.5 w-3.5" />
          {t.showroom.gyroEnable}
        </button>
      </div>

      {gyroNotice && (
        <div className="absolute top-16 left-4 z-[120] rounded-xl border border-white/15 bg-zinc-950/90 px-3 py-1.5 text-xs text-zinc-300 backdrop-blur">
          {gyroNotice}
        </div>
      )}

      {/* Bottom Drag Hint */}
      {!selectedMarker && (
        <div className="pointer-events-none absolute bottom-4 left-1/2 z-[110] -translate-x-1/2 rounded-full border border-white/10 bg-zinc-950/80 px-4 py-1.5 text-[11px] tracking-wide text-zinc-200 backdrop-blur whitespace-nowrap">
          {t.showroom.dragInterior}
        </div>
      )}

      {/* Selected Interior Hotspot Info Card */}
      {selectedMarker && (
        <div className="absolute inset-x-4 bottom-4 z-[120] mx-auto max-w-xl rounded-2xl border border-white/20 bg-zinc-950/95 p-5 shadow-2xl backdrop-blur-xl">
          <div className="flex items-start justify-between gap-3">
            <div className="space-y-1">
              <span className="inline-block rounded-full border border-white/15 bg-white/10 px-2.5 py-0.5 text-[10px] font-medium uppercase tracking-[0.18em] text-zinc-200">
                {t.showroom.interior360}
              </span>
              <h3 className="text-sm sm:text-base font-light tracking-wide text-white">
                {localize(selectedMarker.title)}
              </h3>
              <p className="text-xs sm:text-sm text-zinc-400 leading-relaxed">
                {localize(selectedMarker.description)}
              </p>
            </div>
            <button
              type="button"
              onClick={() => setSelectedMarker(null)}
              aria-label={t.modal.close}
              className="rounded-full border border-white/10 p-1.5 text-zinc-400 hover:border-white/30 hover:text-white cursor-pointer"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
