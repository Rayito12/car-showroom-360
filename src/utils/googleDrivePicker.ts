import type { Locale } from '../types/car';

const DRIVE_FILE_SCOPE = 'https://www.googleapis.com/auth/drive.file';
const GAPI_SCRIPT_URL = 'https://apis.google.com/js/api.js';
const GIS_SCRIPT_URL = 'https://accounts.google.com/gsi/client';

interface TokenCacheEntry {
  accessToken: string;
  expiresAtMs: number;
  clientId: string;
}

let cachedToken: TokenCacheEntry | null = null;
let gapiLoadPromise: Promise<void> | null = null;
let gisLoadPromise: Promise<void> | null = null;

export function extractGoogleAppId(clientId: string): string | null {
  const trimmed = clientId.trim();
  if (!trimmed) return null;
  const prefix = trimmed.split('-')[0]?.trim();
  return prefix && /^\d+$/.test(prefix) ? prefix : null;
}

function loadScriptOnce(src: string, checkLoaded: () => boolean): Promise<void> {
  if (checkLoaded()) return Promise.resolve();
  return new Promise<void>((resolve, reject) => {
    const existing = document.querySelector<HTMLScriptElement>(`script[src="${src}"]`);
    if (existing) {
      existing.addEventListener('load', () => resolve(), { once: true });
      existing.addEventListener('error', () => reject(new Error(`Failed to load ${src}`)), {
        once: true,
      });
      return;
    }
    const script = document.createElement('script');
    script.src = src;
    script.async = true;
    script.defer = true;
    script.onload = () => resolve();
    script.onerror = () => reject(new Error(`Failed to load ${src}`));
    document.head.appendChild(script);
  });
}

async function ensurePickerApiLoaded(): Promise<void> {
  if (!gapiLoadPromise) {
    gapiLoadPromise = loadScriptOnce(
      GAPI_SCRIPT_URL,
      () => typeof window !== 'undefined' && Boolean(window.gapi),
    ).then(
      () =>
        new Promise<void>((resolve, reject) => {
          if (!window.gapi) {
            reject(new Error('Google API script did not initialize.'));
            return;
          }
          window.gapi.load('picker', {
            callback: () => resolve(),
            onerror: () => reject(new Error('Failed to load Google Picker library.')),
          });
        }),
    );
  }
  try {
    await gapiLoadPromise;
  } catch (err) {
    gapiLoadPromise = null;
    throw err;
  }
}

async function ensureGisLoaded(): Promise<void> {
  if (!gisLoadPromise) {
    gisLoadPromise = loadScriptOnce(
      GIS_SCRIPT_URL,
      () => typeof window !== 'undefined' && Boolean(window.google?.accounts?.oauth2),
    );
  }
  try {
    await gisLoadPromise;
  } catch (err) {
    gisLoadPromise = null;
    throw err;
  }
}

async function getDriveAccessToken(clientId: string): Promise<string> {
  if (
    cachedToken &&
    cachedToken.clientId === clientId &&
    Date.now() < cachedToken.expiresAtMs
  ) {
    return cachedToken.accessToken;
  }

  await ensureGisLoaded();

  const oauth2 = window.google?.accounts?.oauth2;
  if (!oauth2) {
    throw new Error('Google Identity Services could not be initialized.');
  }

  return new Promise<string>((resolve, reject) => {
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
        const ttlSec = Math.max(60, Number(resp.expires_in ?? 3600) - 60);
        cachedToken = {
          accessToken: resp.access_token,
          expiresAtMs: Date.now() + ttlSec * 1000,
          clientId,
        };
        resolve(resp.access_token);
      },
      error_callback: (err) => {
        reject(new Error(err?.message || 'Google sign-in popup was closed or blocked.'));
      },
    });
    tokenClient.requestAccessToken({ prompt: '' });
  });
}

function normalizePickedMimeType(docMime?: string, blobType?: string, fileName?: string): string {
  const allowed = new Set(['image/webp', 'image/jpeg', 'image/png']);
  if (blobType && allowed.has(blobType)) return blobType;
  if (docMime && allowed.has(docMime)) return docMime;
  const lower = (fileName ?? '').toLowerCase();
  if (lower.endsWith('.webp')) return 'image/webp';
  if (lower.endsWith('.png')) return 'image/png';
  return 'image/jpeg';
}

async function downloadDriveFileAsFile(
  doc: GooglePickerDocument,
  accessToken: string,
): Promise<File> {
  const url = `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(doc.id)}?alt=media&supportsAllDrives=true`;
  const resp = await fetch(url, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });

  if (resp.status === 401) {
    cachedToken = null;
    throw new Error('Google Drive session expired. Please click Google Drive Picker again.');
  }

  if (!resp.ok) {
    throw new Error(`Unable to download "${doc.name || doc.id}" from Google Drive (HTTP ${resp.status}).`);
  }

  const blob = await resp.blob();
  const safeName = doc.name || `drive-${doc.id}.jpg`;
  const mimeType = normalizePickedMimeType(doc.mimeType, blob.type, safeName);
  return new File([blob], safeName, { type: mimeType });
}

export interface OpenGoogleDrivePickerOptions {
  apiKey: string;
  clientId: string;
  multiple?: boolean;
  locale?: Locale;
}

/**
 * Opens the native Google Picker dialog using GIS OAuth (`drive.file` non-sensitive scope),
 * downloads selected image files directly with the OAuth token, and returns browser File objects
 * ready for WebP optimization & R2 upload.
 */
export async function openGoogleDrivePicker(
  options: OpenGoogleDrivePickerOptions,
): Promise<File[]> {
  const apiKey = options.apiKey.trim();
  const clientId = options.clientId.trim();

  if (!apiKey || !clientId) {
    throw new Error('Google Drive Picker API credentials are not configured.');
  }

  await Promise.all([ensurePickerApiLoaded(), ensureGisLoaded()]);
  const accessToken = await getDriveAccessToken(clientId);

  const pickerNs = window.google?.picker;
  if (!pickerNs) {
    throw new Error('Google Picker SDK failed to initialize.');
  }

  const pickedDocs = await new Promise<GooglePickerDocument[]>((resolve) => {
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
        if (data.action === pickerNs.Action.PICKED) {
          resolve(data.docs ?? []);
        } else if (data.action === pickerNs.Action.CANCEL) {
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

    const picker = builder.build();
    picker.setVisible(true);
  });

  if (pickedDocs.length === 0) {
    return [];
  }

  const files: File[] = [];
  for (const doc of pickedDocs) {
    const file = await downloadDriveFileAsFile(doc, accessToken);
    files.push(file);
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

declare global {
  interface Window {
    gapi?: {
      load: (
        apiName: string,
        options: { callback: () => void; onerror?: () => void },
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
  build: () => { setVisible: (visible: boolean) => void };
}
