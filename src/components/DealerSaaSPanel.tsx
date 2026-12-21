import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  BadgeEuro,
  CheckCircle2,
  EyeOff,
  KeyRound,
  LogOut,
  Mail,
  Palette,
  ShieldCheck,
  Tag,
  Trash2,
  UserCheck,
  UserPlus,
  Users,
} from 'lucide-react';
import { isOwnerRole, type CarConfig, type EnvironmentalBadge, type TenantBranding } from '../types/car';
import { formatCurrencyEur, useI18n } from '../i18n/I18nContext';
import { VehicleStatusPill } from './VehicleStatusBadge';
import { VehiclePriceDisplay } from './VehiclePriceDisplay';
import { DgtSticker } from './DgtSticker';

export interface DealerSessionResponse {
  user: { id: string; email: string; role: string };
  tenant: TenantBranding;
}

interface DealerSaaSPanelProps {
  onAuthChange?: (session: DealerSessionResponse | null) => void;
  onInventoryChanged?: () => void;
  refreshTrigger?: number;
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;
const MAX_PRICE_EUR = 100_000_000;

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

function isAbortError(err: unknown): boolean {
  return err instanceof Error && err.name === 'AbortError';
}

function parseValidPrice(raw: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const num = Number(trimmed);
  if (!Number.isFinite(num)) return null;
  const rounded = Math.round(num);
  if (rounded <= 0 || rounded > MAX_PRICE_EUR) return null;
  return rounded;
}

function isValidCtaUrl(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed || /[\u0000-\u001F\u007F]/.test(trimmed)) return false;
  if (trimmed.startsWith('/') && !trimmed.startsWith('//') && !trimmed.includes('\\')) {
    return true;
  }
  try {
    const u = new URL(trimmed);
    return (
      u.protocol === 'https:' ||
      u.protocol === 'mailto:' ||
      u.protocol === 'tel:' ||
      (u.protocol === 'http:' && (u.hostname === 'localhost' || u.hostname === '127.0.0.1'))
    );
  } catch {
    return false;
  }
}

