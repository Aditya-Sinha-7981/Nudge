import { INBOX_PROJECT_ID, getProject } from "./projects";
import { type Frequency, followingDate } from "./recurrences";
import { istDate, istTime, isValidDate } from "./time";
import { ValidationError, cleanDescription, cleanHeading } from "./validation";

export type Priority = "low" | "medium" | "high" | "urgent";
export type TaskStatus = "open" | "completed" | "cancelled";

export interface Task {
  id: number;
  heading: string;
  description: string | null;
  priority: Priority | null;
  status: TaskStatus;
  /** IST calendar date, or null when unscheduled. */
  dueDate: string | null;
  /** When the pending reminder is due, if there is one. */
  remindAt: number | null;
  projectId: number;
  projectName: string;
  categoryName: string;
  recurrenceId: number | null;
  /** How the task repeats, or null. Kept after repeating is stopped. */
  frequency: Frequency | null;
  repeatStart: string | null;
  repeatEndedAt: number | null;
  createdAt: number;
  updatedAt: number;
  closedAt: number | null;
}

export interface NewTask {
  /** Unique to this request. Repeating it returns the first task instead of adding another. */
  createKey: string;
  heading: string;
  description?: string | null;
  priority?: Priority | null;
  dueDate?: string | null;
  remindAt?: number | null;
  projectId?: number | null;
  /** Needs a due date, which becomes the first occurrence. Any reminder must be on that date. */
  frequency?: Frequency | null;
}

export interface TaskEdit {
  heading?: string;
  description?: string | null;
  priority?: Priority | null;
  projectId?: number;
}

export interface Schedule {
  dueDate?: string | null;
  remindAt?: number | null;
}

export interface WriteOptions {
  now: number;
  /** Extra statements for the same D1 batch. They run even when the task does not change. */
  also?: D1PreparedStatement[];
}

export interface ChangeResult {
  /** False if there was nothing to change, or the task was closed, missing or changed meanwhile. */
  changed: boolean;
  /** The task as it is now. */
  task: Task | null;
}

export type TaskView =
  | { type: "due" | "upcoming" | "unscheduled" | "closed" }
  | { type: "project"; projectId: number };

export interface TaskPage {
  tasks: Task[];
  hasMore: boolean;
}

export const PAGE_SIZE = 10;

const SELECT_TASK = `
  SELECT t.id, t.heading, t.description, t.priority, t.status, t.due_date AS dueDate,
         r.remind_at AS remindAt, t.project_id AS projectId, p.name AS projectName,
         c.name AS categoryName, t.recurrence_id AS recurrenceId, s.frequency,
         s.start_date AS repeatStart, s.ended_at AS repeatEndedAt, t.created_at AS createdAt,
         t.updated_at AS updatedAt, t.closed_at AS closedAt
  FROM tasks t
  JOIN projects p ON p.id = t.project_id
  JOIN categories c ON c.id = p.category_id
  LEFT JOIN reminders r ON r.task_id = t.id AND r.status = 'pending'
  LEFT JOIN recurrences s ON s.id = t.recurrence_id`;

/** SQL that sorts Urgent first. Expects the tasks table to be called `t`. */
export const PRIORITY_ORDER =
  "CASE t.priority WHEN 'urgent' THEN 0 WHEN 'high' THEN 1 WHEN 'medium' THEN 2 WHEN 'low' THEN 3 ELSE 4 END";

export function getTask(db: D1Database, id: number): Promise<Task | null> {
  return db.prepare(`${SELECT_TASK} WHERE t.id = ?`).bind(id).first<Task>();
}

export async function listTasks(
  db: D1Database,
  view: TaskView,
  { now, page = 0 }: { now: number; page?: number },
): Promise<TaskPage> {
  const { where, order, params } = viewQuery(view, istDate(now));
  const { results } = await db
    .prepare(`${SELECT_TASK} WHERE ${where} ORDER BY ${order} LIMIT ? OFFSET ?`)
    .bind(...params, PAGE_SIZE + 1, page * PAGE_SIZE)
    .all<Task>();
  return { tasks: results.slice(0, PAGE_SIZE), hasMore: results.length > PAGE_SIZE };
}

