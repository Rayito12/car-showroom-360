import React, { useCallback, useEffect, useState } from 'react';
import JSZip from 'jszip';
import {
  AlertCircle,
  ArrowLeft,
  CheckCircle2,
  Cloud,
  Download,
  HardDrive,
  Link as LinkIcon,
  PlusCircle,
  Terminal,
  Trash2,
  Upload,
} from 'lucide-react';
import { isOwnerRole, type CarConfig, type ExteriorHotspot } from '../types/car';
import { useI18n } from '../i18n/I18nContext';
import { normalizeCloudImageUrl, normalizeCloudImageUrls } from '../utils/cloudImport';
import { openGoogleDrivePicker } from '../utils/googleDrivePicker';
import { processImageForShowroom, uploadBlobToR2 } from '../utils/imageProcessor';
import { DealerSaaSPanel, type DealerSessionResponse } from './DealerSaaSPanel';

type ChecklistCategoryId = 'exterior' | 'interior' | 'engine' | 'trunk' | 'wheel' | 'condition';

interface UploadedAsset {
  source: 'device' | 'cloud';
  label: string;
  urls: string[];
  mobileUrls?: string[];
  previewUrl?: string;
  files?: File[];
}

interface WorkerUploadStudioProps {
  onAddCar: (car: CarConfig) => void;
  onInventoryChanged?: () => void;
  onExit: () => void;
}

const CHECKLIST_ORDER: { id: ChecklistCategoryId; required: boolean; multiple?: boolean }[] = [
  { id: 'exterior', required: true, multiple: true },
  { id: 'interior', required: true },
  { id: 'engine', required: true },
  { id: 'trunk', required: true },
  { id: 'wheel', required: true },
  { id: 'condition', required: false },
];

