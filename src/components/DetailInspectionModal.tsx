import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AlertTriangle, ImageOff, RotateCcw, X, ZoomIn, ZoomOut } from 'lucide-react';
import type { ExteriorHotspot } from '../types/car';
import { useI18n } from '../i18n/I18nContext';

interface DetailInspectionModalProps {
  hotspot: ExteriorHotspot | null;
  onClose: () => void;
}

export const DetailInspectionModal: React.FC<DetailInspectionModalProps> = ({
  hotspot,
  onClose,
}) => {
  const { t, localize } = useI18n();
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [isDragging, setIsDragging] = useState(false);
  const [imageError, setImageError] = useState(false);

  const dialogRef = useRef<HTMLDivElement | null>(null);
  const closeBtnRef = useRef<HTMLButtonElement | null>(null);
  const canvasRef = useRef<HTMLDivElement | null>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const draggingRef = useRef(false);
  const lastRef = useRef({ x: 0, y: 0 });
  const zoomRef = useRef(zoom);
  const onCloseRef = useRef(onClose);

  zoomRef.current = zoom;
  onCloseRef.current = onClose;

  useEffect(() => {
    setZoom(1);
    setPan({ x: 0, y: 0 });
    setIsDragging(false);
    setImageError(false);
    draggingRef.current = false;
  }, [hotspot?.id, hotspot?.image]);

  const clampPan = useCallback((nextX: number, nextY: number, scale: number) => {
    const el = canvasRef.current;
    if (!el || scale <= 1) return { x: 0, y: 0 };
    const maxX = ((scale - 1) * el.clientWidth) / 2;
    const maxY = ((scale - 1) * el.clientHeight) / 2;
    return {
      x: Math.max(-maxX, Math.min(maxX, nextX)),
      y: Math.max(-maxY, Math.min(maxY, nextY)),
    };
  }, []);

  const setClampedZoom = useCallback(
    (next: number) => {
      const z = Math.max(1, Math.min(3.5, Number(next.toFixed(2))));
      setZoom(z);
      setPan((p) => (z === 1 ? { x: 0, y: 0 } : clampPan(p.x, p.y, z)));
    },
    [clampPan],
  );

  // Native non-passive wheel listener for smooth zoom without page scrolling
  useEffect(() => {
    if (!hotspot?.image || imageError) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      setClampedZoom(zoomRef.current + (e.deltaY < 0 ? 0.35 : -0.35));
    };
    canvas.addEventListener('wheel', onWheel, { passive: false });
    return () => canvas.removeEventListener('wheel', onWheel);
  }, [hotspot?.id, hotspot?.image, imageError, setClampedZoom]);

  const isOpen = hotspot !== null;

  // Escape close, focus restoration, and Tab focus trap while dialog is open
  useEffect(() => {
    if (!isOpen) return;

    previousFocusRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;

    const focusTimer = window.setTimeout(() => {
      closeBtnRef.current?.focus();
    }, 0);

    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onCloseRef.current();
        return;
      }
      if (e.key === 'Tab' && dialogRef.current) {
        const focusables = Array.from(
          dialogRef.current.querySelectorAll<HTMLElement>(
            'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
          ),
        );
        if (focusables.length === 0) return;
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };

    window.addEventListener('keydown', onKey);
    return () => {
      window.clearTimeout(focusTimer);
      window.removeEventListener('keydown', onKey);
      const prev = previousFocusRef.current;
      previousFocusRef.current = null;
      if (prev && prev.isConnected) {
        prev.focus();
      }
    };
  }, [isOpen]);

  if (!hotspot) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-3 sm:p-6 backdrop-blur-md"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-labelledby="detail-modal-title"
    >
      <div
        ref={dialogRef}
        className="relative flex max-h-[92vh] w-full max-w-4xl flex-col overflow-hidden rounded-3xl border border-white/15 bg-zinc-950 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Modal Header */}
        <div className="flex items-center justify-between gap-3 border-b border-white/[0.08] px-5 py-4">
          <div className="flex flex-wrap items-center gap-2.5 min-w-0">
            <span className="rounded-full border border-white/15 bg-white/10 px-2.5 py-0.5 text-[10px] font-medium uppercase tracking-[0.16em] text-zinc-200">
              {t.modal.categories[hotspot.category] ?? hotspot.category}
            </span>
            {hotspot.severity && (
              <span className="inline-flex items-center gap-1 rounded-md bg-rose-500/15 px-2.5 py-0.5 text-xs font-semibold text-rose-300">
                <AlertTriangle className="h-3 w-3" aria-hidden="true" />
                {t.modal.severity[hotspot.severity]}
              </span>
            )}
            <h2 id="detail-modal-title" className="text-sm sm:text-base font-bold text-white truncate">
              {localize(hotspot.title)}
            </h2>
          </div>

          <button
            ref={closeBtnRef}
            type="button"
            onClick={onClose}
            aria-label={t.modal.close}
            className="rounded-xl border border-white/10 p-1.5 text-zinc-400 hover:border-white/25 hover:text-white cursor-pointer"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        {/* High-Resolution Zoomable Photo Canvas */}
        {hotspot.image && (
          <div
            ref={canvasRef}
            className={`relative aspect-video w-full overflow-hidden bg-black touch-none select-none ${
              imageError ? '' : zoom > 1 ? 'cursor-move' : 'cursor-zoom-in'
            }`}
            onPointerDown={(e) => {
              if (e.pointerType === 'mouse' && e.button !== 0) return;
              if ((e.target as HTMLElement).closest('button')) return;
              if (zoom <= 1 || imageError) return;
              draggingRef.current = true;
              setIsDragging(true);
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
              setPan((p) => clampPan(p.x + dx, p.y + dy, zoomRef.current));
            }}
            onPointerUp={(e) => {
              draggingRef.current = false;
              setIsDragging(false);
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
              setIsDragging(false);
              try {
                if (e.currentTarget.hasPointerCapture?.(e.pointerId)) {
                  e.currentTarget.releasePointerCapture(e.pointerId);
                }
              } catch {
                // ignore
              }
            }}
            onDoubleClick={() => {
              if (!imageError) setClampedZoom(zoom > 1 ? 1 : 2);
            }}
          >
            {!imageError ? (
              <img
                src={hotspot.image}
                alt={localize(hotspot.title)}
                draggable={false}
                onError={() => setImageError(true)}
                className={`h-full w-full object-contain ${
                  isDragging ? '' : 'transition-transform duration-100'
                }`}
                style={{
                  transform: `translate3d(${pan.x}px, ${pan.y}px, 0) scale(${zoom})`,
                }}
              />
            ) : (
              <div className="flex h-full w-full flex-col items-center justify-center gap-2 text-zinc-400">
                <ImageOff className="h-8 w-8 text-[#c8a24f]/60" aria-hidden="true" />
                <span className="text-xs tracking-wide">{t.showroom.frameUnavailable}</span>
              </div>
            )}

            {/* Floating Zoom Controls */}
            {!imageError && (
              <>
                <div className="absolute bottom-3 right-3 flex items-center gap-1 rounded-xl border border-white/15 bg-zinc-950/85 p-1 backdrop-blur">
                  <button
                    type="button"
                    onClick={() => setClampedZoom(zoom - 0.5)}
                    disabled={zoom <= 1}
                    aria-label={t.showroom.zoomOut}
                    title={t.showroom.zoomOut}
                    className="rounded-lg p-1.5 text-zinc-200 hover:bg-white/10 disabled:opacity-35 cursor-pointer"
                  >
                    <ZoomOut className="h-4 w-4" aria-hidden="true" />
                  </button>
                  <span className="min-w-[2.75rem] text-center font-mono text-xs text-zinc-200">
                    {zoom.toFixed(1)}×
                  </span>
                  <button
                    type="button"
                    onClick={() => setClampedZoom(zoom + 0.5)}
                    disabled={zoom >= 3.5}
                    aria-label={t.showroom.zoomIn}
                    title={t.showroom.zoomIn}
                    className="rounded-lg p-1.5 text-zinc-200 hover:bg-white/10 disabled:opacity-35 cursor-pointer"
                  >
                    <ZoomIn className="h-4 w-4" aria-hidden="true" />
                  </button>
                  {zoom > 1 && (
                    <button
                      type="button"
                      onClick={() => setClampedZoom(1)}
                      aria-label={t.showroom.resetView}
                      title={t.showroom.resetView}
                      className="rounded-lg p-1.5 text-zinc-300 hover:bg-white/10 cursor-pointer"
                    >
                      <RotateCcw className="h-4 w-4" aria-hidden="true" />
                    </button>
                  )}
                </div>

                <div className="pointer-events-none absolute bottom-3 left-3 hidden sm:block rounded-full border border-white/10 bg-zinc-950/75 px-3 py-1 text-[11px] text-zinc-300 backdrop-blur">
                  {t.modal.zoomHint}
                </div>
              </>
            )}
          </div>
        )}

        {/* Inspection Notes & Specs */}
        <div className="space-y-3 overflow-y-auto p-5">
          <p className="text-sm text-zinc-300 leading-relaxed">{localize(hotspot.description)}</p>

          {hotspot.specs && hotspot.specs.length > 0 && (
            <div className="flex flex-wrap gap-2 pt-1">
              {hotspot.specs.map((spec, idx) => (
                <div
                  key={idx}
                  className="rounded-xl border border-white/10 bg-zinc-900/80 px-3 py-2 text-xs"
                >
                  <span className="text-zinc-400">{localize(spec.label)}: </span>
                  <strong className="text-white">{localize(spec.value)}</strong>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
