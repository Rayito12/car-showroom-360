const PRELAUNCH_BLOCKED_EMAILS = new Set(['info@madridocasion.es']);

/**
 * Enforces the pre-launch email guardrail so test-disabled accounts cannot log in or be added.
 */
export function isPrelaunchBlockedEmail(email: string | undefined | null): boolean {
  if (typeof email !== 'string') return false;
  return PRELAUNCH_BLOCKED_EMAILS.has(email.trim().toLowerCase());
}

/**
 * Sanitizes tenant-configured embed domains into valid CSP frame-ancestors origins.
 */
export function sanitizeAllowedDomains(rawDomains: string[]): string[] {
  if (!Array.isArray(rawDomains)) return [];
  const cleaned: string[] = [];
  for (const entry of rawDomains) {
    if (typeof entry !== 'string') continue;
    const trimmed = entry.trim();
    if (!trimmed) continue;
    // Reject explicit non-HTTP(S) schemes before prepending https://
    if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed) && !/^https?:\/\//i.test(trimmed)) {
      continue;
    }
    try {
      const normalized = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
      const url = new URL(normalized);
      if (url.username || url.password) continue;
      if (!url.hostname || (url.hostname !== 'localhost' && !url.hostname.includes('.'))) {
        continue;
      }
      if (url.protocol === 'https:' || (url.protocol === 'http:' && url.hostname === 'localhost')) {
        cleaned.push(url.origin);
      }
    } catch {
      // Ignore malformed domain entries
    }
  }
  return Array.from(new Set(cleaned));
}

/**
 * Validates media URLs stored in vehicle JSON or branding logo fields (blocks javascript:/data:/vbscript:/blob:).
 */
export function sanitizeMediaUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || /[\u0000-\u001F\u007F]/.test(trimmed)) return null;
  if (trimmed.startsWith('/') && !trimmed.startsWith('//') && !trimmed.includes('\\')) {
    return trimmed;
  }
  try {
    const url = new URL(trimmed);
    if (
      url.protocol === 'https:' ||
      (url.protocol === 'http:' && (url.hostname === 'localhost' || url.hostname === '127.0.0.1'))
    ) {
      return url.toString();
    }
  } catch {
    return null;
  }
  return null;
}

/**
 * Validates dealership CTA URLs (allows https, mailto, tel, safe relative paths, and localhost HTTP).
 */
export function sanitizeCtaUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || /[\u0000-\u001F\u007F]/.test(trimmed)) return null;
  if (trimmed.startsWith('/') && !trimmed.startsWith('//') && !trimmed.includes('\\')) {
    return trimmed;
  }
  try {
    const url = new URL(trimmed);
    if (
      url.protocol === 'https:' ||
      url.protocol === 'mailto:' ||
      url.protocol === 'tel:' ||
      (url.protocol === 'http:' && (url.hostname === 'localhost' || url.hostname === '127.0.0.1'))
    ) {
      return trimmed;
    }
  } catch {
    return null;
  }
  return null;
}

/**
 * Verifies Origin header on state-changing requests to defend cookie-authenticated endpoints against CSRF.
 */
export function isAllowedSameOrigin(request: Request, appBaseUrl?: string): boolean {
  const originHeader = request.headers.get('Origin');
  if (!originHeader) return true;
  if (originHeader === 'null') return false;

  let reqOrigin: string;
  try {
    reqOrigin = new URL(request.url).origin;
  } catch {
    return false;
  }

  if (originHeader === reqOrigin) return true;

  if (appBaseUrl) {
    try {
      if (originHeader === new URL(appBaseUrl).origin) return true;
    } catch {
      // Ignore malformed APP_BASE_URL
    }
  }
  return false;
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
  headers.set(
    'Content-Security-Policy',
    `object-src 'none'; base-uri 'self'; ${buildFrameAncestorsDirective(allowedDomains)}`,
  );
}
