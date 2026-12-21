export type AppScreen = 'garage' | 'showroom' | 'staff';

export interface UrlUpdateOptions {
  carId?: string | null;
  inspect?: boolean;
  stripStaff?: boolean;
}

/**
 * Resolves the initial screen from URL search parameters.
 * - `?inspect=1` always opens the 360° showroom.
 * - `?staff=1` only opens the Staff Portal when no `?car=` parameter is present,
 *   so stale copied links like `/?staff=1&car=...` land on the showroom/garage
 *   while magic-link redirects (`/?staff=1`) continue to work.
 * - Everything else lands on the public Garage.
 */
export function resolveInitialScreen(search: string): AppScreen {
  const params = new URLSearchParams(search);
  if (params.get('inspect') === '1') return 'showroom';
  if (params.get('staff') === '1' && !params.get('car')) return 'staff';
  return 'garage';
}

/**
 * Builds an updated URL preserving unrelated query parameters (e.g. `lang`).
 * Strips `staff` by default unless `stripStaff: false` is explicitly passed.
 */
export function buildUpdatedUrl(currentHref: string, updates: UrlUpdateOptions): string {
  const url = new URL(currentHref);

  if (updates.stripStaff !== false) {
    url.searchParams.delete('staff');
  }

  if (typeof updates.carId === 'string' && updates.carId) {
    url.searchParams.set('car', updates.carId);
  } else if (updates.carId === null) {
    url.searchParams.delete('car');
  }

  if (updates.inspect === true) {
    url.searchParams.set('inspect', '1');
  } else if (updates.inspect === false) {
    url.searchParams.delete('inspect');
  }

  return url.toString();
}
