import type { Locale } from '../types/car';

const DRIVE_FILE_SCOPE = 'https://www.googleapis.com/auth/drive.file';
const GAPI_SCRIPT_URL = 'https://apis.google.com/js/api.js';
const GIS_SCRIPT_URL = 'https://accounts.google.com/gsi/client';
const SCRIPT_LOAD_TIMEOUT_MS = 15000;
const ALLOWED_IMAGE_MIMES = new Set(['image/webp', 'image/jpeg', 'image/png']);
const MAX_DRIVE_DOWNLOAD_BYTES = 25 * 1024 * 1024;
const REJECTED_EXT_RE =
  /\.(pdf|svg|gif|heic|heif|avif|bmp|tiff?|mp4|mov|avi|webm|mkv|m4v|wav|mp3|html?|txt|json|xml|csv|zip|rar|7z|docx?|xlsx?|pptx?|exe|dmg)$/i;

interface TokenCacheEntry {
  accessToken: string;
  expiresAtMs: number;
  clientId: string;
}

let cachedToken: TokenCacheEntry | null = null;
let inFlightTokenPromise: Promise<string> | null = null;
let inFlightTokenClientId: string | null = null;
let gapiLoadPromise: Promise<void> | null = null;
let gisLoadPromise: Promise<void> | null = null;

function createAbortError(): Error {
  if (typeof DOMException !== 'undefined') {
    return new DOMException('Operation aborted', 'AbortError');
  }
  const err = new Error('Operation aborted');
  err.name = 'AbortError';
  return err;
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw createAbortError();
  }
}

function awaitWithAbort<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) return Promise.reject(createAbortError());

  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(createAbortError());
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (err) => {
        signal.removeEventListener('abort', onAbort);
        reject(err);
      },
    );
  });
}

export function clearGoogleDriveTokenCache(): void {
  cachedToken = null;
}

export function extractGoogleAppId(clientId: string): string | null {
  const trimmed = clientId.trim();
  if (!trimmed) return null;
  const prefix = trimmed.split('-')[0]?.trim();
  return prefix && /^\d+$/.test(prefix) ? prefix : null;
}

function loadScriptOnce(src: string, checkLoaded: () => boolean): Promise<void> {
  if (checkLoaded()) return Promise.resolve();
  if (typeof document === 'undefined') {
    return Promise.reject(new Error('Google Drive Picker requires a browser document.'));
  }

  return new Promise<void>((resolve, reject) => {
    const existing = document.querySelector<HTMLScriptElement>(`script[src="${src}"]`);
    if (existing) {
      const state = existing.dataset?.loaderState;
      if (state === 'loaded') {
        if (checkLoaded()) {
          resolve();
          return;
        }
        // Loaded previously without initializing globals; remove stale tag and retry cleanly.
        existing.remove();
      } else if (state === 'error') {
        existing.remove();
      } else {
        let settled = false;
        const cleanup = () => {
          existing.removeEventListener('load', onLoad);
          existing.removeEventListener('error', onError);
          clearTimeout(timer);
        };
        const onLoad = () => {
          if (settled) return;
          settled = true;
          cleanup();
          resolve();
        };
        const onError = () => {
          if (settled) return;
          settled = true;
          cleanup();
          existing.remove();
          reject(new Error(`Failed to load ${src}`));
        };
        const timer = setTimeout(() => {
          if (settled) return;
          settled = true;
          cleanup();
          if (checkLoaded()) {
            resolve();
          } else {
            existing.remove();
            reject(new Error(`Timed out loading ${src}`));
          }
        }, SCRIPT_LOAD_TIMEOUT_MS);

        existing.addEventListener('load', onLoad, { once: true });
        existing.addEventListener('error', onError, { once: true });
        // Handle synchronous completion between querySelector and addEventListener
        if (checkLoaded()) {
          settled = true;
          cleanup();
          resolve();
        }
        return;
      }
    }

    const script = document.createElement('script');
    script.src = src;
    script.async = true;
    script.defer = true;
    if (script.dataset) {
      script.dataset.loaderState = 'loading';
    }

    let settled = false;
    const cleanup = () => {
      script.onload = null;
      script.onerror = null;
      clearTimeout(timer);
    };

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      cleanup();
      if (script.dataset) script.dataset.loaderState = 'error';
      script.remove();
      reject(new Error(`Timed out loading ${src}`));
    }, SCRIPT_LOAD_TIMEOUT_MS);

    script.onload = () => {
      if (settled) return;
      settled = true;
      cleanup();
      if (script.dataset) script.dataset.loaderState = 'loaded';
      resolve();
    };
    script.onerror = () => {
      if (settled) return;
      settled = true;
      cleanup();
      if (script.dataset) script.dataset.loaderState = 'error';
      script.remove();
      reject(new Error(`Failed to load ${src}`));
    };

    document.head.appendChild(script);
  });
}

