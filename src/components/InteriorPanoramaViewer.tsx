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

export const InteriorPanoramaViewer: React.FC<InteriorPanoramaViewerProps> = ({
  car,
  onBackToExterior,
}) => {
  const { t, locale, localize } = useI18n();
  const containerRef = useRef<HTMLDivElement | null>(null);
  const viewerRef = useRef<Viewer | null>(null);
  const [selectedMarker, setSelectedMarker] = useState<InteriorHotspot | null>(null);
  const [gyroEnabled, setGyroEnabled] = useState(false);
  const [gyroNotice, setGyroNotice] = useState<string | null>(null);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const viewer = new Viewer({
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

    const markersPlugin = viewer.getPlugin(MarkersPlugin) as MarkersPlugin;
    markersPlugin.addEventListener('select-marker', ({ marker }) => {
      const found = car.interior.hotspots.find((h) => h.id === marker.id);
      if (found) setSelectedMarker(found);
    });

    viewerRef.current = viewer;

    return () => {
      viewer.destroy();
      viewerRef.current = null;
    };
  }, [car.id, car.interior.panoramaUrl, locale]);

  const toggleGyro = async () => {
    const viewer = viewerRef.current;
    if (!viewer) return;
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

  return (
    <div className="relative h-[66vh] min-h-[420px] w-full overflow-hidden rounded-3xl border border-white/10 bg-[#080a0f] shadow-2xl">
      <div ref={containerRef} className="h-full w-full" />

      {/* Persistent Top-Left Back to Exterior Button */}
      <div className="absolute top-4 left-4 z-20 flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={onBackToExterior}
          className="inline-flex items-center gap-2 rounded-full bg-amber-400 px-4 py-2 text-xs font-bold text-zinc-950 shadow-xl transition hover:bg-amber-300 cursor-pointer"
        >
          <ArrowLeft className="h-4 w-4" />
          {t.showroom.backToExterior}
        </button>

        <button
          type="button"
          onClick={toggleGyro}
          className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-2 text-xs font-semibold backdrop-blur transition cursor-pointer ${
            gyroEnabled
              ? 'border-amber-400 bg-amber-400/20 text-amber-200'
              : 'border-white/15 bg-zinc-950/80 text-zinc-200 hover:border-white/30'
          }`}
        >
          <Compass className="h-3.5 w-3.5" />
          {t.showroom.gyroEnable}
        </button>
      </div>

      {gyroNotice && (
        <div className="absolute top-16 left-4 z-20 rounded-xl border border-white/15 bg-zinc-950/90 px-3 py-1.5 text-xs text-zinc-300 backdrop-blur">
          {gyroNotice}
        </div>
      )}

      {/* Bottom Drag Hint */}
      {!selectedMarker && (
        <div className="pointer-events-none absolute bottom-4 left-1/2 z-10 -translate-x-1/2 rounded-full border border-white/10 bg-zinc-950/80 px-4 py-1.5 text-xs text-zinc-200 backdrop-blur whitespace-nowrap">
          {t.showroom.dragInterior}
        </div>
      )}

      {/* Selected Interior Hotspot Info Card */}
      {selectedMarker && (
        <div className="absolute inset-x-4 bottom-4 z-20 mx-auto max-w-xl rounded-2xl border border-amber-400/40 bg-zinc-950/95 p-4 shadow-2xl backdrop-blur">
          <div className="flex items-start justify-between gap-3">
            <div className="space-y-1">
              <span className="inline-block rounded-md bg-amber-400/15 px-2 py-0.5 text-[11px] font-semibold uppercase tracking-wider text-amber-300">
                {t.showroom.interior360}
              </span>
              <h3 className="text-sm sm:text-base font-bold text-white">
                {localize(selectedMarker.title)}
              </h3>
              <p className="text-xs sm:text-sm text-zinc-300 leading-relaxed">
                {localize(selectedMarker.description)}
              </p>
            </div>
            <button
              type="button"
              onClick={() => setSelectedMarker(null)}
              aria-label={t.modal.close}
              className="rounded-lg border border-white/10 p-1.5 text-zinc-400 hover:text-white cursor-pointer"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
