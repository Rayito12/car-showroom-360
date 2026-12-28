import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CarFront,
  ChevronLeft,
  ChevronRight,
  Crosshair,
  Eye,
  EyeOff,
  Maximize,
  Maximize2,
  Minimize,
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
  const frameCount = Math.max(
    1,
    Math.floor(Number.isFinite(car.exterior.frameCount) ? car.exterior.frameCount : 1),
  );

  const [loadedCount, setLoadedCount] = useState(0);
  const [showHotspots, setShowHotspots] = useState(true);
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [isDragging, setIsDragging] = useState(false);
  const [pickedSnippet, setPickedSnippet] = useState<string | null>(null);
  const [preferMobile, setPreferMobile] = useState<boolean>(() =>
    typeof window !== 'undefined' ? window.innerWidth < 768 : false,
  );
  const [heroLoaded, setHeroLoaded] = useState(false);
  const [frameError, setFrameError] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);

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

  // Floating frame accumulator, inertia velocity & live state refs (avoiding stale closures)
  const floatFrameRef = useRef(frame);
  const frameRef = useRef(frame);
  const zoomRef = useRef(zoom);
  const isModalOpenRef = useRef(isModalOpen);
  const onFrameChangeRef = useRef(onFrameChange);
  const velocityRef = useRef(0);
  const lastMoveTimeRef = useRef(0);
  const draggingRef = useRef(false);
  const dragStartRef = useRef({ x: 0, y: 0 });
  const activePointersRef = useRef<Map<number, { x: number; y: number }>>(new Map());
  const pinchStartDistRef = useRef<number | null>(null);
  const pinchStartZoomRef = useRef<number>(1);
  const preloadedRef = useRef<Set<string>>(new Set());
  const decodedCacheRef = useRef<Map<string, HTMLImageElement>>(new Map());
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const rafIdRef = useRef<number | null>(null);
  const lastTickTimeRef = useRef<number | null>(null);

  frameRef.current = frame;
  zoomRef.current = zoom;
  isModalOpenRef.current = isModalOpen;
  onFrameChangeRef.current = onFrameChange;

  useEffect(() => {
    if (!draggingRef.current && Math.abs(velocityRef.current) <= 0.015) {
      floatFrameRef.current = frame;
    }
  }, [frame]);

  // Reset stage state when switching vehicles
  useEffect(() => {
    setZoom(1);
    setPan({ x: 0, y: 0 });
    setHeroLoaded(false);
    setFrameError(false);
    setPickedSnippet(null);
    setIsDragging(false);
    velocityRef.current = 0;
    draggingRef.current = false;
    activePointersRef.current.clear();
    pinchStartDistRef.current = null;
    floatFrameRef.current = car.exterior.initialFrame ?? 1;
  }, [car.id, car.exterior.initialFrame]);

  // Sync fullscreen button state when user presses Escape or exits fullscreen natively
  useEffect(() => {
    const onFsChange = () => {
      setIsFullscreen(Boolean(stageRef.current && document.fullscreenElement === stageRef.current));
    };
    document.addEventListener('fullscreenchange', onFsChange);
    return () => document.removeEventListener('fullscreenchange', onFsChange);
  }, []);

  // Progressive preloading throttled to 2 gentle streams with decoded bitmap caching for flicker-free scrubbing
  useEffect(() => {
    let cancelled = false;
    const activeTimers = new Set<number>();
    const activeImages = new Set<HTMLImageElement>();

    preloadedRef.current.clear();
    decodedCacheRef.current.clear();
    setLoadedCount(0);

    // Interleaved pyramid order: full 360° coverage arrives quickly even for 96-frame spins
    const order: number[] = [1];
    const stepBase = Math.max(1, Math.round(frameCount / 12));
    for (const stride of [stepBase, Math.max(1, Math.round(stepBase / 2)), 2, 1]) {
      for (let i = 1; i <= frameCount; i += stride) {
        if (!order.includes(i)) order.push(i);
      }
    }

    let count = 0;
    const concurrency = Math.min(2, order.length);
    let cursor = 0;

    const worker = () => {
      if (cancelled || cursor >= order.length) return;
      const current = cursor++;
      const url = getFrameUrl(car.exterior, order[current], preferMobile);
      if (!url) {
        count += 1;
        setLoadedCount(count);
        const tid = window.setTimeout(() => {
          activeTimers.delete(tid);
          worker();
        }, 10);
        activeTimers.add(tid);
        return;
      }

      const img = new Image();
      activeImages.add(img);

      const finish = (ok: boolean) => {
        activeImages.delete(img);
        img.onload = null;
        img.onerror = null;
        if (cancelled) return;
        preloadedRef.current.add(url);
        if (ok && img.naturalWidth > 0) {
          decodedCacheRef.current.set(url, img);
        }
        count += 1;
        setLoadedCount(count);
        const tid = window.setTimeout(() => {
          activeTimers.delete(tid);
          worker();
        }, 8);
        activeTimers.add(tid);
      };

      img.onload = () => {
        if (typeof img.decode === 'function') {
          img.decode().then(() => finish(true)).catch(() => finish(true));
        } else {
          finish(true);
        }
      };
      img.onerror = () => finish(false);
      img.src = url;
    };

    for (let w = 0; w < concurrency; w++) worker();

    return () => {
      cancelled = true;
      for (const tid of activeTimers) window.clearTimeout(tid);
      activeTimers.clear();
      for (const img of activeImages) {
        img.onload = null;
        img.onerror = null;
        img.removeAttribute('src');
      }
      activeImages.clear();
      decodedCacheRef.current.clear();
    };
  }, [car.id, car.exterior, frameCount, preferMobile]);

  const wrapFrame = useCallback(
    (val: number) => {
      const zeroBased = ((((Math.round(val) - 1) % frameCount) + frameCount) % frameCount);
      return zeroBased + 1;
    },
    [frameCount],
  );
  const wrapFrameRef = useRef(wrapFrame);
  wrapFrameRef.current = wrapFrame;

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
    },
    [clampPan],
  );

  const stopAnimationLoop = useCallback(() => {
    if (rafIdRef.current !== null) {
      cancelAnimationFrame(rafIdRef.current);
      rafIdRef.current = null;
    }
    lastTickTimeRef.current = null;
  }, []);

  const startAnimationLoop = useCallback(() => {
    if (rafIdRef.current !== null) return;

    const tick = (now: number) => {
      const prevTs = lastTickTimeRef.current ?? now;
      lastTickTimeRef.current = now;
      const dt = Math.min(50, Math.max(4, now - prevTs)) / 16.67;

      if (draggingRef.current || isModalOpenRef.current || frameCount <= 1 || document.hidden) {
        rafIdRef.current = null;
        lastTickTimeRef.current = null;
        return;
      }

      let keepRunning = false;
      if (Math.abs(velocityRef.current) > 0.015) {
        floatFrameRef.current += velocityRef.current * dt;
        velocityRef.current *= Math.pow(0.91, dt);
        const next = wrapFrameRef.current(floatFrameRef.current);
        if (next !== frameRef.current) onFrameChangeRef.current(next);
        keepRunning = Math.abs(velocityRef.current) > 0.015;
        if (!keepRunning) velocityRef.current = 0;
      } else {
        velocityRef.current = 0;
      }

      if (keepRunning) {
        rafIdRef.current = requestAnimationFrame(tick);
      } else {
        rafIdRef.current = null;
        lastTickTimeRef.current = null;
      }
    };

    rafIdRef.current = requestAnimationFrame(tick);
  }, [frameCount]);

  // Manage inertia rAF loop without running when idle
  useEffect(() => {
    const shouldRun =
      !isModalOpen &&
      frameCount > 1 &&
      Math.abs(velocityRef.current) > 0.015;

    if (shouldRun && !document.hidden) {
      startAnimationLoop();
    } else {
      stopAnimationLoop();
    }

    const onVisibilityChange = () => {
      if (document.hidden) {
        stopAnimationLoop();
      } else if (
        !isModalOpenRef.current &&
        frameCount > 1 &&
        Math.abs(velocityRef.current) > 0.015
      ) {
        startAnimationLoop();
      }
    };
    document.addEventListener('visibilitychange', onVisibilityChange);

    return () => {
      document.removeEventListener('visibilitychange', onVisibilityChange);
      stopAnimationLoop();
    };
  }, [isModalOpen, frameCount, startAnimationLoop, stopAnimationLoop]);

  // Native non-passive wheel listener so zoom prevents page scrolling cleanly
  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const delta = e.deltaY < 0 ? 0.25 : -0.25;
      applyZoom(zoomRef.current + delta);
    };
    stage.addEventListener('wheel', onWheel, { passive: false });
    return () => stage.removeEventListener('wheel', onWheel);
  }, [applyZoom]);

  const stepFrameManually = useCallback(
    (delta: number) => {
      velocityRef.current = 0;
      const next = wrapFrame(frameRef.current + delta);
      floatFrameRef.current = next;
      onFrameChange(next);
    },
    [onFrameChange, wrapFrame],
  );

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    if ((e.target as HTMLElement).closest('button')) return;

    // ?edit=1 coordinate picker click
    if (isEditMode && imgRef.current && zoom === 1) {
      const rect = imgRef.current.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        const xPct = Number((((e.clientX - rect.left) / rect.width) * 100).toFixed(2));
        const yPct = Number((((e.clientY - rect.top) / rect.height) * 100).toFixed(2));
        if (xPct >= 0 && xPct <= 100 && yPct >= 0 && yPct <= 100) {
          const snippet = `"${frame}": [${xPct}, ${yPct}]`;
          setPickedSnippet(snippet);
          navigator.clipboard?.writeText(snippet).catch(() => {});
        }
      }
    }

    activePointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // ignore if capture is unsupported
    }

    if (activePointersRef.current.size === 2) {
      const pts = Array.from(activePointersRef.current.values());
      pinchStartDistRef.current = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
      pinchStartZoomRef.current = zoom;
      draggingRef.current = false;
      setIsDragging(false);
      return;
    }

    draggingRef.current = true;
    setIsDragging(true);
    velocityRef.current = 0;
    lastMoveTimeRef.current = performance.now();
    dragStartRef.current = { x: e.clientX, y: e.clientY };
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!activePointersRef.current.has(e.pointerId)) return;
    activePointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });

    // Pinch-to-zoom on touch screens
    if (activePointersRef.current.size === 2 && pinchStartDistRef.current && pinchStartDistRef.current > 0) {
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
    lastMoveTimeRef.current = performance.now();

    if (zoom > 1) {
      // Pan mode while zoomed in
      setPan((prev) => clampPan(prev.x + dx, prev.y + dy, zoom));
    } else if (frameCount > 1) {
      // Turntable 360° spin: dragging right turns the car right in front of the user
      const stageWidth = stageRef.current?.clientWidth ?? 800;
      const sensitivity = frameCount / Math.max(360, stageWidth * 0.72);
      const deltaFrames = dx * sensitivity;
      floatFrameRef.current += deltaFrames;
      velocityRef.current = deltaFrames * 0.85;
      const next = wrapFrame(floatFrameRef.current);
      if (next !== frameRef.current) onFrameChange(next);
    }
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    activePointersRef.current.delete(e.pointerId);
    try {
      if (e.currentTarget.hasPointerCapture?.(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
    } catch {
      // ignore
    }

    if (activePointersRef.current.size < 2) {
      pinchStartDistRef.current = null;
    }
    if (activePointersRef.current.size === 0) {
      draggingRef.current = false;
      setIsDragging(false);
      // Clear stale velocity if pointer stayed idle before release
      if (performance.now() - lastMoveTimeRef.current > 80) {
        velocityRef.current = 0;
      } else if (Math.abs(velocityRef.current) > 0.015 && zoom <= 1 && frameCount > 1) {
        startAnimationLoop();
      }
    }
  };

  const handleStageKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.target !== stageRef.current) return;
    if (e.key === 'ArrowLeft' && frameCount > 1) {
      e.preventDefault();
      stepFrameManually(-1);
    } else if (e.key === 'ArrowRight' && frameCount > 1) {
      e.preventDefault();
      stepFrameManually(1);
    } else if (e.key === '+' || e.key === '=') {
      e.preventDefault();
      applyZoom(zoom + 0.5);
    } else if (e.key === '-' || e.key === '_') {
      e.preventDefault();
      applyZoom(zoom - 0.5);
    } else if (e.key === '0' && zoom > 1) {
      e.preventDefault();
      setZoom(1);
      setPan({ x: 0, y: 0 });
    }
  };

  const currentUrl = getFrameUrl(car.exterior, frame, preferMobile);

  useEffect(() => {
    setFrameError(false);
  }, [currentUrl]);

  // Blit pre-decoded bitmap directly onto canvas to eliminate src-swap flicker during fast 360° drags
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !currentUrl) return;
    const cached = decodedCacheRef.current.get(currentUrl);
    if (!cached || cached.naturalWidth <= 0) return;
    if (canvas.width !== cached.naturalWidth || canvas.height !== cached.naturalHeight) {
      canvas.width = cached.naturalWidth;
      canvas.height = cached.naturalHeight;
    }
    const ctx = canvas.getContext('2d');
    if (ctx) {
      ctx.drawImage(cached, 0, 0);
    }
  }, [currentUrl, loadedCount]);

  const hasCachedCanvas = Boolean(currentUrl && decodedCacheRef.current.has(currentUrl));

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
        tabIndex={0}
        role="region"
        aria-label={t.showroom.viewerLabel}
        onKeyDown={handleStageKeyDown}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        className={`relative aspect-video w-full max-h-[70vh] overflow-hidden rounded-3xl border border-white/10 bg-[#050507] shadow-2xl touch-none select-none outline-none focus-visible:ring-2 focus-visible:ring-[#c8a24f] ${
          zoom > 1 ? 'cursor-move' : 'cursor-grab active:cursor-grabbing'
        }`}
      >
        {/* Progressive Zero-Blank-Screen Hero Preview Placeholder */}
        {car.exterior.previewFrameUrl && !heroLoaded && !frameError && (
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
            transition: isDragging ? 'none' : 'transform 120ms ease-out',
          }}
        >
          {currentUrl && !frameError ? (
            <>
              <img
                ref={imgRef}
                src={currentUrl}
                alt={`${car.year} ${car.make} ${car.model} — ${t.showroom.frameReadout(frame, frameCount)}`}
                draggable={false}
                onLoad={() => setHeroLoaded(true)}
                onError={() => setFrameError(true)}
                className={`h-full w-full object-contain pointer-events-none ${
                  hasCachedCanvas ? 'opacity-0' : 'opacity-100'
                }`}
              />
              <canvas
                ref={canvasRef}
                aria-hidden="true"
                className={`pointer-events-none absolute inset-0 h-full w-full object-contain ${
                  hasCachedCanvas ? 'opacity-100' : 'opacity-0'
                }`}
              />
            </>
          ) : (
            <div className="flex h-full w-full flex-col items-center justify-center gap-2 text-zinc-400">
              <CarFront className="h-10 w-10 text-[#c8a24f]/60" aria-hidden="true" />
              <span className="text-xs tracking-wide">{t.showroom.frameUnavailable}</span>
            </div>
          )}

          {/* Frame-Aware Tracked & Pinned Hotspots */}
          {showHotspots && (
            <div className="absolute inset-0 pointer-events-none">
              {car.hotspots.map((hotspot) => {
                const pos = resolveHotspotPosition(hotspot, frame, frameCount);
                if (!pos.visible) return null;

                const isInterior = hotspot.type === 'interior';
                const isCondition = hotspot.type === 'condition';
                const title = localize(hotspot.title);
                const flipLabelLeft = pos.x > 60;

                return (
                  <button
                    key={hotspot.id}
                    type="button"
                    aria-label={title}
                    onClick={(e) => {
                      e.stopPropagation();
                      if (isInterior) onEnterInterior();
                      else onSelectHotspot(hotspot);
                    }}
                    style={{
                      left: `${pos.x}%`,
                      top: `${pos.y}%`,
                      opacity: pos.opacity,
                    }}
                    className={`group pointer-events-auto absolute ${
                      flipLabelLeft
                        ? 'translate-x-[calc(-100%+12px)] flex-row-reverse'
                        : '-translate-x-3'
                    } -translate-y-1/2 flex items-center gap-2 cursor-pointer rounded-full focus:outline-none focus-visible:ring-2 focus-visible:ring-[#c8a24f]`}
                  >
                    <span className="relative flex h-6 w-6 shrink-0 items-center justify-center" aria-hidden="true">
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
                      {title}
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
            <Maximize2 className="h-3.5 w-3.5" aria-hidden="true" />
            {t.showroom.interior360}
          </button>
        </div>

        {/* ?edit=1 Coordinate Picker Banner */}
        {isEditMode && (
          <div className="absolute bottom-4 left-3.5 right-3.5 sm:right-auto rounded-xl border border-white/25 bg-zinc-950/90 px-3.5 py-2 text-xs text-zinc-200 backdrop-blur shadow-lg">
            <div className="flex items-center gap-2 font-semibold">
              <Crosshair className="h-3.5 w-3.5 text-white" aria-hidden="true" />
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
      </div>

      {/* Bottom Floating Control Dock */}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl xl:rounded-full border border-white/[0.08] bg-zinc-950/80 px-4 py-2 backdrop-blur-xl">
        <div className="flex flex-wrap items-center gap-1.5">
          {frameCount > 1 && (
            <>
              <button
                type="button"
                onClick={() => stepFrameManually(-1)}
                title={t.showroom.rotateLeft}
                aria-label={t.showroom.rotateLeft}
                className="inline-flex items-center justify-center rounded-full border border-white/10 bg-zinc-900/80 p-1.5 text-zinc-300 hover:border-[#c8a24f]/60 hover:text-white cursor-pointer"
              >
                <ChevronLeft className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
              <button
                type="button"
                onClick={() => stepFrameManually(1)}
                title={t.showroom.rotateRight}
                aria-label={t.showroom.rotateRight}
                className="inline-flex items-center justify-center rounded-full border border-white/10 bg-zinc-900/80 p-1.5 text-zinc-300 hover:border-[#c8a24f]/60 hover:text-white cursor-pointer"
              >
                <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            </>
          )}

          <button
            type="button"
            aria-pressed={showHotspots}
            onClick={() => setShowHotspots((v) => !v)}
            className={`inline-flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-medium tracking-wider uppercase transition duration-300 gt-ease cursor-pointer ${
              showHotspots
                ? 'border border-[#c8a24f]/45 bg-[#c8a24f]/15 text-[#f0d890]'
                : 'border border-white/10 bg-zinc-900/80 text-zinc-400 hover:text-zinc-200'
            }`}
          >
            {showHotspots ? (
              <Eye className="h-3.5 w-3.5" aria-hidden="true" />
            ) : (
              <EyeOff className="h-3.5 w-3.5" aria-hidden="true" />
            )}
            {t.showroom.toggleHotspots}
          </button>
        </div>

        {/* Off-Image Drag / Zoom Hint */}
        <p className="order-last w-full px-1 text-left xl:order-none xl:w-auto xl:ml-auto xl:mr-2 text-[11px] tracking-wide text-zinc-400 truncate">
          {zoom > 1 ? t.showroom.dragToPan : t.showroom.dragToSpin}
        </p>

        {/* Zoom Inspection & Fullscreen Controls */}
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => applyZoom(zoom - 0.5)}
            disabled={zoom <= MIN_ZOOM}
            title={t.showroom.zoomOut}
            aria-label={t.showroom.zoomOut}
            className="inline-flex items-center gap-1 rounded-full border border-white/10 bg-zinc-900/80 p-1.5 text-zinc-200 hover:border-[#c8a24f]/50 disabled:opacity-35 cursor-pointer"
          >
            <ZoomOut className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
          <span className="min-w-[3rem] text-center font-mono text-xs text-zinc-300">
            {zoom.toFixed(1)}×
          </span>
          <button
            type="button"
            onClick={() => applyZoom(zoom + 0.5)}
            disabled={zoom >= MAX_ZOOM}
            title={t.showroom.zoomIn}
            aria-label={t.showroom.zoomIn}
            className="inline-flex items-center gap-1 rounded-full border border-white/10 bg-zinc-900/80 p-1.5 text-zinc-200 hover:border-[#c8a24f]/50 disabled:opacity-35 cursor-pointer"
          >
            <ZoomIn className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
          {zoom > 1 && (
            <button
              type="button"
              onClick={() => {
                setZoom(1);
                setPan({ x: 0, y: 0 });
              }}
              aria-label={t.showroom.resetView}
              className="inline-flex items-center gap-1 rounded-full border border-white/10 bg-zinc-900/80 px-3 py-1.5 text-xs text-zinc-300 hover:text-white cursor-pointer"
            >
              <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
              <span className="hidden sm:inline">{t.showroom.resetView}</span>
            </button>
          )}
          <button
            type="button"
            onClick={toggleFullscreen}
            title={isFullscreen ? t.showroom.exitFullscreen : t.showroom.fullscreen}
            aria-label={isFullscreen ? t.showroom.exitFullscreen : t.showroom.fullscreen}
            aria-pressed={isFullscreen}
            className="inline-flex items-center justify-center rounded-full border border-white/10 bg-zinc-900/80 p-1.5 text-zinc-200 hover:border-[#c8a24f]/60 hover:text-[#c8a24f] cursor-pointer"
          >
            {isFullscreen ? (
              <Minimize className="h-3.5 w-3.5" aria-hidden="true" />
            ) : (
              <Maximize className="h-3.5 w-3.5" aria-hidden="true" />
            )}
          </button>
        </div>
      </div>
    </div>
  );
};