async function ensurePickerApiLoaded(): Promise<void> {
  if (typeof window !== 'undefined' && window.google?.picker) {
    return;
  }

  if (!gapiLoadPromise) {
    gapiLoadPromise = loadScriptOnce(
      GAPI_SCRIPT_URL,
      () => typeof window !== 'undefined' && Boolean(window.gapi?.load),
    )
      .then(
        () =>
          new Promise<void>((resolve, reject) => {
            if (!window.gapi?.load) {
              reject(new Error('Google API script did not initialize.'));
              return;
            }
            if (window.google?.picker) {
              resolve();
              return;
            }
            window.gapi.load('picker', {
              callback: () => resolve(),
              onerror: () => reject(new Error('Failed to load Google Picker library.')),
              timeout: SCRIPT_LOAD_TIMEOUT_MS,
              ontimeout: () => reject(new Error('Timed out loading Google Picker library.')),
            });
          }),
      )
      .catch((err) => {
        gapiLoadPromise = null;
        throw err;
      });
  }

  await gapiLoadPromise;
}

async function ensureGisLoaded(): Promise<void> {
  if (typeof window !== 'undefined' && window.google?.accounts?.oauth2) {
    return;
  }

  if (!gisLoadPromise) {
    gisLoadPromise = loadScriptOnce(
      GIS_SCRIPT_URL,
      () => typeof window !== 'undefined' && Boolean(window.google?.accounts?.oauth2),
    ).catch((err) => {
      gisLoadPromise = null;
      throw err;
    });
  }

  await gisLoadPromise;
}

async function getDriveAccessToken(clientId: string, signal?: AbortSignal): Promise<string> {
  throwIfAborted(signal);

  if (
    cachedToken &&
    cachedToken.clientId === clientId &&
    Date.now() < cachedToken.expiresAtMs
  ) {
    return cachedToken.accessToken;
  }

  if (inFlightTokenPromise && inFlightTokenClientId === clientId) {
    return awaitWithAbort(inFlightTokenPromise, signal);
  }

  await ensureGisLoaded();
  throwIfAborted(signal);

  const oauth2 = window.google?.accounts?.oauth2;
  if (!oauth2) {
    throw new Error('Google Identity Services could not be initialized.');
  }

  const tokenPromise = new Promise<string>((resolve, reject) => {
    try {
      const tokenClient = oauth2.initTokenClient({
        client_id: clientId,
        scope: DRIVE_FILE_SCOPE,
        include_granted_scopes: false,
        callback: (resp) => {
          if (resp.error || !resp.access_token) {
            reject(
              new Error(resp.error_description || resp.error || 'Google Drive authorization failed.'),
            );
            return;
          }
          const rawExpires = resp.expires_in === undefined ? 3600 : Number(resp.expires_in);
          const expiresInSec = Number.isFinite(rawExpires) ? rawExpires : 3600;
          if (expiresInSec <= 0) {
            cachedToken = null;
          } else {
            const bufferSec = Math.min(60, Math.floor(expiresInSec / 2));
            const ttlMs = Math.max(1000, (expiresInSec - bufferSec) * 1000);
            cachedToken = {
              accessToken: resp.access_token,
              expiresAtMs: Date.now() + ttlMs,
              clientId,
            };
          }
          resolve(resp.access_token);
        },
        error_callback: (err) => {
          reject(new Error(err?.message || 'Google sign-in popup was closed or blocked.'));
        },
      });
      tokenClient.requestAccessToken({ prompt: '' });
    } catch (err) {
      reject(err instanceof Error ? err : new Error('Google Identity Services failed.'));
    }
  }).finally(() => {
    if (inFlightTokenPromise === tokenPromise) {
      inFlightTokenPromise = null;
      inFlightTokenClientId = null;
    }
  });

  inFlightTokenPromise = tokenPromise;
  inFlightTokenClientId = clientId;

  const token = await awaitWithAbort(tokenPromise, signal);
  throwIfAborted(signal);
  return token;
}

function canonicalizeImageMime(raw?: string): string {
  const clean = (raw ?? '').toLowerCase().split(';')[0].trim();
  if (clean === 'image/jpg') return 'image/jpeg';
  return clean;
}

