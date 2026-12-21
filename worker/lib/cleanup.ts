export interface CleanupReport {
  carsChecked: number;
  carsPurged: number;
  objectsDeleted: number;
  r2Bound: boolean;
}

const MAX_CARS_PER_RUN = 15;
const MAX_R2_DELETE_BATCH = 1000;

function extractTenantMediaKeysFromDataJson(
  dataJson: string | undefined,
  tenantId: string,
): string[] {
  if (!dataJson) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(dataJson);
  } catch {
    return [];
  }
  if (!parsed || typeof parsed !== 'object') return [];

  const safeTenant = tenantId
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);

  const allowedPrefixes = [`tenants/${tenantId}/`];
  if (safeTenant && safeTenant !== tenantId) {
    allowedPrefixes.push(`tenants/${safeTenant}/`);
  }

  const keys = new Set<string>();
  const visit = (cur: unknown): void => {
    if (typeof cur === 'string') {
      const mediaIdx = cur.indexOf('/media/');
      if (mediaIdx !== -1) {
        const candidate = cur.slice(mediaIdx + '/media/'.length).split('?')[0];
        if (
          candidate &&
          !candidate.includes('..') &&
          !candidate.includes('\\') &&
          allowedPrefixes.some((p) => candidate.startsWith(p))
        ) {
          keys.add(candidate);
        }
      }
    } else if (Array.isArray(cur)) {
      for (const item of cur) visit(item);
    } else if (cur && typeof cur === 'object') {
      for (const val of Object.values(cur as Record<string, unknown>)) {
        visit(val);
      }
    }
  };
  visit(parsed);

  return Array.from(keys);
}

/**
 * Weekly cleanup job compatible with Cloudflare Workers Free plan (50-subrequest limit).
 * - Processes at most `maxCarsPerRun` (clamped 1..15) deleted cars older than 30 days per run.
 * - Batch-deletes up to 1,000 R2 keys per car in a SINGLE `bucket.delete(keys)` subrequest.
 * - Only removes the D1 row once all R2 objects for the car are deleted.
 */
export async function runWeeklyMediaCleanup(
  db: D1Database,
  bucket: R2Bucket | undefined,
  maxCarsPerRun = MAX_CARS_PER_RUN,
): Promise<CleanupReport> {
  const safeMaxCars = Math.max(1, Math.min(MAX_CARS_PER_RUN, Math.floor(maxCarsPerRun)));

  const { results: expiredCars } = await db
    .prepare(
      `SELECT id, tenant_id, data_json FROM cars
       WHERE status = 'deleted'
         AND deleted_at IS NOT NULL
         AND datetime(deleted_at) <= datetime('now', '-30 days')
       LIMIT ?`,
    )
    .bind(safeMaxCars)
    .all<{ id: string; tenant_id: string; data_json?: string }>();

  let objectsDeleted = 0;
  const purgedCarIds: string[] = [];

  for (const car of expiredCars) {
    let allObjectsCleared = true;

    if (bucket) {
      try {
        const prefix = `tenants/${car.tenant_id}/cars/${car.id}/`;
        const listed = await bucket.list({ prefix, limit: MAX_R2_DELETE_BATCH });
        const keySet = new Set<string>(listed.objects.map((obj) => obj.key));
        for (const embeddedKey of extractTenantMediaKeysFromDataJson(car.data_json, car.tenant_id)) {
          keySet.add(embeddedKey);
        }

        const allKeys = Array.from(keySet);
        const batchKeys = allKeys.slice(0, MAX_R2_DELETE_BATCH);

        if (batchKeys.length > 0) {
          // Single batch subrequest to stay well within the Workers Free plan 50-subrequest cap
          await bucket.delete(batchKeys);
          objectsDeleted += batchKeys.length;
        }

        if (listed.truncated || allKeys.length > MAX_R2_DELETE_BATCH) {
          // Remaining objects will be cleared on the next scheduled run before purging the DB row
          allObjectsCleared = false;
        }
      } catch (err) {
        allObjectsCleared = false;
        console.error(
          JSON.stringify({
            level: 'error',
            event: 'cleanup_car_r2_failed',
            carId: car.id,
            tenantId: car.tenant_id,
            error: err instanceof Error ? err.message : String(err),
          }),
        );
      }
    }

    if (allObjectsCleared) {
      purgedCarIds.push(car.id);
    }
  }

  // Batch car row purges together with expired rate-limit & magic-link pruning in a single D1 call
  const deleteStatements: D1PreparedStatement[] = purgedCarIds.map((id) =>
    db.prepare("DELETE FROM cars WHERE id = ? AND status = 'deleted'").bind(id),
  );
  deleteStatements.push(
    db.prepare('DELETE FROM rate_limits WHERE reset_at < ?').bind(Math.floor(Date.now() / 1000)),
    db.prepare("DELETE FROM magic_links WHERE datetime(expires_at) < datetime('now', '-1 day')"),
  );

  await db.batch(deleteStatements);

  return {
    carsChecked: expiredCars.length,
    carsPurged: purgedCarIds.length,
    objectsDeleted,
    r2Bound: Boolean(bucket),
  };
}
