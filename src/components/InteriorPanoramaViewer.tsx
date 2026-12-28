import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Viewer, type events as coreEvents } from '@photo-sphere-viewer/core';
import {
  MarkersPlugin,
  type MarkerConfig,
  type events as markersEvents,
} from '@photo-sphere-viewer/markers-plugin';
import {
  GyroscopePlugin,
  type events as gyroEvents,
} from '@photo-sphere-viewer/gyroscope-plugin';
import {
  AlertTriangle,
  ArrowLeft,
  ChevronLeft,
  ChevronRight,
  Compass,
  Eye,
  EyeOff,
  ImageOff,
  RotateCcw,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import type {
  CarConfig,
  InteriorCabinHotspot,
  InteriorCabinView,
  InteriorHotspot,
  LocalizedText,
} from '../types/car';
import { useI18n } from '../i18n/I18nContext';
import { clampPanoramaPosition } from '../utils/panoramaBounds';
import {
  analyzeImageElement,
  convertSphereHotspotToRectilinear,
  cropImageElementToObjectUrl,
} from '../utils/interiorModeDetector';

export { clampPanoramaPosition };

interface InteriorPanoramaViewerProps {
  car: CarConfig;
  onBackToExterior: () => void;
}

interface SelectedCabinMarker {
  id: string;
  title: LocalizedText;
  description: LocalizedText;
}

const CABIN_MIN_ZOOM = 1;
const CABIN_MAX_ZOOM = 3;

function isWebGLAvailable(): boolean {
  try {
    const canvas = document.createElement('canvas');
    return Boolean(
      window.WebGLRenderingContext &&
        (canvas.getContext('webgl2') ||
          canvas.getContext('webgl') ||
          canvas.getContext('experimental-webgl')),
    );
  } catch {
    return false;
  }
}

function escapeHtml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function isSafePanoramaUrl(raw: string): boolean {
  if (!raw || /[\u0000-\u001f\u007f]/.test(raw)) return false;
  if (raw.startsWith('/')) return !raw.startsWith('//');
  try {
    const parsed = new URL(raw);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:' || parsed.protocol === 'blob:') {
      return true;
    }
    return parsed.protocol === 'data:' && /^data:image\/[a-z0-9.+-]+/i.test(raw);
  } catch {
    return false;
  }
}

