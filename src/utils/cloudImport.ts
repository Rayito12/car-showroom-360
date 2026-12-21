export interface NormalizedCloudAsset {
  originalUrl: string;
  resolvedUrl: string;
  provider: 'google-drive' | 'dropbox' | 'direct';
  label: string;
}

function safeDecodeURIComponent(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/**
 * Converts common cloud sharing URLs (Google Drive, Dropbox) into direct browser-renderable image URLs.
 */
export function normalizeCloudImageUrl(rawUrl: string): NormalizedCloudAsset | null {
  const trimmed = rawUrl.trim();
  if (!trimmed || /[\u0000-\u001F\u007F]/.test(trimmed)) return null;

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }

  if (!parsed.hostname || parsed.username || parsed.password) {
    return null;
  }

  const host = parsed.hostname.toLowerCase();
  const isLocalHttp =
    parsed.protocol === 'http:' && (host === 'localhost' || host === '127.0.0.1');
  if (parsed.protocol !== 'https:' && !isLocalHttp) {
    return null;
  }

  // Reject Google Docs/Sheets/Slides URLs that are not image assets
  if (host === 'docs.google.com') {
    return null;
  }

  const isDriveHost = host === 'drive.google.com' || host === 'drive.usercontent.google.com';
  const isDropboxHost = host === 'dropbox.com' || host.endsWith('.dropbox.com');

  // Reject lookalike/spoofed domains (e.g. drive.google.com.evil.com, dropbox.com.evil.com)
  if (
    (!isDriveHost && host.includes('drive.google.com')) ||
    (!isDropboxHost && host.includes('dropbox.com'))
  ) {
    return null;
  }

  // Google Drive: https://drive.google.com/file/(u/0/)d/<FILE_ID>/view?... or ?id=<FILE_ID>
  if (isDriveHost) {
    if (/\/folders(?:\/|$)/i.test(parsed.pathname)) {
      return null;
    }
    const fileMatch = parsed.pathname.match(/\/file\/(?:u\/\d+\/)?d\/([a-zA-Z0-9_-]+)/);
    const idParam = parsed.searchParams.get('id')?.trim();
    const candidate = fileMatch?.[1] ?? idParam;
    const fileId = candidate && /^[a-zA-Z0-9_-]+$/.test(candidate) ? candidate : null;
    if (!fileId) {
      return null;
    }
    return {
      originalUrl: trimmed,
      resolvedUrl: `https://lh3.googleusercontent.com/d/${fileId}`,
      provider: 'google-drive',
      label: `Google Drive (${fileId.slice(0, 10)}…)`,
    };
  }

  // Dropbox: convert ?dl=0 to ?raw=1 (reject folder links)
  if (isDropboxHost) {
    if (/^\/(?:sh|scl\/fo)(?:\/|$)/i.test(parsed.pathname)) {
      return null;
    }
    const direct = new URL(parsed.toString());
    direct.searchParams.delete('dl');
    direct.searchParams.set('raw', '1');
    const rawFilename = parsed.pathname.split('/').filter(Boolean).pop() ?? 'Dropbox image';
    return {
      originalUrl: trimmed,
      resolvedUrl: direct.toString(),
      provider: 'dropbox',
      label: `Dropbox (${safeDecodeURIComponent(rawFilename)})`,
    };
  }

  const rawFallbackName = parsed.pathname.split('/').filter(Boolean).pop() ?? parsed.hostname;
  return {
    originalUrl: trimmed,
    resolvedUrl: parsed.toString(),
    provider: 'direct',
    label: safeDecodeURIComponent(rawFallbackName),
  };
}

/**
 * Splits whitespace-, newline-, or comma-separated cloud URLs and returns all valid normalized assets.
 */
export function normalizeCloudImageUrls(rawInput: string): NormalizedCloudAsset[] {
  const parts = rawInput
    .split(/(?:\s+|,(?=\s|https?:\/\/))/i)
    .map((part) => part.trim())
    .filter(Boolean);

  const results: NormalizedCloudAsset[] = [];
  const seen = new Set<string>();

  for (const part of parts) {
    const normalized = normalizeCloudImageUrl(part);
    if (normalized && !seen.has(normalized.resolvedUrl)) {
      seen.add(normalized.resolvedUrl);
      results.push(normalized);
    }
  }

  return results;
}
