import type { Context, Screen } from "./context";
import { listCategories, listProjects, getProject } from "./projects";
import type { Digest } from "./digests";
import type { Health } from "./health";
import type { Frequency } from "./recurrences";
import { type Priority, type Task, type TaskView, listTasks } from "./tasks";
import type { Button } from "./telegram";
import { formatDate, formatDateTime, formatWeekday, istDate } from "./time";

export const PRIORITIES: Record<Priority, string> = { low: "Low", medium: "Medium", high: "High", urgent: "Urgent" };

export const NEW_TASK: Button = { text: "New task", callback_data: "go:new" };
export const TASKS: Button = { text: "Tasks", callback_data: "menu" };

export const HELP: Screen = {
  text: "Nudge keeps track of your tasks.\n\n/new adds a task\n/tasks shows your tasks\n/status shows whether reminders are working\n/dashboard opens your tasks in a browser",
  buttons: [[NEW_TASK, TASKS]],
};

export const MENU: Screen = {
  text: "Which tasks?",
  buttons: [
    [{ text: "Due", callback_data: "list:d.0" }, { text: "Upcoming", callback_data: "list:u.0" }],
    [{ text: "Unscheduled", callback_data: "list:n.0" }, { text: "By project", callback_data: "categories" }],
    [{ text: "Closed", callback_data: "list:c.0" }, NEW_TASK],
  ],
};

export function notice(text: string): Screen {
  return { text, buttons: [[NEW_TASK, TASKS]] };
}

/**
 * Where a task was opened from, written compactly because button data is limited to 64 bytes:
 * a view letter, a project ID for "p", then the page. For example "d.0" or "p12.1".
 */
export interface Place {
  view: TaskView;
  page: number;
}

const VIEW_LETTERS = { d: "due", u: "upcoming", n: "unscheduled", c: "closed" } as const;

export function parsePlace(code: string): Place | null {
  const match = /^(?:([dunc])|p(\d+))\.(\d+)$/.exec(code);
  if (!match) return null;
  const letter = match[1] as keyof typeof VIEW_LETTERS | undefined;
  const view: TaskView = letter ? { type: VIEW_LETTERS[letter] } : { type: "project", projectId: Number(match[2]) };
  return { view, page: Number(match[3]) };
}

function placeCode({ view, page }: Place): string {
  if (view.type === "project") return `p${view.projectId}.${page}`;
  const letter = Object.entries(VIEW_LETTERS).find(([, type]) => type === view.type)![0];
  return `${letter}.${page}`;
}

export async function listScreen({ db, now }: Context, place: Place): Promise<Screen> {
  let { page } = place;
  let { tasks, hasMore } = await listTasks(db, place.view, { now, page });
  // Closing the last task on a page leaves that page empty.
  if (tasks.length === 0 && page > 0) {
    page = 0;
    ({ tasks, hasMore } = await listTasks(db, place.view, { now, page }));
  }
  const code = (target: number) => placeCode({ view: place.view, page: target });

  const buttons: Button[][] = tasks.map((task) => [
    { text: listLabel(task, now), callback_data: `task:${task.id}:${code(page)}` },
  ]);
  const paging: Button[] = [];
  if (page > 0) paging.push({ text: "‹ Previous", callback_data: `list:${code(page - 1)}` });
  if (hasMore) paging.push({ text: "Next ›", callback_data: `list:${code(page + 1)}` });
  if (paging.length > 0) buttons.push(paging);
  buttons.push([{ text: "All views", callback_data: "menu" }, NEW_TASK]);

  const title = await viewTitle(db, place.view);
  const detail = tasks.length === 0 ? "No tasks here." : page > 0 || hasMore ? `Page ${page + 1}` : "Tap a task to open it.";
  return { text: `${title}\n\n${detail}`, buttons };
}

async function viewTitle(db: D1Database, view: TaskView): Promise<string> {
  switch (view.type) {
    case "due":
      return "Due today or overdue";
    case "upcoming":
      return "Upcoming";
    case "unscheduled":
      return "Unscheduled";
    case "closed":
      return "Closed";
    case "project":
      return `Project: ${(await getProject(db, view.projectId))?.name ?? "unknown"}`;
  }
}

