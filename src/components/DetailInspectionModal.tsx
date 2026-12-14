import React, { useEffect, useRef, useState } from 'react';
import { AlertTriangle, RotateCcw, X, ZoomIn, ZoomOut } from 'lucide-react';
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
  const draggingRef = useRef(false);
  const lastRef = useRef({ x: 0, y: 0 });

  useEffect(() => {
    setZoom(1);
    setPan({ x: 0, y: 0 });
  }, [hotspot?.id]);

  useEffect(() => {
    if (!hotspot) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [hotspot, onClose]);

  if (!hotspot) return null;

  const setClampedZoom = (next: number) => {
    const z = Math.max(1, Math.min(3.5, Number(next.toFixed(2))));
    setZoom(z);
    if (z === 1) setPan({ x: 0, y: 0 });
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-3 sm:p-6 backdrop-blur-md"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
    >
      <div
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
                <AlertTriangle className="h-3 w-3" />
                {t.modal.severity[hotspot.severity]}
              </span>
            )}
            <h2 className="text-sm sm:text-base font-bold text-white truncate">
              {localize(hotspot.title)}
            </h2>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label={t.modal.close}
            className="rounded-xl border border-white/10 p-1.5 text-zinc-400 hover:border-white/25 hover:text-white cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* High-Resolution Zoomable Photo Canvas */}
        {hotspot.image && (
          <div
            className={`relative aspect-video w-full overflow-hidden bg-black touch-none select-none ${
              zoom > 1 ? 'cursor-move' : 'cursor-zoom-in'
            }`}
            onWheel={(e) => {
              e.preventDefault();
              setClampedZoom(zoom + (e.deltaY < 0 ? 0.35 : -0.35));
            }}
            onPointerDown={(e) => {
              if (zoom <= 1) return;
              draggingRef.current = true;
              lastRef.current = { x: e.clientX, y: e.clientY };
              e.currentTarget.setPointerCapture(e.pointerId);
            }}
            onPointerMove={(e) => {
              if (!draggingRef.current) return;
              const dx = e.clientX - lastRef.current.x;
              const dy = e.clientY - lastRef.current.y;
              lastRef.current = { x: e.clientX, y: e.clientY };
              setPan((p) => ({
                x: Math.max(-420, Math.min(420, p.x + dx)),
                y: Math.max(-280, Math.min(280, p.y + dy)),
              }));
            }}
            onPointerUp={() => {
              draggingRef.current = false;
            }}
            onDoubleClick={() => setClampedZoom(zoom > 1 ? 1 : 2)}
          >
            <img
              src={hotspot.image}
              alt={localize(hotspot.title)}
              draggable={false}
              className="h-full w-full object-contain transition-transform duration-100"
              style={{
                transform: `translate3d(${pan.x}px, ${pan.y}px, 0) scale(${zoom})`,
              }}
            />

            {/* Floating Zoom Controls */}
            <div className="absolute bottom-3 right-3 flex items-center gap-1 rounded-xl border border-white/15 bg-zinc-950/85 p-1 backdrop-blur">
              <button
                type="button"
                onClick={() => setClampedZoom(zoom - 0.5)}
                disabled={zoom <= 1}
                className="rounded-lg p-1.5 text-zinc-200 hover:bg-white/10 disabled:opacity-35 cursor-pointer"
              >
                <ZoomOut className="h-4 w-4" />
              </button>
              <span className="min-w-[2.75rem] text-center font-mono text-xs text-zinc-200">
                {zoom.toFixed(1)}×
              </span>
              <button
                type="button"
                onClick={() => setClampedZoom(zoom + 0.5)}
                disabled={zoom >= 3.5}
                className="rounded-lg p-1.5 text-zinc-200 hover:bg-white/10 disabled:opacity-35 cursor-pointer"
              >
                <ZoomIn className="h-4 w-4" />
              </button>
              {zoom > 1 && (
                <button
                  type="button"
                  onClick={() => setClampedZoom(1)}
                  className="rounded-lg p-1.5 text-zinc-300 hover:bg-white/10 cursor-pointer"
                >
                  <RotateCcw className="h-4 w-4" />
                </button>
              )}
            </div>

            <div className="pointer-events-none absolute bottom-3 left-3 hidden sm:block rounded-full border border-white/10 bg-zinc-950/75 px-3 py-1 text-[11px] text-zinc-300 backdrop-blur">
              {t.modal.zoomHint}
            </div>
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
