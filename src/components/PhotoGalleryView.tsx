import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, ImageOff, Images, X, ZoomIn } from 'lucide-react';
import { getFrameUrl, type CarConfig } from '../types/car';
import { useI18n } from '../i18n/I18nContext';

interface PhotoGalleryViewProps {
  car: CarConfig;
}

interface ResolvedGalleryItem {
  url: string;
  label: string;
}

export const PhotoGalleryView: React.FC<PhotoGalleryViewProps> = ({ car }) => {
  const { t, localize } = useI18n();
  const [lightboxIdx, setLightboxIdx] = useState<number | null>(null);
  const [brokenUrls, setBrokenUrls] = useState<Set<string>>(() => new Set());

  const lightboxRef = useRef<HTMLDivElement | null>(null);
  const closeBtnRef = useRef<HTMLButtonElement | null>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);

  const items = useMemo<ResolvedGalleryItem[]>(() => {
    const list: ResolvedGalleryItem[] = [];
    const seen = new Set<string>();

    const add = (url: string | undefined, label: string) => {
      const trimmed = url?.trim();
      if (!trimmed || seen.has(trimmed)) return;
      seen.add(trimmed);
      list.push({ url: trimmed, label });
    };

    // 1. Explicit gallery photos if configured
    if (car.gallery && car.gallery.length > 0) {
      car.gallery.forEach((g, idx) =>
        add(g.url, g.caption ? localize(g.caption) : `${car.make} ${car.model} #${idx + 1}`),
      );
    }

    // 2. Key exterior spin frames (up to 8 evenly distributed)
    const total = Number.isFinite(car.exterior.frameCount) ? car.exterior.frameCount : 0;
    if (total > 0) {
      const step = Math.max(1, Math.floor(total / Math.min(total, 8)));
      for (let f = 1; f <= total; f += step) {
        add(getFrameUrl(car.exterior, f), `${car.make} ${car.model} — ${f}`);
      }
    }

    // 3. Hotspot detail close-up photos
    for (const hs of car.hotspots) {
      if (hs.image) {
        add(hs.image, localize(hs.title));
      }
    }

    return list;
  }, [car, localize]);

  // Reset lightbox & broken-image tracking when switching vehicles
  useEffect(() => {
    setLightboxIdx(null);
    setBrokenUrls(new Set());
  }, [car.id]);

  // Clamp or close lightbox if items list shrinks
  useEffect(() => {
    if (lightboxIdx !== null && (items.length === 0 || lightboxIdx >= items.length)) {
      setLightboxIdx(null);
    }
  }, [items.length, lightboxIdx]);

  const activeItem = lightboxIdx !== null ? items[lightboxIdx] : null;
  const isLightboxOpen = activeItem !== null && lightboxIdx !== null;
  const itemsLengthRef = useRef(items.length);
  itemsLengthRef.current = items.length;

  // Lightbox keyboard navigation, Escape, focus trap, and focus restoration
  useEffect(() => {
    if (!isLightboxOpen) return;

    previousFocusRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;

    const focusTimer = window.setTimeout(() => {
      closeBtnRef.current?.focus();
    }, 0);

    const onKeyDown = (e: KeyboardEvent) => {
      const len = itemsLengthRef.current;
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        setLightboxIdx(null);
        return;
      }
      if (e.key === 'ArrowLeft' && len > 1) {
        e.preventDefault();
        setLightboxIdx((prev) => (prev === null ? null : (prev - 1 + len) % len));
        return;
      }
      if (e.key === 'ArrowRight' && len > 1) {
        e.preventDefault();
        setLightboxIdx((prev) => (prev === null ? null : (prev + 1) % len));
        return;
      }
      if (e.key === 'Tab' && lightboxRef.current) {
        const focusables = Array.from(
          lightboxRef.current.querySelectorAll<HTMLElement>(
            'button:not([disabled]), [tabindex]:not([tabindex="-1"])',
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

    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.clearTimeout(focusTimer);
      window.removeEventListener('keydown', onKeyDown);
      const prev = previousFocusRef.current;
      previousFocusRef.current = null;
      if (prev && prev.isConnected) {
        prev.focus();
      }
    };
  }, [isLightboxOpen]);

  const markBroken = (url: string) => {
    setBrokenUrls((prev) => {
      if (prev.has(url)) return prev;
      const next = new Set(prev);
      next.add(url);
      return next;
    });
  };

  if (items.length === 0) {
    return (
      <div className="mx-auto max-w-xl py-16 text-center">
        <div className="flex flex-col items-center gap-3 rounded-3xl border border-white/10 bg-zinc-950/75 p-10 text-sm text-zinc-400">
          <Images className="h-8 w-8 text-[#c8a24f]/60" aria-hidden="true" />
          <p>{t.gallery.empty}</p>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
        {items.map((item, idx) => {
          const isBroken = brokenUrls.has(item.url);
          return (
            <button
              key={item.url}
              type="button"
              onClick={() => setLightboxIdx(idx)}
              className="group relative aspect-video overflow-hidden rounded-2xl border border-white/10 bg-zinc-950 text-left transition duration-300 hover:border-[#c8a24f]/70 cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-[#c8a24f]"
            >
              {!isBroken ? (
                <img
                  src={item.url}
                  alt={item.label}
                  loading="lazy"
                  onError={() => markBroken(item.url)}
                  className="h-full w-full object-cover transition duration-500 group-hover:scale-105"
                />
              ) : (
                <div className="flex h-full w-full flex-col items-center justify-center gap-1.5 text-zinc-500">
                  <ImageOff className="h-6 w-6 text-[#c8a24f]/50" aria-hidden="true" />
                </div>
              )}
              <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-black/75 via-transparent to-transparent" />
              <div className="absolute bottom-3 left-3 right-3 flex items-center justify-between gap-2">
                <span className="truncate text-xs font-medium text-white">{item.label}</span>
                <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-black/70 text-[#c8a24f] border border-[#c8a24f]/40 opacity-85 group-hover:opacity-100">
                  <ZoomIn className="h-3.5 w-3.5" aria-hidden="true" />
                </span>
              </div>
            </button>
          );
        })}
      </div>

      {/* Fullscreen Lightbox */}
      {isLightboxOpen && activeItem && lightboxIdx !== null && (
        <div
          ref={lightboxRef}
          role="dialog"
          aria-modal="true"
          aria-label={t.gallery.lightboxLabel}
          className="fixed inset-0 z-[150] flex items-center justify-center bg-black/95 p-4 backdrop-blur-xl"
          onClick={() => setLightboxIdx(null)}
        >
          <button
            ref={closeBtnRef}
            type="button"
            onClick={() => setLightboxIdx(null)}
            aria-label={t.modal.close}
            className="absolute right-5 top-5 flex h-10 w-10 items-center justify-center rounded-full border border-white/20 bg-black/80 text-white hover:border-[#c8a24f] hover:text-[#c8a24f] cursor-pointer"
          >
            <X className="h-5 w-5" aria-hidden="true" />
          </button>

          {items.length > 1 && (
            <>
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  setLightboxIdx((lightboxIdx - 1 + items.length) % items.length);
                }}
                aria-label={t.gallery.prevPhoto}
                className="absolute left-4 top-1/2 -translate-y-1/2 flex h-11 w-11 items-center justify-center rounded-full border border-white/20 bg-black/80 text-white hover:border-[#c8a24f] hover:text-[#c8a24f] cursor-pointer"
              >
                <ChevronLeft className="h-5 w-5" aria-hidden="true" />
              </button>
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  setLightboxIdx((lightboxIdx + 1) % items.length);
                }}
                aria-label={t.gallery.nextPhoto}
                className="absolute right-4 top-1/2 -translate-y-1/2 flex h-11 w-11 items-center justify-center rounded-full border border-white/20 bg-black/80 text-white hover:border-[#c8a24f] hover:text-[#c8a24f] cursor-pointer"
              >
                <ChevronRight className="h-5 w-5" aria-hidden="true" />
              </button>
            </>
          )}

          <div
            className="max-h-[88vh] max-w-5xl space-y-3"
            onClick={(e) => e.stopPropagation()}
          >
            {!brokenUrls.has(activeItem.url) ? (
              <img
                src={activeItem.url}
                alt={activeItem.label}
                onError={() => markBroken(activeItem.url)}
                className="max-h-[80vh] w-auto rounded-2xl border border-white/10 object-contain shadow-2xl"
              />
            ) : (
              <div className="flex h-[50vh] w-[70vw] max-w-xl flex-col items-center justify-center gap-2 rounded-2xl border border-white/10 bg-zinc-950 text-zinc-400">
                <ImageOff className="h-8 w-8 text-[#c8a24f]/60" aria-hidden="true" />
                <span className="text-xs">{t.showroom.frameUnavailable}</span>
              </div>
            )}
            <p className="text-center text-xs tracking-wide text-zinc-300">
              {activeItem.label} ({lightboxIdx + 1} / {items.length})
            </p>
          </div>
        </div>
      )}
    </div>
  );
};
