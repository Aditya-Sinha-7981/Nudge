import { istDate } from "./time";

const MINUTE_MS = 60_000;
/** The last successful run is saved at most this often, to avoid a write every minute. */
const RECORD_EVERY_MS = 15 * MINUTE_MS;
/** A little longer than the above, so that a healthy timer never looks stopped. */
const STALE_AFTER_MS = 20 * MINUTE_MS;
const KEEP_UPDATES_MS = 7 * 24 * 60 * MINUTE_MS;

/** Call after a cron run in which everything worked. */
export async function recordCronSuccess(db: D1Database, now: number): Promise<void> {
  const result = await db
    .prepare(
      `INSERT INTO app_state (key, value, updated_at) VALUES ('last_cron', 'ok', ?1)
       ON CONFLICT (key) DO UPDATE SET updated_at = ?1 WHERE updated_at <= ?2`,
    )
    .bind(now, now - RECORD_EVERY_MS)
    .run();
  if (result.meta.changes === 0) return;
  // Telegram stops repeating an update long before this. Tasks and their history are never cleaned up.
  await db.prepare("DELETE FROM processed_updates WHERE processed_at < ?").bind(now - KEEP_UPDATES_MS).run();
}

export interface Health {
  /** Null if the timer has never completed a run. */
  lastCron: number | null;
  cronStale: boolean;
  lastDigest: { date: string; slot: string; status: "sent" | "empty" } | null;
  nextReminder: { heading: string; remindAt: number } | null;
  failingReminders: number;
  /** The slot of a digest that should have gone out today but hasn't. */
  failingDigest: string | null;
}

export async function getHealth(db: D1Database, now: number): Promise<Health> {
  const [cron, digest, next, failing, pendingDigest] = await db.batch<Record<string, unknown>>([
    db.prepare("SELECT updated_at AS at FROM app_state WHERE key = 'last_cron'"),
    db.prepare(
      `SELECT digest_date AS date, slot, status FROM digest_runs
       WHERE status IN ('sent', 'empty') ORDER BY digest_date DESC, slot DESC LIMIT 1`,
    ),
    db.prepare(
      `SELECT t.heading, r.remind_at AS remindAt FROM reminders r JOIN tasks t ON t.id = r.task_id
       WHERE r.status = 'pending' AND r.attempts = 0 AND t.status = 'open' ORDER BY r.remind_at LIMIT 1`,
    ),
    db.prepare(
      `SELECT COUNT(*) AS n FROM reminders r JOIN tasks t ON t.id = r.task_id
       WHERE r.status = 'pending' AND r.attempts > 0 AND t.status = 'open'`,
    ),
    // Only today's latest slot is ever retried, so an older unsent one is not a current problem.
    db
      .prepare("SELECT slot, status FROM digest_runs WHERE digest_date = ? ORDER BY slot DESC LIMIT 1")
      .bind(istDate(now)),
  ]);
  const lastCron = (cron!.results[0]?.at as number | undefined) ?? null;
  const latest = pendingDigest!.results[0];
  return {
    lastCron,
    cronStale: lastCron === null || now - lastCron > STALE_AFTER_MS,
    lastDigest: (digest!.results[0] as unknown as Health["lastDigest"]) ?? null,
    nextReminder: (next!.results[0] as unknown as Health["nextReminder"]) ?? null,
    failingReminders: failing!.results[0]!.n as number,
    failingDigest: latest?.status === "pending" ? (latest.slot as string) : null,
  };
}