export function normalizePickedMimeType(
  docMime?: string,
  blobType?: string,
  fileName?: string,
): string {
  const normalizedBlob = canonicalizeImageMime(blobType);
  const normalizedDoc = canonicalizeImageMime(docMime);
  const displayName = fileName || 'file';

  if (normalizedBlob && normalizedBlob !== 'application/octet-stream') {
    if (ALLOWED_IMAGE_MIMES.has(normalizedBlob)) {
      return normalizedBlob;
    }
    throw new Error(
      `Unsupported Google Drive file type (${normalizedBlob}) for "${displayName}". Please select a WebP, JPEG, or PNG image.`,
    );
  }

  if (normalizedDoc && normalizedDoc !== 'application/octet-stream') {
    if (ALLOWED_IMAGE_MIMES.has(normalizedDoc)) {
      return normalizedDoc;
    }
    throw new Error(
      `Unsupported Google Drive file type (${normalizedDoc}) for "${displayName}". Please select a WebP, JPEG, or PNG image.`,
    );
  }

  const lower = (fileName ?? '').toLowerCase();
  if (REJECTED_EXT_RE.test(lower)) {
    throw new Error(
      `Unsupported file format for "${displayName}". Please select a WebP, JPEG, or PNG image.`,
    );
  }
  if (lower.endsWith('.webp')) return 'image/webp';
  if (lower.endsWith('.png')) return 'image/png';
  return 'image/jpeg';
}

async function downloadDriveFileAsFile(
  doc: GooglePickerDocument,
  accessToken: string,
  signal?: AbortSignal,
): Promise<File> {
  throwIfAborted(signal);
  const docId = typeof doc.id === 'string' ? doc.id.trim() : '';
  if (!docId) {
    throw new Error('Selected Google Drive file is missing a valid ID.');
  }
  const url = `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(docId)}?alt=media&supportsAllDrives=true`;
  const resp = await fetch(url, {
    headers: { Authorization: `Bearer ${accessToken}` },
    signal,
  });

  if (resp.status === 401) {
    if (cachedToken?.accessToken === accessToken) {
      cachedToken = null;
    }
    throw new Error('Google Drive session expired. Please click Google Drive Picker again.');
  }

  if (!resp.ok) {
    throw new Error(
      `Unable to download "${doc.name || docId}" from Google Drive (HTTP ${resp.status}).`,
    );
  }

  const contentLength = resp.headers?.get?.('content-length');
  if (contentLength) {
    const declaredBytes = Number(contentLength);
    if (Number.isFinite(declaredBytes) && declaredBytes > MAX_DRIVE_DOWNLOAD_BYTES) {
      throw new Error(
        `File "${doc.name || docId}" exceeds the 25 MB browser processing cap.`,
      );
    }
  }

  const blob = await resp.blob();
  if (blob.size === 0) {
    throw new Error(`Downloaded file "${doc.name || docId}" from Google Drive is empty.`);
  }
  if (blob.size > MAX_DRIVE_DOWNLOAD_BYTES) {
    throw new Error(
      `File "${doc.name || docId}" exceeds the 25 MB browser processing cap.`,
    );
  }

  const safeName = doc.name || `drive-${docId}.jpg`;
  const mimeType = normalizePickedMimeType(doc.mimeType, blob.type, safeName);
  return new File([blob], safeName, { type: mimeType });
}

export interface OpenGoogleDrivePickerOptions {
  apiKey: string;
  clientId: string;
  multiple?: boolean;
  locale?: Locale;
  signal?: AbortSignal;
}

/**
 * Opens the native Google Picker dialog using GIS OAuth (`drive.file` non-sensitive scope),
 * downloads selected image files directly with the OAuth token, and returns browser File objects
 * ready for WebP optimization & R2 upload.
 */