function isCrossOriginHttpUrl(raw: string): boolean {
  if (typeof window === 'undefined' || !/^https?:\/\//i.test(raw)) return false;
  try {
    return new URL(raw).origin !== window.location.origin;
  } catch {
    return false;
  }
}

function formatCssUrl(raw: string): string {
  const escaped = raw.replaceAll('\\', '\\\\').replaceAll('"', '\\"');
  return `url("${escaped}")`;
}

export const InteriorPanoramaViewer: React.FC<InteriorPanoramaViewerProps> = ({
  car,
  onBackToExterior,
}) => {
  const { t, localize } = useI18n();
  const containerRef = useRef<HTMLDivElement | null>(null);
  const fallbackRef = useRef<HTMLDivElement | null>(null);
  const cabinStageRef = useRef<HTMLDivElement | null>(null);
  const cabinImgRef = useRef<HTMLImageElement | null>(null);
  const viewerRef = useRef<Viewer | null>(null);
  const mountedRef = useRef(true);
  const gyroNoticeTimerRef = useRef<number | null>(null);
  const gyroBusyRef = useRef(false);
  const autoCroppedBlobUrlRef = useRef<string | null>(null);

  const explicitViews = useMemo<InteriorCabinView[]>(() => {
    const rawViews = car.interior.views;
    if (!Array.isArray(rawViews) || rawViews.length === 0) return [];
    return rawViews.filter((v) => v && typeof v.url === 'string' && isSafePanoramaUrl(v.url.trim()));
  }, [car.interior.views]);
  const hasExplicitViews = explicitViews.length > 0;

  const rawPanoramaUrl = car.interior.panoramaUrl?.trim() ?? '';
  const panoramaUrl = isSafePanoramaUrl(rawPanoramaUrl) ? rawPanoramaUrl : '';
  const bounds = car.interior.bounds;
  const clampedDefault = useMemo(
    () => clampPanoramaPosition(car.interior.defaultYaw ?? 0, car.interior.defaultPitch ?? -0.05, bounds),
    [car.interior.defaultYaw, car.interior.defaultPitch, bounds],
  );
  const defaultYaw = clampedDefault.yaw;
  const defaultPitch = clampedDefault.pitch;

  // Automatic runtime classification state:
  // 'detecting' while probing a single interior URL -> 'cabin-views' OR 'panorama'
  const [resolvedMode, setResolvedMode] = useState<'detecting' | 'cabin-views' | 'panorama'>(() =>
    hasExplicitViews ? 'cabin-views' : panoramaUrl ? 'detecting' : 'panorama',
  );
  const [autoViews, setAutoViews] = useState<InteriorCabinView[]>([]);

  const effectiveViews = hasExplicitViews ? explicitViews : autoViews;
  const isCabinMultiAngle = resolvedMode === 'cabin-views' && effectiveViews.length > 0;

  // Mode A (rectilinear cabin explorer) state
  const [activeViewIdx, setActiveViewIdx] = useState(0);
  const [cabinZoom, setCabinZoom] = useState(1);
  const [cabinPan, setCabinPan] = useState({ x: 0, y: 0 });
  const [cabinDragging, setCabinDragging] = useState(false);
  const [brokenViewUrls, setBrokenViewUrls] = useState<Set<string>>(() => new Set());
  const cabinZoomRef = useRef(cabinZoom);
  const cabinDraggingRef = useRef(false);
  const cabinLastRef = useRef({ x: 0, y: 0 });
  cabinZoomRef.current = cabinZoom;

  // Mode B (WebGL PSV + 2D fallback) state
  const [useFallback, setUseFallback] = useState<boolean>(() => !isWebGLAvailable());
  const [panoramaError, setPanoramaError] = useState<boolean>(() => !hasExplicitViews && !panoramaUrl);
  const [selectedMarker, setSelectedMarker] = useState<SelectedCabinMarker | null>(null);
  const [showHotspots, setShowHotspots] = useState(true);
  const [gyroEnabled, setGyroEnabled] = useState(false);
  const [gyroNotice, setGyroNotice] = useState<string | null>(null);

  // Fallback 2D equirectangular drag-to-look state
  const [yaw, setYaw] = useState(clampedDefault.signedYaw);
  const [pitch, setPitch] = useState(defaultPitch);
  const [fbZoom, setFbZoom] = useState(1);
  const draggingRef = useRef(false);
  const lastRef = useRef({ x: 0, y: 0 });

  const [autoPitchBounds, setAutoPitchBounds] = useState<{
    minPitch?: number;
    maxPitch?: number;
  }>({});
  const effectiveBounds = useMemo(() => {
    if (autoPitchBounds.minPitch === undefined && autoPitchBounds.maxPitch === undefined) {
      return bounds;
    }
    return {
      ...bounds,
      minPitch: bounds?.minPitch ?? autoPitchBounds.minPitch,
      maxPitch: bounds?.maxPitch ?? autoPitchBounds.maxPitch,
    };
  }, [bounds, autoPitchBounds]);

  // Live refs to avoid stale closures inside PSV event listeners & image probe
  const hotspotsRef = useRef(car.interior.hotspots);
  const showHotspotsRef = useRef(showHotspots);
  const boundsRef = useRef(effectiveBounds);
  const localizeRef = useRef(localize);
  hotspotsRef.current = car.interior.hotspots;
  showHotspotsRef.current = showHotspots;
  boundsRef.current = effectiveBounds;
  localizeRef.current = localize;

  const toggleHotspots = useCallback(() => {
    setShowHotspots((prev) => {
      const next = !prev;
      if (!next) setSelectedMarker(null);
      return next;
    });
  }, []);

  const revokeAutoCroppedUrl = useCallback(() => {
    const url = autoCroppedBlobUrlRef.current;
    if (url && url.startsWith('blob:')) {
      try {
        URL.revokeObjectURL(url);
      } catch {
        // ignore invalid/already-revoked blob URLs
      }
    }
    autoCroppedBlobUrlRef.current = null;
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      revokeAutoCroppedUrl();
      if (gyroNoticeTimerRef.current !== null) {
        window.clearTimeout(gyroNoticeTimerRef.current);
        gyroNoticeTimerRef.current = null;
      }
    };
  }, [revokeAutoCroppedUrl]);

  const showGyroNotice = useCallback((msg: string) => {
    if (gyroNoticeTimerRef.current !== null) {
      window.clearTimeout(gyroNoticeTimerRef.current);
    }
    setGyroNotice(msg);
    gyroNoticeTimerRef.current = window.setTimeout(() => {
      gyroNoticeTimerRef.current = null;
      if (mountedRef.current) setGyroNotice(null);
    }, 2600);
  }, []);

  const buildPsvMarkers = useCallback(
    (hotspots: InteriorHotspot[], loc: (v: InteriorHotspot['title']) => string): MarkerConfig[] =>
      hotspots.map((hs) => ({
        id: hs.id,
        position: { yaw: hs.yaw, pitch: hs.pitch },
        html: `
          <div style="display:flex;align-items:center;gap:6px;cursor:pointer;transform:translate(-50%,-50%);">
            <span style="display:inline-block;width:14px;height:14px;border-radius:9999px;background:#f59e0b;border:2px solid #ffffff;box-shadow:0 0 12px rgba(245,158,11,0.8);"></span>
            <span style="padding:3px 10px;border-radius:9999px;background:rgba(9,11,14,0.88);border:1px solid rgba(255,255,255,0.18);color:#fff;font-size:12px;font-weight:600;white-space:nowrap;backdrop-filter:blur(6px);">
              ${escapeHtml(loc(hs.title))}
            </span>
          </div>
        `,
        anchor: 'center center',
      })),
    [],
  );

  // Reset state cleanly whenever vehicle or panorama configuration changes
  useEffect(() => {
    setActiveViewIdx(0);
    setCabinZoom(1);
    setCabinPan({ x: 0, y: 0 });
    setCabinDragging(false);
    setBrokenViewUrls(new Set());
    cabinDraggingRef.current = false;

    setUseFallback(!isWebGLAvailable());
    setPanoramaError(!hasExplicitViews && !panoramaUrl);
    setSelectedMarker(null);
    setShowHotspots(true);
    setGyroEnabled(false);
    setGyroNotice(null);
    setYaw(clampedDefault.signedYaw);
    setPitch(defaultPitch);
    setFbZoom(1);
    draggingRef.current = false;
  }, [car.id, hasExplicitViews, panoramaUrl, clampedDefault.signedYaw, defaultPitch]);

  // Automatically detect whether a single interior image is a real 360° panorama
  // or a regular / blurred-wing photo, stripping blurred wings when detected.
  useEffect(() => {
    revokeAutoCroppedUrl();

    if (hasExplicitViews) {
      setAutoViews([]);
      setResolvedMode('cabin-views');
      setPanoramaError(false);
      return;
    }

    if (!panoramaUrl) {
      setAutoViews([]);
      setResolvedMode('panorama');
      setPanoramaError(true);
      return;
    }

    let cancelled = false;
    let activeImg: HTMLImageElement | null = null;
    setResolvedMode('detecting');
    setAutoViews([]);
    setPanoramaError(false);

    const clearImg = (img: HTMLImageElement | null) => {
      if (!img) return;
      img.onload = null;
      img.onerror = null;
      img.removeAttribute('src');
    };

    const probe = (useCors: boolean) => {
      const img = new Image();
      activeImg = img;
      if (useCors) {
        img.crossOrigin = 'anonymous';
      }

      img.onload = () => {
        if (cancelled) {
          clearImg(img);
          return;
        }
        void (async () => {
          const analysis = analyzeImageElement(img);
          if (cancelled) return;

          if (analysis.mode === 'panorama') {
            clearImg(img);
            setAutoViews([]);
            setAutoPitchBounds({
              minPitch: analysis.suggestedMinPitch,
              maxPitch: analysis.suggestedMaxPitch,
            });
            setResolvedMode('panorama');
            return;
          }

          let displayUrl = panoramaUrl;
          if (
            analysis.reason === 'blurred-wings' &&
            (analysis.sharpLeftPct > 0 || analysis.sharpRightPct < 100)
          ) {
            const croppedUrl = await cropImageElementToObjectUrl(
              img,
              analysis.sharpLeftPct,
              analysis.sharpRightPct,
            );
            if (cancelled) {
              if (croppedUrl && croppedUrl.startsWith('blob:')) {
                try {
                  URL.revokeObjectURL(croppedUrl);
                } catch {
                  // ignore
                }
              }
              clearImg(img);
              return;
            }
            if (croppedUrl) {
              revokeAutoCroppedUrl();
              autoCroppedBlobUrlRef.current = croppedUrl;
              displayUrl = croppedUrl;
            }
          }

          clearImg(img);
          const mappedHotspots = hotspotsRef.current.map((hs) =>
            convertSphereHotspotToRectilinear(hs, analysis.sharpLeftPct, analysis.sharpRightPct),
          );
          setAutoViews([
            {
              id: 'auto-cabin',
              url: displayUrl,
              label: { en: 'Interior Cabin', 'es-ES': 'Habitáculo Interior' },
              hotspots: mappedHotspots,
            },
          ]);
          setResolvedMode('cabin-views');
        })();
      };

      img.onerror = () => {
        clearImg(img);
        if (cancelled) return;
        if (useCors && isCrossOriginHttpUrl(panoramaUrl)) {
          probe(false);
          return;
        }
        setPanoramaError(true);
        setResolvedMode('panorama');
      };

      img.src = panoramaUrl;
    };

    probe(isCrossOriginHttpUrl(panoramaUrl));

    return () => {
      cancelled = true;
      clearImg(activeImg);
      revokeAutoCroppedUrl();
    };
  }, [car.id, hasExplicitViews, panoramaUrl, revokeAutoCroppedUrl]);

  // Reset zoom, pan, and open marker whenever switching cabin angle in Mode A
  useEffect(() => {
    if (!isCabinMultiAngle) return;
    setCabinZoom(1);
    setCabinPan({ x: 0, y: 0 });
    setCabinDragging(false);
    setSelectedMarker(null);
    cabinDraggingRef.current = false;
  }, [activeViewIdx, isCabinMultiAngle]);

  // Close hotspot card with Escape
  useEffect(() => {
    if (!selectedMarker) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        setSelectedMarker(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [selectedMarker]);

  // Keyboard ArrowLeft / ArrowRight navigation in multi-angle cabin mode
  useEffect(() => {
    if (!isCabinMultiAngle || effectiveViews.length <= 1) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      if (e.key === 'ArrowLeft') {
        e.preventDefault();
        setActiveViewIdx((prev) => (prev - 1 + effectiveViews.length) % effectiveViews.length);
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        setActiveViewIdx((prev) => (prev + 1) % effectiveViews.length);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isCabinMultiAngle, effectiveViews.length]);

  const clampCabinPan = useCallback((nextX: number, nextY: number, scale: number) => {
    const imgEl = cabinImgRef.current;
    const stageEl = cabinStageRef.current;
    if (scale <= 1 || (!imgEl && !stageEl)) return { x: 0, y: 0 };
    const w = imgEl?.clientWidth || stageEl?.clientWidth || 0;
    const h = imgEl?.clientHeight || stageEl?.clientHeight || 0;
    const maxX = ((scale - 1) * w) / 2;
    const maxY = ((scale - 1) * h) / 2;
    return {
      x: Math.max(-maxX, Math.min(maxX, nextX)),
      y: Math.max(-maxY, Math.min(maxY, nextY)),
    };
  }, []);

  const applyCabinZoom = useCallback(
    (next: number) => {
      const z = Math.max(CABIN_MIN_ZOOM, Math.min(CABIN_MAX_ZOOM, Number(next.toFixed(2))));
      setCabinZoom(z);
      setCabinPan((p) => (z === 1 ? { x: 0, y: 0 } : clampCabinPan(p.x, p.y, z)));
    },
    [clampCabinPan],
  );

  // Native non-passive wheel zoom listener for Mode A rectilinear cabin stage
  useEffect(() => {
    if (!isCabinMultiAngle) return;
    const stage = cabinStageRef.current;
    if (!stage) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      applyCabinZoom(cabinZoomRef.current + (e.deltaY < 0 ? 0.35 : -0.35));
    };
    stage.addEventListener('wheel', onWheel, { passive: false });
    return () => stage.removeEventListener('wheel', onWheel);
  }, [isCabinMultiAngle, activeViewIdx, applyCabinZoom]);

  // Initialize Photo Sphere Viewer when resolved to true 360° Mode B and WebGL is available
  useEffect(() => {
    if (resolvedMode !== 'panorama' || useFallback || !panoramaUrl || panoramaError) return;
    const container = containerRef.current;
    if (!container) return;

    let destroyed = false;
    let readyFired = false;
    let probeImg: HTMLImageElement | null = null;
    setGyroEnabled(false);

    // If WebGL/PSV stalls for >3.5s (e.g. software renderer blocked), fall back seamlessly
    const watchdog = window.setTimeout(() => {
      if (!destroyed && !readyFired) {
        setUseFallback(true);
      }
    }, 3500);

    let viewer: Viewer | null = null;
    let markersPlugin: MarkersPlugin | undefined;
    let gyroPlugin: GyroscopePlugin | undefined;

    const clearProbeImg = () => {
      if (probeImg) {
        probeImg.onload = null;
        probeImg.onerror = null;
        probeImg.removeAttribute('src');
        probeImg = null;
      }
    };

    const onReady = () => {
      readyFired = true;
      window.clearTimeout(watchdog);
      if (!destroyed) setPanoramaError(false);
    };

    const onBeforeRotate = (e: coreEvents.BeforeRotateEvent) => {
      const b = boundsRef.current;
      if (!b) return;
      const clamped = clampPanoramaPosition(e.position.yaw, e.position.pitch, b);
      e.position.yaw = clamped.yaw;
      e.position.pitch = clamped.pitch;
    };

    const onPanoramaError = () => {
      window.clearTimeout(watchdog);
      if (destroyed) return;
      clearProbeImg();
      // Distinguish WebGL texture failure vs unreachable image URL
      probeImg = new Image();
      probeImg.onload = () => {
        if (!destroyed) setUseFallback(true);
      };
      probeImg.onerror = () => {
        if (!destroyed) setPanoramaError(true);
      };
      probeImg.src = panoramaUrl;
    };

    const onSelectMarker = (e: markersEvents.MarkersPluginEvents) => {
      if ('marker' in e) {
        const found = hotspotsRef.current.find((h) => h.id === e.marker.id);
        if (found) setSelectedMarker(found);
      }
    };

    const onGyroUpdated = (e: gyroEvents.GyroscopePluginEvents) => {
      if (!destroyed) setGyroEnabled(e.gyroscopeEnabled);
    };

    try {
      const maxFov =
        typeof bounds?.maxFov === 'number' && Number.isFinite(bounds.maxFov)
          ? Math.max(35, Math.min(90, bounds.maxFov))
          : 76;

      viewer = new Viewer({
        container,
        panorama: panoramaUrl,
        defaultYaw,
        defaultPitch,
        defaultZoomLvl: 45,
        fisheye: false,
        minFov: 30,
        maxFov,
        touchmoveTwoFingers: false,
        mousewheelCtrlKey: false,
        navbar: false,
        plugins: [
          [
            MarkersPlugin,
            {
              markers: showHotspotsRef.current
                ? buildPsvMarkers(hotspotsRef.current, localizeRef.current)
                : [],
            },
          ],
          [GyroscopePlugin, { absolutePosition: false }],
        ],
      });

      viewer.addEventListener('ready', onReady);
      viewer.addEventListener('before-rotate', onBeforeRotate);
      viewer.addEventListener('panorama-error', onPanoramaError);

      markersPlugin = viewer.getPlugin<MarkersPlugin>(MarkersPlugin);
      markersPlugin?.addEventListener('select-marker', onSelectMarker);

      gyroPlugin = viewer.getPlugin<GyroscopePlugin>(GyroscopePlugin);
      gyroPlugin?.addEventListener('gyroscope-updated', onGyroUpdated);

      viewerRef.current = viewer;
    } catch {
      window.clearTimeout(watchdog);
      setUseFallback(true);
    }

    return () => {
      destroyed = true;
      window.clearTimeout(watchdog);
      clearProbeImg();
      if (viewer) {
        try {
          viewer.removeEventListener('ready', onReady);
          viewer.removeEventListener('before-rotate', onBeforeRotate);
          viewer.removeEventListener('panorama-error', onPanoramaError);
          markersPlugin?.removeEventListener('select-marker', onSelectMarker);
          gyroPlugin?.removeEventListener('gyroscope-updated', onGyroUpdated);
          viewer.destroy();
        } catch {
          // ignore cleanup errors
        }
      }
      if (viewerRef.current === viewer) {
        viewerRef.current = null;
      }
    };
  }, [
    resolvedMode,
    car.id,
    panoramaUrl,
    panoramaError,
    defaultYaw,
    defaultPitch,
    bounds?.maxFov,
    useFallback,
    buildPsvMarkers,
  ]);

  // Update PSV markers in-place on language or hotspot changes without destroying WebGL context
  useEffect(() => {
    const viewer = viewerRef.current;
    if (!viewer || resolvedMode !== 'panorama' || useFallback) return;
    try {
      const markersPlugin = viewer.getPlugin<MarkersPlugin>(MarkersPlugin);
      markersPlugin?.setMarkers(
        showHotspots ? buildPsvMarkers(car.interior.hotspots, localize) : [],
        true,
      );
    } catch {
      // ignore if viewer is mid-teardown
    }
  }, [car.interior.hotspots, localize, showHotspots, resolvedMode, useFallback, buildPsvMarkers]);

  // Verify panorama image loads cleanly in Mode B 2D fallback mode
  useEffect(() => {
    if (resolvedMode !== 'panorama' || !useFallback || !panoramaUrl) return;
    let cancelled = false;
    const img = new Image();
    img.onload = () => {
      if (!cancelled) setPanoramaError(false);
    };
    img.onerror = () => {
      if (!cancelled) setPanoramaError(true);
    };
    img.src = panoramaUrl;
    return () => {
      cancelled = true;
      img.onload = null;
      img.onerror = null;
      img.removeAttribute('src');
    };
  }, [resolvedMode, useFallback, panoramaUrl]);

  // Native non-passive wheel listener for Mode B 2D fallback zoom
  useEffect(() => {
    if (resolvedMode !== 'panorama' || !useFallback || panoramaError) return;
    const el = fallbackRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      setFbZoom((z) =>
        Math.max(1, Math.min(2.2, Number((z + (e.deltaY < 0 ? 0.15 : -0.15)).toFixed(2)))),
      );
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [resolvedMode, useFallback, panoramaError]);

  const toggleGyro = async () => {
    if (gyroBusyRef.current) return;
    const viewer = viewerRef.current;
    if (!viewer || useFallback || panoramaError) {
      showGyroNotice(t.showroom.gyroUnsupported);
      return;
    }
    const gyro = viewer.getPlugin<GyroscopePlugin>(GyroscopePlugin);
    if (!gyro) {
      showGyroNotice(t.showroom.gyroUnsupported);
      return;
    }
    gyroBusyRef.current = true;
    try {
      const supported = await gyro.isSupported();
      if (!mountedRef.current || viewerRef.current !== viewer) return;
      if (!supported) {
        showGyroNotice(t.showroom.gyroUnsupported);
        return;
      }
      if (gyro.isEnabled()) {
        gyro.stop();
        if (mountedRef.current && viewerRef.current === viewer) {
          setGyroEnabled(false);
        }
      } else {
        await gyro.start();
        if (!mountedRef.current || viewerRef.current !== viewer) {
          try {
            gyro.stop();
          } catch {
            // ignore
          }
          return;
        }
        setGyroEnabled(true);
      }
    } catch {
      if (mountedRef.current) {
        showGyroNotice(t.showroom.gyroUnsupported);
      }
    } finally {
      gyroBusyRef.current = false;
    }
  };

  // ==================== DETECTING PLACEHOLDER ====================
  if (resolvedMode === 'detecting') {
    return (
      <div className="relative flex h-[60vh] min-h-[380px] w-full items-center justify-center overflow-hidden rounded-3xl border border-white/10 bg-[#050507] shadow-2xl">
        <div className="absolute top-4 left-4 z-[120]">
          <button
            type="button"
            onClick={onBackToExterior}
            className="inline-flex items-center gap-2 rounded-full bg-white px-4 py-2 text-xs font-semibold uppercase tracking-[0.14em] text-zinc-950 shadow-xl transition duration-300 gt-ease hover:bg-zinc-200 cursor-pointer"
          >
            <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
            {t.showroom.backToExterior}
          </button>
        </div>
        <p className="text-xs tracking-wide text-zinc-400">{t.showroom.detectingInterior}</p>
      </div>
    );
  }

  // ==================== MODE A: Zero-Distortion Rectilinear Cabin Explorer ====================
  if (isCabinMultiAngle) {
    const safeIdx = Math.min(activeViewIdx, effectiveViews.length - 1);
    const activeView = effectiveViews[safeIdx];
    const activeUrl = activeView.url.trim();
    const isBroken = brokenViewUrls.has(activeUrl);
    const viewHotspots: InteriorCabinHotspot[] = Array.isArray(activeView.hotspots)
      ? activeView.hotspots
      : [];
    const hasCabinHotspots = effectiveViews.some(
      (v) => Array.isArray(v.hotspots) && v.hotspots.length > 0,
    );

    const markBroken = (url: string) => {
      setBrokenViewUrls((prev) => {
        if (prev.has(url)) return prev;
        const next = new Set(prev);
        next.add(url);
        return next;
      });
    };

    const stepAngle = (delta: number) => {
      setActiveViewIdx((prev) => (prev + delta + effectiveViews.length) % effectiveViews.length);
    };

    return (
      <div className="space-y-3">
        {/* Main Crisp Rectilinear Cabin Stage */}
        <div
          ref={cabinStageRef}
          role="region"
          aria-label={t.showroom.interiorViewerLabel}
          onPointerDown={(e) => {
            if (e.pointerType === 'mouse' && e.button !== 0) return;
            if ((e.target as HTMLElement).closest('button')) return;
            if (cabinZoom <= 1 || isBroken) return;
            cabinDraggingRef.current = true;
            setCabinDragging(true);
            cabinLastRef.current = { x: e.clientX, y: e.clientY };
            try {
              e.currentTarget.setPointerCapture(e.pointerId);
            } catch {
              // ignore
            }
          }}
          onPointerMove={(e) => {
            if (!cabinDraggingRef.current) return;
            const dx = e.clientX - cabinLastRef.current.x;
            const dy = e.clientY - cabinLastRef.current.y;
            cabinLastRef.current = { x: e.clientX, y: e.clientY };
            setCabinPan((p) => clampCabinPan(p.x + dx, p.y + dy, cabinZoomRef.current));
          }}
          onPointerUp={(e) => {
            cabinDraggingRef.current = false;
            setCabinDragging(false);
            try {
              if (e.currentTarget.hasPointerCapture?.(e.pointerId)) {
                e.currentTarget.releasePointerCapture(e.pointerId);
              }
            } catch {
              // ignore
            }
          }}
          onPointerCancel={(e) => {
            cabinDraggingRef.current = false;
            setCabinDragging(false);
            try {
              if (e.currentTarget.hasPointerCapture?.(e.pointerId)) {
                e.currentTarget.releasePointerCapture(e.pointerId);
              }
            } catch {
              // ignore
            }
          }}
          onDoubleClick={(e) => {
            if ((e.target as HTMLElement).closest('button') || isBroken) return;
            applyCabinZoom(cabinZoom > 1 ? 1 : 2);
          }}
          className={`relative flex items-center justify-center h-[60vh] min-h-[380px] w-full overflow-hidden rounded-3xl border border-white/10 bg-[#050507] p-4 shadow-2xl touch-none select-none ${
            isBroken ? '' : cabinZoom > 1 ? 'cursor-move' : 'cursor-zoom-in'
          }`}
        >
          {/* Zoomable/Pannable Exact Photo Container so hotspots map 1:1 to photo rectangle */}
          <div
            className="relative flex max-h-full max-w-full items-center justify-center will-change-transform"
            style={{
              transform: `translate3d(${cabinPan.x}px, ${cabinPan.y}px, 0) scale(${cabinZoom})`,
              transformOrigin: 'center center',
              transition: cabinDragging ? 'none' : 'transform 140ms ease-out',
            }}
          >
            {!isBroken ? (
              <div className="relative inline-flex max-h-full max-w-full items-center justify-center">
                <img
                  ref={cabinImgRef}
                  src={activeUrl}
                  alt={localize(activeView.label)}
                  draggable={false}
                  onError={() => markBroken(activeUrl)}
                  className="block max-h-[56vh] max-w-full w-auto h-auto select-none pointer-events-none rounded-xl shadow-2xl"
                />

                {/* Pixel-Exact Gold Cabin Hotspots */}
                {showHotspots && viewHotspots.length > 0 && (
                <div className="absolute inset-0 pointer-events-none">
                  {viewHotspots.map((hs) => {
                    const title = localize(hs.title);
                    const flipLabelLeft = hs.x > 60;
                    const isSelected = selectedMarker?.id === hs.id;

                    return (
                      <button
                        key={hs.id}
                        type="button"
                        aria-label={title}
                        onClick={(e) => {
                          e.stopPropagation();
                          setSelectedMarker(hs);
                        }}
                        style={{ left: `${hs.x}%`, top: `${hs.y}%` }}
                        className={`group pointer-events-auto absolute ${
                          flipLabelLeft
                            ? 'translate-x-[calc(-100%+12px)] flex-row-reverse'
                            : '-translate-x-3'
                        } -translate-y-1/2 flex items-center gap-2 cursor-pointer rounded-full focus:outline-none focus-visible:ring-2 focus-visible:ring-[#c8a24f]`}
                      >
                        <span
                          className="relative flex h-6 w-6 shrink-0 items-center justify-center"
                          aria-hidden="true"
                        >
                          <span className="hotspot-pulse absolute inline-flex h-full w-full rounded-full bg-[#c8a24f]" />
                          <span
                            className={`relative flex h-4 w-4 items-center justify-center rounded-full border-2 border-white shadow-lg transition-transform group-hover:scale-125 ${
                              isSelected ? 'bg-[#d4af37] scale-125' : 'bg-[#c8a24f]'
                            }`}
                          />
                        </span>
                        <span className="hidden sm:inline-flex items-center rounded-full border border-white/15 bg-zinc-950/85 px-2.5 py-1 text-xs font-medium text-white shadow-lg backdrop-blur transition group-hover:border-[#c8a24f]/70 group-hover:bg-zinc-900 whitespace-nowrap">
                          {title}
                        </span>
                      </button>
                    );
                  })}
                </div>
                )}
              </div>
            ) : (
              <div className="flex flex-col items-center justify-center gap-2 px-6 py-12 text-center text-zinc-400">
                <ImageOff className="h-8 w-8 text-[#c8a24f]/60" aria-hidden="true" />
                <span className="text-sm font-medium">{t.showroom.interiorUnavailable}</span>
              </div>
            )}
          </div>

          {/* Persistent Top-Left Back to Exterior Button (z-[120]) & Optional Angle Readout */}
          <div className="absolute top-4 left-4 z-[120] flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={onBackToExterior}
              className="inline-flex items-center gap-2 rounded-full bg-white px-4 py-2 text-xs font-semibold uppercase tracking-[0.14em] text-zinc-950 shadow-xl transition duration-300 gt-ease hover:bg-zinc-200 cursor-pointer"
            >
              <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
              {t.showroom.backToExterior}
            </button>

            {effectiveViews.length > 1 && (
              <span className="rounded-full border border-white/10 bg-zinc-950/85 px-3 py-1.5 font-mono text-xs text-zinc-200 backdrop-blur">
                {t.showroom.cabinAngleReadout(safeIdx + 1, effectiveViews.length)}
              </span>
            )}

            {hasCabinHotspots && (
              <button
                type="button"
                aria-pressed={showHotspots}
                onClick={toggleHotspots}
                className={`inline-flex items-center gap-1.5 rounded-full border px-3.5 py-2 text-xs font-medium uppercase tracking-[0.12em] backdrop-blur transition cursor-pointer ${
                  showHotspots
                    ? 'border-[#c8a24f]/45 bg-[#c8a24f]/15 text-[#f0d890]'
                    : 'border-white/15 bg-zinc-950/85 text-zinc-300 hover:border-white/35'
                }`}
              >
                {showHotspots ? (
                  <Eye className="h-3.5 w-3.5" aria-hidden="true" />
                ) : (
                  <EyeOff className="h-3.5 w-3.5" aria-hidden="true" />
                )}
                {t.showroom.toggleHotspots}
              </button>
            )}
          </div>

          {/* Top-Right Compact Zoom Controls */}
          {!isBroken && (
            <div className="absolute top-4 right-4 z-[120] flex items-center gap-1 rounded-full border border-white/10 bg-zinc-950/85 p-1 backdrop-blur">
              <button
                type="button"
                onClick={() => applyCabinZoom(cabinZoom - 0.5)}
                disabled={cabinZoom <= CABIN_MIN_ZOOM}
                aria-label={t.showroom.zoomOut}
                title={t.showroom.zoomOut}
                className="rounded-full p-1.5 text-zinc-200 hover:bg-white/10 disabled:opacity-35 cursor-pointer"
              >
                <ZoomOut className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
              <span className="min-w-[2.75rem] text-center font-mono text-xs text-zinc-200">
                {cabinZoom.toFixed(1)}×
              </span>
              <button
                type="button"
                onClick={() => applyCabinZoom(cabinZoom + 0.5)}
                disabled={cabinZoom >= CABIN_MAX_ZOOM}
                aria-label={t.showroom.zoomIn}
                title={t.showroom.zoomIn}
                className="rounded-full p-1.5 text-zinc-200 hover:bg-white/10 disabled:opacity-35 cursor-pointer"
              >
                <ZoomIn className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
              {cabinZoom > 1 && (
                <button
                  type="button"
                  onClick={() => applyCabinZoom(1)}
                  aria-label={t.showroom.resetView}
                  title={t.showroom.resetView}
                  className="rounded-full p-1.5 text-zinc-200 hover:bg-white/10 cursor-pointer"
                >
                  <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              )}
            </div>
          )}

          {/* Selected Cabin Hotspot Info Card */}
          {selectedMarker && (
            <div
              role="dialog"
              aria-label={localize(selectedMarker.title)}
              onClick={(e) => e.stopPropagation()}
              className="absolute inset-x-4 bottom-4 z-[120] mx-auto max-w-xl rounded-2xl border border-[#c8a24f]/30 bg-zinc-950/95 p-5 shadow-2xl backdrop-blur-xl"
            >
              <div className="flex items-start justify-between gap-3">
                <div className="space-y-1">
                  <span className="inline-block rounded-full border border-[#c8a24f]/40 bg-[#c8a24f]/15 px-2.5 py-0.5 text-[10px] font-medium uppercase tracking-[0.18em] text-[#f0d890]">
                    {localize(activeView.label)}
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
                  <X className="h-4 w-4" aria-hidden="true" />
                </button>
              </div>
            </div>
          )}
        </div>

        {/* Dedicated Bottom Dock BELOW the stage (zero overlap on cabin photo) */}
        {effectiveViews.length === 1 ? (
          <div className="flex items-center justify-between gap-3 rounded-full border border-white/[0.08] bg-zinc-950/80 px-4 py-2 text-[11px] tracking-wide text-zinc-400 backdrop-blur-xl">
            <span className="font-medium text-zinc-300">{localize(activeView.label)}</span>
            <span className="text-right">{t.showroom.cabinSingleHint}</span>
          </div>
        ) : (
          <div className="space-y-1.5">
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-white/[0.08] bg-zinc-950/85 px-2.5 py-2 backdrop-blur-xl">
              <div className="flex items-center gap-2 min-w-0 flex-1">
                <button
                  type="button"
                  onClick={() => stepAngle(-1)}
                  aria-label={t.showroom.prevAngle}
                  title={t.showroom.prevAngle}
                  className="shrink-0 inline-flex h-8 w-8 items-center justify-center rounded-full border border-white/10 bg-zinc-900/80 text-zinc-300 hover:border-[#c8a24f]/60 hover:text-white cursor-pointer"
                >
                  <ChevronLeft className="h-4 w-4" aria-hidden="true" />
                </button>

                <div className="flex items-center gap-2 overflow-x-auto pb-0.5 min-w-0 flex-1">
                  {effectiveViews.map((view, idx) => {
                    const isActive = idx === safeIdx;
                    const label = localize(view.label);
                    return (
                      <button
                        key={view.id}
                        type="button"
                        onClick={() => setActiveViewIdx(idx)}
                        aria-pressed={isActive}
                        className={`group shrink-0 flex items-center gap-2 rounded-xl border p-1 pr-2.5 text-left transition duration-200 cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-[#c8a24f] ${
                          isActive
                            ? 'border-[#c8a24f] bg-[#c8a24f]/15 text-white'
                            : 'border-white/10 bg-zinc-900/70 text-zinc-300 hover:border-[#c8a24f]/50 hover:text-white'
                        }`}
                      >
                        <div className="relative h-10 w-14 shrink-0 overflow-hidden rounded-lg bg-black">
                          <img
                            src={view.url.trim()}
                            alt={label}
                            loading="lazy"
                            className="h-full w-full object-cover"
                          />
                        </div>
                        <span className="max-w-[8rem] text-[11px] font-medium leading-tight line-clamp-2">
                          {label}
                        </span>
                      </button>
                    );
                  })}
                </div>

                <button
                  type="button"
                  onClick={() => stepAngle(1)}
                  aria-label={t.showroom.nextAngle}
                  title={t.showroom.nextAngle}
                  className="shrink-0 inline-flex h-8 w-8 items-center justify-center rounded-full border border-white/10 bg-zinc-900/80 text-zinc-300 hover:border-[#c8a24f]/60 hover:text-white cursor-pointer"
                >
                  <ChevronRight className="h-4 w-4" aria-hidden="true" />
                </button>
              </div>

              <p className="hidden 2xl:block shrink-0 px-2 text-[11px] tracking-wide text-zinc-400 whitespace-nowrap">
                {t.showroom.cabinViewHint}
              </p>
            </div>
            <p className="2xl:hidden px-1 text-right text-[11px] tracking-wide text-zinc-400">
              {t.showroom.cabinViewHint}
            </p>
          </div>
        )}
      </div>
    );
  }

  // ==================== MODE B: Enhanced WebGL Panorama Viewer + 2D Fallback ====================
  const normYawPct = (((yaw / (Math.PI * 2)) % 1) + 1) % 1;
  const pitchOffsetPct = Math.max(-22, Math.min(22, pitch * 26));

  return (
    <div className="relative h-[66vh] min-h-[420px] w-full overflow-hidden rounded-3xl border border-white/10 bg-[#080a0f] shadow-2xl">
      {panoramaError ? (
        <div className="flex h-full w-full flex-col items-center justify-center gap-3 px-6 text-center text-zinc-300">
          <AlertTriangle className="h-8 w-8 text-[#c8a24f]" aria-hidden="true" />
          <p className="text-sm font-medium">{t.showroom.interiorUnavailable}</p>
        </div>
      ) : !useFallback ? (
        <div
          ref={containerRef}
          role="region"
          aria-label={t.showroom.interiorViewerLabel}
          className="h-full w-full"
        />
      ) : (
        /* Seamless Interactive 2D Equirectangular Fallback (zero-WebGL safe) */
        <div
          ref={fallbackRef}
          tabIndex={0}
          role="region"
          aria-label={t.showroom.interiorViewerLabel}
          className="relative h-full w-full cursor-grab active:cursor-grabbing touch-none select-none overflow-hidden outline-none focus-visible:ring-2 focus-visible:ring-[#c8a24f]"
          onKeyDown={(e) => {
            if (e.target !== fallbackRef.current) return;
            const applyFallbackDelta = (dYaw: number, dPitch: number) => {
              setYaw((prevYaw) => {
                const next = clampPanoramaPosition(prevYaw + dYaw, pitch, boundsRef.current);
                return next.signedYaw;
              });
              if (dPitch !== 0) {
                setPitch((prevPitch) => {
                  const base = Math.max(-0.7, Math.min(0.7, prevPitch + dPitch));
                  return clampPanoramaPosition(yaw, base, boundsRef.current).pitch;
                });
              }
            };
            if (e.key === 'ArrowLeft') {
              e.preventDefault();
              applyFallbackDelta(-0.15, 0);
            } else if (e.key === 'ArrowRight') {
              e.preventDefault();
              applyFallbackDelta(0.15, 0);
            } else if (e.key === 'ArrowUp') {
              e.preventDefault();
              applyFallbackDelta(0, 0.08);
            } else if (e.key === 'ArrowDown') {
              e.preventDefault();
              applyFallbackDelta(0, -0.08);
            }
          }}
          onPointerDown={(e) => {
            if (e.pointerType === 'mouse' && e.button !== 0) return;
            if ((e.target as HTMLElement).closest('button')) return;
            draggingRef.current = true;
            lastRef.current = { x: e.clientX, y: e.clientY };
            try {
              e.currentTarget.setPointerCapture(e.pointerId);
            } catch {
              // ignore
            }
          }}
          onPointerMove={(e) => {
            if (!draggingRef.current) return;
            const dx = e.clientX - lastRef.current.x;
            const dy = e.clientY - lastRef.current.y;
            lastRef.current = { x: e.clientX, y: e.clientY };
            setYaw((prev) => clampPanoramaPosition(prev - dx * 0.005, pitch, boundsRef.current).signedYaw);
            setPitch((prev) => {
              const rawPitch = Math.max(-0.7, Math.min(0.7, prev + dy * 0.0035));
              return clampPanoramaPosition(yaw, rawPitch, boundsRef.current).pitch;
            });
          }}
          onPointerUp={(e) => {
            draggingRef.current = false;
            try {
              if (e.currentTarget.hasPointerCapture?.(e.pointerId)) {
                e.currentTarget.releasePointerCapture(e.pointerId);
              }
            } catch {
              // ignore
            }
          }}
          onPointerCancel={(e) => {
            draggingRef.current = false;
            try {
              if (e.currentTarget.hasPointerCapture?.(e.pointerId)) {
                e.currentTarget.releasePointerCapture(e.pointerId);
              }
            } catch {
              // ignore
            }
          }}
        >
          <div
            className="h-full w-full"
            style={{
              backgroundImage: formatCssUrl(panoramaUrl),
              backgroundRepeat: 'repeat-x',
              backgroundSize: `auto ${Math.round(125 * fbZoom)}%`,
              backgroundPosition: `${(normYawPct * 100).toFixed(2)}% ${(50 + pitchOffsetPct).toFixed(2)}%`,
            }}
          />

          {/* Interactive Localized Interior Hotspots */}
          {showHotspots && car.interior.hotspots.map((hs) => {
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
                className="absolute z-20 -translate-x-1/2 -translate-y-1/2 flex items-center gap-1.5 cursor-pointer group rounded-full focus:outline-none focus-visible:ring-2 focus-visible:ring-[#c8a24f]"
              >
                <span className="h-4 w-4 rounded-full border-2 border-white bg-amber-500 shadow-lg group-hover:scale-125 transition-transform" aria-hidden="true" />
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
          <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
          {t.showroom.backToExterior}
        </button>

        <button
          type="button"
          onClick={toggleGyro}
          aria-pressed={gyroEnabled}
          className={`inline-flex items-center gap-1.5 rounded-full border px-3.5 py-2 text-xs font-medium uppercase tracking-[0.12em] backdrop-blur transition cursor-pointer ${
            gyroEnabled
              ? 'border-white bg-white/20 text-white'
              : 'border-white/15 bg-zinc-950/80 text-zinc-200 hover:border-white/35'
          }`}
        >
          <Compass className="h-3.5 w-3.5" aria-hidden="true" />
          {t.showroom.gyroEnable}
        </button>

        {car.interior.hotspots.length > 0 && (
          <button
            type="button"
            aria-pressed={showHotspots}
            onClick={toggleHotspots}
            className={`inline-flex items-center gap-1.5 rounded-full border px-3.5 py-2 text-xs font-medium uppercase tracking-[0.12em] backdrop-blur transition cursor-pointer ${
              showHotspots
                ? 'border-[#c8a24f]/45 bg-[#c8a24f]/15 text-[#f0d890]'
                : 'border-white/15 bg-zinc-950/85 text-zinc-300 hover:border-white/35'
            }`}
          >
            {showHotspots ? (
              <Eye className="h-3.5 w-3.5" aria-hidden="true" />
            ) : (
              <EyeOff className="h-3.5 w-3.5" aria-hidden="true" />
            )}
            {t.showroom.toggleHotspots}
          </button>
        )}
      </div>

      {gyroNotice && (
        <div
          role="status"
          aria-live="polite"
          className="absolute top-16 left-4 z-[120] rounded-xl border border-white/15 bg-zinc-950/90 px-3 py-1.5 text-xs text-zinc-300 backdrop-blur"
        >
          {gyroNotice}
        </div>
      )}

      {/* Subtle Bottom-Left Drag Hint (off-center so focal cockpit stays unobstructed) */}
      {!selectedMarker && !panoramaError && (
        <div className="pointer-events-none absolute bottom-3.5 left-4 z-[110] rounded-full border border-white/10 bg-zinc-950/80 px-3.5 py-1.5 text-[11px] tracking-wide text-zinc-200 backdrop-blur whitespace-nowrap">
          {t.showroom.dragInterior}
        </div>
      )}

      {/* Selected Interior Hotspot Info Card */}
      {selectedMarker && (
        <div
          role="dialog"
          aria-label={localize(selectedMarker.title)}
          className="absolute inset-x-4 bottom-4 z-[120] mx-auto max-w-xl rounded-2xl border border-white/20 bg-zinc-950/95 p-5 shadow-2xl backdrop-blur-xl"
        >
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
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
