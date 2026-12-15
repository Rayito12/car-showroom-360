import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ChevronLeft,
  ChevronRight,
  Crosshair,
  Eye,
  EyeOff,
  Maximize,
  Maximize2,
  Pause,
  Play,
  RotateCcw,
  Sparkles,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { getFrameUrl, type CarConfig, type ExteriorHotspot } from '../types/car';
import { resolveHotspotPosition } from '../utils/hotspotInterpolation';
import { useI18n } from '../i18n/I18nContext';
import { VehicleStatusPill } from './VehicleStatusBadge';

interface ExteriorSpinViewerProps {
  car: CarConfig;
  frame: number;
  onFrameChange: (nextFrame: number) => void;
  onEnterInterior: () => void;
  onSelectHotspot: (hotspot: ExteriorHotspot) => void;
  isModalOpen: boolean;
}

const MIN_ZOOM = 1;
const MAX_ZOOM = 3.5;

export const ExteriorSpinViewer: React.FC<ExteriorSpinViewerProps> = ({
  car,
  frame,
  onFrameChange,
  onEnterInterior,
  onSelectHotspot,
  isModalOpen,
}) => {
  const { t, localize } = useI18n();
  const frameCount = Math.max(1, car.exterior.frameCount);

  const [loadedCount, setLoadedCount] = useState(0);
  const [autoRotate, setAutoRotate] = useState(false);
  const [showHotspots, setShowHotspots] = useState(true);
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [pickedSnippet, setPickedSnippet] = useState<string | null>(null);
  const [preferMobile, setPreferMobile] = useState<boolean>(() =>
    typeof window !== 'undefined' ? window.innerWidth < 768 : false,
  );
  const [heroLoaded, setHeroLoaded] = useState(false);

  useEffect(() => {
    const onResize = () => setPreferMobile(window.innerWidth < 768);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  const isEditMode = useMemo(() => {
    if (typeof window === 'undefined') return false;
    return new URLSearchParams(window.location.search).get('edit') === '1';
  }, []);

  const stageRef = useRef<HTMLDivElement | null>(null);
  const imgRef = useRef<HTMLImageElement | null>(null);

  // Floating frame accumulator & inertia velocity
  const floatFrameRef = useRef(frame);
  const velocityRef = useRef(0);
  const draggingRef = useRef(false);
  const dragStartRef = useRef({ x: 0, y: 0 });
  const activePointersRef = useRef<Map<number, { x: number; y: number }>>(new Map());
  const pinchStartDistRef = useRef<number | null>(null);
  const pinchStartZoomRef = useRef<number>(1);
  const preloadedRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    floatFrameRef.current = frame;
  }, [frame]);

  // Reset zoom & pan when switching vehicles
  useEffect(() => {
    setZoom(1);
    setPan({ x: 0, y: 0 });
    velocityRef.current = 0;
    setHeroLoaded(false);
  }, [car.id]);

  // Progressive preloading: frame 1 -> every 4th frame -> remaining frames
  useEffect(() => {
    let cancelled = false;
    preloadedRef.current.clear();
    setLoadedCount(0);

    const order: number[] = [1];
    for (let i = 1; i <= frameCount; i += 4) {
      if (!order.includes(i)) order.push(i);
    }
    for (let i = 1; i <= frameCount; i++) {
      if (!order.includes(i)) order.push(i);
    }

    let count = 0;
    const concurrency = Math.min(2, order.length);
    let cursor = 0;
    const worker = () => {
      if (cancelled || cursor >= order.length) return;
      const current = cursor++;
      const url = getFrameUrl(car.exterior, order[current], preferMobile);
      const img = new Image();
      img.onload = img.onerror = () => {
        if (cancelled) return;
        preloadedRef.current.add(url);
        count += 1;
        setLoadedCount(count);
        window.setTimeout(worker, 20);
      };
      img.src = url;
    };
    for (let w = 0; w < concurrency; w++) worker();

    return () => {
      cancelled = true;
    };
  }, [car.id, car.exterior, frameCount, preferMobile]);

  const wrapFrame = useCallback(
    (val: number) => {
      const zeroBased = ((((Math.round(val) - 1) % frameCount) + frameCount) % frameCount);
      return zeroBased + 1;
    },
    [frameCount],
  );

  const clampPan = useCallback((nextX: number, nextY: number, scale: number) => {
    const el = stageRef.current;
    if (!el || scale <= 1) return { x: 0, y: 0 };
    const maxX = ((scale - 1) * el.clientWidth) / 2;
    const maxY = ((scale - 1) * el.clientHeight) / 2;
    return {
      x: Math.max(-maxX, Math.min(maxX, nextX)),
      y: Math.max(-maxY, Math.min(maxY, nextY)),
    };
  }, []);

  const applyZoom = useCallback(
    (nextZoom: number) => {
      const clamped = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, Number(nextZoom.toFixed(2))));
      setZoom(clamped);
      setPan((prev) => clampPan(prev.x, prev.y, clamped));
      if (clamped > 1) setAutoRotate(false);
    },
    [clampPan],
  );

  // Inertia + Auto-Rotate animation loop
  useEffect(() => {
    let rafId = 0;
    const tick = () => {
      if (!draggingRef.current && !isModalOpen && frameCount > 1) {
        if (autoRotate && zoom <= 1) {
          floatFrameRef.current += 0.14;
          const next = wrapFrame(floatFrameRef.current);
          if (next !== frame) onFrameChange(next);
        } else if (Math.abs(velocityRef.current) > 0.015) {
          floatFrameRef.current += velocityRef.current;
          velocityRef.current *= 0.91;
          const next = wrapFrame(floatFrameRef.current);
          if (next !== frame) onFrameChange(next);
        } else {
          velocityRef.current = 0;
        }
      }
      rafId = requestAnimationFrame(tick);
    };
    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [autoRotate, zoom, isModalOpen, frame, frameCount, onFrameChange, wrapFrame]);

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement).closest('button')) return;

    // ?edit=1 coordinate picker click
    if (isEditMode && imgRef.current && zoom === 1) {
      const rect = imgRef.current.getBoundingClientRect();
      const xPct = Number((((e.clientX - rect.left) / rect.width) * 100).toFixed(2));
      const yPct = Number((((e.clientY - rect.top) / rect.height) * 100).toFixed(2));
      if (xPct >= 0 && xPct <= 100 && yPct >= 0 && yPct <= 100) {
        const snippet = `"${frame}": [${xPct}, ${yPct}]`;
        setPickedSnippet(snippet);
        navigator.clipboard?.writeText(snippet).catch(() => {});
      }
    }

    activePointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    e.currentTarget.setPointerCapture(e.pointerId);

    if (activePointersRef.current.size === 2) {
      const pts = Array.from(activePointersRef.current.values());
      pinchStartDistRef.current = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
      pinchStartZoomRef.current = zoom;
      draggingRef.current = false;
      return;
    }

    draggingRef.current = true;
    setAutoRotate(false);
    velocityRef.current = 0;
    dragStartRef.current = { x: e.clientX, y: e.clientY };
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!activePointersRef.current.has(e.pointerId)) return;
    activePointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });

    // Pinch-to-zoom on touch screens
    if (activePointersRef.current.size === 2 && pinchStartDistRef.current) {
      const pts = Array.from(activePointersRef.current.values());
      const dist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
      const ratio = dist / pinchStartDistRef.current;
      applyZoom(pinchStartZoomRef.current * ratio);
      return;
    }

    if (!draggingRef.current) return;
    const dx = e.clientX - dragStartRef.current.x;
    const dy = e.clientY - dragStartRef.current.y;
    dragStartRef.current = { x: e.clientX, y: e.clientY };

    if (zoom > 1) {
      // Pan mode while zoomed in
      setPan((prev) => clampPan(prev.x + dx, prev.y + dy, zoom));
    } else if (frameCount > 1) {
      // 360° orbit scrub
      const stageWidth = stageRef.current?.clientWidth ?? 800;
      const sensitivity = frameCount / Math.max(360, stageWidth * 0.72);
      const deltaFrames = -dx * sensitivity;
      floatFrameRef.current += deltaFrames;
      velocityRef.current = deltaFrames * 0.85;
      const next = wrapFrame(floatFrameRef.current);
      if (next !== frame) onFrameChange(next);
    }
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    activePointersRef.current.delete(e.pointerId);
    if (activePointersRef.current.size < 2) {
      pinchStartDistRef.current = null;
    }
    if (activePointersRef.current.size === 0) {
      draggingRef.current = false;
    }
  };

  const handleWheel = (e: React.WheelEvent<HTMLDivElement>) => {
    e.preventDefault();
    const delta = e.deltaY < 0 ? 0.25 : -0.25;
    applyZoom(zoom + delta);
  };

  const currentUrl = getFrameUrl(car.exterior, frame, preferMobile);
  const allLoaded = loadedCount >= frameCount;
  const loadPct = Math.min(100, Math.round((loadedCount / Math.max(1, frameCount)) * 100));

  const toggleFullscreen = () => {
    const el = stageRef.current;
    if (!el) return;
    if (document.fullscreenElement) {
      document.exitFullscreen?.().catch(() => {});
    } else {
      el.requestFullscreen?.().catch(() => {});
    }
  };

  return (
    <div className="relative flex flex-col gap-3">
      {/* Main Interactive 360° Stage */}
      <div
        ref={stageRef}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        onWheel={handleWheel}
        className={`relative aspect-video w-full max-h-[70vh] overflow-hidden rounded-3xl border border-white/10 bg-[#050507] shadow-2xl touch-none select-none ${
          zoom > 1 ? 'cursor-move' : 'cursor-grab active:cursor-grabbing'
        }`}
      >
        {/* Progressive Zero-Blank-Screen Hero Preview Placeholder */}
        {car.exterior.previewFrameUrl && !heroLoaded && (
          <img
            src={car.exterior.previewFrameUrl}
            alt=""
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 h-full w-full object-contain blur-sm scale-[1.01] opacity-85"
          />
        )}

        {/* Zoomable & Pannable Vehicle Frame + Synced Hotspots */}
        <div
          className="relative h-full w-full will-change-transform"
          style={{
            transform: `translate3d(${pan.x}px, ${pan.y}px, 0) scale(${zoom})`,
            transformOrigin: 'center center',
            transition: draggingRef.current ? 'none' : 'transform 120ms ease-out',
          }}
        >
          <img
            ref={imgRef}
            src={currentUrl}
            alt={`${car.year} ${car.make} ${car.model} — 360° Frame ${frame}`}
            draggable={false}
            onLoad={() => setHeroLoaded(true)}
            className="h-full w-full object-contain pointer-events-none"
          />

          {/* Frame-Aware Tracked & Pinned Hotspots */}
          {showHotspots && (
            <div className="absolute inset-0 pointer-events-none">
              {car.hotspots.map((hotspot) => {
                const pos = resolveHotspotPosition(hotspot, frame, frameCount);
                if (!pos.visible) return null;

                const isInterior = hotspot.type === 'interior';
                const isCondition = hotspot.type === 'condition';

                return (
                  <button
                    key={hotspot.id}
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      setAutoRotate(false);
                      if (isInterior) onEnterInterior();
                      else onSelectHotspot(hotspot);
                    }}
                    style={{
                      left: `${pos.x}%`,
                      top: `${pos.y}%`,
                      opacity: pos.opacity,
                    }}
                    className="group pointer-events-auto absolute -translate-x-1/2 -translate-y-1/2 flex items-center gap-2 cursor-pointer focus:outline-none"
                  >
                    <span className="relative flex h-6 w-6 items-center justify-center">
                      <span
                        className={`hotspot-pulse absolute inline-flex h-full w-full rounded-full ${
                          isInterior
                            ? 'bg-[#c8a24f]'
                            : isCondition
                              ? 'bg-rose-400'
                              : 'bg-sky-400'
                        }`}
                      />
                      <span
                        className={`relative flex h-4 w-4 items-center justify-center rounded-full border-2 border-white shadow-lg transition-transform group-hover:scale-125 ${
                          isInterior
                            ? 'bg-[#c8a24f]'
                            : isCondition
                              ? 'bg-rose-500'
                              : 'bg-sky-500'
                        }`}
                      >
                        {isCondition && <AlertTriangle className="h-2.5 w-2.5 text-white" />}
                        {isInterior && <Sparkles className="h-2.5 w-2.5 text-zinc-950" />}
                      </span>
                    </span>

                    <span className="hidden sm:inline-flex items-center gap-1 rounded-full border border-white/15 bg-zinc-950/85 px-2.5 py-1 text-xs font-medium text-white shadow-lg backdrop-blur transition group-hover:border-[#c8a24f]/70 group-hover:bg-zinc-900 whitespace-nowrap">
                      {localize(hotspot.title)}
                    </span>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {/* Subtle Progressive Loading Bar at Bottom Edge */}
        {!allLoaded && frameCount > 1 && (
          <div className="pointer-events-none absolute bottom-0 left-0 right-0 h-1 bg-white/10">
            <div
              className="h-full bg-[#c8a24f] transition-all duration-300"
              style={{ width: `${loadPct}%` }}
            />
          </div>
        )}

        {/* Top-Left HUD: Frame Counter, Status Pill & Progressive Preload Status */}
        <div className="pointer-events-none absolute top-3.5 left-3.5 flex flex-wrap items-center gap-2">
          <span className="rounded-full border border-white/10 bg-zinc-950/80 px-3 py-1 font-mono text-xs text-zinc-200 backdrop-blur">
            {t.showroom.frameReadout(frame, frameCount)}
          </span>
          <VehicleStatusPill status={car.status} />
          {!allLoaded && frameCount > 1 && (
            <span className="rounded-full border border-[#c8a24f]/40 bg-[#c8a24f]/15 px-3 py-1 text-xs text-[#f0d890] backdrop-blur">
              {t.showroom.loadingFrames(loadedCount, frameCount)}
            </span>
          )}
          {zoom > 1 && (
            <span className="rounded-full border border-sky-400/30 bg-sky-500/15 px-2.5 py-1 font-mono text-xs text-sky-200 backdrop-blur">
              {zoom.toFixed(1)}×
            </span>
          )}
        </div>

        {/* Top-Right HUD: Quick Enter 360° Interior Button */}
        <div className="absolute top-3.5 right-3.5">
          <button
            type="button"
            onClick={onEnterInterior}
            className="inline-flex items-center gap-2 rounded-full border border-[#c8a24f]/60 bg-[#c8a24f] px-4 py-1.5 text-xs font-semibold uppercase tracking-[0.14em] text-black shadow-lg transition duration-300 gt-ease hover:bg-[#d4af37] cursor-pointer"
          >
            <Maximize2 className="h-3.5 w-3.5" />
            {t.showroom.interior360}
          </button>
        </div>

        {/* ?edit=1 Coordinate Picker Banner */}
        {isEditMode && (
          <div className="absolute bottom-14 left-3.5 right-3.5 sm:right-auto rounded-xl border border-white/25 bg-zinc-950/90 px-3.5 py-2 text-xs text-zinc-200 backdrop-blur shadow-lg">
            <div className="flex items-center gap-2 font-semibold">
              <Crosshair className="h-3.5 w-3.5 text-white" />
              {t.showroom.editModeTitle}
            </div>
            <p className="mt-0.5 text-zinc-400">{t.showroom.editModeHint}</p>
            {pickedSnippet && (
              <div className="mt-1.5 flex items-center gap-2 font-mono text-emerald-300">
                <code>{pickedSnippet}</code>
                <span className="text-[11px] text-emerald-400">({t.showroom.copiedCoords})</span>
              </div>
            )}
          </div>
        )}

        {/* Bottom Drag / Zoom Hint */}
        <div className="pointer-events-none absolute bottom-3 left-1/2 -translate-x-1/2 rounded-full border border-white/10 bg-zinc-950/80 px-4 py-1 text-[11px] tracking-wide text-zinc-300 backdrop-blur whitespace-nowrap">
          {zoom > 1 ? t.showroom.dragToPan : t.showroom.dragToSpin}
        </div>
      </div>

      {/* Bottom Floating Control Dock */}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-full border border-white/[0.08] bg-zinc-950/80 px-4 py-2 backdrop-blur-xl">
        <div className="flex flex-wrap items-center gap-1.5">
          {frameCount > 1 && (
            <>
              <button
                type="button"
                onClick={() => {
                  setAutoRotate(false);
                  onFrameChange(wrapFrame(frame - 1));
                }}
                aria-label="Rotate left"
                className="inline-flex items-center justify-center rounded-full border border-white/10 bg-zinc-900/80 p-1.5 text-zinc-300 hover:border-[#c8a24f]/60 hover:text-white cursor-pointer"
              >
                <ChevronLeft className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={() => {
                  if (zoom > 1) applyZoom(1);
                  setAutoRotate((v) => !v);
                }}
                className={`inline-flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-semibold tracking-wider uppercase transition duration-300 gt-ease cursor-pointer ${
                  autoRotate
                    ? 'bg-[#c8a24f] text-black'
                    : 'border border-white/10 bg-zinc-900/80 text-zinc-300 hover:border-[#c8a24f]/50 hover:text-white'
                }`}
              >
                {autoRotate ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
                {autoRotate ? t.showroom.stopRotate : t.showroom.autoRotate}
              </button>
              <button
                type="button"
                onClick={() => {
                  setAutoRotate(false);
                  onFrameChange(wrapFrame(frame + 1));
                }}
                aria-label="Rotate right"
                className="inline-flex items-center justify-center rounded-full border border-white/10 bg-zinc-900/80 p-1.5 text-zinc-300 hover:border-[#c8a24f]/60 hover:text-white cursor-pointer"
              >
                <ChevronRight className="h-3.5 w-3.5" />
              </button>
            </>
          )}

          <button
            type="button"
            onClick={() => setShowHotspots((v) => !v)}
            className={`inline-flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-medium tracking-wider uppercase transition duration-300 gt-ease cursor-pointer ${
              showHotspots
                ? 'border border-[#c8a24f]/45 bg-[#c8a24f]/15 text-[#f0d890]'
                : 'border border-white/10 bg-zinc-900/80 text-zinc-400 hover:text-zinc-200'
            }`}
          >
            {showHotspots ? <Eye className="h-3.5 w-3.5" /> : <EyeOff className="h-3.5 w-3.5" />}
            {t.showroom.toggleHotspots}
          </button>
        </div>

        {/* Zoom Inspection & Fullscreen Controls */}
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => applyZoom(zoom - 0.5)}
            disabled={zoom <= MIN_ZOOM}
            title={t.showroom.zoomOut}
            className="inline-flex items-center gap-1 rounded-full border border-white/10 bg-zinc-900/80 p-1.5 text-zinc-200 hover:border-[#c8a24f]/50 disabled:opacity-35 cursor-pointer"
          >
            <ZoomOut className="h-3.5 w-3.5" />
          </button>
          <span className="min-w-[3rem] text-center font-mono text-xs text-zinc-300">
            {zoom.toFixed(1)}×
          </span>
          <button
            type="button"
            onClick={() => applyZoom(zoom + 0.5)}
            disabled={zoom >= MAX_ZOOM}
            title={t.showroom.zoomIn}
            className="inline-flex items-center gap-1 rounded-full border border-white/10 bg-zinc-900/80 p-1.5 text-zinc-200 hover:border-[#c8a24f]/50 disabled:opacity-35 cursor-pointer"
          >
            <ZoomIn className="h-3.5 w-3.5" />
          </button>
          {zoom > 1 && (
            <button
              type="button"
              onClick={() => {
                setZoom(1);
                setPan({ x: 0, y: 0 });
              }}
              className="inline-flex items-center gap-1 rounded-full border border-white/10 bg-zinc-900/80 px-3 py-1.5 text-xs text-zinc-300 hover:text-white cursor-pointer"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">{t.showroom.resetView}</span>
            </button>
          )}
          <button
            type="button"
            onClick={toggleFullscreen}
            title="Fullscreen"
            aria-label="Toggle fullscreen"
            className="inline-flex items-center justify-center rounded-full border border-white/10 bg-zinc-900/80 p-1.5 text-zinc-200 hover:border-[#c8a24f]/60 hover:text-[#c8a24f] cursor-pointer"
          >
            <Maximize className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>
    </div>
  );
};