function listLabel(task: Task, now: number): string {
  const mark = task.status === "completed" ? "✓ " : task.status === "cancelled" ? "✕ " : isOverdue(task, now) ? "⚠ " : "";
  return `${mark}${shorten(task.heading, 40)}${task.dueDate ? ` · ${formatDate(task.dueDate, now)}` : ""}`;
}

export async function categoriesScreen({ db }: Context): Promise<Screen> {
  const categories = await listCategories(db);
  return {
    text: "Which category?",
    buttons: [
      ...categories.map(({ id, name }) => [{ text: name, callback_data: `projects:${id}` }]),
      [{ text: "All views", callback_data: "menu" }],
    ],
  };
}

export async function projectsScreen({ db }: Context, categoryId: number): Promise<Screen> {
  const projects = await listProjects(db, categoryId);
  return {
    text: projects.length > 0 ? "Which project?" : "This category has no projects.",
    buttons: [
      ...projects.map(({ id, name }) => [{ text: name, callback_data: `list:p${id}.0` }]),
      [{ text: "‹ Categories", callback_data: "categories" }],
    ],
  };
}

export interface TaskFields {
  heading: string;
  description: string | null;
  dueDate: string | null;
  remindAt: number | null;
  project: string;
  priority: Priority | null;
  repeats: string;
}

/** "Every day", "Every Thu" or "Every month on day 31". `start` is the first occurrence. */
export function describeRepeat(frequency: Frequency, start: string): string {
  switch (frequency) {
    case "daily":
      return "Every day";
    case "weekly":
      return `Every ${formatWeekday(start)}`;
    case "monthly":
      return `Every month on day ${Number(start.slice(8))}`;
  }
}

export function describeTask(task: TaskFields, now: number): string {
  const lines = [task.heading];
  if (task.description) lines.push("", task.description);
  lines.push(
    "",
    `Due: ${task.dueDate ? formatDate(task.dueDate, now) : "Unscheduled"}`,
    `Reminder: ${task.remindAt === null ? "None" : formatDateTime(task.remindAt, now)}`,
    `Project: ${task.project}`,
    `Priority: ${task.priority ? PRIORITIES[task.priority] : "None"}`,
    `Repeats: ${task.repeats}`,
  );
  return lines.join("\n");
}

export function taskScreen(task: Task, now: number, { place, note }: { place?: string; note?: string } = {}): Screen {
  const open = task.status === "open";
  const status = open
    ? isOverdue(task, now) ? "Overdue" : "Open"
    : `${task.status === "completed" ? "Completed" : "Cancelled"} ${formatDateTime(task.closedAt!, now)}`;
  const repeating = task.frequency !== null && task.repeatEndedAt === null;
  const repeats = repeating ? describeRepeat(task.frequency!, task.repeatStart!) : task.frequency ? "Stopped" : "No";
  const body = describeTask({ ...task, project: `${task.categoryName} / ${task.projectName}`, repeats }, now);

  const from = place ? `:${place}` : "";
  const button = (text: string, action: string): Button => ({ text, callback_data: `${action}:${task.id}${from}` });
  return {
    text: `${note ? `${note}\n\n` : ""}#${task.id} ${body}\nStatus: ${status}`,
    buttons: [
      ...(open
        ? [
            [button("Done", "done"), button("Edit", "edit")],
            [button("Reschedule", "reschedule"), button("Cancel task", "cancel")],
          ]
        : [[button("Reopen", "reopen")]]),
      ...(repeating ? [[button("Stop repeating", "stop")]] : []),
      [place ? { text: "‹ Back to list", callback_data: `list:${place}` } : TASKS, NEW_TASK],
    ],
  };
}

export function reminderScreen(task: { taskId: number; heading: string; description: string | null }): Screen {
  const snooze = (text: string, value: string): Button => ({ text, callback_data: `snooze:${task.taskId}:${value}` });
  return {
    text: `⏰ ${task.heading}${task.description ? `\n\n${task.description}` : ""}`,
    buttons: [
      [{ text: "Done", callback_data: `done:${task.taskId}` }],
      [snooze("15 min", "15"), snooze("30 min", "30"), snooze("1 hour", "60")],
      [snooze("Tomorrow", "tomorrow"), snooze("Custom", "custom")],
    ],
  };
}