export async function openGoogleDrivePicker(
  options: OpenGoogleDrivePickerOptions,
): Promise<File[]> {
  throwIfAborted(options.signal);

  const apiKey = options.apiKey.trim();
  const clientId = options.clientId.trim();

  if (!apiKey || !clientId) {
    throw new Error('Google Drive Picker API credentials are not configured.');
  }

  await Promise.all([ensurePickerApiLoaded(), ensureGisLoaded()]);
  throwIfAborted(options.signal);

  const accessToken = await getDriveAccessToken(clientId, options.signal);
  throwIfAborted(options.signal);

  const pickerNs = window.google?.picker;
  if (!pickerNs) {
    throw new Error('Google Picker SDK failed to initialize.');
  }

  const pickedDocs = await new Promise<GooglePickerDocument[]>((resolve, reject) => {
    let pickerInstance: GooglePickerInstance | null = null;
    let settled = false;

    const cleanupAbort = () => {
      options.signal?.removeEventListener('abort', onAbort);
    };

    const onAbort = () => {
      if (settled) return;
      settled = true;
      cleanupAbort();
      try {
        pickerInstance?.setVisible(false);
        pickerInstance?.dispose?.();
      } catch {
        // ignore picker teardown errors on abort
      }
      reject(createAbortError());
    };

    if (options.signal?.aborted) {
      onAbort();
      return;
    }
    options.signal?.addEventListener('abort', onAbort, { once: true });

    try {
      const view = new pickerNs.DocsView(pickerNs.ViewId.DOCS_IMAGES)
        .setIncludeFolders(true)
        .setSelectFolderEnabled(false)
        .setMode(pickerNs.DocsViewMode.GRID);

      const builder = new pickerNs.PickerBuilder()
        .setDeveloperKey(apiKey)
        .setOAuthToken(accessToken)
        .setOrigin(window.location.origin)
        .setLocale(options.locale === 'es-ES' ? 'es' : 'en')
        .addView(view)
        .setCallback((data) => {
          if (settled) return;
          if (data.action === pickerNs.Action.PICKED) {
            settled = true;
            cleanupAbort();
            resolve(data.docs ?? []);
          } else if (data.action === pickerNs.Action.CANCEL) {
            settled = true;
            cleanupAbort();
            resolve([]);
          }
        });

      const appId = extractGoogleAppId(clientId);
      if (appId) {
        builder.setAppId(appId);
      }

      if (options.multiple) {
        builder.enableFeature(pickerNs.Feature.MULTISELECT_ENABLED);
      }

      pickerInstance = builder.build();
      pickerInstance.setVisible(true);
    } catch (err) {
      if (!settled) {
        settled = true;
        cleanupAbort();
        reject(err instanceof Error ? err : new Error('Failed to open Google Drive Picker.'));
      }
    }
  });

  if (pickedDocs.length === 0) {
    return [];
  }

  const files: File[] = [];
  for (let i = 0; i < pickedDocs.length; i++) {
    throwIfAborted(options.signal);
    const doc = pickedDocs[i];
    try {
      const file = await downloadDriveFileAsFile(doc, accessToken, options.signal);
      files.push(file);
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') {
        throw err;
      }
      if (pickedDocs.length > 1 && err instanceof Error) {
        throw new Error(`File ${i + 1}/${pickedDocs.length}: ${err.message}`);
      }
      throw err;
    }
  }
  return files;
}

interface GooglePickerDocument {
  id: string;
  name?: string;
  mimeType?: string;
}

interface GooglePickerResponse {
  action: string;
  docs?: GooglePickerDocument[];
}

interface GooglePickerInstance {
  setVisible: (visible: boolean) => void;
  dispose?: () => void;
}

declare global {
  interface Window {
    gapi?: {
      load: (
        apiName: string,
        options: {
          callback: () => void;
          onerror?: () => void;
          timeout?: number;
          ontimeout?: () => void;
        },
      ) => void;
    };
    google?: {
      accounts?: {
        oauth2?: {
          initTokenClient: (config: {
            client_id: string;
            scope: string;
            include_granted_scopes?: boolean;
            callback: (resp: {
              access_token?: string;
              expires_in?: number;
              error?: string;
              error_description?: string;
            }) => void;
            error_callback?: (err: { type?: string; message?: string }) => void;
          }) => { requestAccessToken: (opts?: { prompt?: string }) => void };
        };
      };
      picker?: {
        ViewId: { DOCS_IMAGES: string };
        DocsViewMode: { GRID: string };
        Action: { PICKED: string; CANCEL: string };
        Feature: { MULTISELECT_ENABLED: string };
        DocsView: new (viewId?: string) => {
          setIncludeFolders: (val: boolean) => GoogleDocsView;
          setSelectFolderEnabled: (val: boolean) => GoogleDocsView;
          setMode: (mode: string) => GoogleDocsView;
        };
        PickerBuilder: new () => GooglePickerBuilder;
      };
    };
  }
}

interface GoogleDocsView {
  setIncludeFolders: (val: boolean) => GoogleDocsView;
  setSelectFolderEnabled: (val: boolean) => GoogleDocsView;
  setMode: (mode: string) => GoogleDocsView;
}

interface GooglePickerBuilder {
  setAppId: (appId: string) => GooglePickerBuilder;
  setDeveloperKey: (key: string) => GooglePickerBuilder;
  setOAuthToken: (token: string) => GooglePickerBuilder;
  setOrigin: (origin: string) => GooglePickerBuilder;
  setLocale: (locale: string) => GooglePickerBuilder;
  addView: (view: GoogleDocsView) => GooglePickerBuilder;
  enableFeature: (feature: string) => GooglePickerBuilder;
  setCallback: (cb: (data: GooglePickerResponse) => void) => GooglePickerBuilder;
  build: () => GooglePickerInstance;
}
