export interface CleanupReport {
  carsChecked: number;
  carsPurged: number;
  objectsDeleted: number;
  r2Bound: boolean;
}

/**
 * Weekly cleanup job compatible with Cloudflare Workers Free plan (50-subrequest limit).
 * - Processes at most `maxCarsPerRun` (default 15) deleted cars older than 30 days per run.
 * - Batch-deletes up to 1,000 R2 keys per car in a SINGLE `bucket.delete(keys)` subrequest.
 * - Only removes the D1 row once all R2 objects under the car prefix are deleted.
 */
export async function runWeeklyMediaCleanup(
  db: D1Database,
  bucket: R2Bucket | undefined,
  maxCarsPerRun = 15,
): Promise<CleanupReport> {
  const { results: expiredCars } = await db
    .prepare(
      `SELECT id, tenant_id FROM cars
       WHERE status = 'deleted'
         AND deleted_at IS NOT NULL
         AND deleted_at <= datetime('now', '-30 days')
       LIMIT ?`,
    )
    .bind(maxCarsPerRun)
    .all<{ id: string; tenant_id: string }>();

  let carsPurged = 0;
  let objectsDeleted = 0;

  for (const car of expiredCars) {
    let allObjectsCleared = true;

    if (bucket) {
      const prefix = `tenants/${car.tenant_id}/cars/${car.id}/`;
      const listed = await bucket.list({ prefix, limit: 1000 });
      const keys = listed.objects.map((obj) => obj.key);

      if (keys.length > 0) {
        // Single batch subrequest to stay well within the Workers Free plan 50-subrequest cap
        await bucket.delete(keys);
        objectsDeleted += keys.length;
      }

      if (listed.truncated) {
        // Remaining objects will be cleared on the next scheduled run before purging the DB row
        allObjectsCleared = false;
      }
    }

    if (allObjectsCleared) {
      await db.prepare('DELETE FROM cars WHERE id = ?').bind(car.id).run();
      carsPurged += 1;
    }
  }

  // Also prune expired rate-limit entries and magic links older than 24h
  await db.batch([
    db.prepare('DELETE FROM rate_limits WHERE reset_at < ?').bind(Math.floor(Date.now() / 1000)),
    db.prepare("DELETE FROM magic_links WHERE expires_at < datetime('now', '-1 day')"),
  ]);

  return {
    carsChecked: expiredCars.length,
    carsPurged,
    objectsDeleted,
    r2Bound: Boolean(bucket),
  };
}
