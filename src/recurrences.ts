import { addDays, istDate, istToEpoch } from "./time";

export type Frequency = "daily" | "weekly" | "monthly";

/** Keeps each cron run within the free plan's limits. Any left over are created in the next runs. */
const MAX_PER_RUN = 5;

export interface DueRecurrence {
  id: number;
  frequency: Frequency;
  startDate: string;
  reminderTime: string | null;
  nextDate: string;
}

/**
 * The occurrence after `date`. Monthly dates are worked out from the start date, so a task for the
 * 31st falls on 28 February and then returns to 31 March.
 */
export function followingDate(frequency: Frequency, startDate: string, date: string): string {
  if (frequency === "daily") return addDays(date, 1);
  if (frequency === "weekly") return addDays(date, 7);
  const [year, month] = date.split("-").map(Number) as [number, number];
  const day = Number(startDate.slice(8));
  // `month` is 1-based, so as a 0-based index it already means the following month.
  const lastDay = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  return new Date(Date.UTC(year, month, Math.min(day, lastDay))).toISOString().slice(0, 10);
}

export async function findDueRecurrences(db: D1Database, now: number): Promise<DueRecurrence[]> {
  const { results } = await db
    .prepare(
      `SELECT id, frequency, start_date AS startDate, reminder_time AS reminderTime, next_date AS nextDate
       FROM recurrences WHERE ended_at IS NULL AND next_date <= ?
       ORDER BY next_date, id LIMIT ?`,
    )
    .bind(istDate(now), MAX_PER_RUN)
    .all<DueRecurrence>();
  return results;
}

/**
 * Creates one occurrence and moves the recurrence on. Every statement requires `next_date` to be
 * unchanged, so a repeated or overlapping run does nothing. See docs/database.md.
 */
export async function generateOccurrence(db: D1Database, recurrence: DueRecurrence, now: number): Promise<void> {
  const { id, frequency, startDate, reminderTime, nextDate } = recurrence;
  const statements = [
    db
      .prepare(
        `INSERT INTO tasks (create_key, project_id, heading, description, priority,
                            due_date, recurrence_id, occurrence_date, created_at, updated_at)
         SELECT 'recurrence:' || id || ':' || next_date, project_id, heading, description, priority,
                next_date, id, next_date, ?1, ?1
         FROM recurrences WHERE id = ?2 AND next_date = ?3 AND ended_at IS NULL`,
      )
      .bind(now, id, nextDate),
    db
      .prepare(
        `INSERT INTO task_events (task_id, type, created_at)
         SELECT t.id, 'created', ?1
         FROM recurrences r JOIN tasks t ON t.recurrence_id = r.id AND t.occurrence_date = r.next_date
         WHERE r.id = ?2 AND r.next_date = ?3 AND r.ended_at IS NULL`,
      )
      .bind(now, id, nextDate),
  ];
  // Missed occurrences from earlier days get no reminder. They show up as overdue instead.
  if (reminderTime !== null && nextDate === istDate(now)) {
    statements.push(
      db
        .prepare(
          `INSERT INTO reminders (task_id, remind_at, next_attempt_at, created_at)
           SELECT t.id, ?1, ?1, ?2
           FROM recurrences r JOIN tasks t ON t.recurrence_id = r.id AND t.occurrence_date = r.next_date
           WHERE r.id = ?3 AND r.next_date = ?4 AND r.ended_at IS NULL`,
        )
        .bind(istToEpoch(nextDate, reminderTime), now, id, nextDate),
    );
  }
  statements.push(
    db
      .prepare("UPDATE recurrences SET next_date = ? WHERE id = ? AND next_date = ? AND ended_at IS NULL")
      .bind(followingDate(frequency, startDate, nextDate), id, nextDate),
  );
  await db.batch(statements);
}

/** Ends future occurrences. Existing ones are left as they are. Returns false if already stopped. */
export async function stopRecurrence(
  db: D1Database,
  id: number,
  { now, also = [] }: { now: number; also?: D1PreparedStatement[] },
): Promise<boolean> {
  const [result] = await db.batch([
    db.prepare("UPDATE recurrences SET ended_at = ? WHERE id = ? AND ended_at IS NULL").bind(now, id),
    ...also,
  ]);
  return result!.meta.changes > 0;
}