const DIGEST_HEADING = 80;
/** Telegram's limit is 4,096. This leaves room for the last section title and the "more" line. */
const DIGEST_LENGTH = 3900;

/** Headings only, in sections. */
export function digestScreen({ date, tasks, total }: Digest): Screen {
  const lines: string[] = [];
  let length = 0;
  let section = "";
  let listed = 0;
  for (const { heading, dueDate } of tasks) {
    const title = dueDate === null ? "Unscheduled" : dueDate < date ? "Overdue" : "Due today";
    const line = `- ${shorten(heading, DIGEST_HEADING)}`;
    if (length + line.length > DIGEST_LENGTH) break;
    if (title !== section) {
      if (section) lines.push("");
      lines.push(title);
      length += title.length + 2;
      section = title;
    }
    lines.push(line);
    length += line.length + 1;
    listed++;
  }
  if (total > listed) lines.push("", `+${total - listed} more`);

  // With only unscheduled tasks, the Due view would be empty.
  const onlyUnscheduled = tasks.length > 0 && tasks[0]!.dueDate === null;
  return {
    text: lines.length > 0 ? lines.join("\n") : "Nothing to do today.",
    buttons: [[{ text: "View tasks", callback_data: onlyUnscheduled ? "list:n.0" : "list:d.0" }]],
  };
}

export function statusScreen(health: Health, now: number): Screen {
  const { lastCron, cronStale, lastDigest, nextReminder, failingReminders, failingDigest } = health;
  const problems: string[] = [];
  if (cronStale) problems.push("⚠ The timer is not working, so reminders and digests may not arrive.");
  if (failingReminders > 0) problems.push(`⚠ Reminders failing to send: ${failingReminders}`);
  if (failingDigest) problems.push(`⚠ The ${failingDigest} digest has not been sent yet.`);

  const digest = lastDigest
    ? `${formatDate(lastDigest.date, now)}, ${lastDigest.slot}${lastDigest.status === "empty" ? " (nothing to send)" : ""}`
    : "None yet";
  const next = nextReminder
    ? `${shorten(nextReminder.heading, DIGEST_HEADING)}, ${formatDateTime(nextReminder.remindAt, now)}`
    : "None";
  return notice(
    [
      ...(problems.length > 0 ? problems : ["Everything is working."]),
      "",
      `Last timer check: ${lastCron === null ? "Never" : formatDateTime(lastCron, now)} (saved every 15 minutes)`,
      `Last digest: ${digest}`,
      `Next reminder: ${next}`,
    ].join("\n"),
  );
}

export function shorten(text: string, limit: number): string {
  return text.length > limit ? `${text.slice(0, limit - 1)}…` : text;
}

export function stopScreen(task: Task, place?: string): Screen {
  const suffix = `${task.id}${place ? `:${place}` : ""}`;
  return {
    text: `${task.heading}\n\nStop repeating this task? Existing tasks stay as they are. You can't turn it back on.`,
    buttons: [
      [{ text: "Stop repeating", callback_data: `stopped:${suffix}` }],
      [{ text: "‹ Back", callback_data: `task:${suffix}` }],
    ],
  };
}

/** The choices behind the Edit and Reschedule buttons. */
export function choicesScreen(task: Task, kind: "edit" | "reschedule", place?: string): Screen {
  const fields =
    kind === "edit"
      ? [["Heading", "heading"], ["Description", "description"], ["Project", "category"], ["Priority", "priority"]]
      : [["Due date", "due"], ["Reminder", "remind"]];
  return {
    text: `${task.heading}\n\nWhat do you want to change?${task.frequency ? " This affects only this occurrence." : ""}`,
    buttons: [
      ...fields.map(([text, step]) => [{ text: text!, callback_data: `go:${step}.${task.id}` }]),
      [{ text: "‹ Back", callback_data: `task:${task.id}${place ? `:${place}` : ""}` }],
    ],
  };
}

function isOverdue(task: Task, now: number): boolean {
  return task.status === "open" && task.dueDate !== null && task.dueDate < istDate(now);
}
