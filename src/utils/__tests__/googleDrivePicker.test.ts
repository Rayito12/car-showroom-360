import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  clearGoogleDriveTokenCache,
  extractGoogleAppId,
  normalizePickedMimeType,
} from '../googleDrivePicker';

afterEach(() => {
  clearGoogleDriveTokenCache();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('normalizePickedMimeType', () => {
  it('accepts WebP, JPEG, PNG, and image/jpg alias', () => {
    expect(normalizePickedMimeType('image/jpeg', 'image/webp', 'car.jpg')).toBe('image/webp');
    expect(normalizePickedMimeType('image/png', '', 'car.jpg')).toBe('image/png');
    expect(normalizePickedMimeType('image/jpg', 'application/octet-stream', 'car.jpg')).toBe(
      'image/jpeg',
    );
  });

  it('rejects unsupported concrete MIME types instead of coercing to JPEG', () => {
    expect(() => normalizePickedMimeType('image/jpeg', 'text/html', 'error.html')).toThrow(
      /Unsupported Google Drive file type \(text\/html\)/,
    );
    expect(() =>
      normalizePickedMimeType('application/vnd.google-apps.document', '', 'Spec Sheet'),
    ).toThrow(/Unsupported Google Drive file type/);
    expect(() =>
      normalizePickedMimeType('application/octet-stream', 'application/octet-stream', 'photo.heic'),
    ).toThrow(/Unsupported file format/);
    expect(() =>
      normalizePickedMimeType('application/octet-stream', 'application/octet-stream', 'bundle.zip'),
    ).toThrow(/Unsupported file format/);
    expect(() =>
      normalizePickedMimeType('application/octet-stream', 'application/octet-stream', 'specs.docx'),
    ).toThrow(/Unsupported file format/);
  });

  it('infers extension when MIME is empty or application/octet-stream', () => {
    expect(
      normalizePickedMimeType('application/octet-stream', 'application/octet-stream', 'frame.png'),
    ).toBe('image/png');
    expect(normalizePickedMimeType('', '', 'frame.webp')).toBe('image/webp');
    expect(normalizePickedMimeType('', '', 'drive-123')).toBe('image/jpeg');
  });
});

describe('openGoogleDrivePicker script loading, token expiry, and cancellation', () => {
  function setupFakePickerEnvironment(options?: {
    failFirstGapiScript?: boolean;
    expiresIn?: number;
    pickedDocs?: Array<{ id: string; name?: string; mimeType?: string }>;
  }) {
    const scripts = new Map<string, FakeScript>();
    let gapiAttempts = 0;
    let tokenRequests = 0;

    interface FakeScript {
      src: string;
      async: boolean;
      defer: boolean;
      dataset: Record<string, string>;
      onload: (() => void) | null;
      onerror: (() => void) | null;
      listeners: Record<string, Array<() => void>>;
      addEventListener: (ev: string, cb: () => void) => void;
      removeEventListener: (ev: string, cb: () => void) => void;
      remove: () => void;
    }

    const fakeWin: Record<string, unknown> = {
      location: { origin: 'https://showroom.example.com' },
    };

    const fakeDoc = {
      querySelector: vi.fn((selector: string) => {
        const match = selector.match(/script\[src="([^"]+)"\]/);
        return match ? (scripts.get(match[1]) ?? null) : null;
      }),
      createElement: vi.fn((tag: string) => {
        if (tag !== 'script') return {};
        const el: FakeScript = {
          src: '',
          async: false,
          defer: false,
          dataset: {},
          onload: null,
          onerror: null,
          listeners: {},
          addEventListener(ev, cb) {
            this.listeners[ev] = this.listeners[ev] || [];
            this.listeners[ev].push(cb);
          },
          removeEventListener(ev, cb) {
            this.listeners[ev] = (this.listeners[ev] || []).filter((fn) => fn !== cb);
          },
          remove() {
            scripts.delete(this.src);
          },
        };
        return el;
      }),
      head: {
        appendChild: vi.fn((script: FakeScript) => {
          scripts.set(script.src, script);
          queueMicrotask(() => {
            if (script.src.includes('apis.google.com')) {
              gapiAttempts++;
              if (options?.failFirstGapiScript && gapiAttempts === 1) {
                script.onerror?.();
                for (const fn of script.listeners.error ?? []) fn();
                return;
              }
              fakeWin.gapi = {
                load: (_name: string, cfg: { callback: () => void }) => {
                  (fakeWin.google as Record<string, unknown>) = {
                    ...(fakeWin.google as Record<string, unknown>),
                    picker: makePickerNs(options?.pickedDocs ?? [{ id: 'doc-1', name: 'front.png' }]),
                  };
                  cfg.callback();
                },
              };
            } else if (script.src.includes('accounts.google.com')) {
              (fakeWin.google as Record<string, unknown>) = {
                ...(fakeWin.google as Record<string, unknown>),
                accounts: {
                  oauth2: {
                    initTokenClient: (cfg: {
                      callback: (resp: { access_token?: string; expires_in?: number }) => void;
                    }) => ({
                      requestAccessToken: () => {
                        tokenRequests++;
                        cfg.callback({
                          access_token: `tok-${tokenRequests}`,
                          expires_in: options?.expiresIn ?? 3600,
                        });
                      },
                    }),
                  },
                },
              };
            }
            script.onload?.();
            for (const fn of script.listeners.load ?? []) fn();
          });
        }),
      },
    };

    function makePickerNs(docs: Array<{ id: string; name?: string; mimeType?: string }>) {
      return {
        ViewId: { DOCS_IMAGES: 'DOCS_IMAGES' },
        DocsViewMode: { GRID: 'GRID' },
        Action: { PICKED: 'picked', CANCEL: 'cancel' },
        Feature: { MULTISELECT_ENABLED: 'MULTISELECT_ENABLED' },
        DocsView: class {
          setIncludeFolders() {
            return this;
          }
          setSelectFolderEnabled() {
            return this;
          }
          setMode() {
            return this;
          }
        },
        PickerBuilder: class {
          private cb: ((d: { action: string; docs?: typeof docs }) => void) | null = null;
          setAppId() {
            return this;
          }
          setDeveloperKey() {
            return this;
          }
          setOAuthToken() {
            return this;
          }
          setOrigin() {
            return this;
          }
          setLocale() {
            return this;
          }
          addView() {
            return this;
          }
          enableFeature() {
            return this;
          }
          setCallback(cb: (d: { action: string; docs?: typeof docs }) => void) {
            this.cb = cb;
            return this;
          }
          build() {
            return {
              setVisible: () => {
                queueMicrotask(() => this.cb?.({ action: 'picked', docs }));
              },
            };
          }
        },
      };
    }

    vi.stubGlobal('window', fakeWin);
    vi.stubGlobal('document', fakeDoc);

    return {
      getTokenRequests: () => tokenRequests,
      getGapiAttempts: () => gapiAttempts,
    };
  }

  it('recovers cleanly after a failed script load and avoids hanging on retry', async () => {
    vi.resetModules();
    const env = setupFakePickerEnvironment({ failFirstGapiScript: true });
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(new Blob([new Uint8Array(12)], { type: 'image/png' }), { status: 200 })),
    );

    const mod = await import('../googleDrivePicker');
    await expect(
      mod.openGoogleDrivePicker({ apiKey: 'key-1', clientId: '12345-abc.apps.googleusercontent.com' }),
    ).rejects.toThrow(/Failed to load/);

    const files = await mod.openGoogleDrivePicker({
      apiKey: 'key-1',
      clientId: '12345-abc.apps.googleusercontent.com',
    });
    expect(files).toHaveLength(1);
    expect(files[0].name).toBe('front.png');
    expect(files[0].type).toBe('image/png');
    expect(env.getGapiAttempts()).toBe(2);
  });

  it('respects short expires_in TTL without clamping to 60s and clears token on 401', async () => {
    vi.resetModules();
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));

    const env = setupFakePickerEnvironment({ expiresIn: 10 });
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(new Blob([new Uint8Array(10)], { type: 'image/png' }), { status: 200 }),
      )
      .mockResolvedValueOnce(
        new Response(new Blob([new Uint8Array(10)], { type: 'image/png' }), { status: 200 }),
      )
      .mockResolvedValueOnce(new Response('Unauthorized', { status: 401 }))
      .mockResolvedValueOnce(
        new Response(new Blob([new Uint8Array(10)], { type: 'image/png' }), { status: 200 }),
      );
    vi.stubGlobal('fetch', fetchMock);

    const mod = await import('../googleDrivePicker');
    const opts = { apiKey: 'key-1', clientId: '12345-abc.apps.googleusercontent.com' };

    // 1st call requests tok-1 (expires_in: 10s -> 5s buffer -> cached for 5s)
    await mod.openGoogleDrivePicker(opts);
    expect(env.getTokenRequests()).toBe(1);

    // Within 3s, cached tok-1 is reused
    vi.advanceTimersByTime(3000);
    await mod.openGoogleDrivePicker(opts);
    expect(env.getTokenRequests()).toBe(1);

    // After 4 more seconds (total 7s > 5s TTL), token refreshes to tok-2, then hits 401 on download
    vi.advanceTimersByTime(4000);
    await expect(mod.openGoogleDrivePicker(opts)).rejects.toThrow(/session expired/i);
    expect(env.getTokenRequests()).toBe(2);

    // Because 401 cleared cachedToken, immediate retry requests fresh tok-3 and succeeds
    const files = await mod.openGoogleDrivePicker(opts);
    expect(files).toHaveLength(1);
    expect(env.getTokenRequests()).toBe(3);
  });

  it('rejects empty 0-byte Drive downloads and respects AbortSignal', async () => {
    vi.resetModules();
    setupFakePickerEnvironment();
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(new Blob([], { type: 'image/jpeg' }), { status: 200 })),
    );

    const mod = await import('../googleDrivePicker');
    await expect(
      mod.openGoogleDrivePicker({ apiKey: 'key-1', clientId: '12345-abc.apps.googleusercontent.com' }),
    ).rejects.toThrow(/empty/);

    const ac = new AbortController();
    ac.abort();
    await expect(
      mod.openGoogleDrivePicker({
        apiKey: 'key-1',
        clientId: '12345-abc.apps.googleusercontent.com',
        signal: ac.signal,
      }),
    ).rejects.toThrow(/aborted/i);
  });

  it('rejects oversized Content-Length downloads before reading blob body and rejects missing doc.id', async () => {
    vi.resetModules();
    setupFakePickerEnvironment({ pickedDocs: [{ id: 'big-1', name: 'huge.png' }] });
    const blobSpy = vi.fn(async () => new Blob([new Uint8Array(10)], { type: 'image/png' }));
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        status: 200,
        ok: true,
        headers: new Headers({ 'content-length': String(26 * 1024 * 1024) }),
        blob: blobSpy,
      })),
    );

    const mod = await import('../googleDrivePicker');
    await expect(
      mod.openGoogleDrivePicker({ apiKey: 'key-1', clientId: '12345-abc.apps.googleusercontent.com' }),
    ).rejects.toThrow(/25 MB/);
    expect(blobSpy).not.toHaveBeenCalled();

    vi.resetModules();
    setupFakePickerEnvironment({ pickedDocs: [{ id: '   ', name: 'missing.png' }] });
    const mod2 = await import('../googleDrivePicker');
    await expect(
      mod2.openGoogleDrivePicker({ apiKey: 'key-1', clientId: '12345-abc.apps.googleusercontent.com' }),
    ).rejects.toThrow(/valid ID/i);
  });

  it('aborts promptly while waiting for a pending Google OAuth token response', async () => {
    vi.resetModules();
    const fakeWin: Record<string, unknown> = {
      location: { origin: 'https://showroom.example.com' },
      gapi: { load: vi.fn() },
      google: {
        picker: {},
        accounts: {
          oauth2: {
            initTokenClient: () => ({
              // Never invokes callback (simulates user leaving popup open)
              requestAccessToken: () => {},
            }),
          },
        },
      },
    };
    vi.stubGlobal('window', fakeWin);
    vi.stubGlobal('document', { querySelector: vi.fn(() => null) });

    const mod = await import('../googleDrivePicker');
    const ac = new AbortController();
    const promise = mod.openGoogleDrivePicker({
      apiKey: 'key-1',
      clientId: '12345-abc.apps.googleusercontent.com',
      signal: ac.signal,
    });
    queueMicrotask(() => ac.abort());
    await expect(promise).rejects.toThrow(/aborted/i);
  });

  it('keeps extractGoogleAppId accurate', () => {
    expect(extractGoogleAppId('123456-abc.apps.googleusercontent.com')).toBe('123456');
  });
});
