const MINUTE_MS = 60_000;

/** How long a claim lasts. If the Worker stops before confirming, another run retries after this. */
const CLAIM_MS = 2 * MINUTE_MS;
const MAX_RETRY_MS = 60 * MINUTE_MS;

/** Keeps each cron run within the free plan's limits. Any left over go out in the next run. */
const MAX_PER_RUN = 10;

export interface DueReminder {
  id: number;
  taskId: number;
  heading: string;
  description: string | null;
}

/** Proof that this run may send the reminder. A later claim or a snooze makes it invalid. */
export interface Claim {
  reminderId: number;
  until: number;
  attempts: number;
}

/** Cancels reminders whose time passed while their task was closed, so reopening can't fire them. */
export async function cancelMissedReminders(db: D1Database, now: number): Promise<void> {
  await db
    .prepare(
      `UPDATE reminders SET status = 'cancelled'
       WHERE status = 'pending' AND next_attempt_at <= ?
         AND EXISTS (SELECT 1 FROM tasks WHERE id = reminders.task_id AND status <> 'open')`,
    )
    .bind(now)
    .run();
}

export async function findDueReminders(db: D1Database, now: number): Promise<DueReminder[]> {
  const { results } = await db
    .prepare(
      `SELECT r.id, t.id AS taskId, t.heading, t.description
       FROM reminders r JOIN tasks t ON t.id = r.task_id
       WHERE r.status = 'pending' AND r.next_attempt_at <= ? AND t.status = 'open'
       ORDER BY r.next_attempt_at, r.id LIMIT ?`,
    )
    .bind(now, MAX_PER_RUN)
    .all<DueReminder>();
  return results;
}

/** Returns null if the reminder was snoozed, claimed by another run, or its task was closed. */
export async function claimReminder(db: D1Database, reminderId: number, now: number): Promise<Claim | null> {
  const until = now + CLAIM_MS;
  const row = await db
    .prepare(
      `UPDATE reminders SET next_attempt_at = ?, attempts = attempts + 1
       WHERE id = ? AND status = 'pending' AND next_attempt_at <= ?
         AND EXISTS (SELECT 1 FROM tasks WHERE id = reminders.task_id AND status = 'open')
       RETURNING attempts`,
    )
    .bind(until, reminderId, now)
    .first<{ attempts: number }>();
  return row && { reminderId, until, attempts: row.attempts };
}

export async function confirmSent(db: D1Database, claim: Claim, now: number): Promise<void> {
  await db
    .prepare(
      `UPDATE reminders SET status = 'sent', sent_at = ?
       WHERE id = ? AND status = 'pending' AND next_attempt_at = ?`,
    )
    .bind(now, claim.reminderId, claim.until)
    .run();
}

/** Waits 1 minute, then 2, 4 and so on up to an hour, or as long as `retryAfterMs` if given. */
export async function retryLater(db: D1Database, claim: Claim, now: number, retryAfterMs?: number): Promise<void> {
  const delay = retryAfterMs ?? Math.min(MINUTE_MS * 2 ** (claim.attempts - 1), MAX_RETRY_MS);
  await db
    .prepare("UPDATE reminders SET next_attempt_at = ? WHERE id = ? AND status = 'pending' AND next_attempt_at = ?")
    .bind(now + delay, claim.reminderId, claim.until)
    .run();
}
