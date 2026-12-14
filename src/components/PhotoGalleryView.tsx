import React, { useMemo, useState } from 'react';
import { ChevronLeft, ChevronRight, X, ZoomIn } from 'lucide-react';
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
  const { localize } = useI18n();
  const [lightboxIdx, setLightboxIdx] = useState<number | null>(null);

  const items = useMemo<ResolvedGalleryItem[]>(() => {
    const list: ResolvedGalleryItem[] = [];
    const seen = new Set<string>();

    const add = (url: string | undefined, label: string) => {
      if (!url || seen.has(url)) return;
      seen.add(url);
      list.push({ url, label });
    };

    // 1. Explicit gallery photos if configured
    if (car.gallery && car.gallery.length > 0) {
      car.gallery.forEach((g, idx) =>
        add(g.url, g.caption ? localize(g.caption) : `${car.make} ${car.model} #${idx + 1}`),
      );
    }

    // 2. Key exterior spin frames (up to 8 evenly distributed)
    const total = car.exterior.frameCount;
    const step = Math.max(1, Math.floor(total / Math.min(total, 8)));
    for (let f = 1; f <= total; f += step) {
      add(getFrameUrl(car.exterior, f), `${car.make} ${car.model} — Exterior ${f}`);
    }

    // 3. Hotspot detail close-up photos
    for (const hs of car.hotspots) {
      if (hs.image) {
        add(hs.image, localize(hs.title));
      }
    }

    return list;
  }, [car, localize]);

  const activeItem = lightboxIdx !== null ? items[lightboxIdx] : null;

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
        {items.map((item, idx) => (
          <button
            key={item.url}
            type="button"
            onClick={() => setLightboxIdx(idx)}
            className="group relative aspect-video overflow-hidden rounded-2xl border border-white/10 bg-zinc-950 text-left transition duration-300 hover:border-[#c8a24f]/70 cursor-pointer"
          >
            <img
              src={item.url}
              alt={item.label}
              loading="lazy"
              className="h-full w-full object-cover transition duration-500 group-hover:scale-105"
            />
            <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-black/75 via-transparent to-transparent" />
            <div className="absolute bottom-3 left-3 right-3 flex items-center justify-between gap-2">
              <span className="truncate text-xs font-medium text-white">{item.label}</span>
              <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-black/70 text-[#c8a24f] border border-[#c8a24f]/40 opacity-85 group-hover:opacity-100">
                <ZoomIn className="h-3.5 w-3.5" />
              </span>
            </div>
          </button>
        ))}
      </div>

      {/* Fullscreen Lightbox */}
      {activeItem && lightboxIdx !== null && (
        <div
          className="fixed inset-0 z-[150] flex items-center justify-center bg-black/95 p-4 backdrop-blur-xl"
          onClick={() => setLightboxIdx(null)}
        >
          <button
            type="button"
            onClick={() => setLightboxIdx(null)}
            aria-label="Close"
            className="absolute right-5 top-5 flex h-10 w-10 items-center justify-center rounded-full border border-white/20 bg-black/80 text-white hover:border-[#c8a24f] hover:text-[#c8a24f] cursor-pointer"
          >
            <X className="h-5 w-5" />
          </button>

          {items.length > 1 && (
            <>
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  setLightboxIdx((lightboxIdx - 1 + items.length) % items.length);
                }}
                aria-label="Previous photo"
                className="absolute left-4 top-1/2 -translate-y-1/2 flex h-11 w-11 items-center justify-center rounded-full border border-white/20 bg-black/80 text-white hover:border-[#c8a24f] hover:text-[#c8a24f] cursor-pointer"
              >
                <ChevronLeft className="h-5 w-5" />
              </button>
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  setLightboxIdx((lightboxIdx + 1) % items.length);
                }}
                aria-label="Next photo"
                className="absolute right-4 top-1/2 -translate-y-1/2 flex h-11 w-11 items-center justify-center rounded-full border border-white/20 bg-black/80 text-white hover:border-[#c8a24f] hover:text-[#c8a24f] cursor-pointer"
              >
                <ChevronRight className="h-5 w-5" />
              </button>
            </>
          )}

          <div
            className="max-h-[88vh] max-w-5xl space-y-3"
            onClick={(e) => e.stopPropagation()}
          >
            <img
              src={activeItem.url}
              alt={activeItem.label}
              className="max-h-[80vh] w-auto rounded-2xl border border-white/10 object-contain shadow-2xl"
            />
            <p className="text-center text-xs tracking-wide text-zinc-300">
              {activeItem.label} ({lightboxIdx + 1} / {items.length})
            </p>
          </div>
        </div>
      )}
    </div>
  );
};