export const WorkerUploadStudio: React.FC<WorkerUploadStudioProps> = ({
  onAddCar,
  onInventoryChanged,
  onExit,
}) => {
  const { t, locale } = useI18n();

  // Vehicle metadata fields (including Car Color in EN & ES + swatch)
  const [make, setMake] = useState('Porsche');
  const [model, setModel] = useState('911 Carrera S');
  const [year, setYear] = useState(2025);
  const [priceEur, setPriceEur] = useState(128500);
  const [mileageKm, setMileageKm] = useState(8400);
  const [powerHp, setPowerHp] = useState(450);
  const [colorEn, setColorEn] = useState('GT Silver Metallic');
  const [colorEs, setColorEs] = useState('Plata GT Metalizado');
  const [colorHex, setColorHex] = useState('#9CA3AF');
  const [fuelEn, setFuelEn] = useState('Petrol Flat-6');
  const [fuelEs, setFuelEs] = useState('Gasolina Bóxer 6 cil.');
  const [transmissionEn, setTransmissionEn] = useState('8-Speed PDK Automatic');
  const [transmissionEs, setTransmissionEs] = useState('Automático PDK 8 vel.');
  const [location, setLocation] = useState('Madrid, España');
  const [summaryEn, setSummaryEn] = useState(
    'Inspected showroom unit with verified dealer history and ceramic paint protection.',
  );
  const [summaryEs, setSummaryEs] = useState(
    'Unidad inspeccionada en exposición con historial oficial verificado y tratamiento cerámico.',
  );

  const [assets, setAssets] = useState<Partial<Record<ChecklistCategoryId, UploadedAsset>>>({});
  const [cloudInputs, setCloudInputs] = useState<Partial<Record<ChecklistCategoryId, string>>>({});
  const [cloudErrors, setCloudErrors] = useState<Partial<Record<ChecklistCategoryId, string>>>({});
  const [showPickerHint, setShowPickerHint] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [processingCat, setProcessingCat] = useState<ChecklistCategoryId | null>(null);
  const [pickingCat, setPickingCat] = useState<ChecklistCategoryId | null>(null);
  const [authSession, setAuthSession] = useState<DealerSessionResponse | null>(null);
  const [refreshTrigger, setRefreshTrigger] = useState(0);
  const [publishError, setPublishError] = useState<string | null>(null);
  const [googleConfig, setGoogleConfig] = useState<{ apiKey: string; clientId: string }>(() => ({
    apiKey: import.meta.env.VITE_GOOGLE_API_KEY ?? '',
    clientId: import.meta.env.VITE_GOOGLE_CLIENT_ID ?? '',
  }));

  const cloudTenant = authSession?.tenant ?? null;
  const isOwner = !authSession || isOwnerRole(authSession.user.role);
  const hasGoogleCreds = Boolean(googleConfig.apiKey && googleConfig.clientId);

  const handleAuthChange = useCallback((nextSession: DealerSessionResponse | null) => {
    setAuthSession(nextSession);
  }, []);

  useEffect(() => {
    if (!authSession) return;
    let cancelled = false;
    fetch('/api/dealer/config', { credentials: 'include' })
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { googleApiKey?: string; googleClientId?: string } | null) => {
        if (cancelled || !data) return;
        setGoogleConfig((prev) => ({
          apiKey: data.googleApiKey?.trim() || prev.apiKey,
          clientId: data.googleClientId?.trim() || prev.clientId,
        }));
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [authSession?.user.id]);

  const requiredCats = CHECKLIST_ORDER.filter((c) => c.required);
  const completedRequired = requiredCats.filter((c) => Boolean(assets[c.id])).length;
  const missingCount = requiredCats.length - completedRequired;
  const progressPct = Math.round((completedRequired / requiredCats.length) * 100);

  const processUploadedFiles = async (
    catId: ChecklistCategoryId,
    files: File[],
    source: 'device' | 'cloud',
  ) => {
    if (files.length === 0) return;
    setProcessingCat(catId);
    setCloudErrors((prev) => ({ ...prev, [catId]: undefined }));

    try {
      const sortedFiles = [...files].sort((a, b) => a.name.localeCompare(b.name));
      const role = catId === 'exterior' ? 'exterior' : catId === 'interior' ? 'interior' : 'detail';
      const draftCarId = `${make}-${model}`.toLowerCase().replace(/[^a-z0-9]+/g, '-');

      const desktopUrls: string[] = [];
      const mobileUrls: string[] = [];
      let previewUrl: string | undefined;
      let totalOptimizedKb = 0;

      for (let i = 0; i < sortedFiles.length; i++) {
        const file = sortedFiles[i];
        const processed = await processImageForShowroom(file, role, catId === 'exterior' && i === 0);
        totalOptimizedKb += Math.round(processed.desktopBytes / 1024);

        // If signed into D1/R2 dealer session, upload optimized WebP directly to R2
        let finalDesktop = processed.desktopUrl;
        let finalMobile = processed.mobileUrl;
        let finalPreview = processed.previewUrl;

        if (cloudTenant) {
          const r2Desktop = await uploadBlobToR2(processed.desktopBlob, draftCarId, `${catId}-${i + 1}-desktop.webp`);
          if (r2Desktop) finalDesktop = r2Desktop;
          if (processed.mobileBlob) {
            const r2Mobile = await uploadBlobToR2(processed.mobileBlob, draftCarId, `${catId}-${i + 1}-mobile.webp`);
            if (r2Mobile) finalMobile = r2Mobile;
          }
          if (processed.previewBlob) {
            const r2Preview = await uploadBlobToR2(processed.previewBlob, draftCarId, `${catId}-preview.webp`);
            if (r2Preview) finalPreview = r2Preview;
          }
        }

        desktopUrls.push(finalDesktop);
        if (finalMobile) mobileUrls.push(finalMobile);
        if (finalPreview) previewUrl = finalPreview;
      }

      const label =
        sortedFiles.length === 1
          ? `${sortedFiles[0].name} → WebP (${Math.max(1, totalOptimizedKb)} KB)`
          : `${sortedFiles.length} WebP frames (${Math.max(1, totalOptimizedKb)} KB total)`;

      setAssets((prev) => ({
        ...prev,
        [catId]: {
          source,
          label,
          urls: desktopUrls,
          mobileUrls: mobileUrls.length > 0 ? mobileUrls : undefined,
          previewUrl,
          files: sortedFiles,
        },
      }));
    } catch (err) {
      setCloudErrors((prev) => ({
        ...prev,
        [catId]: err instanceof Error ? err.message : 'Image optimization failed.',
      }));
    } finally {
      setProcessingCat(null);
    }
  };

  const handleDeviceUpload = async (catId: ChecklistCategoryId, fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return;
    await processUploadedFiles(catId, Array.from(fileList), 'device');
  };

  const handleCloudAttach = (catId: ChecklistCategoryId) => {
    const raw = (cloudInputs[catId] ?? '').trim();

    if (catId === 'exterior') {
      const normalizedList = normalizeCloudImageUrls(raw);
      if (normalizedList.length === 0) {
        setCloudErrors((prev) => ({
          ...prev,
          [catId]: 'Invalid URL. Paste Google Drive share link(s) or HTTPS image URL(s).',
        }));
        return;
      }

      const label =
        normalizedList.length === 1
          ? normalizedList[0].label
          : `${normalizedList.length} Google Drive / Cloud frames`;

      setAssets((prev) => ({
        ...prev,
        [catId]: {
          source: 'cloud',
          label,
          urls: normalizedList.map((item) => item.resolvedUrl),
        },
      }));
      setCloudInputs((prev) => ({ ...prev, [catId]: '' }));
      setCloudErrors((prev) => ({ ...prev, [catId]: undefined }));
      return;
    }

    const normalized = normalizeCloudImageUrl(raw);
    if (!normalized) {
      setCloudErrors((prev) => ({
        ...prev,
        [catId]: 'Invalid URL. Paste a Google Drive share link or HTTPS image URL.',
      }));
      return;
    }

    setAssets((prev) => ({
      ...prev,
      [catId]: {
        source: 'cloud',
        label: normalized.label,
        urls: [normalized.resolvedUrl],
      },
    }));
    setCloudInputs((prev) => ({ ...prev, [catId]: '' }));
    setCloudErrors((prev) => ({ ...prev, [catId]: undefined }));
  };

  const handleGooglePickerClick = async (catId: ChecklistCategoryId) => {
    if (!hasGoogleCreds) {
      if (isOwner) {
        setShowPickerHint(true);
      }
      return;
    }

    setShowPickerHint(false);
    setPickingCat(catId);
    setCloudErrors((prev) => ({ ...prev, [catId]: undefined }));

    try {
      const files = await openGoogleDrivePicker({
        apiKey: googleConfig.apiKey,
        clientId: googleConfig.clientId,
        multiple: catId === 'exterior',
        locale,
      });
      if (files.length > 0) {
        await processUploadedFiles(catId, files, 'cloud');
      }
    } catch (err) {
      setCloudErrors((prev) => ({
        ...prev,
        [catId]: err instanceof Error ? err.message : 'Unable to pick files from Google Drive.',
      }));
    } finally {
      setPickingCat(null);
    }
  };

  const buildCarConfig = (): CarConfig => {
    const slug = `${make}-${model}-${Date.now()}`
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/(^-|-$)/g, '');

    const exteriorUrls = assets.exterior?.urls ?? ['/cars/audi-r8-v10-performance/exterior/frame_001.jpg'];
    const heroFrame = exteriorUrls[0];
    const interiorUrl = assets.interior?.urls[0] ?? '/cars/audi-r8-v10-performance/interior/cabin_360.jpg';

    const hotspots: ExteriorHotspot[] = [
      {
        id: 'interior-cabin',
        type: 'interior',
        category: 'interior',
        mode: 'pinned',
        position: [52, 42],
        title: { en: 'Interior Cabin 360°', 'es-ES': 'Habitáculo Interior 360°' },
        description: {
          en: 'Step inside the interactive 360° panoramic cabin.',
          'es-ES': 'Entra en la vista panorámica 360° interactiva.',
        },
      },
    ];

    if (assets.engine?.urls[0]) {
      hotspots.push({
        id: 'engine-bay',
        type: 'detail',
        category: 'engine',
        mode: 'pinned',
        position: [72, 54],
        title: { en: 'Engine Bay / Under Hood', 'es-ES': 'Capó / Vano Motor' },
        description: {
          en: 'Uploaded under-hood inspection photograph.',
          'es-ES': 'Fotografía de inspección del vano motor.',
        },
        image: assets.engine.urls[0],
      });
    }
    if (assets.wheel?.urls[0]) {
      hotspots.push({
        id: 'wheel-brake',
        type: 'detail',
        category: 'wheel',
        mode: 'pinned',
        position: [63, 72],
        title: { en: 'Wheel & Brake Detail', 'es-ES': 'Llantas y Frenos' },
        description: {
          en: 'Uploaded alloy wheel and brake inspection detail.',
          'es-ES': 'Detalle de llantas y sistema de frenos.',
        },
        image: assets.wheel.urls[0],
      });
    }
    if (assets.trunk?.urls[0]) {
      hotspots.push({
        id: 'trunk-space',
        type: 'detail',
        category: 'trunk',
        mode: 'pinned',
        position: [26, 48],
        title: { en: 'Trunk Space', 'es-ES': 'Maletero' },
        description: {
          en: 'Uploaded luggage compartment inspection photograph.',
          'es-ES': 'Fotografía de inspección del maletero.',
        },
        image: assets.trunk.urls[0],
      });
    }
    if (assets.condition?.urls[0]) {
      hotspots.push({
        id: 'condition-note',
        type: 'condition',
        category: 'condition',
        severity: 'notice',
        mode: 'pinned',
        position: [80, 66],
        title: { en: 'Condition Note', 'es-ES': 'Nota de Estado' },
        description: {
          en: 'Documented bodywork and paint inspection note.',
          'es-ES': 'Nota documentada sobre el estado de pintura y carrocería.',
        },
        image: assets.condition.urls[0],
      });
    }

    return {
      id: slug,
      make: make.trim() || 'Custom',
      model: model.trim() || 'Vehicle',
      year: Number(year) || 2025,
      priceEur: Number(priceEur) || 0,
      mileageKm: Number(mileageKm) || 0,
      powerHp: Number(powerHp) || 0,
      color: { en: colorEn.trim() || 'Metallic', 'es-ES': colorEs.trim() || 'Metalizado' },
      colorHex,
      fuel: { en: fuelEn.trim(), 'es-ES': fuelEs.trim() },
      transmission: { en: transmissionEn.trim(), 'es-ES': transmissionEs.trim() },
      location: location.trim() || 'España',
      summary: { en: summaryEn.trim(), 'es-ES': summaryEs.trim() },
      heroFrame,
      headlights: [
        { x: 64, y: 58 },
        { x: 36, y: 58 },
      ],
      exterior: {
        frameCount: exteriorUrls.length,
        framePattern: `/cars/${slug}/exterior/frame_{index}.jpg`,
        initialFrame: 1,
        padLength: 3,
        frameUrls: exteriorUrls,
        mobileFrameUrls: assets.exterior?.mobileUrls,
        previewFrameUrl: assets.exterior?.previewUrl,
      },
      hotspots,
      interior: {
        panoramaUrl: interiorUrl,
        defaultYaw: 0,
        defaultPitch: -0.05,
        hotspots: [
          {
            id: 'int-dash',
            yaw: 0.0,
            pitch: -0.08,
            title: { en: 'Dashboard & Cabin', 'es-ES': 'Salpicadero y Habitáculo' },
            description: {
              en: '360° panoramic interior view uploaded via Staff Portal.',
              'es-ES': 'Vista panorámica 360° del interior subida desde el Portal de Personal.',
            },
          },
        ],
      },
      isLocalUpload: !cloudTenant,
    };
  };

  const handlePublishLive = async () => {
    setPublishError(null);
    const newCar = buildCarConfig();
    if (cloudTenant) {
      try {
        const res = await fetch('/api/dealer/cars', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          credentials: 'include',
          body: JSON.stringify(newCar),
        });
        if (!res.ok) {
          const err = (await res.json()) as { message?: string };
          setPublishError(err.message || 'Unable to publish vehicle (check active slot limit).');
          return;
        }
        setRefreshTrigger((v) => v + 1);
        onInventoryChanged?.();
      } catch {
        setPublishError('Unable to reach server to publish vehicle.');
        return;
      }
    }
    onAddCar(newCar);
  };

  const handleExportZip = async () => {
    setExporting(true);
    try {
      const car = buildCarConfig();
      const zip = new JSZip();
      const root = zip.folder(car.id)!;

      // Strip runtime blob URLs before saving static car.json
      const staticCar: CarConfig = {
        ...car,
        isLocalUpload: undefined,
        heroFrame: `/cars/${car.id}/exterior/frame_001.jpg`,
        exterior: {
          frameCount: car.exterior.frameCount,
          framePattern: `/cars/${car.id}/exterior/frame_{index}.jpg`,
          initialFrame: 1,
          padLength: 3,
        },
        interior: {
          ...car.interior,
          panoramaUrl: `/cars/${car.id}/interior/cabin_360.jpg`,
        },
        hotspots: car.hotspots.map((hs) =>
          hs.image ? { ...hs, image: `/cars/${car.id}/details/${hs.category}.jpg` } : hs,
        ),
      };

      root.file('car.json', JSON.stringify(staticCar, null, 2));

      if (assets.exterior?.files) {
        const extFolder = root.folder('exterior')!;
        assets.exterior.files.forEach((file, i) => {
          const ext = file.name.split('.').pop() || 'jpg';
          extFolder.file(`frame_${String(i + 1).padStart(3, '0')}.${ext}`, file);
        });
      }
      if (assets.interior?.files?.[0]) {
        root.folder('interior')!.file('cabin_360.jpg', assets.interior.files[0]);
      }
      const detailsFolder = root.folder('details')!;
      (['engine', 'trunk', 'wheel', 'condition'] as const).forEach((cat) => {
        const f = assets[cat]?.files?.[0];
        if (f) detailsFolder.file(`${cat}.jpg`, f);
      });

      const blob = await zip.generateAsync({ type: 'blob' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${car.id}-showroom-package.zip`;
      a.click();
      URL.revokeObjectURL(url);
    } finally {
      setExporting(false);
    }
  };

  return (
    <div className="mx-auto w-full max-w-6xl px-4 pb-12 pt-5 sm:px-6 lg:px-8 space-y-6">
      {/* Staff Studio Header */}
      <div className="flex flex-wrap items-center justify-between gap-4 rounded-3xl border border-[#c8a24f]/30 bg-zinc-950/90 p-5 backdrop-blur">
        <div className="space-y-1">
          <button
            type="button"
            onClick={onExit}
            className="inline-flex items-center gap-1.5 text-xs font-medium text-zinc-400 hover:text-[#c8a24f] cursor-pointer mb-1"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            {t.staff.backToShowroom}
          </button>
          <h1 className="text-xl sm:text-2xl font-bold text-white">{t.staff.title}</h1>
          <p className="text-xs sm:text-sm text-zinc-400">{t.staff.subtitle}</p>
        </div>

        {/* Live Checklist Progress Meter */}
        <div className="flex flex-col sm:items-end gap-2 min-w-[230px]">
          <div className="flex items-center gap-2 text-xs font-semibold">
            {missingCount === 0 ? (
              <span className="inline-flex items-center gap-1 text-emerald-400">
                <CheckCircle2 className="h-4 w-4" />
                {t.staff.allReady}
              </span>
            ) : (
              <span className="inline-flex items-center gap-1 text-amber-300">
                <AlertCircle className="h-4 w-4" />
                {t.staff.progressLabel(completedRequired, requiredCats.length)}
              </span>
            )}
          </div>
          <div className="h-2 w-full sm:w-56 overflow-hidden rounded-full bg-zinc-800">
            <div
              className={`h-full transition-all duration-300 ${
                missingCount === 0 ? 'bg-emerald-400' : 'bg-amber-400'
              }`}
              style={{ width: `${progressPct}%` }}
            />
          </div>
          <div className="flex flex-wrap items-center gap-2 pt-1">
            {isOwner && (
              <button
                type="button"
                onClick={handleExportZip}
                disabled={exporting || !assets.exterior}
                className="inline-flex items-center gap-1.5 rounded-xl border border-white/15 bg-zinc-900 px-3.5 py-2 text-xs font-semibold text-zinc-200 hover:border-white/30 disabled:opacity-40 cursor-pointer"
              >
                <Download className="h-3.5 w-3.5" />
                {t.staff.exportZip}
              </button>
            )}
            <button
              type="button"
              onClick={handlePublishLive}
              disabled={!assets.exterior || Boolean(processingCat) || Boolean(pickingCat)}
              className="inline-flex items-center gap-1.5 rounded-xl bg-[#c8a24f] px-4 py-2 text-xs font-bold text-black shadow hover:bg-[#d4af37] disabled:opacity-40 cursor-pointer"
            >
              <PlusCircle className="h-4 w-4" />
              {t.staff.publishLive}
            </button>
          </div>
        </div>
      </div>

      {/* Cloud Dealer Auth, Role-Scoped Inventory Controls & Owner Management */}
      <DealerSaaSPanel
        onAuthChange={handleAuthChange}
        onInventoryChanged={onInventoryChanged}
        refreshTrigger={refreshTrigger}
      />

      {pickingCat && (
        <div className="rounded-2xl border border-sky-400/40 bg-sky-950/30 px-4 py-3 text-xs text-sky-200">
          {t.staff.googlePickerDownloading}
        </div>
      )}

      {processingCat && (
        <div className="rounded-2xl border border-[#c8a24f]/40 bg-[#c8a24f]/10 px-4 py-3 text-xs text-[#f0d890]">
          Optimizing {processingCat} images to EXIF-free responsive WebP in your browser...
        </div>
      )}

      {publishError && (
        <div className="rounded-2xl border border-rose-500/40 bg-rose-950/50 px-4 py-3 text-xs text-rose-200">
          {publishError}
        </div>
      )}

      {assets.exterior && assets.exterior.urls.length > 1 && (
        <div className="rounded-3xl border border-white/10 bg-zinc-950/80 p-4 space-y-2.5">
          <p className="text-xs font-semibold uppercase tracking-[0.14em] text-[#e5c97b]">
            Exterior 360° Frame Order ({assets.exterior.urls.length} frames — click ← / → to reorder)
          </p>
          <div className="flex gap-2 overflow-x-auto pb-1">
            {assets.exterior.urls.map((url, idx) => (
              <div key={`${url}-${idx}`} className="shrink-0 w-28 rounded-xl border border-white/10 bg-black p-1.5 space-y-1">
                <img src={url} alt={`Frame ${idx + 1}`} className="aspect-video w-full rounded object-cover" />
                <div className="flex items-center justify-between text-[10px] text-zinc-400">
                  <button
                    type="button"
                    disabled={idx === 0}
                    onClick={() => {
                      setAssets((prev) => {
                        const cur = prev.exterior;
                        if (!cur || idx === 0) return prev;
                        const urls = [...cur.urls];
                        [urls[idx - 1], urls[idx]] = [urls[idx], urls[idx - 1]];
                        const mobileUrls = cur.mobileUrls ? [...cur.mobileUrls] : undefined;
                        if (mobileUrls) [mobileUrls[idx - 1], mobileUrls[idx]] = [mobileUrls[idx], mobileUrls[idx - 1]];
                        return { ...prev, exterior: { ...cur, urls, mobileUrls } };
                      });
                    }}
                    className="px-1 hover:text-white disabled:opacity-30 cursor-pointer"
                  >
                    ←
                  </button>
                  <span className="font-mono">#{idx + 1}</span>
                  <button
                    type="button"
                    disabled={idx === assets.exterior!.urls.length - 1}
                    onClick={() => {
                      setAssets((prev) => {
                        const cur = prev.exterior;
                        if (!cur || idx >= cur.urls.length - 1) return prev;
                        const urls = [...cur.urls];
                        [urls[idx + 1], urls[idx]] = [urls[idx], urls[idx + 1]];
                        const mobileUrls = cur.mobileUrls ? [...cur.mobileUrls] : undefined;
                        if (mobileUrls) [mobileUrls[idx + 1], mobileUrls[idx]] = [mobileUrls[idx], mobileUrls[idx + 1]];
                        return { ...prev, exterior: { ...cur, urls, mobileUrls } };
                      });
                    }}
                    className="px-1 hover:text-white disabled:opacity-30 cursor-pointer"
                  >
                    →
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Vehicle Specifications Form (including Car Color) */}
      <div className="rounded-3xl border border-white/10 bg-zinc-950/75 p-5 space-y-4">
        <h2 className="text-sm font-bold uppercase tracking-wider text-zinc-300">
          {t.staff.vehicleInfoTitle}
        </h2>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
          <label className="space-y-1">
            <span className="text-zinc-400">{t.staff.make}</span>
            <input
              value={make}
              onChange={(e) => setMake(e.target.value)}
              className="w-full rounded-xl border border-white/10 bg-zinc-900 px-3 py-2 text-white focus:border-amber-400 focus:outline-none"
            />
          </label>
          <label className="space-y-1">
            <span className="text-zinc-400">{t.staff.model}</span>
            <input
              value={model}
              onChange={(e) => setModel(e.target.value)}
              className="w-full rounded-xl border border-white/10 bg-zinc-900 px-3 py-2 text-white focus:border-amber-400 focus:outline-none"
            />
          </label>
          <label className="space-y-1">
            <span className="text-zinc-400">{t.staff.year}</span>
            <input
              type="number"
              value={year}
              onChange={(e) => setYear(Number(e.target.value))}
              className="w-full rounded-xl border border-white/10 bg-zinc-900 px-3 py-2 font-mono text-white focus:border-amber-400 focus:outline-none"
            />
          </label>
          <label className="space-y-1">
            <span className="text-zinc-400">{t.staff.priceEur}</span>
            <input
              type="number"
              value={priceEur}
              onChange={(e) => setPriceEur(Number(e.target.value))}
              className="w-full rounded-xl border border-white/10 bg-zinc-900 px-3 py-2 font-mono text-white focus:border-amber-400 focus:outline-none"
            />
          </label>
          <label className="space-y-1">
            <span className="text-zinc-400">{t.staff.mileageKm}</span>
            <input
              type="number"
              value={mileageKm}
              onChange={(e) => setMileageKm(Number(e.target.value))}
              className="w-full rounded-xl border border-white/10 bg-zinc-900 px-3 py-2 font-mono text-white focus:border-amber-400 focus:outline-none"
            />
          </label>
          <label className="space-y-1">
            <span className="text-zinc-400">{t.staff.powerHp}</span>
            <input
              type="number"
              value={powerHp}
              onChange={(e) => setPowerHp(Number(e.target.value))}
              className="w-full rounded-xl border border-white/10 bg-zinc-900 px-3 py-2 font-mono text-white focus:border-amber-400 focus:outline-none"
            />
          </label>
          <label className="space-y-1">
            <span className="text-zinc-400">{t.staff.colorEn}</span>
            <input
              value={colorEn}
              onChange={(e) => setColorEn(e.target.value)}
              className="w-full rounded-xl border border-white/10 bg-zinc-900 px-3 py-2 text-white focus:border-amber-400 focus:outline-none"
            />
          </label>
          <label className="space-y-1">
            <span className="text-zinc-400">{t.staff.colorEs}</span>
            <div className="flex items-center gap-2">
              <input
                value={colorEs}
                onChange={(e) => setColorEs(e.target.value)}
                className="flex-1 min-w-0 rounded-xl border border-white/10 bg-zinc-900 px-3 py-2 text-white focus:border-amber-400 focus:outline-none"
              />
              <input
                type="color"
                value={colorHex}
                onChange={(e) => setColorHex(e.target.value)}
                title={t.staff.colorHex}
                className="h-9 w-10 shrink-0 cursor-pointer rounded-lg border border-white/15 bg-zinc-900 p-0.5"
              />
            </div>
          </label>
          <label className="space-y-1">
            <span className="text-zinc-400">{t.staff.fuelEn}</span>
            <input
              value={fuelEn}
              onChange={(e) => setFuelEn(e.target.value)}
              className="w-full rounded-xl border border-white/10 bg-zinc-900 px-3 py-2 text-white focus:border-amber-400 focus:outline-none"
            />
          </label>
          <label className="space-y-1">
            <span className="text-zinc-400">{t.staff.fuelEs}</span>
            <input
              value={fuelEs}
              onChange={(e) => setFuelEs(e.target.value)}
              className="w-full rounded-xl border border-white/10 bg-zinc-900 px-3 py-2 text-white focus:border-amber-400 focus:outline-none"
            />
          </label>
          <label className="space-y-1">
            <span className="text-zinc-400">{t.staff.transmissionEn}</span>
            <input
              value={transmissionEn}
              onChange={(e) => setTransmissionEn(e.target.value)}
              className="w-full rounded-xl border border-white/10 bg-zinc-900 px-3 py-2 text-white focus:border-amber-400 focus:outline-none"
            />
          </label>
          <label className="space-y-1">
            <span className="text-zinc-400">{t.staff.transmissionEs}</span>
            <input
              value={transmissionEs}
              onChange={(e) => setTransmissionEs(e.target.value)}
              className="w-full rounded-xl border border-white/10 bg-zinc-900 px-3 py-2 text-white focus:border-amber-400 focus:outline-none"
            />
          </label>
          <label className="space-y-1">
            <span className="text-zinc-400">{t.staff.location}</span>
            <input
              value={location}
              onChange={(e) => setLocation(e.target.value)}
              className="w-full rounded-xl border border-white/10 bg-zinc-900 px-3 py-2 text-white focus:border-amber-400 focus:outline-none"
            />
          </label>
          <label className="space-y-1 sm:col-span-2">
            <span className="text-zinc-400">{t.staff.summaryEn}</span>
            <input
              value={summaryEn}
              onChange={(e) => setSummaryEn(e.target.value)}
              className="w-full rounded-xl border border-white/10 bg-zinc-900 px-3 py-2 text-white focus:border-amber-400 focus:outline-none"
            />
          </label>
          <label className="space-y-1 sm:col-span-2">
            <span className="text-zinc-400">{t.staff.summaryEs}</span>
            <input
              value={summaryEs}
              onChange={(e) => setSummaryEs(e.target.value)}
              className="w-full rounded-xl border border-white/10 bg-zinc-900 px-3 py-2 text-white focus:border-amber-400 focus:outline-none"
            />
          </label>
        </div>
      </div>

      {/* Checklist Category Cards */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {CHECKLIST_ORDER.map(({ id, required, multiple }) => {
          const meta = t.staff.categories[id];
          const uploaded = assets[id];
          const err = cloudErrors[id];

          return (
            <div
              key={id}
              className={`flex flex-col justify-between gap-3 rounded-2xl border p-4 transition ${
                uploaded
                  ? 'border-emerald-500/50 bg-emerald-950/15'
                  : required
                    ? 'border-white/10 bg-zinc-950/80'
                    : 'border-white/5 bg-zinc-950/50'
              }`}
            >
              <div className="space-y-2.5">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <h3 className="text-sm font-bold text-white">{meta.title}</h3>
                      <span
                        className={`rounded px-1.5 py-0.5 text-[11px] font-semibold ${
                          required
                            ? 'bg-amber-400/15 text-amber-300'
                            : 'bg-zinc-800 text-zinc-400'
                        }`}
                      >
                        {required ? t.staff.required : t.staff.optional}
                      </span>
                    </div>
                    <p className="mt-1 text-xs text-zinc-400 leading-relaxed">{meta.desc}</p>
                  </div>

                  <span
                    className={`shrink-0 inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-xs font-semibold ${
                      uploaded
                        ? 'bg-emerald-500/20 text-emerald-300'
                        : 'bg-amber-500/15 text-amber-300'
                    }`}
                  >
                    {uploaded ? (
                      <>
                        <CheckCircle2 className="h-3.5 w-3.5" />
                        {t.staff.statusReady}
                      </>
                    ) : (
                      t.staff.statusMissing
                    )}
                  </span>
                </div>

                {/* Live Preview of Uploaded Real Image */}
                {uploaded && (
                  <div className="flex items-center gap-3 rounded-xl border border-white/10 bg-zinc-900/90 p-2">
                    <img
                      src={uploaded.urls[0]}
                      alt={meta.title}
                      className="h-14 w-24 shrink-0 rounded-lg object-cover bg-black"
                    />
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-xs font-medium text-white">{uploaded.label}</p>
                      <p className="text-[11px] text-zinc-400">
                        {uploaded.source === 'device' ? t.staff.uploadFromDevice : t.staff.importFromCloud}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() =>
                        setAssets((prev) => {
                          const next = { ...prev };
                          delete next[id];
                          return next;
                        })
                      }
                      title={t.staff.clearAsset}
                      className="rounded-lg p-1.5 text-zinc-400 hover:bg-white/10 hover:text-rose-300 cursor-pointer"
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </div>
                )}

                {id === 'exterior' && isOwner && (
                  <div className="flex items-start gap-2 rounded-xl border border-white/10 bg-zinc-900/60 px-3 py-2 text-[11px] text-zinc-400">
                    <Terminal className="h-3.5 w-3.5 shrink-0 text-amber-400 mt-0.5" />
                    <code className="break-all text-zinc-300">{t.staff.videoCliTip}</code>
                  </div>
                )}
              </div>

              {/* Dual Source Controls: Device Upload + Google Drive / Cloud Link */}
              <div className="space-y-2 pt-2 border-t border-white/10">
                <div className="flex flex-wrap items-center gap-2">
                  <label className="inline-flex items-center gap-1.5 rounded-xl border border-white/15 bg-zinc-900 px-3 py-2 text-xs font-semibold text-zinc-100 hover:border-amber-400/60 cursor-pointer transition">
                    <Upload className="h-3.5 w-3.5 text-amber-400" />
                    {t.staff.uploadFromDevice}
                    <input
                      type="file"
                      accept="image/*"
                      multiple={multiple}
                      onChange={(e) => handleDeviceUpload(id, e.target.files)}
                      className="hidden"
                    />
                  </label>

                  {(hasGoogleCreds || isOwner) && (
                    <button
                      type="button"
                      disabled={pickingCat === id}
                      onClick={() => handleGooglePickerClick(id)}
                      className="inline-flex items-center gap-1.5 rounded-xl border border-white/10 bg-zinc-900/70 px-3 py-2 text-xs font-medium text-zinc-300 hover:border-sky-400/50 hover:text-white disabled:opacity-50 cursor-pointer transition"
                    >
                      <HardDrive className="h-3.5 w-3.5 text-sky-400" />
                      {t.staff.googlePickerBtn}
                    </button>
                  )}
                </div>

                {/* Direct Google Drive / Dropbox / Cloud URL Input */}
                <div className="flex items-start gap-1.5">
                  <div className="relative flex-1">
                    <Cloud className="pointer-events-none absolute left-2.5 top-2.5 h-3.5 w-3.5 text-zinc-500" />
                    {id === 'exterior' ? (
                      <textarea
                        rows={2}
                        value={cloudInputs[id] ?? ''}
                        onChange={(e) =>
                          setCloudInputs((prev) => ({ ...prev, [id]: e.target.value }))
                        }
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' && !e.shiftKey) {
                            e.preventDefault();
                            handleCloudAttach(id);
                          }
                        }}
                        placeholder={t.staff.cloudPlaceholder}
                        className="w-full rounded-xl border border-white/10 bg-zinc-900/90 py-1.5 pl-8 pr-2.5 text-xs text-white placeholder:text-zinc-500 focus:border-amber-400 focus:outline-none"
                      />
                    ) : (
                      <input
                        type="url"
                        value={cloudInputs[id] ?? ''}
                        onChange={(e) =>
                          setCloudInputs((prev) => ({ ...prev, [id]: e.target.value }))
                        }
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            handleCloudAttach(id);
                          }
                        }}
                        placeholder={t.staff.cloudPlaceholder}
                        className="w-full rounded-xl border border-white/10 bg-zinc-900/90 py-1.5 pl-8 pr-2.5 text-xs text-white placeholder:text-zinc-500 focus:border-amber-400 focus:outline-none"
                      />
                    )}
                  </div>
                  <button
                    type="button"
                    onClick={() => handleCloudAttach(id)}
                    className="inline-flex items-center gap-1 rounded-xl bg-zinc-800 px-3 py-1.5 text-xs font-semibold text-zinc-100 hover:bg-amber-400 hover:text-zinc-950 transition cursor-pointer"
                  >
                    <LinkIcon className="h-3.5 w-3.5" />
                    {t.staff.importUrlBtn}
                  </button>
                </div>

                {id === 'exterior' && (
                  <p className="text-[11px] text-zinc-500">{t.staff.googlePickerMultiHint}</p>
                )}

                {err && <p className="text-[11px] text-rose-400">{err}</p>}
              </div>
            </div>
          );
        })}
      </div>

      {showPickerHint && isOwner && !hasGoogleCreds && (
        <div className="rounded-2xl border border-sky-400/30 bg-sky-950/30 px-4 py-3 text-xs text-sky-200">
          {t.staff.googlePickerHint}
        </div>
      )}
    </div>
  );
};
