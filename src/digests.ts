import { DIGEST_SLOTS, type DigestSlot } from "./config";
import { CLAIM_MS, retryDelay } from "./retry";
import { PRIORITY_ORDER } from "./tasks";
import { istDate, istTime } from "./time";

/** More than fit in one message. The rest are counted in `total`. */
const MAX_LISTED = 100;

export interface Digest {
  /** The IST date it is for. */
  date: string;
  tasks: { heading: string; dueDate: string | null }[];
  /** Includes any tasks beyond those listed. */
  total: number;
}

export interface DigestClaim {
  date: string;
  slot: DigestSlot;
  until: number;
  attempts: number;
}

/** The latest slot that has started today in IST, or null before the first one. */
export function currentSlot(now: number): DigestSlot | null {
  const time = istTime(now);
  return DIGEST_SLOTS.findLast((slot) => slot.time <= time) ?? null;
}

/**
 * Claims the current slot if it still has to be sent. Earlier slots are never sent late, because
 * the current digest covers the same due tasks.
 */
export async function claimDigest(db: D1Database, now: number): Promise<DigestClaim | null> {
  const slot = currentSlot(now);
  if (!slot) return null;
  const date = istDate(now);
  const until = now + CLAIM_MS;
  const row = await db
    .prepare(
      `INSERT INTO digest_runs (digest_date, slot, status, next_attempt_at, attempts)
       VALUES (?1, ?2, 'pending', ?3, 1)
       ON CONFLICT (digest_date, slot) DO UPDATE
         SET next_attempt_at = ?3, attempts = attempts + 1
         WHERE status = 'pending' AND next_attempt_at <= ?4
       RETURNING attempts`,
    )
    .bind(date, slot.time, until, now)
    .first<{ attempts: number }>();
  return row && { date, slot, until, attempts: row.attempts };
}

export async function loadDigest(db: D1Database, { date, slot }: DigestClaim): Promise<Digest> {
  const { results } = await db
    .prepare(
      `SELECT t.heading, t.due_date AS dueDate, COUNT(*) OVER () AS total
       FROM tasks t
       WHERE t.status = 'open' AND (t.due_date <= ?1 OR (?2 AND t.due_date IS NULL))
       ORDER BY t.due_date IS NULL, t.due_date, CASE WHEN t.due_date IS NULL THEN 0 ELSE ${PRIORITY_ORDER} END, t.id
       LIMIT ?3`,
    )
    .bind(date, slot.unscheduled ? 1 : 0, MAX_LISTED)
    .all<{ heading: string; dueDate: string | null; total: number }>();
  return { date, tasks: results, total: results[0]?.total ?? 0 };
}

export async function finishDigest(
  db: D1Database,
  claim: DigestClaim,
  status: "sent" | "empty",
  now: number,
): Promise<void> {
  await db
    .prepare(
      `UPDATE digest_runs SET status = ?, finished_at = ?
       WHERE digest_date = ? AND slot = ? AND status = 'pending' AND next_attempt_at = ?`,
    )
    .bind(status, now, claim.date, claim.slot.time, claim.until)
    .run();
}

export async function retryDigestLater(
  db: D1Database,
  claim: DigestClaim,
  now: number,
  retryAfterMs?: number,
): Promise<void> {
  await db
    .prepare(
      `UPDATE digest_runs SET next_attempt_at = ?
       WHERE digest_date = ? AND slot = ? AND status = 'pending' AND next_attempt_at = ?`,
    )
    .bind(now + retryDelay(claim.attempts, retryAfterMs), claim.date, claim.slot.time, claim.until)
    .run();
}
