import React, { useCallback, useEffect, useRef, useState } from 'react';
import JSZip from 'jszip';
import {
  AlertCircle,
  ArrowLeft,
  CheckCircle2,
  Cloud,
  Download,
  HardDrive,
  Link as LinkIcon,
  Loader2,
  PlusCircle,
  RotateCcw,
  Sparkles,
  Trash2,
  Upload,
} from 'lucide-react';
import {
  isOwnerRole,
  type CarConfig,
  type EnvironmentalBadge,
  type ExteriorHotspot,
} from '../types/car';
import { DgtSticker } from './DgtSticker';
import { useI18n } from '../i18n/I18nContext';
import {
  analyzeUploadedCarPhotos,
  type AiProposalField,
  type AiVehicleProposal,
} from '../utils/aiDraftAnalyzer';
import {
  findFieldsToTranslate,
  mergeLocalizedSpecs,
  translateVehicleSpecs,
  type BilingualSpecsState,
  type TranslatableFieldKey,
} from '../utils/specTranslator';
import { normalizeCloudImageUrl, normalizeCloudImageUrls } from '../utils/cloudImport';
import { clearGoogleDriveTokenCache, openGoogleDrivePicker } from '../utils/googleDrivePicker';
import {
  processImageForShowroom,
  revokeBlobUrls,
  revokeProcessedImageVariants,
  uploadBlobToR2,
  type ProcessedImageVariants,
} from '../utils/imageProcessor';
import { DealerSaaSPanel, type DealerSessionResponse } from './DealerSaaSPanel';

type ChecklistCategoryId = 'exterior' | 'interior' | 'engine' | 'trunk' | 'wheel' | 'condition';

interface UploadedAsset {
  source: 'device' | 'cloud';
  label: string;
  urls: string[];
  mobileUrls?: string[];
  previewUrls?: Array<string | undefined>;
  previewUrl?: string;
  files?: File[];
  desktopBlobs?: Blob[];
  mimeType?: string;
  detectedInteriorMode?: 'panorama' | 'cabin-views';
}

interface FailedUploadBatch {
  files: File[];
  source: 'device' | 'cloud';
  failedIndex: number;
  completedCount: number;
}

interface CachedR2Frame {
  desktop: string;
  mobile?: string;
  preview?: string;
  mimeType?: string;
  desktopBlob?: Blob;
  detectedInteriorMode?: 'panorama' | 'cabin-views';
  totalKb: number;
}

interface WorkerUploadStudioProps {
  onAddCar: (car: CarConfig) => void;
  onInventoryChanged?: () => void;
  onExit: () => void;
}

const CHECKLIST_ORDER: { id: ChecklistCategoryId; required: boolean; multiple?: boolean }[] = [
  { id: 'exterior', required: true, multiple: true },
  { id: 'interior', required: true, multiple: true },
  { id: 'engine', required: true },
  { id: 'trunk', required: true },
  { id: 'wheel', required: true },
  { id: 'condition', required: false },
];

const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;

function isAbortError(err: unknown): boolean {
  return err instanceof Error && err.name === 'AbortError';
}

async function readJsonSafe<T>(res: Response): Promise<T | null> {
  const ct = res.headers?.get?.('content-type') ?? '';
  if (ct && !ct.toLowerCase().includes('application/json')) {
    return null;
  }
  try {
    return (await res.json()) as T;
  } catch {
    return null;
  }
}

function getFileSignature(index: number, file: File): string {
  return `${index}:${file.name}:${file.size}:${file.lastModified}`;
}

function extForMime(mime?: string, fallbackFile?: File): string {
  if (mime === 'image/webp') return 'webp';
  if (mime === 'image/png') return 'png';
  if (mime === 'image/jpeg') return 'jpg';
  const ext = fallbackFile?.name.split('.').pop()?.toLowerCase();
  if (ext && /^(webp|jpe?g|png)$/.test(ext)) {
    return ext === 'jpeg' ? 'jpg' : ext;
  }
  return 'jpg';
}

function getEnvGoogleConfig(): { apiKey: string; clientId: string } {
  return {
    apiKey: import.meta.env.VITE_GOOGLE_API_KEY ?? '',
    clientId: import.meta.env.VITE_GOOGLE_CLIENT_ID ?? '',
  };
}

function collectAssetUrls(asset?: UploadedAsset): string[] {
  if (!asset) return [];
  return [
    ...asset.urls,
    ...(asset.mobileUrls ?? []),
    ...(asset.previewUrls ?? []),
    asset.previewUrl,
  ].filter((u): u is string => typeof u === 'string' && u.startsWith('blob:'));
}

function carHasBlobUrls(car: CarConfig): boolean {
  const candidates: Array<string | undefined> = [
    car.heroFrame,
    car.exterior.previewFrameUrl,
    ...(car.exterior.frameUrls ?? []),
    ...(car.exterior.mobileFrameUrls ?? []),
    car.interior.panoramaUrl,
    ...(car.interior.views?.map((v) => v.url) ?? []),
    ...car.hotspots.map((hs) => hs.image),
  ];
  return candidates.some((u) => typeof u === 'string' && u.startsWith('blob:'));
}

