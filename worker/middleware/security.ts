/**
 * Sanitizes tenant-configured embed domains into valid CSP frame-ancestors origins.
 */
export function sanitizeAllowedDomains(rawDomains: string[]): string[] {
  const cleaned: string[] = [];
  for (const entry of rawDomains) {
    const trimmed = entry.trim();
    if (!trimmed) continue;
    try {
      const normalized = trimmed.startsWith('http://') || trimmed.startsWith('https://')
        ? trimmed
        : `https://${trimmed}`;
      const url = new URL(normalized);
      if (url.protocol === 'https:' || (url.protocol === 'http:' && url.hostname === 'localhost')) {
        cleaned.push(url.origin);
      }
    } catch {
      // Ignore malformed domain entries
    }
  }
  return Array.from(new Set(cleaned));
}

export function buildFrameAncestorsDirective(allowedDomains: string[]): string {
  const safeOrigins = sanitizeAllowedDomains(allowedDomains);
  if (safeOrigins.length === 0) {
    return "frame-ancestors 'self'";
  }
  return `frame-ancestors 'self' ${safeOrigins.join(' ')}`;
}

export function applySecurityHeaders(headers: Headers, allowedDomains: string[] = []): void {
  headers.set('X-Content-Type-Options', 'nosniff');
  headers.set('Referrer-Policy', 'strict-origin-when-cross-origin');
  headers.set('Permissions-Policy', 'accelerometer=(self), gyroscope=(self), fullscreen=(self)');
  headers.set('Content-Security-Policy', buildFrameAncestorsDirective(allowedDomains));
}
