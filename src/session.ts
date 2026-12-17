import type { Frequency } from "./recurrences";
import type { Priority } from "./tasks";

export type Flow = "create" | "edit" | "snooze";

export type Step =
  | "due"
  | "due_pick"
  | "remind"
  | "remind_pick"
  | "remind_time"
  | "heading"
  | "description"
  | "category"
  | "category_name"
  | "project"
  | "project_name"
  | "priority"
  | "repeat"
  | "confirm";

/** Answers so far. A missing field has not been answered; null means "none" was chosen. */
export interface Answers {
  dueDate?: string | null;
  remindDate?: string;
  remindAt?: number | null;
  heading?: string;
  description?: string | null;
  category?: { id: number; name: string };
  /** Null means Inbox. */
  project?: { id: number; name: string } | null;
  priority?: Priority | null;
  frequency?: Frequency;
}

export interface SessionData {
  answers: Answers;
  /** Earlier steps, for Back. */
  history: Step[];
  /** Set when Save found an expired date: only the dates are asked again. */
  fixingDates?: boolean;
  /** Edit flow: the task's due date when the flow began. */
  currentDueDate?: string | null;
  /** The message showing the current step, so that the next one can replace it. */
  messageId?: number;
}

export interface Session {
  /** The update ID that started the flow. Its buttons carry it, so old buttons can be recognised. */
  flowKey: number;
  flow: Flow;
  step: Step;
  taskId: number | null;
  data: SessionData;
}

export async function getSession(db: D1Database): Promise<Session | null> {
  const row = await db
    .prepare("SELECT flow_key AS flowKey, flow, step, task_id AS taskId, data FROM telegram_session")
    .first<Omit<Session, "data"> & { data: string }>();
  return row && { ...row, data: JSON.parse(row.data) };
}

/** Replaces whatever flow was in progress. */
export function saveSession(db: D1Database, session: Session, now: number): D1PreparedStatement {
  return db
    .prepare(
      `INSERT OR REPLACE INTO telegram_session (id, flow_key, flow, step, task_id, data, updated_at)
       VALUES (1, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(session.flowKey, session.flow, session.step, session.taskId, JSON.stringify(session.data), now);
}

export async function saveMessageId(db: D1Database, flowKey: number, messageId: number): Promise<void> {
  await db
    .prepare("UPDATE telegram_session SET data = json_set(data, '$.messageId', ?) WHERE flow_key = ?")
    .bind(messageId, flowKey)
    .run();
}

export function deleteSession(db: D1Database, flowKey: number): D1PreparedStatement {
  return db.prepare("DELETE FROM telegram_session WHERE flow_key = ?").bind(flowKey);
}