function viewQuery(view: TaskView, today: string): { where: string; order: string; params: unknown[] } {
  const byDate = `t.due_date, ${PRIORITY_ORDER}, t.id`;
  switch (view.type) {
    case "due":
      return { where: "t.status = 'open' AND t.due_date <= ?", order: byDate, params: [today] };
    case "upcoming":
      return { where: "t.status = 'open' AND t.due_date > ?", order: byDate, params: [today] };
    case "unscheduled":
      return { where: "t.status = 'open' AND t.due_date IS NULL", order: "t.id", params: [] };
    case "project":
      return {
        where: "t.status = 'open' AND t.project_id = ?",
        order: `t.due_date IS NULL, ${byDate}`,
        params: [view.projectId],
      };
    case "closed":
      return { where: "t.status IN ('completed', 'cancelled')", order: "t.closed_at DESC, t.id DESC", params: [] };
  }
}

/** The most tasks the browser view loads. */
export const ALL_TASKS_LIMIT = 2000;

/** Every task, newest first, for the browser view. */
export async function listAllTasks(db: D1Database): Promise<Task[]> {
  const { results } = await db.prepare(`${SELECT_TASK} ORDER BY t.id DESC LIMIT ?`).bind(ALL_TASKS_LIMIT).all<Task>();
  return results;
}

export interface TaskEvent {
  type: string;
  /** Old and new values, by field. */
  details: Record<string, { from: unknown; to: unknown }> | null;
  createdAt: number;
}

export async function getTaskEvents(db: D1Database, taskId: number): Promise<TaskEvent[]> {
  const { results } = await db
    .prepare("SELECT type, details, created_at AS createdAt FROM task_events WHERE task_id = ? ORDER BY created_at, id")
    .bind(taskId)
    .all<{ type: string; details: string | null; createdAt: number }>();
  return results.map((event) => ({ ...event, details: event.details ? JSON.parse(event.details) : null }));
}