export const DealerSaaSPanel: React.FC<DealerSaaSPanelProps> = ({
  onAuthChange,
  onInventoryChanged,
  refreshTrigger = 0,
}) => {
  const { t, locale } = useI18n();

  const [session, setSession] = useState<DealerSessionResponse | null>(null);
  const [cars, setCars] = useState<CarConfig[]>([]);
  const [teamUsers, setTeamUsers] = useState<Array<{ id: string; email: string; role: string }>>([]);
  const [newMemberEmail, setNewMemberEmail] = useState('');
  const [newMemberRole, setNewMemberRole] = useState<'customer' | 'owner'>('customer');
  const [email, setEmail] = useState('');
  const [authMsg, setAuthMsg] = useState<string | null>(null);
  const [sendingLink, setSendingLink] = useState(false);
  const [loggingOut, setLoggingOut] = useState(false);

  // Price editor state
  const [editingPriceCarId, setEditingPriceCarId] = useState<string | null>(null);
  const [draftPriceEur, setDraftPriceEur] = useState<string>('');
  const [draftFinancedPriceEur, setDraftFinancedPriceEur] = useState<string>('');
  const [draftEnvBadge, setDraftEnvBadge] = useState<EnvironmentalBadge>('NONE');
  const [draftShowOffer, setDraftShowOffer] = useState<boolean>(false);
  const [savingPrice, setSavingPrice] = useState(false);

  // Status / delete / team / branding busy states
  const [updatingStatusCarIds, setUpdatingStatusCarIds] = useState<Set<string>>(() => new Set());
  const [confirmDeleteCarId, setConfirmDeleteCarId] = useState<string | null>(null);
  const [deletingCarIds, setDeletingCarIds] = useState<Set<string>>(() => new Set());
  const [savingBranding, setSavingBranding] = useState(false);
  const [addingUser, setAddingUser] = useState(false);
  const [busyUserIds, setBusyUserIds] = useState<Set<string>>(() => new Set());

  // Owner-only branding form state
  const [brandName, setBrandName] = useState('Madrid Ocasión VO');
  const [accentColor, setAccentColor] = useState('#c8a24f');
  const [ctaLabel, setCtaLabel] = useState('Contactar / Pedir Prueba');
  const [ctaUrl, setCtaUrl] = useState('https://wa.me/34688824146');

  const [statusNotice, setStatusNotice] = useState<string | null>(null);
  const [errorNotice, setErrorNotice] = useState<string | null>(null);

  // Lifecycle & concurrency guards
  const mountedRef = useRef(true);
  const loadAbortRef = useRef<AbortController | null>(null);
  const loadSeqRef = useRef(0);
  const actionControllersRef = useRef<Set<AbortController>>(new Set());
  const activeTenantSlugRef = useRef<string | null>(null);
  const brandingDirtyRef = useRef(false);

  const sendingLinkRef = useRef(false);
  const loggingOutRef = useRef(false);
  const savingPriceRef = useRef(false);
  const updatingStatusIdsRef = useRef<Set<string>>(new Set());
  const deletingCarIdsRef = useRef<Set<string>>(new Set());
  const savingBrandingRef = useRef(false);
  const addingUserRef = useRef(false);
  const busyUserIdsRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    mountedRef.current = true;
    const controllers = actionControllersRef.current;
    return () => {
      mountedRef.current = false;
      loadAbortRef.current?.abort();
      loadAbortRef.current = null;
      for (const ctrl of controllers) {
        ctrl.abort();
      }
      controllers.clear();
    };
  }, []);

  const createActionController = () => {
    const controller = new AbortController();
    actionControllersRef.current.add(controller);
    return {
      controller,
      release: () => {
        actionControllersRef.current.delete(controller);
      },
    };
  };

  const resetSignedOutState = useCallback(
    (clearMessages = false) => {
      activeTenantSlugRef.current = null;
      brandingDirtyRef.current = false;
      setSession(null);
      setCars([]);
      setTeamUsers([]);
      setEditingPriceCarId(null);
      setConfirmDeleteCarId(null);
      if (clearMessages) {
        setStatusNotice(null);
        setErrorNotice(null);
        setAuthMsg(null);
      }
      onAuthChange?.(null);
    },
    [onAuthChange],
  );

  const isOwner = isOwnerRole(session?.user.role);

  const loadDealerState = useCallback(async () => {
    loadAbortRef.current?.abort();
    const controller = new AbortController();
    loadAbortRef.current = controller;
    const seq = ++loadSeqRef.current;

    try {
      const meRes = await fetch('/api/auth/me', {
        credentials: 'include',
        signal: controller.signal,
      });

      if (!mountedRef.current || seq !== loadSeqRef.current) return;

      if (!meRes.ok) {
        resetSignedOutState(false);
        return;
      }

      const meData = await readJsonSafe<DealerSessionResponse>(meRes);
      if (!mountedRef.current || seq !== loadSeqRef.current) return;

      if (!meData || !meData.user?.id || !meData.tenant?.slug) {
        resetSignedOutState(false);
        return;
      }

      const ownerSession = isOwnerRole(meData.user.role);
      const [carsRes, usersRes] = await Promise.all([
        fetch('/api/dealer/cars', { credentials: 'include', signal: controller.signal }),
        ownerSession
          ? fetch('/api/dealer/users', { credentials: 'include', signal: controller.signal })
          : Promise.resolve(null),
      ]);

      if (!mountedRef.current || seq !== loadSeqRef.current) return;

      if (carsRes.status === 401 || usersRes?.status === 401) {
        resetSignedOutState(false);
        return;
      }

      if (!carsRes.ok) {
        const carsErr = await readJsonSafe<{ message?: string }>(carsRes);
        if (mountedRef.current && seq === loadSeqRef.current) {
          setErrorNotice(carsErr?.message || t.showroom.loadError);
        }
      }

      const carsData = carsRes.ok
        ? await readJsonSafe<{
            cars?: CarConfig[];
            slots?: { active?: number; max?: number };
          }>(carsRes)
        : null;

      const usersData =
        usersRes && usersRes.ok
          ? await readJsonSafe<{
              users?: Array<{ id: string; email: string; role: string }>;
            }>(usersRes)
          : null;

      if (!mountedRef.current || seq !== loadSeqRef.current) return;

      const syncedSession: DealerSessionResponse = {
        ...meData,
        tenant: {
          ...meData.tenant,
          activeSlots: carsData?.slots?.active ?? meData.tenant.activeSlots,
          maxCarSlots: carsData?.slots?.max ?? meData.tenant.maxCarSlots,
        },
      };

      const tenantChanged = activeTenantSlugRef.current !== syncedSession.tenant.slug;
      activeTenantSlugRef.current = syncedSession.tenant.slug;
      setSession(syncedSession);
      onAuthChange?.(syncedSession);

      if (tenantChanged || !brandingDirtyRef.current) {
        brandingDirtyRef.current = false;
        setBrandName(syncedSession.tenant.name);
        setAccentColor(syncedSession.tenant.accentColor || '#c8a24f');
        setCtaLabel(syncedSession.tenant.ctaLabel || 'Contact / Book Test Drive');
        setCtaUrl(syncedSession.tenant.ctaUrl || '');
      }

      if (Array.isArray(carsData?.cars)) {
        const nextCars = carsData.cars;
        setCars(nextCars);
        setEditingPriceCarId((prev) =>
          prev && nextCars.some((c) => c.id === prev) ? prev : null,
        );
        setConfirmDeleteCarId((prev) =>
          prev && nextCars.some((c) => c.id === prev) ? prev : null,
        );
      }

      if (ownerSession && Array.isArray(usersData?.users)) {
        setTeamUsers(usersData.users);
      } else if (!ownerSession) {
        setTeamUsers([]);
      }
    } catch (err) {
      if (isAbortError(err)) return;
      // Static-only local dev fallback
    } finally {
      if (loadAbortRef.current === controller) {
        loadAbortRef.current = null;
      }
    }
  }, [onAuthChange, resetSignedOutState, t.showroom.loadError]);

  useEffect(() => {
    void loadDealerState();
  }, [loadDealerState]);

  useEffect(() => {
    if (refreshTrigger > 0) {
      void loadDealerState();
    }
  }, [refreshTrigger, loadDealerState]);

  const handleRequestMagicLink = async (e: React.FormEvent) => {
    e.preventDefault();
    if (sendingLinkRef.current) return;

    const cleanEmail = email.trim().toLowerCase();
    if (!EMAIL_RE.test(cleanEmail) || cleanEmail.length > 254) {
      setAuthMsg(t.dealer.authorizeError);
      return;
    }

    sendingLinkRef.current = true;
    setSendingLink(true);
    setAuthMsg(null);
    const { controller, release } = createActionController();

    try {
      const res = await fetch('/api/auth/magic-link', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: cleanEmail }),
        signal: controller.signal,
      });
      const data = await readJsonSafe<{ message?: string; error?: string }>(res);
      if (!mountedRef.current) return;

      if (!res.ok) {
        setAuthMsg(data?.message || data?.error || t.dealer.magicLinkUnavailable);
        return;
      }
      setAuthMsg(data?.message || t.dealer.magicLinkSentFallback);
    } catch (err) {
      if (isAbortError(err) || !mountedRef.current) return;
      setAuthMsg(t.dealer.magicLinkUnavailable);
    } finally {
      release();
      sendingLinkRef.current = false;
      if (mountedRef.current) {
        setSendingLink(false);
      }
    }
  };

  const handleLogout = async () => {
    if (loggingOutRef.current) return;
    loggingOutRef.current = true;
    setLoggingOut(true);

    // Invalidate any in-flight refresh before signing out
    loadSeqRef.current += 1;
    loadAbortRef.current?.abort();
    loadAbortRef.current = null;
    for (const ctrl of actionControllersRef.current) {
      ctrl.abort();
    }
    actionControllersRef.current.clear();

    try {
      await fetch('/api/auth/logout', { method: 'POST', credentials: 'include' }).catch(() => {});
    } finally {
      loggingOutRef.current = false;
      if (mountedRef.current) {
        setLoggingOut(false);
        resetSignedOutState(true);
      }
    }
  };

  const handleStatusChange = async (
    car: CarConfig,
    nextStatus: 'active' | 'reserved' | 'sold',
  ) => {
    const currentStatus = car.status ?? 'active';
    if (
      currentStatus === nextStatus ||
      updatingStatusIdsRef.current.has(car.id) ||
      deletingCarIdsRef.current.has(car.id)
    ) {
      return;
    }

    updatingStatusIdsRef.current.add(car.id);
    setUpdatingStatusCarIds((prev) => {
      const next = new Set(prev);
      next.add(car.id);
      return next;
    });
    setStatusNotice(null);
    setErrorNotice(null);
    const { controller, release } = createActionController();

    try {
      const res = await fetch(`/api/dealer/cars/${encodeURIComponent(car.id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        signal: controller.signal,
        body: JSON.stringify({ status: nextStatus }),
      });
      if (!mountedRef.current || controller.signal.aborted) return;

      if (res.status === 401) {
        resetSignedOutState(true);
        return;
      }

      const data = await readJsonSafe<{ message?: string }>(res);
      if (!res.ok) {
        setErrorNotice(data?.message || t.dealer.statusUpdateError);
        return;
      }

      const label =
        nextStatus === 'sold'
          ? t.status.sold
          : nextStatus === 'reserved'
            ? t.status.reserved
            : t.status.available;
      setStatusNotice(t.dealer.statusUpdated(label));
      await loadDealerState();
      if (mountedRef.current && !controller.signal.aborted) {
        onInventoryChanged?.();
      }
    } catch (err) {
      if (isAbortError(err) || !mountedRef.current) return;
      setErrorNotice(t.dealer.statusUpdateError);
    } finally {
      release();
      updatingStatusIdsRef.current.delete(car.id);
      if (mountedRef.current) {
        setUpdatingStatusCarIds((prev) => {
          if (!prev.has(car.id)) return prev;
          const next = new Set(prev);
          next.delete(car.id);
          return next;
        });
      }
    }
  };

  const openPriceEditor = (car: CarConfig) => {
    if (
      savingPriceRef.current ||
      updatingStatusIdsRef.current.has(car.id) ||
      deletingCarIdsRef.current.has(car.id)
    ) {
      return;
    }
    setStatusNotice(null);
    setErrorNotice(null);
    if (confirmDeleteCarId === car.id) {
      setConfirmDeleteCarId(null);
    }
    if (editingPriceCarId === car.id) {
      setEditingPriceCarId(null);
      return;
    }
    setEditingPriceCarId(car.id);
    setDraftPriceEur(String(car.priceEur));
    setDraftFinancedPriceEur(
      typeof car.financedPriceEur === 'number' && car.financedPriceEur > 0
        ? String(car.financedPriceEur)
        : '',
    );
    setDraftEnvBadge(car.environmentalBadge ?? 'NONE');
    setDraftShowOffer(Boolean(car.showPriceDrop));
  };

  const handleSavePrice = async (car: CarConfig) => {
    if (savingPriceRef.current || deletingCarIdsRef.current.has(car.id)) return;
    const parsedPrice = parseValidPrice(draftPriceEur);
    if (parsedPrice === null) {
      setErrorNotice(t.dealer.priceUpdateError);
      return;
    }
    const rawFinanced = draftFinancedPriceEur.trim();
    const parsedFinancedPrice = rawFinanced ? parseValidPrice(rawFinanced) : null;
    if (rawFinanced && parsedFinancedPrice === null) {
      setErrorNotice(t.dealer.priceUpdateError);
      return;
    }

    savingPriceRef.current = true;
    setSavingPrice(true);
    setStatusNotice(null);
    setErrorNotice(null);
    const { controller, release } = createActionController();

    const isPriceDrop = parsedPrice < car.priceEur;
    const isKeepingExistingOffer =
      parsedPrice === car.priceEur &&
      Boolean(car.showPriceDrop) &&
      Boolean(car.previousPriceEur && car.previousPriceEur > car.priceEur);
    const showPriceDrop = isPriceDrop || isKeepingExistingOffer ? draftShowOffer : false;

    try {
      const res = await fetch(`/api/dealer/cars/${encodeURIComponent(car.id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        signal: controller.signal,
        body: JSON.stringify({
          priceEur: parsedPrice,
          financedPriceEur: parsedFinancedPrice,
          environmentalBadge: draftEnvBadge,
          showPriceDrop,
        }),
      });
      if (!mountedRef.current || controller.signal.aborted) return;

      if (res.status === 401) {
        resetSignedOutState(true);
        return;
      }

      const data = await readJsonSafe<{ message?: string; showPriceDrop?: boolean }>(res);
      if (!res.ok) {
        setErrorNotice(data?.message || t.dealer.priceUpdateError);
        return;
      }

      setEditingPriceCarId(null);
      setStatusNotice(
        data?.showPriceDrop ? t.dealer.priceSavedOffer : t.dealer.priceSavedSilent,
      );
      await loadDealerState();
      if (mountedRef.current && !controller.signal.aborted) {
        onInventoryChanged?.();
      }
    } catch (err) {
      if (isAbortError(err) || !mountedRef.current) return;
      setErrorNotice(t.dealer.priceUpdateError);
    } finally {
      release();
      savingPriceRef.current = false;
      if (mountedRef.current) {
        setSavingPrice(false);
      }
    }
  };

  const handleClearOfferBadge = async (carId: string) => {
    if (savingPriceRef.current || deletingCarIdsRef.current.has(carId)) return;
    savingPriceRef.current = true;
    setSavingPrice(true);
    setStatusNotice(null);
    setErrorNotice(null);
    const { controller, release } = createActionController();

    try {
      const res = await fetch(`/api/dealer/cars/${encodeURIComponent(carId)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        signal: controller.signal,
        body: JSON.stringify({ showPriceDrop: false }),
      });
      if (!mountedRef.current || controller.signal.aborted) return;

      if (res.status === 401) {
        resetSignedOutState(true);
        return;
      }

      if (!res.ok) {
        const data = await readJsonSafe<{ message?: string }>(res);
        setErrorNotice(data?.message || t.dealer.priceUpdateError);
        return;
      }
      setEditingPriceCarId(null);
      setStatusNotice(t.dealer.priceSavedSilent);
      await loadDealerState();
      if (mountedRef.current && !controller.signal.aborted) {
        onInventoryChanged?.();
      }
    } catch (err) {
      if (isAbortError(err) || !mountedRef.current) return;
      setErrorNotice(t.dealer.priceUpdateError);
    } finally {
      release();
      savingPriceRef.current = false;
      if (mountedRef.current) {
        setSavingPrice(false);
      }
    }
  };

  const handleConfirmDelete = async (carId: string) => {
    if (
      deletingCarIdsRef.current.has(carId) ||
      updatingStatusIdsRef.current.has(carId) ||
      (savingPriceRef.current && editingPriceCarId === carId)
    ) {
      return;
    }
    deletingCarIdsRef.current.add(carId);
    setDeletingCarIds((prev) => {
      const next = new Set(prev);
      next.add(carId);
      return next;
    });
    setStatusNotice(null);
    setErrorNotice(null);
    const { controller, release } = createActionController();

    try {
      const res = await fetch(`/api/dealer/cars/${encodeURIComponent(carId)}`, {
        method: 'DELETE',
        credentials: 'include',
        signal: controller.signal,
      });
      if (!mountedRef.current || controller.signal.aborted) return;

      if (res.status === 401) {
        resetSignedOutState(true);
        return;
      }

      if (!res.ok) {
        const data = await readJsonSafe<{ message?: string }>(res);
        setErrorNotice(data?.message || t.dealer.deleteError);
        return;
      }
      setConfirmDeleteCarId((prev) => (prev === carId ? null : prev));
      setEditingPriceCarId((prev) => (prev === carId ? null : prev));
      setStatusNotice(t.dealer.deletedNotice);
      await loadDealerState();
      if (mountedRef.current && !controller.signal.aborted) {
        onInventoryChanged?.();
      }
    } catch (err) {
      if (isAbortError(err) || !mountedRef.current) return;
      setErrorNotice(t.dealer.deleteError);
    } finally {
      release();
      deletingCarIdsRef.current.delete(carId);
      if (mountedRef.current) {
        setDeletingCarIds((prev) => {
          if (!prev.has(carId)) return prev;
          const next = new Set(prev);
          next.delete(carId);
          return next;
        });
      }
    }
  };

  const handleSaveBranding = async (e: React.FormEvent) => {
    e.preventDefault();
    if (savingBrandingRef.current) return;

    const cleanName = brandName.trim();
    const cleanCtaLabel = ctaLabel.trim();
    const cleanCtaUrl = ctaUrl.trim();
    if (
      !cleanName ||
      !cleanCtaLabel ||
      !HEX_COLOR_RE.test(accentColor) ||
      (cleanCtaUrl && !isValidCtaUrl(cleanCtaUrl))
    ) {
      setErrorNotice(t.dealer.brandingSaveError);
      return;
    }

    savingBrandingRef.current = true;
    setSavingBranding(true);
    setStatusNotice(null);
    setErrorNotice(null);
    const { controller, release } = createActionController();

    try {
      const res = await fetch('/api/dealer/branding', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        signal: controller.signal,
        body: JSON.stringify({
          name: cleanName,
          accentColor,
          ctaLabel: cleanCtaLabel,
          ctaUrl: cleanCtaUrl,
        }),
      });
      if (!mountedRef.current || controller.signal.aborted) return;

      if (res.status === 401) {
        resetSignedOutState(true);
        return;
      }

      if (!res.ok) {
        const data = await readJsonSafe<{ message?: string }>(res);
        setErrorNotice(data?.message || t.dealer.brandingSaveError);
        return;
      }
      brandingDirtyRef.current = false;
      setStatusNotice(t.dealer.brandingSavedNotice);
      await loadDealerState();
    } catch (err) {
      if (isAbortError(err) || !mountedRef.current) return;
      setErrorNotice(t.dealer.brandingSaveError);
    } finally {
      release();
      savingBrandingRef.current = false;
      if (mountedRef.current) {
        setSavingBranding(false);
      }
    }
  };

  const handleAddUser = async (e: React.FormEvent) => {
    e.preventDefault();
    if (addingUserRef.current) return;

    const cleanEmail = newMemberEmail.trim().toLowerCase();
    if (!EMAIL_RE.test(cleanEmail) || cleanEmail.length > 254) {
      setErrorNotice(t.dealer.authorizeError);
      return;
    }

    addingUserRef.current = true;
    setAddingUser(true);
    setStatusNotice(null);
    setErrorNotice(null);
    const { controller, release } = createActionController();

    try {
      const res = await fetch('/api/dealer/users', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        signal: controller.signal,
        body: JSON.stringify({ email: cleanEmail, role: newMemberRole }),
      });
      if (!mountedRef.current || controller.signal.aborted) return;

      if (res.status === 401) {
        resetSignedOutState(true);
        return;
      }

      const data = await readJsonSafe<{ message?: string; email?: string }>(res);
      if (!res.ok) {
        setErrorNotice(data?.message || t.dealer.authorizeError);
        return;
      }
      setNewMemberEmail('');
      setNewMemberRole('customer');
      setStatusNotice(t.dealer.authorizedNotice(data?.email || cleanEmail));
      await loadDealerState();
    } catch (err) {
      if (isAbortError(err) || !mountedRef.current) return;
      setErrorNotice(t.dealer.authorizeError);
    } finally {
      release();
      addingUserRef.current = false;
      if (mountedRef.current) {
        setAddingUser(false);
      }
    }
  };

  const handleToggleUserRole = async (id: string, currentRole: string) => {
    if (busyUserIdsRef.current.has(id)) return;
    busyUserIdsRef.current.add(id);
    setBusyUserIds((prev) => {
      const next = new Set(prev);
      next.add(id);
      return next;
    });
    setStatusNotice(null);
    setErrorNotice(null);
    const { controller, release } = createActionController();

    const nextRole = isOwnerRole(currentRole) ? 'customer' : 'owner';
    try {
      const res = await fetch(`/api/dealer/users/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        signal: controller.signal,
        body: JSON.stringify({ role: nextRole }),
      });
      if (!mountedRef.current || controller.signal.aborted) return;

      if (res.status === 401) {
        resetSignedOutState(true);
        return;
      }

      const data = await readJsonSafe<{ message?: string }>(res);
      if (!res.ok) {
        setErrorNotice(data?.message || t.dealer.authorizeError);
        return;
      }
      setStatusNotice(t.dealer.roleUpdatedNotice);
      await loadDealerState();
    } catch (err) {
      if (isAbortError(err) || !mountedRef.current) return;
      setErrorNotice(t.dealer.authorizeError);
    } finally {
      release();
      busyUserIdsRef.current.delete(id);
      if (mountedRef.current) {
        setBusyUserIds((prev) => {
          if (!prev.has(id)) return prev;
          const next = new Set(prev);
          next.delete(id);
          return next;
        });
      }
    }
  };

  const handleRemoveUser = async (id: string) => {
    if (busyUserIdsRef.current.has(id)) return;
    busyUserIdsRef.current.add(id);
    setBusyUserIds((prev) => {
      const next = new Set(prev);
      next.add(id);
      return next;
    });
    setStatusNotice(null);
    setErrorNotice(null);
    const { controller, release } = createActionController();

    try {
      const res = await fetch(`/api/dealer/users/${encodeURIComponent(id)}`, {
        method: 'DELETE',
        credentials: 'include',
        signal: controller.signal,
      });
      if (!mountedRef.current || controller.signal.aborted) return;

      if (res.status === 401) {
        resetSignedOutState(true);
        return;
      }

      const data = await readJsonSafe<{ message?: string }>(res);
      if (!res.ok) {
        setErrorNotice(data?.message || t.dealer.removeUserError);
        return;
      }
      setStatusNotice(t.dealer.removedUserNotice);
      await loadDealerState();
    } catch (err) {
      if (isAbortError(err) || !mountedRef.current) return;
      setErrorNotice(t.dealer.removeUserError);
    } finally {
      release();
      busyUserIdsRef.current.delete(id);
      if (mountedRef.current) {
        setBusyUserIds((prev) => {
          if (!prev.has(id)) return prev;
          const next = new Set(prev);
          next.delete(id);
          return next;
        });
      }
    }
  };

  return (
    <div className="space-y-5">
      <div className="rounded-3xl border border-[#c8a24f]/30 bg-zinc-950/90 p-5 space-y-4">
        {/* Account & Role Header */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <ShieldCheck className="h-5 w-5 text-[#c8a24f]" />
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-sm font-semibold uppercase tracking-[0.16em] text-white">
                  {t.dealer.portalTitle}
                </h2>
                {session && (
                  <span
                    className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[10px] font-semibold uppercase tracking-wider ${
                      isOwner
                        ? 'border border-[#c8a24f]/50 bg-[#c8a24f]/15 text-[#f0d890]'
                        : 'border border-white/15 bg-zinc-900 text-zinc-200'
                    }`}
                  >
                    <UserCheck className="h-3 w-3" />
                    {isOwner ? t.dealer.roleOwner : t.dealer.roleCustomer}
                  </span>
                )}
              </div>
              <p className="text-xs text-zinc-400">
                {session
                  ? t.dealer.signedInSummary(
                      session.user.email,
                      session.tenant.activeSlots ?? 0,
                      session.tenant.maxCarSlots ?? 10,
                    )
                  : t.dealer.signInSubtitle}
              </p>
            </div>
          </div>

          {session && (
            <button
              type="button"
              disabled={loggingOut}
              onClick={handleLogout}
              className="inline-flex items-center gap-1.5 rounded-full border border-white/15 px-3.5 py-1.5 text-xs text-zinc-300 hover:border-[#c8a24f] hover:text-white disabled:opacity-50 cursor-pointer"
            >
              <LogOut className="h-3.5 w-3.5" />
              {t.dealer.signOut}
            </button>
          )}
        </div>

        {/* Magic Link Sign-In Form */}
        {!session && (
          <form onSubmit={handleRequestMagicLink} className="flex flex-wrap items-center gap-2">
            <div className="relative flex-1 min-w-[220px]">
              <Mail className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-zinc-500" />
              <input
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder={t.dealer.emailPlaceholder}
                className="w-full rounded-full border border-white/15 bg-black py-2 pl-9 pr-4 text-xs text-white placeholder:text-zinc-500 focus:border-[#c8a24f] focus:outline-none"
              />
            </div>
            <button
              type="submit"
              disabled={sendingLink}
              className="inline-flex items-center gap-1.5 rounded-full bg-[#c8a24f] px-4 py-2 text-xs font-semibold uppercase tracking-wider text-black hover:bg-[#d4af37] disabled:opacity-50 cursor-pointer"
            >
              <KeyRound className="h-3.5 w-3.5" />
              {sendingLink ? t.dealer.sendingMagicLink : t.dealer.sendMagicLink}
            </button>
          </form>
        )}

        {authMsg && <p className="text-xs text-[#e5c97b]">{authMsg}</p>}
        {statusNotice && <p className="text-xs text-emerald-300">{statusNotice}</p>}
        {errorNotice && <p className="text-xs text-rose-400">{errorNotice}</p>}

        {/* Showroom Inventory Management (Available / Reserved / Sold + Price & Offer Controls + Delete) */}
        {session && (
          <div className="border-t border-white/10 pt-4 space-y-3">
            <p className="text-[11px] font-semibold uppercase tracking-[0.16em] text-zinc-400">
              {t.dealer.inventoryTitle(
                session.tenant.activeSlots ?? 0,
                session.tenant.maxCarSlots ?? 10,
              )}
            </p>

            {cars.length === 0 ? (
              <p className="rounded-2xl border border-white/10 bg-black/50 px-4 py-4 text-xs text-zinc-400">
                {t.dealer.emptyInventory}
              </p>
            ) : (
              <div className="divide-y divide-white/10 rounded-2xl border border-white/10 bg-black/70">
                {cars.map((car) => {
                  const isEditingPrice = editingPriceCarId === car.id;
                  const isConfirmingDelete = confirmDeleteCarId === car.id;
                  const isUpdatingStatus = updatingStatusCarIds.has(car.id);
                  const isDeleting = deletingCarIds.has(car.id);
                  const isPriceSavingThisCar = savingPrice && isEditingPrice;
                  const parsedDraftPrice = parseValidPrice(draftPriceEur);
                  const isValidDraftPrice = parsedDraftPrice !== null;
                  const isPriceDrop = isValidDraftPrice && parsedDraftPrice < car.priceEur;
                  const isKeepingSameOffer =
                    isValidDraftPrice &&
                    parsedDraftPrice === car.priceEur &&
                    Boolean(car.showPriceDrop) &&
                    Boolean(car.previousPriceEur && car.previousPriceEur > car.priceEur);

                  const previewPreviousPrice =
                    isPriceDrop && draftShowOffer
                      ? car.showPriceDrop && car.previousPriceEur && car.previousPriceEur > car.priceEur
                        ? car.previousPriceEur
                        : car.priceEur
                      : isKeepingSameOffer && draftShowOffer
                        ? car.previousPriceEur
                        : undefined;

                  const previewCar: CarConfig = {
                    ...car,
                    priceEur: isValidDraftPrice ? parsedDraftPrice : car.priceEur,
                    previousPriceEur: previewPreviousPrice,
                    showPriceDrop: Boolean((isPriceDrop || isKeepingSameOffer) && draftShowOffer),
                  };

                  return (
                    <div key={car.id} className="px-4 py-3 space-y-3 text-xs">
                      <div className="flex flex-wrap items-center justify-between gap-3">
                        <div className="flex items-center gap-3 min-w-0">
                          <img
                            src={car.heroFrame}
                            alt={`${car.year} ${car.make} ${car.model}`}
                            className="h-11 w-16 shrink-0 rounded-lg border border-white/10 object-cover bg-black"
                          />
                          <div className="min-w-0 space-y-0.5">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="font-medium text-white truncate">
                                {car.year} {car.make} {car.model}
                              </span>
                              <VehicleStatusPill status={car.status} />
                            </div>
                            <div>
                              <VehiclePriceDisplay car={car} size="sm" />
                            </div>
                          </div>
                        </div>

                        <div className="flex flex-wrap items-center gap-1.5">
                          {(
                            [
                              { key: 'active', label: t.status.available },
                              { key: 'reserved', label: t.status.reserved },
                              { key: 'sold', label: t.status.sold },
                            ] as const
                          ).map((st) => (
                            <button
                              key={st.key}
                              type="button"
                              disabled={isUpdatingStatus || isDeleting || isPriceSavingThisCar}
                              onClick={() => handleStatusChange(car, st.key)}
                              className={`rounded-full px-3 py-1 text-[10px] font-semibold uppercase tracking-wider transition disabled:opacity-50 cursor-pointer ${
                                (car.status ?? 'active') === st.key
                                  ? 'bg-[#c8a24f] text-black'
                                  : 'border border-white/10 text-zinc-400 hover:border-[#c8a24f]/50 hover:text-white'
                              }`}
                            >
                              {st.label}
                            </button>
                          ))}

                          <button
                            type="button"
                            disabled={isUpdatingStatus || isDeleting || savingPrice}
                            onClick={() => openPriceEditor(car)}
                            className={`inline-flex items-center gap-1 rounded-full border px-3 py-1 text-[10px] font-semibold uppercase tracking-wider transition disabled:opacity-50 cursor-pointer ${
                              isEditingPrice
                                ? 'border-[#c8a24f] bg-[#c8a24f]/15 text-[#f0d890]'
                                : 'border-white/15 text-zinc-300 hover:border-[#c8a24f]/60 hover:text-white'
                            }`}
                          >
                            <BadgeEuro className="h-3 w-3" />
                            {t.dealer.editPriceBtn}
                          </button>

                          {!isConfirmingDelete ? (
                            <button
                              type="button"
                              disabled={isUpdatingStatus || isDeleting || isPriceSavingThisCar}
                              onClick={() => {
                                if (editingPriceCarId === car.id) setEditingPriceCarId(null);
                                setConfirmDeleteCarId(car.id);
                              }}
                              title={t.dealer.deleteBtn}
                              className="inline-flex items-center gap-1 rounded-full border border-rose-500/30 px-2.5 py-1 text-[10px] font-semibold uppercase tracking-wider text-rose-400 hover:bg-rose-500/20 disabled:opacity-50 cursor-pointer"
                            >
                              <Trash2 className="h-3 w-3" />
                              {t.dealer.deleteBtn}
                            </button>
                          ) : (
                            <div className="inline-flex items-center gap-1.5 rounded-full border border-rose-500/40 bg-rose-950/40 px-2.5 py-0.5">
                              <span className="text-[10px] text-rose-200">
                                {t.dealer.confirmDeletePrompt}
                              </span>
                              <button
                                type="button"
                                disabled={isUpdatingStatus || isDeleting || isPriceSavingThisCar}
                                onClick={() => handleConfirmDelete(car.id)}
                                className="rounded-full bg-rose-500 px-2 py-0.5 text-[10px] font-semibold text-white hover:bg-rose-400 disabled:opacity-50 cursor-pointer"
                              >
                                {t.dealer.confirmDeleteBtn}
                              </button>
                              <button
                                type="button"
                                disabled={isDeleting}
                                onClick={() => setConfirmDeleteCarId(null)}
                                className="text-[10px] text-zinc-300 hover:text-white disabled:opacity-50 cursor-pointer"
                              >
                                {t.dealer.cancelBtn}
                              </button>
                            </div>
                          )}
                        </div>
                      </div>

                      {/* Inline Price Editor with Cash/Financed, DGT Sticker & Offer/Silent Update */}
                      {isEditingPrice && (
                        <div className="rounded-2xl border border-[#c8a24f]/30 bg-zinc-950/90 p-4 space-y-3">
                          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 items-end">
                            <label className="space-y-1">
                              <span className="text-[11px] uppercase tracking-wider text-zinc-400">
                                {t.pricing.cashLabel} (€)
                              </span>
                              <input
                                type="number"
                                min={1}
                                max={MAX_PRICE_EUR}
                                step={50}
                                value={draftPriceEur}
                                onChange={(e) => setDraftPriceEur(e.target.value)}
                                className="w-full rounded-xl border border-white/15 bg-black px-3 py-2 font-mono text-sm text-white focus:border-[#c8a24f] focus:outline-none"
                              />
                            </label>

                            <label className="space-y-1">
                              <span className="text-[11px] uppercase tracking-wider text-zinc-400">
                                {t.pricing.financedLabel} (€)
                              </span>
                              <input
                                type="number"
                                min={0}
                                max={MAX_PRICE_EUR}
                                step={50}
                                value={draftFinancedPriceEur}
                                placeholder={t.staff.fieldPlaceholder}
                                onChange={(e) => setDraftFinancedPriceEur(e.target.value)}
                                className="w-full rounded-xl border border-white/15 bg-black px-3 py-2 font-mono text-sm text-white placeholder:font-sans placeholder:text-zinc-500 focus:border-[#c8a24f] focus:outline-none"
                              />
                            </label>

                            <label className="space-y-1">
                              <span className="text-[11px] uppercase tracking-wider text-zinc-400">
                                {t.dgt.fieldLabel}
                              </span>
                              <div className="flex items-center gap-2">
                                <select
                                  value={draftEnvBadge}
                                  onChange={(e) => setDraftEnvBadge(e.target.value as EnvironmentalBadge)}
                                  className="w-full min-w-0 rounded-xl border border-white/15 bg-black px-3 py-2 text-xs text-white focus:border-[#c8a24f] focus:outline-none"
                                >
                                  <option value="NONE">{t.dgt.none}</option>
                                  <option value="0">{t.dgt.label0}</option>
                                  <option value="ECO">{t.dgt.labelEco}</option>
                                  <option value="C">{t.dgt.labelC}</option>
                                  <option value="B">{t.dgt.labelB}</option>
                                </select>
                                <DgtSticker badge={draftEnvBadge} size="sm" />
                              </div>
                            </label>
                          </div>

                          <div className="rounded-xl border border-white/10 bg-black/70 px-3 py-2 flex items-center justify-between gap-2">
                            <span className="text-[10px] uppercase tracking-wider text-zinc-500">
                              {t.dealer.previewLabel}
                            </span>
                            <div className="flex items-center gap-2.5">
                              <DgtSticker badge={draftEnvBadge} size="sm" />
                              <VehiclePriceDisplay car={previewCar} size="sm" align="right" />
                            </div>
                          </div>

                          {(isPriceDrop || isKeepingSameOffer) && (
                            <div className="space-y-2">
                              <p className="text-[11px] font-semibold uppercase tracking-wider text-[#c8a24f]">
                                {t.dealer.priceDropTitle}
                              </p>
                              <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                                <button
                                  type="button"
                                  onClick={() => setDraftShowOffer(true)}
                                  className={`flex items-start gap-2.5 rounded-xl border p-3 text-left transition cursor-pointer ${
                                    draftShowOffer
                                      ? 'border-[#c8a24f] bg-[#c8a24f]/10 text-white'
                                      : 'border-white/10 bg-black/50 text-zinc-400 hover:border-white/25'
                                  }`}
                                >
                                  <Tag
                                    className={`mt-0.5 h-4 w-4 shrink-0 ${
                                      draftShowOffer ? 'text-[#d4af37]' : 'text-zinc-500'
                                    }`}
                                  />
                                  <div className="space-y-0.5">
                                    <div className="flex items-center gap-1.5 text-xs font-semibold text-white">
                                      {t.dealer.priceDropOfferTitle}
                                      {draftShowOffer && (
                                        <CheckCircle2 className="h-3.5 w-3.5 text-[#d4af37]" />
                                      )}
                                    </div>
                                    <p className="text-[11px] leading-relaxed text-zinc-400">
                                      {t.dealer.priceDropOfferDesc}
                                    </p>
                                  </div>
                                </button>

                                <button
                                  type="button"
                                  onClick={() => setDraftShowOffer(false)}
                                  className={`flex items-start gap-2.5 rounded-xl border p-3 text-left transition cursor-pointer ${
                                    !draftShowOffer
                                      ? 'border-[#c8a24f] bg-[#c8a24f]/10 text-white'
                                      : 'border-white/10 bg-black/50 text-zinc-400 hover:border-white/25'
                                  }`}
                                >
                                  <EyeOff
                                    className={`mt-0.5 h-4 w-4 shrink-0 ${
                                      !draftShowOffer ? 'text-[#d4af37]' : 'text-zinc-500'
                                    }`}
                                  />
                                  <div className="space-y-0.5">
                                    <div className="flex items-center gap-1.5 text-xs font-semibold text-white">
                                      {t.dealer.priceDropSilentTitle}
                                      {!draftShowOffer && (
                                        <CheckCircle2 className="h-3.5 w-3.5 text-[#d4af37]" />
                                      )}
                                    </div>
                                    <p className="text-[11px] leading-relaxed text-zinc-400">
                                      {t.dealer.priceDropSilentDesc}
                                    </p>
                                  </div>
                                </button>
                              </div>
                            </div>
                          )}

                          {isValidDraftPrice && parsedDraftPrice >= car.priceEur && !isKeepingSameOffer && (
                            <p className="text-[11px] text-zinc-400">
                              {t.dealer.priceIncreaseNote}{' '}
                              {car.showPriceDrop ? t.dealer.priceClearOfferNote : ''}
                            </p>
                          )}

                          <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                            <div>
                              {car.showPriceDrop && (
                                <button
                                  type="button"
                                  disabled={savingPrice}
                                  onClick={() => handleClearOfferBadge(car.id)}
                                  className="rounded-full border border-white/15 px-3 py-1.5 text-[11px] text-zinc-300 hover:border-[#c8a24f] hover:text-white disabled:opacity-50 cursor-pointer"
                                >
                                  {t.dealer.removeOfferBtn} (
                                  {formatCurrencyEur(car.priceEur, locale)})
                                </button>
                              )}
                            </div>

                            <div className="flex items-center gap-2">
                              <button
                                type="button"
                                disabled={savingPrice}
                                onClick={() => setEditingPriceCarId(null)}
                                className="rounded-full border border-white/15 px-3.5 py-1.5 text-xs text-zinc-300 hover:text-white disabled:opacity-50 cursor-pointer"
                              >
                                {t.dealer.cancelBtn}
                              </button>
                              <button
                                type="button"
                                disabled={savingPrice || !isValidDraftPrice}
                                onClick={() => handleSavePrice(car)}
                                className="rounded-full bg-[#c8a24f] px-4 py-1.5 text-xs font-semibold uppercase tracking-wider text-black hover:bg-[#d4af37] disabled:opacity-40 cursor-pointer"
                              >
                                {savingPrice ? t.dealer.savingPriceBtn : t.dealer.savePriceBtn}
                              </button>
                            </div>
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {/* Owner-Only: Authorized Login Emails (Owner & Customer Profiles) */}
        {session && isOwner && (
          <div className="border-t border-white/10 pt-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-[11px] font-semibold uppercase tracking-[0.16em] text-zinc-300">
                <Users className="h-3.5 w-3.5 text-[#c8a24f]" />
                {t.dealer.usersTitle}
              </div>
              <span className="text-[11px] text-zinc-500">{t.dealer.resendTip}</span>
            </div>

            <div className="flex flex-col sm:flex-row sm:flex-wrap gap-2">
              {teamUsers.map((u) => {
                const userIsOwner = isOwnerRole(u.role);
                const isBusy = busyUserIds.has(u.id);
                return (
                  <div
                    key={u.id}
                    className="flex flex-wrap items-center gap-x-2 gap-y-1.5 max-w-full rounded-2xl sm:rounded-full border border-white/15 bg-black/80 px-3 py-1.5 text-xs text-zinc-200"
                  >
                    <span className="break-all sm:break-normal">{u.email}</span>
                    <span className="text-[10px] uppercase tracking-wider text-[#c8a24f] whitespace-nowrap">
                      {userIsOwner ? t.dealer.roleOwner : t.dealer.roleCustomer}
                    </span>
                    {u.id !== session.user.id && (
                      <div className="inline-flex items-center gap-1.5 ml-auto sm:ml-0">
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => handleToggleUserRole(u.id, u.role)}
                          className="rounded-full border border-white/10 px-2.5 py-0.5 text-[10px] text-zinc-400 hover:border-[#c8a24f]/50 hover:text-white disabled:opacity-50 cursor-pointer whitespace-nowrap"
                        >
                          {userIsOwner ? t.dealer.switchRoleToCustomer : t.dealer.switchRoleToOwner}
                        </button>
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => handleRemoveUser(u.id)}
                          title={t.dealer.deleteBtn}
                          className="p-0.5 text-zinc-500 hover:text-rose-400 disabled:opacity-50 cursor-pointer"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>

            <form onSubmit={handleAddUser} className="flex flex-col sm:flex-row sm:flex-wrap items-stretch sm:items-center gap-2">
              <input
                type="email"
                required
                value={newMemberEmail}
                onChange={(e) => setNewMemberEmail(e.target.value)}
                placeholder={t.dealer.addEmailPlaceholder}
                className="w-full min-w-0 sm:flex-1 sm:min-w-[200px] rounded-full border border-white/15 bg-black px-3.5 py-2 sm:py-1.5 text-xs text-white placeholder:text-zinc-500 focus:border-[#c8a24f] focus:outline-none"
              />
              <select
                value={newMemberRole}
                onChange={(e) =>
                  setNewMemberRole(e.target.value === 'owner' ? 'owner' : 'customer')
                }
                className="w-full min-w-0 max-w-full sm:w-auto truncate rounded-full border border-white/15 bg-black px-3 py-2 sm:py-1.5 text-xs text-zinc-200 focus:border-[#c8a24f] focus:outline-none"
              >
                <option value="customer">{t.dealer.roleOptionCustomer}</option>
                <option value="owner">{t.dealer.roleOptionOwner}</option>
              </select>
              <button
                type="submit"
                disabled={addingUser}
                className="inline-flex items-center justify-center gap-1.5 rounded-full border border-[#c8a24f]/50 bg-[#c8a24f]/15 px-3.5 py-2 sm:py-1.5 text-xs font-semibold text-[#e5c97b] hover:bg-[#c8a24f] hover:text-black transition disabled:opacity-50 cursor-pointer whitespace-nowrap"
              >
                <UserPlus className="h-3.5 w-3.5" />
                {t.dealer.addEmailBtn}
              </button>
            </form>
          </div>
        )}

        {/* Owner-Only: Dealership Branding Settings */}
        {session && isOwner && (
          <form onSubmit={handleSaveBranding} className="border-t border-white/10 pt-4 space-y-3">
            <p className="text-[11px] font-semibold uppercase tracking-[0.16em] text-zinc-300 flex items-center gap-2">
              <Palette className="h-3.5 w-3.5 text-[#c8a24f]" />
              {t.dealer.brandingTitle}
            </p>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <label className="text-xs space-y-1">
                <span className="text-zinc-400">{t.dealer.accentColorLabel}</span>
                <input
                  type="color"
                  value={accentColor}
                  onChange={(e) => {
                    brandingDirtyRef.current = true;
                    setAccentColor(e.target.value);
                  }}
                  className="h-9 w-full rounded-xl border border-white/15 bg-black p-1 cursor-pointer"
                />
              </label>
              <label className="text-xs space-y-1">
                <span className="text-zinc-400">{t.dealer.ctaLabel}</span>
                <input
                  type="text"
                  required
                  value={ctaLabel}
                  onChange={(e) => {
                    brandingDirtyRef.current = true;
                    setCtaLabel(e.target.value);
                  }}
                  className="w-full rounded-xl border border-white/15 bg-black px-3 py-2 text-xs text-white"
                />
              </label>
              <label className="text-xs space-y-1">
                <span className="text-zinc-400">{t.dealer.ctaUrlLabel}</span>
                <input
                  type="text"
                  inputMode="url"
                  value={ctaUrl}
                  onChange={(e) => {
                    brandingDirtyRef.current = true;
                    setCtaUrl(e.target.value);
                  }}
                  className="w-full rounded-xl border border-white/15 bg-black px-3 py-2 text-xs text-white"
                />
              </label>
            </div>
            <div className="flex justify-end">
              <button
                type="submit"
                disabled={savingBranding}
                className="rounded-full bg-[#c8a24f] px-4 py-1.5 text-xs font-semibold uppercase tracking-wider text-black hover:bg-[#d4af37] disabled:opacity-50 cursor-pointer"
              >
                {t.dealer.saveBrandingBtn}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
};
