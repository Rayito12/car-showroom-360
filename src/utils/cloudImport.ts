export interface NormalizedCloudAsset {
  originalUrl: string;
  resolvedUrl: string;
  provider: 'google-drive' | 'dropbox' | 'direct';
  label: string;
}

/**
 * Converts common cloud sharing URLs (Google Drive, Dropbox) into direct browser-renderable image URLs.
 */
export function normalizeCloudImageUrl(rawUrl: string): NormalizedCloudAsset | null {
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }

  if (!['http:', 'https:'].includes(parsed.protocol)) {
    return null;
  }

  // Google Drive: https://drive.google.com/file/d/<FILE_ID>/view?... or ?id=<FILE_ID>
  if (parsed.hostname.includes('drive.google.com')) {
    const fileMatch = parsed.pathname.match(/\/file\/d\/([a-zA-Z0-9_-]+)/);
    const idParam = parsed.searchParams.get('id');
    const fileId = fileMatch?.[1] ?? idParam;
    if (fileId) {
      return {
        originalUrl: trimmed,
        resolvedUrl: `https://lh3.googleusercontent.com/d/${fileId}`,
        provider: 'google-drive',
        label: `Google Drive (${fileId.slice(0, 10)}…)`,
      };
    }
  }

  // Dropbox: convert ?dl=0 to ?raw=1
  if (parsed.hostname.includes('dropbox.com')) {
    const direct = new URL(trimmed);
    direct.searchParams.delete('dl');
    direct.searchParams.set('raw', '1');
    const filename = parsed.pathname.split('/').filter(Boolean).pop() ?? 'Dropbox image';
    return {
      originalUrl: trimmed,
      resolvedUrl: direct.toString(),
      provider: 'dropbox',
      label: `Dropbox (${decodeURIComponent(filename)})`,
    };
  }

  const fallbackName = parsed.pathname.split('/').filter(Boolean).pop() ?? parsed.hostname;
  return {
    originalUrl: trimmed,
    resolvedUrl: trimmed,
    provider: 'direct',
    label: decodeURIComponent(fallbackName),
  };
}

/**
 * Splits whitespace-, newline-, or comma-separated cloud URLs and returns all valid normalized assets.
 */
export function normalizeCloudImageUrls(rawInput: string): NormalizedCloudAsset[] {
  const parts = rawInput
    .split(/[\s,]+/)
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