export async function createTask(
  db: D1Database,
  input: NewTask,
  { now, also = [] }: WriteOptions,
): Promise<{ created: boolean; task: Task }> {
  // Checked before validation: on a retry, a time that was valid may have passed.
  const existing = await findByCreateKey(db, input.createKey);
  if (existing) return repeated(existing);

  const heading = cleanHeading(input.heading);
  const description = cleanDescription(input.description);
  const dueDate = input.dueDate ?? null;
  const remindAt = input.remindAt ?? null;
  const projectId = input.projectId ?? INBOX_PROJECT_ID;
  checkDueDate(dueDate, now);
  checkReminder(remindAt, now);
  await checkProject(db, projectId);
  const frequency = input.frequency ?? null;
  if (frequency) checkRepeat(dueDate, remindAt);

  const statements: D1PreparedStatement[] = [];
  if (frequency) {
    statements.push(
      db
        .prepare(
          `INSERT INTO recurrences (project_id, heading, description, priority, frequency, start_date,
                                    reminder_time, next_date, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(
          projectId, heading, description, input.priority ?? null, frequency, dueDate,
          remindAt === null ? null : istTime(remindAt), followingDate(frequency, dueDate!, dueDate!), now,
        ),
    );
  }
  // The task must come straight after its recurrence, because it uses that row's ID.
  statements.push(
    db
      .prepare(
        `INSERT INTO tasks (create_key, project_id, heading, description, priority, due_date, created_at, updated_at,
                            recurrence_id, occurrence_date)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?7, ${frequency ? "last_insert_rowid(), ?6" : "NULL, NULL"})`,
      )
      .bind(input.createKey, projectId, heading, description, input.priority ?? null, dueDate, now),
    db
      .prepare(
        `INSERT INTO task_events (task_id, type, created_at)
         SELECT id, 'created', ? FROM tasks WHERE create_key = ?`,
      )
      .bind(now, input.createKey),
  );
  if (remindAt !== null) {
    statements.push(
      db
        .prepare(
          `INSERT INTO reminders (task_id, remind_at, next_attempt_at, created_at)
           SELECT id, ?1, ?1, ?2 FROM tasks WHERE create_key = ?3`,
        )
        .bind(remindAt, now, input.createKey),
    );
  }

  try {
    await db.batch([...statements, ...also]);
  } catch (error) {
    // Another request may have used the same key since the check above.
    const winner = await findByCreateKey(db, input.createKey);
    if (!winner) throw error;
    return repeated(winner);
  }
  return { created: true, task: (await findByCreateKey(db, input.createKey))! };

  async function repeated(task: Task) {
    if (also.length > 0) await db.batch(also);
    return { created: false, task };
  }
}

export async function editTask(
  db: D1Database,
  id: number,
  edit: TaskEdit,
  options: WriteOptions,
): Promise<ChangeResult> {
  const task = await getTask(db, id);
  if (task?.status !== "open") return unchanged(db, task, options);

  const next = {
    heading: edit.heading === undefined ? task.heading : cleanHeading(edit.heading),
    description: edit.description === undefined ? task.description : cleanDescription(edit.description),
    priority: edit.priority === undefined ? task.priority : edit.priority,
    projectId: edit.projectId ?? task.projectId,
  };
  if (next.projectId !== task.projectId) await checkProject(db, next.projectId);

  const details = differences(task, next);
  if (!details) return unchanged(db, task, options);
  return write(db, task, options, {
    event: "modified",
    details,
    set: {
      heading: next.heading,
      description: next.description,
      priority: next.priority,
      project_id: next.projectId,
    },
  });
}

/** Changes the due date, the reminder or both. Leave a field out to keep it; null removes it. */
export async function rescheduleTask(
  db: D1Database,
  id: number,
  schedule: Schedule,
  options: WriteOptions,
): Promise<ChangeResult> {
  const task = await getTask(db, id);
  if (task?.status !== "open") return unchanged(db, task, options);

  const next = {
    dueDate: schedule.dueDate === undefined ? task.dueDate : schedule.dueDate,
    remindAt: schedule.remindAt === undefined ? task.remindAt : schedule.remindAt,
  };
  const details = differences(task, next);
  if (!details) return unchanged(db, task, options);
  if (details.dueDate) checkDueDate(next.dueDate, options.now);
  if (details.remindAt) checkReminder(next.remindAt, options.now);

  return write(db, task, options, {
    event: "rescheduled",
    details,
    set: { due_date: next.dueDate },
    reminder: details.remindAt && { cancelUpTo: null, remindAt: next.remindAt },
  });
}

/** Schedules one new reminder in place of any pending one. The due date stays as it is. */
export async function snoozeTask(
  db: D1Database,
  id: number,
  remindAt: number,
  options: WriteOptions,
): Promise<ChangeResult> {
  const task = await getTask(db, id);
  if (task?.status !== "open" || task.remindAt === remindAt) return unchanged(db, task, options);
  checkReminder(remindAt, options.now);
  return write(db, task, options, {
    event: "snoozed",
    details: { remindAt: { from: task.remindAt, to: remindAt } },
    set: {},
    reminder: { cancelUpTo: null, remindAt },
  });
}

export function completeTask(db: D1Database, id: number, options: WriteOptions): Promise<ChangeResult> {
  return closeTask(db, id, "completed", options);
}

export function cancelTask(db: D1Database, id: number, options: WriteOptions): Promise<ChangeResult> {
  return closeTask(db, id, "cancelled", options);
}

/** The pending reminder is kept, so that reopening before its time restores it. */
async function closeTask(
  db: D1Database,
  id: number,
  status: "completed" | "cancelled",
  options: WriteOptions,
): Promise<ChangeResult> {
  const task = await getTask(db, id);
  if (task?.status !== "open") return unchanged(db, task, options);
  return write(db, task, options, { event: status, set: { status, closed_at: options.now } });
}

export async function reopenTask(db: D1Database, id: number, options: WriteOptions): Promise<ChangeResult> {
  const task = await getTask(db, id);
  if (!task || task.status === "open") return unchanged(db, task, options);
  return write(db, task, options, {
    event: "reopened",
    details: { status: { from: task.status, to: "open" } },
    set: { status: "open", closed_at: null },
    // A reminder whose time passed while the task was closed must not fire now.
    reminder: { cancelUpTo: options.now, remindAt: null },
  });
}

type Details = Record<string, { from: unknown; to: unknown }>;

interface TaskWrite {
  event: "modified" | "rescheduled" | "snoozed" | "completed" | "cancelled" | "reopened";
  details?: Details;
  /** Column names come from this file only, never from input. */
  set: Record<string, string | number | null>;
  reminder?: {
    /** Cancel the pending reminder only if due by this time; null cancels it regardless. */
    cancelUpTo: number | null;
    remindAt: number | null;
  };
}

/**
 * Writes a change and its event in one batch. Every statement requires the `updated_at` that was
 * read, and the last one increases it, so a change based on old data writes nothing.
 */
async function write(
  db: D1Database,
  task: Task,
  { now, also = [] }: WriteOptions,
  { event, details, set, reminder }: TaskWrite,
): Promise<ChangeResult> {
  const statements = [
    db
      .prepare(
        `INSERT INTO task_events (task_id, type, details, created_at)
         SELECT id, ?, ?, ? FROM tasks WHERE id = ? AND updated_at = ?`,
      )
      .bind(event, details ? JSON.stringify(details) : null, now, task.id, task.updatedAt),
  ];
  if (reminder) {
    statements.push(
      db
        .prepare(
          `UPDATE reminders SET status = 'cancelled'
           WHERE task_id = ?1 AND status = 'pending' AND (?2 IS NULL OR remind_at <= ?2)
             AND EXISTS (SELECT 1 FROM tasks WHERE id = ?1 AND updated_at = ?3)`,
        )
        .bind(task.id, reminder.cancelUpTo, task.updatedAt),
    );
    if (reminder.remindAt !== null) {
      statements.push(
        db
          .prepare(
            `INSERT INTO reminders (task_id, remind_at, next_attempt_at, created_at)
             SELECT id, ?1, ?1, ?2 FROM tasks WHERE id = ?3 AND updated_at = ?4`,
          )
          .bind(reminder.remindAt, now, task.id, task.updatedAt),
      );
    }
  }
  const assignments = Object.keys(set).map((column) => `${column} = ?, `);
  statements.push(
    db
      .prepare(
        `UPDATE tasks SET ${assignments.join("")}updated_at = MAX(?, updated_at + 1)
         WHERE id = ? AND updated_at = ?`,
      )
      .bind(...Object.values(set), now, task.id, task.updatedAt),
  );

  const results = await db.batch([...statements, ...also]);
  const changed = results[statements.length - 1]!.meta.changes > 0;
  return { changed, task: await getTask(db, task.id) };
}

async function unchanged(
  db: D1Database,
  task: Task | null,
  { also = [] }: WriteOptions,
): Promise<ChangeResult> {
  if (also.length > 0) await db.batch(also);
  return { changed: false, task };
}

export function findByCreateKey(db: D1Database, createKey: string): Promise<Task | null> {
  return db.prepare(`${SELECT_TASK} WHERE t.create_key = ?`).bind(createKey).first<Task>();
}

function differences<T extends object>(before: T, after: Partial<T>): Details | undefined {
  const changed = (Object.keys(after) as (keyof T & string)[]).filter((key) => before[key] !== after[key]);
  if (changed.length === 0) return undefined;
  return Object.fromEntries(changed.map((key) => [key, { from: before[key], to: after[key] }]));
}

function checkDueDate(dueDate: string | null, now: number): void {
  if (dueDate === null) return;
  if (!isValidDate(dueDate)) throw new ValidationError("due_date_invalid");
  if (dueDate < istDate(now)) throw new ValidationError("due_date_past");
}

function checkReminder(remindAt: number | null, now: number): void {
  if (remindAt !== null && !(remindAt > now)) throw new ValidationError("reminder_past");
}

function checkRepeat(dueDate: string | null, remindAt: number | null): void {
  if (dueDate === null) throw new ValidationError("repeat_needs_due_date");
  if (remindAt !== null && istDate(remindAt) !== dueDate) throw new ValidationError("repeat_reminder_date");
}

async function checkProject(db: D1Database, id: number): Promise<void> {
  if (!(await getProject(db, id))) throw new ValidationError("project_not_found");
}