export const WorkerUploadStudio: React.FC<WorkerUploadStudioProps> = ({
  onAddCar,
  onInventoryChanged,
  onExit,
}) => {
  const { t, locale } = useI18n();

  // Vehicle metadata fields (including Car Color in EN & ES + swatch)
  const [make, setMake] = useState('');
  const [model, setModel] = useState('');
  const [yearStr, setYearStr] = useState('');
  const [priceEurStr, setPriceEurStr] = useState('');
  const [financedPriceEurStr, setFinancedPriceEurStr] = useState('');
  const [environmentalBadge, setEnvironmentalBadge] = useState<EnvironmentalBadge>('NONE');
  const [mileageKmStr, setMileageKmStr] = useState('');
  const [powerHpStr, setPowerHpStr] = useState('');
  const [colorEn, setColorEn] = useState('');
  const [colorEs, setColorEs] = useState('');
  const [colorHex, setColorHex] = useState('#9CA3AF');
  const [fuelEn, setFuelEn] = useState('');
  const [fuelEs, setFuelEs] = useState('');
  const [transmissionEn, setTransmissionEn] = useState('');
  const [transmissionEs, setTransmissionEs] = useState('');
  const [location, setLocation] = useState('');
  const [summaryEn, setSummaryEn] = useState('');
  const [summaryEs, setSummaryEs] = useState('');

  const [assets, setAssets] = useState<Partial<Record<ChecklistCategoryId, UploadedAsset>>>({});
  const [cloudInputs, setCloudInputs] = useState<Partial<Record<ChecklistCategoryId, string>>>({});
  const [cloudErrors, setCloudErrors] = useState<Partial<Record<ChecklistCategoryId, string>>>({});
  const [failedBatches, setFailedBatches] = useState<
    Partial<Record<ChecklistCategoryId, FailedUploadBatch>>
  >({});
  const [showPickerHint, setShowPickerHint] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [publishing, setPublishing] = useState(false);
  const [processingCats, setProcessingCats] = useState<Partial<Record<ChecklistCategoryId, boolean>>>(
    {},
  );
  const [pickingCat, setPickingCat] = useState<ChecklistCategoryId | null>(null);
  const [authSession, setAuthSession] = useState<DealerSessionResponse | null>(null);
  const [refreshTrigger, setRefreshTrigger] = useState(0);
  const [publishError, setPublishError] = useState<string | null>(null);
  const [googleConfig, setGoogleConfig] = useState<{ apiKey: string; clientId: string }>(
    getEnvGoogleConfig,
  );
  const [aiAnalyzing, setAiAnalyzing] = useState(false);
  const [aiFilledFields, setAiFilledFields] = useState<AiProposalField[]>([]);
  const [aiError, setAiError] = useState<string | null>(null);
  const [aiNothingDetected, setAiNothingDetected] = useState(false);

  // Lifecycle, cancellation & memory management refs
  const mountedRef = useRef(true);
  const assetsRef = useRef(assets);
  assetsRef.current = assets;
  const publishedBlobUrlsRef = useRef<Set<string>>(new Set());
  const categoryControllersRef = useRef<Partial<Record<ChecklistCategoryId, AbortController>>>({});
  const pickerControllerRef = useRef<AbortController | null>(null);
  const publishControllerRef = useRef<AbortController | null>(null);
  const aiControllerRef = useRef<AbortController | null>(null);
  const touchedFieldsRef = useRef<Set<AiProposalField>>(new Set());
  const dirtyTranslationFieldsRef = useRef<Set<TranslatableFieldKey>>(new Set());
  const lastAiSignatureRef = useRef<string>('');
  const r2BatchCacheRef = useRef<Partial<Record<ChecklistCategoryId, Map<string, CachedR2Frame>>>>(
    {},
  );
  const pickingRef = useRef(false);
  const publishingRef = useRef(false);
  const exportingRef = useRef(false);

  const cloudTenant = authSession?.tenant ?? null;
  // Strictly require an authenticated owner role for owner-only tools (ZIP/CLI/setup hints)
  const isOwner = isOwnerRole(authSession?.user.role);
  const hasGoogleCreds = Boolean(googleConfig.apiKey && googleConfig.clientId);
  const isAnyProcessing = Object.values(processingCats).some(Boolean);
  const hasAnalyzableBlobs = CHECKLIST_ORDER.some(
    ({ id }) => (assets[id]?.desktopBlobs?.length ?? 0) > 0,
  );

  const markFieldTouched = useCallback((field: AiProposalField) => {
    touchedFieldsRef.current.add(field);
  }, []);

  const revokeUnusedAssetUrls = useCallback((asset?: UploadedAsset) => {
    const urls = collectAssetUrls(asset).filter((u) => !publishedBlobUrlsRef.current.has(u));
    revokeBlobUrls(urls);
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    const categoryControllers = categoryControllersRef.current;
    return () => {
      mountedRef.current = false;
      for (const ctrl of Object.values(categoryControllers)) {
        ctrl?.abort();
      }
      pickerControllerRef.current?.abort();
      publishControllerRef.current?.abort();
      aiControllerRef.current?.abort();

      for (const catAsset of Object.values(assetsRef.current)) {
        revokeUnusedAssetUrls(catAsset);
      }
    };
  }, [revokeUnusedAssetUrls]);

  const applyAiProposal = useCallback((proposal: AiVehicleProposal, forceOverride: boolean) => {
    const filled: AiProposalField[] = [];
    const shouldApply = (field: AiProposalField) =>
      forceOverride || !touchedFieldsRef.current.has(field);

    if (proposal.make !== null && shouldApply('make')) {
      setMake(proposal.make);
      touchedFieldsRef.current.delete('make');
      filled.push('make');
    }
    if (proposal.model !== null && shouldApply('model')) {
      setModel(proposal.model);
      touchedFieldsRef.current.delete('model');
      filled.push('model');
    }
    if (proposal.year !== null && shouldApply('year')) {
      setYearStr(String(proposal.year));
      touchedFieldsRef.current.delete('year');
      filled.push('year');
    }
    if (proposal.mileageKm !== null && shouldApply('mileageKm')) {
      setMileageKmStr(String(proposal.mileageKm));
      touchedFieldsRef.current.delete('mileageKm');
      filled.push('mileageKm');
    }
    if (proposal.powerHp !== null && shouldApply('powerHp')) {
      setPowerHpStr(String(proposal.powerHp));
      touchedFieldsRef.current.delete('powerHp');
      filled.push('powerHp');
    }
    if (proposal.colorEn !== null && shouldApply('colorEn')) {
      setColorEn(proposal.colorEn);
      touchedFieldsRef.current.delete('colorEn');
      filled.push('colorEn');
    }
    if (proposal.colorEs !== null && shouldApply('colorEs')) {
      setColorEs(proposal.colorEs);
      touchedFieldsRef.current.delete('colorEs');
      filled.push('colorEs');
    }
    if (proposal.colorHex !== null && HEX_COLOR_RE.test(proposal.colorHex) && shouldApply('colorHex')) {
      setColorHex(proposal.colorHex);
      touchedFieldsRef.current.delete('colorHex');
      filled.push('colorHex');
    }
    if (proposal.fuelEn !== null && shouldApply('fuelEn')) {
      setFuelEn(proposal.fuelEn);
      touchedFieldsRef.current.delete('fuelEn');
      filled.push('fuelEn');
    }
    if (proposal.fuelEs !== null && shouldApply('fuelEs')) {
      setFuelEs(proposal.fuelEs);
      touchedFieldsRef.current.delete('fuelEs');
      filled.push('fuelEs');
    }
    if (proposal.transmissionEn !== null && shouldApply('transmissionEn')) {
      setTransmissionEn(proposal.transmissionEn);
      touchedFieldsRef.current.delete('transmissionEn');
      filled.push('transmissionEn');
    }
    if (proposal.transmissionEs !== null && shouldApply('transmissionEs')) {
      setTransmissionEs(proposal.transmissionEs);
      touchedFieldsRef.current.delete('transmissionEs');
      filled.push('transmissionEs');
    }
    if (proposal.summaryEn !== null && shouldApply('summaryEn')) {
      setSummaryEn(proposal.summaryEn);
      touchedFieldsRef.current.delete('summaryEn');
      filled.push('summaryEn');
    }
    if (proposal.summaryEs !== null && shouldApply('summaryEs')) {
      setSummaryEs(proposal.summaryEs);
      touchedFieldsRef.current.delete('summaryEs');
      filled.push('summaryEs');
    }
    return filled;
  }, []);

  const runAiAutoFill = useCallback(
    async (forceOverride = false) => {
      if (!authSession) return;
      const byCategory: Partial<Record<ChecklistCategoryId, Blob[]>> = {};
      for (const { id } of CHECKLIST_ORDER) {
        const blobs = assetsRef.current[id]?.desktopBlobs;
        if (blobs && blobs.length > 0) {
          byCategory[id] = blobs;
        }
      }
      if (Object.keys(byCategory).length === 0) return;

      aiControllerRef.current?.abort();
      const controller = new AbortController();
      aiControllerRef.current = controller;

      setAiAnalyzing(true);
      setAiError(null);
      setAiNothingDetected(false);

      try {
        const result = await analyzeUploadedCarPhotos(byCategory, controller.signal);
        if (controller.signal.aborted || !mountedRef.current) return;
        const filled = applyAiProposal(result.proposal, forceOverride);
        setAiFilledFields(filled);
        setAiNothingDetected(filled.length === 0);
      } catch (err) {
        if (isAbortError(err) || controller.signal.aborted || !mountedRef.current) return;
        setAiError(
          err instanceof Error
            ? err.message
            : locale === 'es-ES'
              ? 'No se pudieron analizar las fotos con IA.'
              : 'Could not analyze photos with AI.',
        );
      } finally {
        if (aiControllerRef.current === controller) {
          aiControllerRef.current = null;
        }
        if (mountedRef.current) {
          setAiAnalyzing(false);
        }
      }
    },
    [applyAiProposal, authSession, locale],
  );

  // Automatically analyze newly uploaded photos once processing settles (debounced).
  useEffect(() => {
    if (!authSession || isAnyProcessing) return;
    const sigParts: string[] = [];
    for (const { id } of CHECKLIST_ORDER) {
      const a = assets[id];
      if (a?.desktopBlobs && a.desktopBlobs.length > 0) {
        sigParts.push(`${id}:${a.desktopBlobs.length}:${a.label}`);
      }
    }
    const sig = sigParts.join('|');
    if (!sig || sig === lastAiSignatureRef.current) return;

    const timer = window.setTimeout(() => {
      if (!mountedRef.current) return;
      lastAiSignatureRef.current = sig;
      void runAiAutoFill(false);
    }, 650);

    return () => {
      window.clearTimeout(timer);
    };
  }, [assets, authSession, isAnyProcessing, runAiAutoFill]);

  const handleAuthChange = useCallback((nextSession: DealerSessionResponse | null) => {
    setAuthSession(nextSession);
  }, []);

  useEffect(() => {
    if (!authSession) {
      setGoogleConfig(getEnvGoogleConfig());
      setShowPickerHint(false);
      r2BatchCacheRef.current = {};
      setFailedBatches({});
      clearGoogleDriveTokenCache();
      return;
    }

    const controller = new AbortController();
    fetch('/api/dealer/config', { credentials: 'include', signal: controller.signal })
      .then(async (res) => {
        if (!res.ok) return null;
        return readJsonSafe<{ googleApiKey?: string; googleClientId?: string }>(res);
      })
      .then((data) => {
        if (controller.signal.aborted || !mountedRef.current || !data) return;
        const envCfg = getEnvGoogleConfig();
        setGoogleConfig({
          apiKey: data.googleApiKey?.trim() || envCfg.apiKey,
          clientId: data.googleClientId?.trim() || envCfg.clientId,
        });
      })
      .catch(() => {});

    return () => {
      controller.abort();
    };
  }, [authSession?.user.id]);

  const requiredCats = CHECKLIST_ORDER.filter((c) => c.required);
  const completedRequired = requiredCats.filter((c) => Boolean(assets[c.id])).length;
  const missingCount = requiredCats.length - completedRequired;
  const progressPct = Math.round((completedRequired / requiredCats.length) * 100);

  const buildDraftSlug = () => {
    const base = `${make}-${model}`
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/(^-|-$)/g, '');
    return base || 'showroom-vehicle';
  };

  const processUploadedFiles = async (
    catId: ChecklistCategoryId,
    files: File[],
    source: 'device' | 'cloud',
    isRetry = false,
  ) => {
    if (files.length === 0) return;

    categoryControllersRef.current[catId]?.abort();
    const controller = new AbortController();
    categoryControllersRef.current[catId] = controller;

    if (!isRetry) {
      r2BatchCacheRef.current[catId] = new Map();
    } else if (!r2BatchCacheRef.current[catId]) {
      r2BatchCacheRef.current[catId] = new Map();
    }

    setProcessingCats((prev) => ({ ...prev, [catId]: true }));
    setCloudErrors((prev) => ({ ...prev, [catId]: undefined }));
    setFailedBatches((prev) => ({ ...prev, [catId]: undefined }));

    const createdVariants: ProcessedImageVariants[] = [];
    const sortedFiles = [...files].sort((a, b) => a.name.localeCompare(b.name));
    const role = catId === 'exterior' ? 'exterior' : catId === 'interior' ? 'interior' : 'detail';
    const draftCarId = buildDraftSlug();
    const batchCache = r2BatchCacheRef.current[catId]!;

    const desktopUrls: string[] = [];
    const mobileUrls: string[] = [];
    const previewUrls: Array<string | undefined> = [];
    const desktopBlobs: Blob[] = [];
    const forceRectilinearInterior = catId === 'interior' && sortedFiles.length > 1;
    let resolvedMimeType: string | undefined;
    let detectedInteriorMode: 'panorama' | 'cabin-views' | undefined = forceRectilinearInterior
      ? 'cabin-views'
      : undefined;
    let totalOptimizedKb = 0;
    let currentFrameIndex = 0;

    try {
      for (let i = 0; i < sortedFiles.length; i++) {
        currentFrameIndex = i;
        if (controller.signal.aborted) {
          throw new DOMException('Upload aborted', 'AbortError');
        }

        const file = sortedFiles[i];
        const sig = getFileSignature(i, file);
        const cached = batchCache.get(sig);

        if (cloudTenant && cached) {
          desktopUrls.push(cached.desktop);
          if (cached.mobile) mobileUrls.push(cached.mobile);
          previewUrls.push(cached.preview);
          if (cached.desktopBlob) desktopBlobs.push(cached.desktopBlob);
          if (cached.mimeType && !resolvedMimeType) resolvedMimeType = cached.mimeType;
          if (cached.detectedInteriorMode && !detectedInteriorMode) {
            detectedInteriorMode = cached.detectedInteriorMode;
          }
          totalOptimizedKb += cached.totalKb;
          continue;
        }

        const processed = await processImageForShowroom(
          file,
          role,
          catId === 'exterior',
          controller.signal,
          forceRectilinearInterior,
        );
        createdVariants.push(processed);

        const frameKb = Math.round(processed.desktopBytes / 1024);
        totalOptimizedKb += frameKb;
        if (!resolvedMimeType) resolvedMimeType = processed.mimeType;
        if (processed.detectedInteriorMode && !detectedInteriorMode) {
          detectedInteriorMode = processed.detectedInteriorMode;
        }
        desktopBlobs.push(processed.desktopBlob);

        let finalDesktop = processed.desktopUrl;
        let finalMobile = processed.mobileUrl;
        let finalPreview = processed.previewUrl;

        if (cloudTenant) {
          const uploadExt = processed.mimeType === 'image/jpeg' ? 'jpg' : 'webp';
          const r2Desktop = await uploadBlobToR2(
            processed.desktopBlob,
            draftCarId,
            `${catId}-${i + 1}-desktop.${uploadExt}`,
            { signal: controller.signal, throwOnError: true },
          );
          if (r2Desktop) {
            revokeBlobUrls([processed.desktopUrl]);
            finalDesktop = r2Desktop;

            if (processed.mobileBlob) {
              const r2Mobile = await uploadBlobToR2(
                processed.mobileBlob,
                draftCarId,
                `${catId}-${i + 1}-mobile.${uploadExt}`,
                { signal: controller.signal, throwOnError: true },
              );
              if (r2Mobile) {
                revokeBlobUrls([processed.mobileUrl]);
                finalMobile = r2Mobile;
              }
            }

            if (processed.previewBlob) {
              const r2Preview = await uploadBlobToR2(
                processed.previewBlob,
                draftCarId,
                `${catId}-${i + 1}-preview.${uploadExt}`,
                { signal: controller.signal, throwOnError: true },
              );
              if (r2Preview) {
                revokeBlobUrls([processed.previewUrl]);
                finalPreview = r2Preview;
              }
            }

            batchCache.set(sig, {
              desktop: finalDesktop,
              mobile: finalMobile,
              preview: finalPreview,
              mimeType: processed.mimeType,
              desktopBlob: processed.desktopBlob,
              detectedInteriorMode: processed.detectedInteriorMode,
              totalKb: frameKb,
            });
          }
        }

        desktopUrls.push(finalDesktop);
        if (finalMobile) mobileUrls.push(finalMobile);
        previewUrls.push(finalPreview);
      }

      if (controller.signal.aborted || !mountedRef.current) {
        for (const variant of createdVariants) {
          revokeProcessedImageVariants(variant);
        }
        return;
      }

      delete r2BatchCacheRef.current[catId];

      const label =
        sortedFiles.length === 1
          ? `${sortedFiles[0].name} → ${resolvedMimeType === 'image/jpeg' ? 'JPEG' : 'WebP'} (${Math.max(1, totalOptimizedKb)} KB)`
          : `${sortedFiles.length} ${resolvedMimeType === 'image/jpeg' ? 'JPEG' : 'WebP'} frames (${Math.max(1, totalOptimizedKb)} KB total)`;

      const nextAsset: UploadedAsset = {
        source,
        label,
        urls: desktopUrls,
        mobileUrls: mobileUrls.length > 0 ? mobileUrls : undefined,
        previewUrls: previewUrls.some(Boolean) ? previewUrls : undefined,
        previewUrl: previewUrls[0],
        files: sortedFiles,
        desktopBlobs,
        mimeType: resolvedMimeType,
        detectedInteriorMode: catId === 'interior' ? detectedInteriorMode : undefined,
      };

      setAssets((prev) => {
        const previousAsset = prev[catId];
        if (previousAsset) {
          revokeUnusedAssetUrls(previousAsset);
        }
        return {
          ...prev,
          [catId]: nextAsset,
        };
      });
    } catch (err) {
      for (const variant of createdVariants) {
        revokeProcessedImageVariants(variant);
      }
      if (isAbortError(err) || controller.signal.aborted || !mountedRef.current) {
        return;
      }

      const baseMsg = err instanceof Error ? err.message : 'Image optimization failed.';
      if (cloudTenant && sortedFiles.length > 1) {
        const completedCount = batchCache.size;
        setFailedBatches((prev) => ({
          ...prev,
          [catId]: {
            files: sortedFiles,
            source,
            failedIndex: currentFrameIndex,
            completedCount,
          },
        }));
        const detail =
          locale === 'es-ES'
            ? `Error en el fotograma ${currentFrameIndex + 1}/${sortedFiles.length} (${completedCount} guardado(s)). ${baseMsg}`
            : `Failed on frame ${currentFrameIndex + 1}/${sortedFiles.length} (${completedCount} saved). ${baseMsg}`;
        setCloudErrors((prev) => ({ ...prev, [catId]: detail }));
      } else {
        setCloudErrors((prev) => ({ ...prev, [catId]: baseMsg }));
      }
    } finally {
      if (categoryControllersRef.current[catId] === controller) {
        delete categoryControllersRef.current[catId];
      }
      if (mountedRef.current) {
        setProcessingCats((prev) => ({ ...prev, [catId]: false }));
      }
    }
  };

  const handleDeviceUpload = async (catId: ChecklistCategoryId, fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return;
    await processUploadedFiles(catId, Array.from(fileList), 'device');
  };

  const handleRetryFailedUpload = async (catId: ChecklistCategoryId) => {
    const failed = failedBatches[catId];
    if (!failed || processingCats[catId] || pickingCat) return;
    await processUploadedFiles(catId, failed.files, failed.source, true);
  };

  const handleCloudAttach = (catId: ChecklistCategoryId) => {
    if (processingCats[catId] || pickingCat === catId) return;
    const raw = (cloudInputs[catId] ?? '').trim();

    if (catId === 'exterior' || catId === 'interior') {
      const normalizedList = normalizeCloudImageUrls(raw);
      if (normalizedList.length === 0) {
        setCloudErrors((prev) => ({
          ...prev,
          [catId]:
            locale === 'es-ES'
              ? 'URL no válida. Pega enlace(s) de Google Drive o URL(s) HTTPS de imagen.'
              : 'Invalid URL. Paste Google Drive share link(s) or HTTPS image URL(s).',
        }));
        return;
      }

      const label =
        normalizedList.length === 1
          ? normalizedList[0].label
          : `${normalizedList.length} Google Drive / Cloud ${catId === 'interior' ? 'cabin photos' : 'frames'}`;

      delete r2BatchCacheRef.current[catId];
      setFailedBatches((prev) => ({ ...prev, [catId]: undefined }));
      setAssets((prev) => {
        if (prev[catId]) revokeUnusedAssetUrls(prev[catId]);
        return {
          ...prev,
          [catId]: {
            source: 'cloud',
            label,
            urls: normalizedList.map((item) => item.resolvedUrl),
            detectedInteriorMode:
              catId === 'interior' && normalizedList.length > 1 ? 'cabin-views' : undefined,
          },
        };
      });
      setCloudInputs((prev) => ({ ...prev, [catId]: '' }));
      setCloudErrors((prev) => ({ ...prev, [catId]: undefined }));
      return;
    }

    const normalized = normalizeCloudImageUrl(raw);
    if (!normalized) {
      setCloudErrors((prev) => ({
        ...prev,
        [catId]:
          locale === 'es-ES'
            ? 'URL no válida. Pega un enlace de Google Drive o URL HTTPS de imagen.'
            : 'Invalid URL. Paste a Google Drive share link or HTTPS image URL.',
      }));
      return;
    }

    delete r2BatchCacheRef.current[catId];
    setFailedBatches((prev) => ({ ...prev, [catId]: undefined }));
    setAssets((prev) => {
      if (prev[catId]) revokeUnusedAssetUrls(prev[catId]);
      return {
        ...prev,
        [catId]: {
          source: 'cloud',
          label: normalized.label,
          urls: [normalized.resolvedUrl],
        },
      };
    });
    setCloudInputs((prev) => ({ ...prev, [catId]: '' }));
    setCloudErrors((prev) => ({ ...prev, [catId]: undefined }));
  };

  const handleGooglePickerClick = async (catId: ChecklistCategoryId) => {
    if (pickingRef.current || processingCats[catId]) return;

    if (!hasGoogleCreds) {
      if (isOwner) {
        setShowPickerHint(true);
      }
      return;
    }

    pickingRef.current = true;
    pickerControllerRef.current?.abort();
    const controller = new AbortController();
    pickerControllerRef.current = controller;

    setShowPickerHint(false);
    setPickingCat(catId);
    setCloudErrors((prev) => ({ ...prev, [catId]: undefined }));

    try {
      const files = await openGoogleDrivePicker({
        apiKey: googleConfig.apiKey,
        clientId: googleConfig.clientId,
        multiple: catId === 'exterior' || catId === 'interior',
        locale,
        signal: controller.signal,
      });
      if (controller.signal.aborted || !mountedRef.current) return;
      if (files.length > 0) {
        await processUploadedFiles(catId, files, 'cloud');
      }
    } catch (err) {
      if (isAbortError(err) || controller.signal.aborted || !mountedRef.current) return;
      setCloudErrors((prev) => ({
        ...prev,
        [catId]: err instanceof Error ? err.message : 'Unable to pick files from Google Drive.',
      }));
    } finally {
      if (pickerControllerRef.current === controller) {
        pickerControllerRef.current = null;
      }
      pickingRef.current = false;
      if (mountedRef.current) {
        setPickingCat(null);
      }
    }
  };

  const handleClearCategory = (catId: ChecklistCategoryId) => {
    if (publishingRef.current) return;
    categoryControllersRef.current[catId]?.abort();
    delete categoryControllersRef.current[catId];
    if (pickingCat === catId) {
      pickerControllerRef.current?.abort();
    }
    delete r2BatchCacheRef.current[catId];
    setFailedBatches((prev) => ({ ...prev, [catId]: undefined }));
    setCloudErrors((prev) => ({ ...prev, [catId]: undefined }));
    setAssets((prev) => {
      if (prev[catId]) {
        revokeUnusedAssetUrls(prev[catId]);
      }
      const next = { ...prev };
      delete next[catId];
      return next;
    });
  };

  const parseValidatedSpecs = (): {
    make: string;
    model: string;
    year: number;
    priceEur: number;
    mileageKm: number;
    powerHp: number;
    colorHex: string;
  } | null => {
    const cleanMake = make.trim();
    const cleanModel = model.trim();
    const rawYear = yearStr.trim();
    const rawPrice = priceEurStr.trim();
    const rawMileage = mileageKmStr.trim();
    const rawPower = powerHpStr.trim();
    const parsedYear = rawYear ? Math.round(Number(rawYear)) : Number.NaN;
    const parsedPrice = rawPrice ? Math.round(Number(rawPrice)) : Number.NaN;
    const parsedMileage = rawMileage ? Math.round(Number(rawMileage)) : Number.NaN;
    const parsedPower = rawPower ? Math.round(Number(rawPower)) : Number.NaN;

    if (!cleanMake || !cleanModel) {
      setPublishError(
        locale === 'es-ES'
          ? 'Indica la marca y el modelo del vehículo antes de publicarlo.'
          : 'Vehicle make and model are required before publishing.',
      );
      return null;
    }

    if (!Number.isFinite(parsedYear) || parsedYear < 1900 || parsedYear > 2100) {
      setPublishError(
        locale === 'es-ES'
          ? 'Introduce un año válido entre 1900 y 2100.'
          : 'Please enter a valid year between 1900 and 2100.',
      );
      return null;
    }

    if (
      !Number.isFinite(parsedPrice) ||
      parsedPrice < 0 ||
      !Number.isFinite(parsedMileage) ||
      parsedMileage < 0 ||
      !Number.isFinite(parsedPower) ||
      parsedPower < 0
    ) {
      setPublishError(
        locale === 'es-ES'
          ? 'Precio, kilometraje y potencia deben ser valores numéricos no negativos.'
          : 'Price, mileage, and power must be valid non-negative numbers.',
      );
      return null;
    }

    return {
      make: cleanMake,
      model: cleanModel,
      year: parsedYear,
      priceEur: parsedPrice,
      mileageKm: parsedMileage,
      powerHp: parsedPower,
      colorHex: HEX_COLOR_RE.test(colorHex) ? colorHex : '#9CA3AF',
    };
  };

  const buildCarConfig = (
    overrideAssets?: Partial<Record<ChecklistCategoryId, UploadedAsset>>,
    validatedSpecs?: ReturnType<typeof parseValidatedSpecs>,
    bilingualOverride?: BilingualSpecsState,
  ): CarConfig => {
    const sourceAssets = overrideAssets ?? assets;
    const bilingual: BilingualSpecsState = bilingualOverride ?? {
      colorEn,
      colorEs,
      fuelEn,
      fuelEs,
      transmissionEn,
      transmissionEs,
      summaryEn,
      summaryEs,
    };
    const specs = validatedSpecs ?? {
      make: make.trim() || 'Custom',
      model: model.trim() || 'Vehicle',
      year: Math.round(Number(yearStr)) || 2025,
      priceEur: Math.max(0, Math.round(Number(priceEurStr)) || 0),
      mileageKm: Math.max(0, Math.round(Number(mileageKmStr)) || 0),
      powerHp: Math.max(0, Math.round(Number(powerHpStr)) || 0),
      colorHex: HEX_COLOR_RE.test(colorHex) ? colorHex : '#9CA3AF',
    };

    const slug = `${specs.make}-${specs.model}-${Date.now()}`
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/(^-|-$)/g, '');

    const exteriorUrls = sourceAssets.exterior?.urls ?? [
      '/cars/audi-r8-v10-performance/exterior/frame_001.jpg',
    ];
    const heroFrame = exteriorUrls[0];
    const interiorUrls = sourceAssets.interior?.urls.length
      ? sourceAssets.interior.urls
      : ['/cars/audi-r8-v10-performance/interior/cabin_360.jpg'];
    const interiorUrl = interiorUrls[0];
    const useCabinViews =
      interiorUrls.length > 1 || sourceAssets.interior?.detectedInteriorMode === 'cabin-views';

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

    if (sourceAssets.engine?.urls[0]) {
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
        image: sourceAssets.engine.urls[0],
      });
    }
    if (sourceAssets.wheel?.urls[0]) {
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
        image: sourceAssets.wheel.urls[0],
      });
    }
    if (sourceAssets.trunk?.urls[0]) {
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
        image: sourceAssets.trunk.urls[0],
      });
    }
    if (sourceAssets.condition?.urls[0]) {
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
        image: sourceAssets.condition.urls[0],
      });
    }

    return {
      id: slug,
      make: specs.make,
      model: specs.model,
      year: specs.year,
      priceEur: specs.priceEur,
      ...(financedPriceEurStr.trim() && Number.isFinite(Number(financedPriceEurStr)) && Number(financedPriceEurStr) > 0
        ? { financedPriceEur: Math.round(Number(financedPriceEurStr)) }
        : {}),
      ...(environmentalBadge !== 'NONE' ? { environmentalBadge } : {}),
      mileageKm: specs.mileageKm,
      powerHp: specs.powerHp,
      color: {
        en: bilingual.colorEn.trim() || 'Metallic',
        'es-ES': bilingual.colorEs.trim() || 'Metalizado',
      },
      colorHex: specs.colorHex,
      fuel: { en: bilingual.fuelEn.trim(), 'es-ES': bilingual.fuelEs.trim() },
      transmission: {
        en: bilingual.transmissionEn.trim(),
        'es-ES': bilingual.transmissionEs.trim(),
      },
      location: location.trim() || 'España',
      summary: { en: bilingual.summaryEn.trim(), 'es-ES': bilingual.summaryEs.trim() },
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
        mobileFrameUrls: sourceAssets.exterior?.mobileUrls,
        previewFrameUrl: sourceAssets.exterior?.previewUrls?.[0] ?? sourceAssets.exterior?.previewUrl,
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
              en: 'Interior cabin view uploaded via Staff Portal.',
              'es-ES': 'Vista del habitáculo subida desde el Portal de Personal.',
            },
          },
        ],
        ...(useCabinViews
          ? {
              views: interiorUrls.map((url, idx) => ({
                id: `cabin-view-${idx + 1}`,
                url,
                label: {
                  en: `Cabin View ${idx + 1}`,
                  'es-ES': `Vista Interior ${idx + 1}`,
                },
              })),
            }
          : {}),
      },
      isLocalUpload: !cloudTenant,
    };
  };

  /**
   * Ensures any local blob: assets (for example uploaded before /api/auth/me completed)
   * are pushed to R2 before creating a cloud vehicle record in D1.
   */
  const syncPendingBlobsToR2 = async (
    signal: AbortSignal,
  ): Promise<Partial<Record<ChecklistCategoryId, UploadedAsset>>> => {
    const current = { ...assets };
    if (!cloudTenant) return current;

    const draftCarId = buildDraftSlug();
    for (const { id: catId } of CHECKLIST_ORDER) {
      const asset = current[catId];
      if (!asset) continue;
      const hasBlobUrls = asset.urls.some((u) => u.startsWith('blob:'));
      if (!hasBlobUrls || !asset.files || asset.files.length === 0) continue;

      const role = catId === 'exterior' ? 'exterior' : catId === 'interior' ? 'interior' : 'detail';
      const nextDesktopUrls: string[] = [];
      const nextMobileUrls: string[] = [];
      const nextPreviewUrls: Array<string | undefined> = [];

      for (let i = 0; i < asset.files.length; i++) {
        if (signal.aborted) {
          throw new DOMException('Publish aborted', 'AbortError');
        }

        const existingDesktop = asset.urls[i];
        const existingMobile = asset.mobileUrls?.[i];
        const existingPreview = asset.previewUrls?.[i] ?? (i === 0 ? asset.previewUrl : undefined);

        if (existingDesktop && !existingDesktop.startsWith('blob:')) {
          nextDesktopUrls.push(existingDesktop);
          if (existingMobile) nextMobileUrls.push(existingMobile);
          nextPreviewUrls.push(existingPreview);
          continue;
        }

        const processed = await processImageForShowroom(
          asset.files[i],
          role,
          catId === 'exterior',
          signal,
          catId === 'interior' && asset.files.length > 1,
        );
        try {
          const uploadExt = processed.mimeType === 'image/jpeg' ? 'jpg' : 'webp';
          const r2Desktop = await uploadBlobToR2(
            processed.desktopBlob,
            draftCarId,
            `${catId}-${i + 1}-desktop.${uploadExt}`,
            { signal, throwOnError: true },
          );
          if (!r2Desktop) {
            // R2 is not bound yet (local static/wrangler preview without R2)
            revokeProcessedImageVariants(processed);
            return current;
          }

          let finalMobile = existingMobile;
          if (processed.mobileBlob) {
            const r2Mobile = await uploadBlobToR2(
              processed.mobileBlob,
              draftCarId,
              `${catId}-${i + 1}-mobile.${uploadExt}`,
              { signal, throwOnError: true },
            );
            if (r2Mobile) finalMobile = r2Mobile;
          }

          let finalPreview = existingPreview;
          if (processed.previewBlob) {
            const r2Preview = await uploadBlobToR2(
              processed.previewBlob,
              draftCarId,
              `${catId}-${i + 1}-preview.${uploadExt}`,
              { signal, throwOnError: true },
            );
            if (r2Preview) finalPreview = r2Preview;
          }

          nextDesktopUrls.push(r2Desktop);
          if (finalMobile) nextMobileUrls.push(finalMobile);
          nextPreviewUrls.push(finalPreview);
        } finally {
          revokeProcessedImageVariants(processed);
        }
      }

      const syncedAsset: UploadedAsset = {
        ...asset,
        urls: nextDesktopUrls,
        mobileUrls: nextMobileUrls.length > 0 ? nextMobileUrls : undefined,
        previewUrls: nextPreviewUrls.some(Boolean) ? nextPreviewUrls : undefined,
        previewUrl: nextPreviewUrls[0],
      };
      current[catId] = syncedAsset;
      if (mountedRef.current) {
        setAssets((prev) => ({ ...prev, [catId]: syncedAsset }));
      }
      revokeUnusedAssetUrls(asset);
    }

    return current;
  };

  const resolveBilingualSpecs = async (signal?: AbortSignal): Promise<BilingualSpecsState> => {
    const current: BilingualSpecsState = {
      colorEn,
      colorEs,
      fuelEn,
      fuelEs,
      transmissionEn,
      transmissionEs,
      summaryEn,
      summaryEs,
    };
    const fieldsToTranslate = findFieldsToTranslate(
      current,
      locale,
      dirtyTranslationFieldsRef.current,
    );
    let translations: Partial<Record<TranslatableFieldKey, string>> = {};
    if (authSession && Object.keys(fieldsToTranslate).length > 0) {
      translations = await translateVehicleSpecs(locale, fieldsToTranslate, signal);
    }
    const merged = mergeLocalizedSpecs(current, locale, translations);
    if (mountedRef.current) {
      setColorEn(merged.colorEn);
      setColorEs(merged.colorEs);
      setFuelEn(merged.fuelEn);
      setFuelEs(merged.fuelEs);
      setTransmissionEn(merged.transmissionEn);
      setTransmissionEs(merged.transmissionEs);
      setSummaryEn(merged.summaryEn);
      setSummaryEs(merged.summaryEs);
      dirtyTranslationFieldsRef.current.clear();
    }
    return merged;
  };

  const handlePublishLive = async () => {
    if (publishingRef.current) return;
    if (
      !assets.exterior ||
      assets.exterior.urls.length === 0 ||
      isAnyProcessing ||
      pickingCat ||
      exportingRef.current
    ) {
      return;
    }

    setPublishError(null);
    const validatedSpecs = parseValidatedSpecs();
    if (!validatedSpecs) return;

    publishingRef.current = true;
    setPublishing(true);
    publishControllerRef.current?.abort();
    const controller = new AbortController();
    publishControllerRef.current = controller;

    try {
      const [syncedAssets, bilingualSpecs] = await Promise.all([
        syncPendingBlobsToR2(controller.signal),
        resolveBilingualSpecs(controller.signal),
      ]);
      if (controller.signal.aborted || !mountedRef.current) return;

      const newCar = buildCarConfig(syncedAssets, validatedSpecs, bilingualSpecs);

      if (cloudTenant) {
        if (carHasBlobUrls(newCar)) {
          setPublishError(
            locale === 'es-ES'
              ? 'El almacenamiento de medios en la nube (R2) no está disponible todavía para subir imágenes locales. Inténtalo de nuevo más tarde o usa enlaces HTTPS.'
              : 'Cloud media storage (R2) is not ready to store local images yet. Please try again later or attach HTTPS image links.',
          );
          return;
        }
        const res = await fetch('/api/dealer/cars', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          credentials: 'include',
          signal: controller.signal,
          body: JSON.stringify(newCar),
        });
        if (controller.signal.aborted || !mountedRef.current) return;

        if (!res.ok) {
          const err = await readJsonSafe<{ message?: string }>(res);
          setPublishError(
            err?.message || 'Unable to publish vehicle (check active slot limit).',
          );
          return;
        }
        setRefreshTrigger((v) => v + 1);
        onInventoryChanged?.();
      } else {
        // Preserve local blob: URLs handed off to the showroom so unmount cleanup does not break them
        for (const catAsset of Object.values(syncedAssets)) {
          for (const url of collectAssetUrls(catAsset)) {
            publishedBlobUrlsRef.current.add(url);
          }
        }
      }

      onAddCar(newCar);
    } catch (err) {
      if (isAbortError(err) || controller.signal.aborted || !mountedRef.current) return;
      setPublishError(
        err instanceof Error ? err.message : 'Unable to reach server to publish vehicle.',
      );
    } finally {
      if (publishControllerRef.current === controller) {
        publishControllerRef.current = null;
      }
      publishingRef.current = false;
      if (mountedRef.current) {
        setPublishing(false);
      }
    }
  };

  const handleExportZip = async () => {
    if (!isOwner || exportingRef.current || publishingRef.current || !assets.exterior) return;
    const validatedSpecs = parseValidatedSpecs();
    if (!validatedSpecs) return;

    exportingRef.current = true;
    setExporting(true);
    let zipUrl: string | null = null;
    try {
      const bilingualSpecs = await resolveBilingualSpecs();
      const car = buildCarConfig(undefined, validatedSpecs, bilingualSpecs);
      const zip = new JSZip();
      const root = zip.folder(car.id)!;

      const extAsset = assets.exterior;
      const extMime = extAsset?.mimeType;
      const extExtension = extForMime(extMime, extAsset?.files?.[0]);
      const exteriorEntries = extAsset?.desktopBlobs?.length
        ? extAsset.desktopBlobs
        : extAsset?.files;
      const hasExteriorFiles = Boolean(exteriorEntries && exteriorEntries.length > 0);

      const intAsset = assets.interior;
      const intExtension = extForMime(intAsset?.mimeType, intAsset?.files?.[0]);
      const interiorEntries = intAsset?.desktopBlobs?.length
        ? intAsset.desktopBlobs
        : intAsset?.files;
      const hasInteriorFiles = Boolean(interiorEntries && interiorEntries.length > 0);
      const isMultiInteriorZip = Boolean(interiorEntries && interiorEntries.length > 1);

      // Strip runtime blob URLs before saving static car.json; preserve remote HTTPS URLs when no local bytes exist
      const staticCar: CarConfig = {
        ...car,
        isLocalUpload: undefined,
        heroFrame: hasExteriorFiles
          ? `/cars/${car.id}/exterior/frame_001.${extExtension}`
          : car.heroFrame,
        exterior: hasExteriorFiles
          ? {
              frameCount: car.exterior.frameCount,
              framePattern: `/cars/${car.id}/exterior/frame_{index}.${extExtension}`,
              initialFrame: 1,
              padLength: 3,
            }
          : {
              ...car.exterior,
              frameUrls: car.exterior.frameUrls?.filter((u) => !u.startsWith('blob:')),
              mobileFrameUrls: undefined,
              previewFrameUrl: undefined,
            },
        interior: hasInteriorFiles
          ? isMultiInteriorZip
            ? {
                ...car.interior,
                panoramaUrl: `/cars/${car.id}/interior/view_001.${intExtension}`,
                views: interiorEntries!.map((_, idx) => ({
                  id: `cabin-view-${idx + 1}`,
                  url: `/cars/${car.id}/interior/view_${String(idx + 1).padStart(3, '0')}.${intExtension}`,
                  label: {
                    en: `Cabin View ${idx + 1}`,
                    'es-ES': `Vista Interior ${idx + 1}`,
                  },
                })),
              }
            : {
                ...car.interior,
                panoramaUrl: `/cars/${car.id}/interior/cabin_360.${intExtension}`,
                views: car.interior.views
                  ? [
                      {
                        id: car.interior.views[0]?.id ?? 'cabin-view-1',
                        url: `/cars/${car.id}/interior/cabin_360.${intExtension}`,
                        label: car.interior.views[0]?.label ?? {
                          en: 'Cabin View 1',
                          'es-ES': 'Vista Interior 1',
                        },
                      },
                    ]
                  : undefined,
              }
          : car.interior,
        hotspots: car.hotspots.map((hs) => {
          if (!hs.image) return hs;
          const catKey = hs.category as ChecklistCategoryId;
          const detailAsset = assets[catKey];
          const detailEntry = detailAsset?.desktopBlobs?.[0] ?? detailAsset?.files?.[0];
          if (!detailEntry) return hs;
          const detailExt = extForMime(detailAsset?.mimeType, detailAsset?.files?.[0]);
          return { ...hs, image: `/cars/${car.id}/details/${hs.category}.${detailExt}` };
        }),
      };

      root.file('car.json', JSON.stringify(staticCar, null, 2));

      if (exteriorEntries && exteriorEntries.length > 0) {
        const extFolder = root.folder('exterior')!;
        exteriorEntries.forEach((entry, i) => {
          extFolder.file(`frame_${String(i + 1).padStart(3, '0')}.${extExtension}`, entry);
        });
      }

      if (interiorEntries && interiorEntries.length > 0) {
        const intFolder = root.folder('interior')!;
        if (isMultiInteriorZip) {
          interiorEntries.forEach((entry, idx) => {
            intFolder.file(`view_${String(idx + 1).padStart(3, '0')}.${intExtension}`, entry);
          });
        } else {
          intFolder.file(`cabin_360.${intExtension}`, interiorEntries[0]);
        }
      }

      const detailsFolder = root.folder('details')!;
      (['engine', 'trunk', 'wheel', 'condition'] as const).forEach((cat) => {
        const detailAsset = assets[cat];
        const entry = detailAsset?.desktopBlobs?.[0] ?? detailAsset?.files?.[0];
        if (entry) {
          const detailExt = extForMime(detailAsset?.mimeType, detailAsset?.files?.[0]);
          detailsFolder.file(`${cat}.${detailExt}`, entry);
        }
      });

      const blob = await zip.generateAsync({ type: 'blob' });
      zipUrl = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = zipUrl;
      a.download = `${car.id}-showroom-package.zip`;
      document.body.appendChild(a);
      a.click();
      a.remove();
    } catch (err) {
      if (mountedRef.current) {
        setPublishError(err instanceof Error ? err.message : 'Unable to export ZIP package.');
      }
    } finally {
      if (zipUrl) {
        const urlToRevoke = zipUrl;
        setTimeout(() => URL.revokeObjectURL(urlToRevoke), 1500);
      }
      exportingRef.current = false;
      if (mountedRef.current) {
        setExporting(false);
      }
    }
  };

  const reorderExteriorFrame = (fromIndex: number, toIndex: number) => {
    setAssets((prev) => {
      const cur = prev.exterior;
      if (!cur || toIndex < 0 || toIndex >= cur.urls.length) return prev;
      const swap = <T,>(arr?: T[]): T[] | undefined => {
        if (!arr) return undefined;
        const copy = [...arr];
        [copy[fromIndex], copy[toIndex]] = [copy[toIndex], copy[fromIndex]];
        return copy;
      };
      const urls = swap(cur.urls)!;
      const mobileUrls = swap(cur.mobileUrls);
      const previewUrls = swap(cur.previewUrls);
      const files = swap(cur.files);
      const desktopBlobs = swap(cur.desktopBlobs);

      return {
        ...prev,
        exterior: {
          ...cur,
          urls,
          mobileUrls,
          previewUrls,
          previewUrl: previewUrls ? previewUrls[0] : undefined,
          files,
          desktopBlobs,
        },
      };
    });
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
                disabled={exporting || publishing || !assets.exterior || isAnyProcessing}
                className="inline-flex items-center gap-1.5 rounded-xl border border-white/15 bg-zinc-900 px-3.5 py-2 text-xs font-semibold text-zinc-200 hover:border-white/30 disabled:opacity-40 cursor-pointer"
              >
                <Download className="h-3.5 w-3.5" />
                {t.staff.exportZip}
              </button>
            )}
            <button
              type="button"
              onClick={handlePublishLive}
              disabled={
                !assets.exterior ||
                isAnyProcessing ||
                Boolean(pickingCat) ||
                publishing ||
                exporting
              }
              className="inline-flex items-center gap-1.5 rounded-xl bg-[#c8a24f] px-4 py-2 text-xs font-bold text-black shadow hover:bg-[#d4af37] disabled:opacity-40 cursor-pointer"
            >
              <PlusCircle className="h-4 w-4" />
              {publishing ? t.dealer.savingPriceBtn : t.staff.publishLive}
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

      {isAnyProcessing && (
        <div className="rounded-2xl border border-[#c8a24f]/40 bg-[#c8a24f]/10 px-4 py-3 text-xs text-[#f0d890]">
          {locale === 'es-ES'
            ? 'Optimizando imágenes a WebP sin EXIF en tu navegador...'
            : 'Optimizing images to EXIF-free responsive WebP in your browser...'}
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
              <div key={url} className="shrink-0 w-28 rounded-xl border border-white/10 bg-black p-1.5 space-y-1">
                <img src={url} alt={`Frame ${idx + 1}`} className="aspect-video w-full rounded object-cover" />
                <div className="flex items-center justify-between text-[10px] text-zinc-400">
                  <button
                    type="button"
                    disabled={idx === 0 || publishing || exporting}
                    onClick={() => reorderExteriorFrame(idx, idx - 1)}
                    className="px-1 hover:text-white disabled:opacity-30 cursor-pointer"
                  >
                    ←
                  </button>
                  <span className="font-mono">#{idx + 1}</span>
                  <button
                    type="button"
                    disabled={idx === assets.exterior!.urls.length - 1 || publishing || exporting}
                    onClick={() => reorderExteriorFrame(idx, idx + 1)}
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
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-bold uppercase tracking-wider text-zinc-300">
            {t.staff.vehicleInfoTitle}
          </h2>
          <button
            type="button"
            onClick={() => void runAiAutoFill(true)}
            disabled={!authSession || !hasAnalyzableBlobs || aiAnalyzing || isAnyProcessing}
            className="inline-flex items-center gap-1.5 rounded-xl border border-[#c8a24f]/40 bg-[#c8a24f]/10 px-3 py-1.5 text-[11px] font-semibold text-[#f0d890] hover:bg-[#c8a24f]/20 disabled:opacity-40 cursor-pointer transition"
          >
            {aiAnalyzing ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Sparkles className="h-3.5 w-3.5" />
            )}
            {aiAnalyzing ? t.staff.aiAnalyzing : t.staff.aiAnalyzeBtn}
          </button>
        </div>

        {!authSession && hasAnalyzableBlobs && (
          <p className="rounded-xl border border-white/10 bg-zinc-900/70 px-3 py-2 text-[11px] text-zinc-400">
            {t.staff.aiSignInHint}
          </p>
        )}
        {aiAnalyzing && (
          <div className="flex items-center gap-2 rounded-xl border border-[#c8a24f]/40 bg-[#c8a24f]/10 px-3 py-2 text-[11px] text-[#f0d890]">
            <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" />
            <span>{t.staff.aiAnalyzing}</span>
          </div>
        )}
        {!aiAnalyzing && aiFilledFields.length > 0 && (
          <div className="flex flex-wrap items-center gap-2 rounded-xl border border-emerald-500/35 bg-emerald-950/30 px-3 py-2 text-[11px] text-emerald-200">
            <Sparkles className="h-3.5 w-3.5 shrink-0 text-emerald-300" />
            <span>{t.staff.aiFilledSummary(aiFilledFields.length)}</span>
          </div>
        )}
        {!aiAnalyzing && aiNothingDetected && (
          <p className="rounded-xl border border-amber-500/30 bg-amber-950/25 px-3 py-2 text-[11px] text-amber-200">
            {t.staff.aiNothingDetected}
          </p>
        )}
        {!aiAnalyzing && aiError && (
          <p className="rounded-xl border border-rose-500/35 bg-rose-950/30 px-3 py-2 text-[11px] text-rose-200">
            {aiError}
          </p>
        )}

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
          <label className="space-y-1">
            <span className="text-zinc-400">{t.staff.make}</span>
            <input
              value={make}
              placeholder={t.staff.fieldPlaceholder}
              onChange={(e) => {
                markFieldTouched('make');
                setMake(e.target.value);
              }}
              className="w-full rounded-xl border border-white/10 bg-zinc-900 px-3 py-2 text-white placeholder:text-zinc-500 focus:border-amber-400 focus:outline-none"
            />
          </label>
          <label className="space-y-1">
            <span className="text-zinc-400">{t.staff.model}</span>
            <input
              value={model}
              placeholder={t.staff.fieldPlaceholder}
              onChange={(e) => {
                markFieldTouched('model');
                setModel(e.target.value);
              }}
              className="w-full rounded-xl border border-white/10 bg-zinc-900 px-3 py-2 text-white placeholder:text-zinc-500 focus:border-amber-400 focus:outline-none"
            />
          </label>
          <label className="space-y-1">
            <span className="text-zinc-400">{t.staff.year}</span>
            <input
              type="number"
              min={1900}
              max={2100}
              value={yearStr}
              placeholder={t.staff.fieldPlaceholder}
              onChange={(e) => {
                markFieldTouched('year');
                setYearStr(e.target.value);
              }}
              className="w-full rounded-xl border border-white/10 bg-zinc-900 px-3 py-2 font-mono text-white placeholder:font-sans placeholder:text-zinc-500 focus:border-amber-400 focus:outline-none"
            />
          </label>
          <label className="space-y-1">
            <span className="text-zinc-400">{t.pricing.cashLabel} (€)</span>
            <input
              type="number"
              min={0}
              value={priceEurStr}
              placeholder={t.staff.fieldPlaceholder}
              onChange={(e) => setPriceEurStr(e.target.value)}
              className="w-full rounded-xl border border-white/10 bg-zinc-900 px-3 py-2 font-mono text-white placeholder:font-sans placeholder:text-zinc-500 focus:border-amber-400 focus:outline-none"
            />
          </label>
          <label className="space-y-1">
            <span className="text-zinc-400">{t.pricing.financedLabel} (€)</span>
            <input
              type="number"
              min={0}
              value={financedPriceEurStr}
              placeholder={t.staff.fieldPlaceholder}
              onChange={(e) => setFinancedPriceEurStr(e.target.value)}
              className="w-full rounded-xl border border-white/10 bg-zinc-900 px-3 py-2 font-mono text-white placeholder:font-sans placeholder:text-zinc-500 focus:border-amber-400 focus:outline-none"
            />
          </label>
          <label className="space-y-1">
            <span className="text-zinc-400">{t.dgt.fieldLabel}</span>
            <div className="flex items-center gap-2">
              <select
                value={environmentalBadge}
                onChange={(e) => setEnvironmentalBadge(e.target.value as EnvironmentalBadge)}
                className="w-full min-w-0 rounded-xl border border-white/10 bg-zinc-900 px-3 py-2 text-white focus:border-amber-400 focus:outline-none"
              >
                <option value="NONE">{t.dgt.none}</option>
                <option value="0">{t.dgt.label0}</option>
                <option value="ECO">{t.dgt.labelEco}</option>
                <option value="C">{t.dgt.labelC}</option>
                <option value="B">{t.dgt.labelB}</option>
              </select>
              <DgtSticker badge={environmentalBadge} size="sm" />
            </div>
          </label>
          <label className="space-y-1">
            <span className="text-zinc-400">{t.staff.mileageKm}</span>
            <input
              type="number"
              min={0}
              value={mileageKmStr}
              placeholder={t.staff.fieldPlaceholder}
              onChange={(e) => {
                markFieldTouched('mileageKm');
                setMileageKmStr(e.target.value);
              }}
              className="w-full rounded-xl border border-white/10 bg-zinc-900 px-3 py-2 font-mono text-white placeholder:font-sans placeholder:text-zinc-500 focus:border-amber-400 focus:outline-none"
            />
          </label>
          <label className="space-y-1">
            <span className="text-zinc-400">{t.staff.powerHp}</span>
            <input
              type="number"
              min={0}
              value={powerHpStr}
              placeholder={t.staff.fieldPlaceholder}
              onChange={(e) => {
                markFieldTouched('powerHp');
                setPowerHpStr(e.target.value);
              }}
              className="w-full rounded-xl border border-white/10 bg-zinc-900 px-3 py-2 font-mono text-white placeholder:font-sans placeholder:text-zinc-500 focus:border-amber-400 focus:outline-none"
            />
          </label>
          <label className="space-y-1">
            <span className="text-zinc-400">{t.staff.colorLabel}</span>
            <div className="flex items-center gap-2">
              <input
                value={locale === 'es-ES' ? colorEs : colorEn}
                placeholder={t.staff.fieldPlaceholder}
                onChange={(e) => {
                  const next = e.target.value;
                  dirtyTranslationFieldsRef.current.add('color');
                  if (locale === 'es-ES') {
                    markFieldTouched('colorEs');
                    setColorEs(next);
                  } else {
                    markFieldTouched('colorEn');
                    setColorEn(next);
                  }
                }}
                className="flex-1 min-w-0 rounded-xl border border-white/10 bg-zinc-900 px-3 py-2 text-white placeholder:text-zinc-500 focus:border-amber-400 focus:outline-none"
              />
              <input
                type="color"
                value={colorHex}
                onChange={(e) => {
                  markFieldTouched('colorHex');
                  setColorHex(e.target.value);
                }}
                title={t.staff.colorHex}
                className="h-9 w-10 shrink-0 cursor-pointer rounded-lg border border-white/15 bg-zinc-900 p-0.5"
              />
            </div>
          </label>
          <label className="space-y-1">
            <span className="text-zinc-400">{t.staff.fuelLabel}</span>
            <input
              value={locale === 'es-ES' ? fuelEs : fuelEn}
              placeholder={t.staff.fieldPlaceholder}
              onChange={(e) => {
                const next = e.target.value;
                dirtyTranslationFieldsRef.current.add('fuel');
                if (locale === 'es-ES') {
                  markFieldTouched('fuelEs');
                  setFuelEs(next);
                } else {
                  markFieldTouched('fuelEn');
                  setFuelEn(next);
                }
              }}
              className="w-full rounded-xl border border-white/10 bg-zinc-900 px-3 py-2 text-white placeholder:text-zinc-500 focus:border-amber-400 focus:outline-none"
            />
          </label>
          <label className="space-y-1">
            <span className="text-zinc-400">{t.staff.transmissionLabel}</span>
            <input
              value={locale === 'es-ES' ? transmissionEs : transmissionEn}
              placeholder={t.staff.fieldPlaceholder}
              onChange={(e) => {
                const next = e.target.value;
                dirtyTranslationFieldsRef.current.add('transmission');
                if (locale === 'es-ES') {
                  markFieldTouched('transmissionEs');
                  setTransmissionEs(next);
                } else {
                  markFieldTouched('transmissionEn');
                  setTransmissionEn(next);
                }
              }}
              className="w-full rounded-xl border border-white/10 bg-zinc-900 px-3 py-2 text-white placeholder:text-zinc-500 focus:border-amber-400 focus:outline-none"
            />
          </label>
          <label className="space-y-1">
            <span className="text-zinc-400">{t.staff.location}</span>
            <input
              value={location}
              placeholder={t.staff.fieldPlaceholder}
              onChange={(e) => setLocation(e.target.value)}
              className="w-full rounded-xl border border-white/10 bg-zinc-900 px-3 py-2 text-white placeholder:text-zinc-500 focus:border-amber-400 focus:outline-none"
            />
          </label>
          <label className="space-y-1 sm:col-span-2 lg:col-span-4">
            <span className="text-zinc-400">{t.staff.summaryLabel}</span>
            <input
              value={locale === 'es-ES' ? summaryEs : summaryEn}
              placeholder={t.staff.fieldPlaceholder}
              onChange={(e) => {
                const next = e.target.value;
                dirtyTranslationFieldsRef.current.add('summary');
                if (locale === 'es-ES') {
                  markFieldTouched('summaryEs');
                  setSummaryEs(next);
                } else {
                  markFieldTouched('summaryEn');
                  setSummaryEn(next);
                }
              }}
              className="w-full rounded-xl border border-white/10 bg-zinc-900 px-3 py-2 text-white placeholder:text-zinc-500 focus:border-amber-400 focus:outline-none"
            />
          </label>
        </div>
        <p className="text-[11px] text-zinc-500">{t.staff.autoTranslateHint}</p>
      </div>

      {/* Checklist Category Cards */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {CHECKLIST_ORDER.map(({ id, required, multiple }) => {
          const meta = t.staff.categories[id];
          const uploaded = assets[id];
          const err = cloudErrors[id];
          const failedBatch = failedBatches[id];
          const isCatBusy =
            Boolean(processingCats[id]) || pickingCat === id || publishing || exporting;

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
                      {id === 'interior' && uploaded.detectedInteriorMode && (
                        <span
                          className={`mt-1 inline-flex items-center rounded-full border px-2 py-0.5 text-[10px] font-medium ${
                            uploaded.detectedInteriorMode === 'panorama'
                              ? 'border-sky-400/40 bg-sky-500/15 text-sky-200'
                              : 'border-[#c8a24f]/45 bg-[#c8a24f]/15 text-[#f0d890]'
                          }`}
                        >
                          {uploaded.detectedInteriorMode === 'panorama'
                            ? t.staff.interiorAutoPanorama
                            : t.staff.interiorAutoCabin(uploaded.urls.length)}
                        </span>
                      )}
                    </div>
                    <button
                      type="button"
                      disabled={publishing || exporting}
                      onClick={() => handleClearCategory(id)}
                      title={t.staff.clearAsset}
                      className="rounded-lg p-1.5 text-zinc-400 hover:bg-white/10 hover:text-rose-300 disabled:opacity-40 cursor-pointer"
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </div>
                )}
              </div>

              {/* Dual Source Controls: Device Upload + Google Drive / Cloud Link */}
              <div className="space-y-2 pt-2 border-t border-white/10">
                <div className="flex flex-wrap items-center gap-2">
                  <label
                    className={`inline-flex items-center gap-1.5 rounded-xl border border-white/15 bg-zinc-900 px-3 py-2 text-xs font-semibold text-zinc-100 transition ${
                      isCatBusy
                        ? 'opacity-50 cursor-not-allowed'
                        : 'hover:border-amber-400/60 cursor-pointer'
                    }`}
                  >
                    <Upload className="h-3.5 w-3.5 text-amber-400" />
                    {t.staff.uploadFromDevice}
                    <input
                      type="file"
                      accept="image/*"
                      multiple={multiple}
                      disabled={isCatBusy}
                      onChange={(e) => {
                        const chosen = e.currentTarget.files;
                        void handleDeviceUpload(id, chosen);
                        e.currentTarget.value = '';
                      }}
                      className="hidden"
                    />
                  </label>

                  {(hasGoogleCreds || isOwner) && (
                    <button
                      type="button"
                      disabled={
                        Boolean(pickingCat) || Boolean(processingCats[id]) || publishing || exporting
                      }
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
                        disabled={isCatBusy}
                        value={cloudInputs[id] ?? ''}
                        onChange={(e) => {
                          const val = e.target.value;
                          setCloudInputs((prev) => ({ ...prev, [id]: val }));
                          if (cloudErrors[id]) {
                            setCloudErrors((prev) => ({ ...prev, [id]: undefined }));
                          }
                        }}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' && !e.shiftKey) {
                            e.preventDefault();
                            handleCloudAttach(id);
                          }
                        }}
                        placeholder={t.staff.cloudPlaceholder}
                        className="w-full rounded-xl border border-white/10 bg-zinc-900/90 py-1.5 pl-8 pr-2.5 text-xs text-white placeholder:text-zinc-500 focus:border-amber-400 focus:outline-none disabled:opacity-50"
                      />
                    ) : (
                      <input
                        type="url"
                        disabled={isCatBusy}
                        value={cloudInputs[id] ?? ''}
                        onChange={(e) => {
                          const val = e.target.value;
                          setCloudInputs((prev) => ({ ...prev, [id]: val }));
                          if (cloudErrors[id]) {
                            setCloudErrors((prev) => ({ ...prev, [id]: undefined }));
                          }
                        }}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            handleCloudAttach(id);
                          }
                        }}
                        placeholder={t.staff.cloudPlaceholder}
                        className="w-full rounded-xl border border-white/10 bg-zinc-900/90 py-1.5 pl-8 pr-2.5 text-xs text-white placeholder:text-zinc-500 focus:border-amber-400 focus:outline-none disabled:opacity-50"
                      />
                    )}
                  </div>
                  <button
                    type="button"
                    disabled={isCatBusy}
                    onClick={() => handleCloudAttach(id)}
                    className="inline-flex items-center gap-1 rounded-xl bg-zinc-800 px-3 py-1.5 text-xs font-semibold text-zinc-100 hover:bg-amber-400 hover:text-zinc-950 disabled:opacity-50 transition cursor-pointer"
                  >
                    <LinkIcon className="h-3.5 w-3.5" />
                    {t.staff.importUrlBtn}
                  </button>
                </div>

                {id === 'exterior' && (
                  <p className="text-[11px] text-zinc-500">{t.staff.googlePickerMultiHint}</p>
                )}

                {err && (
                  <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-rose-400">
                    <span>{err}</span>
                    {failedBatch && (
                      <button
                        type="button"
                        disabled={isCatBusy}
                        onClick={() => void handleRetryFailedUpload(id)}
                        className="inline-flex items-center gap-1 rounded-lg border border-rose-400/40 bg-rose-950/50 px-2.5 py-1 text-[10px] font-semibold text-rose-200 hover:bg-rose-900/60 disabled:opacity-50 cursor-pointer"
                      >
                        <RotateCcw className="h-3 w-3" />
                        {locale === 'es-ES' ? 'Reintentar' : 'Retry'}
                      </button>
                    )}
                  </div>
                )}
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
