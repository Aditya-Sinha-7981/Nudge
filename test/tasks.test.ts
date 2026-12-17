import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import { createCategory, createProject, listCategories, listProjects } from "../src/projects";
import {
  type NewTask, type TaskView, PAGE_SIZE, cancelTask, completeTask, createTask, editTask, getTask, listTasks,
  reopenTask, rescheduleTask,
} from "../src/tasks";
import { istToEpoch } from "../src/time";
import { isProcessed, markProcessed } from "../src/updates";

const db = env.DB;
const NOW = istToEpoch("2026-12-17", "10:00");
const HOUR = 3_600_000;
const at = { now: NOW };
let keys = 0;

beforeEach(async () => {
  await db.batch(
    [
      "DELETE FROM reminders", "DELETE FROM task_events", "DELETE FROM tasks", "DELETE FROM processed_updates",
      "DELETE FROM projects WHERE id > 1", "DELETE FROM categories WHERE id > 1",
    ].map((sql) => db.prepare(sql)),
  );
});

async function add(input: Partial<NewTask> = {}, now = NOW) {
  const { task } = await createTask(db, { createKey: `test:${++keys}`, heading: "Send invoice", ...input }, { now });
  return task;
}

async function events(taskId: number) {
  const { results } = await db
    .prepare("SELECT type, details FROM task_events WHERE task_id = ? ORDER BY id")
    .bind(taskId)
    .all<{ type: string; details: string | null }>();
  return results.map(({ type, details }) => ({ type, details: details && JSON.parse(details) }));
}

async function reminders(taskId: number) {
  const { results } = await db
    .prepare("SELECT status, remind_at, next_attempt_at FROM reminders WHERE task_id = ? ORDER BY id")
    .bind(taskId)
    .all();
  return results;
}

const headings = async (view: TaskView, page = 0) =>
  (await listTasks(db, view, { now: NOW, page })).tasks.map((task) => task.heading);

describe("createTask", () => {
  it("saves a minimal task to Inbox", async () => {
    const task = await add();
    expect(task).toMatchObject({
      heading: "Send invoice", description: null, priority: null, status: "open", dueDate: null, remindAt: null,
      projectName: "Inbox", categoryName: "General", createdAt: NOW, closedAt: null,
    });
    expect(await events(task.id)).toEqual([{ type: "created", details: null }]);
    expect(await reminders(task.id)).toEqual([]);
  });

  it("saves every field", async () => {
    const category = await createCategory(db, "Freelance", NOW);
    const project = await createProject(db, category.id, "Acme", NOW);
    const task = await add({
      heading: "  Fix\nnavbar ", description: " line 1\nline 2 ", priority: "urgent",
      dueDate: "2026-12-17", remindAt: NOW + HOUR, projectId: project.id,
    });
    expect(task).toMatchObject({
      heading: "Fix navbar", description: "line 1\nline 2", priority: "urgent", dueDate: "2026-12-17",
      remindAt: NOW + HOUR, projectName: "Acme", categoryName: "Freelance",
    });
    expect(await reminders(task.id)).toEqual([
      { status: "pending", remind_at: NOW + HOUR, next_attempt_at: NOW + HOUR },
    ]);
  });

  it("returns the first task when a key is repeated, even once its reminder time has passed", async () => {
    const input = { createKey: "same", heading: "One", remindAt: NOW + HOUR };
    const first = await createTask(db, input, at);
    const second = await createTask(db, input, { now: NOW + 2 * HOUR });
    expect([first.created, second.created]).toEqual([true, false]);
    expect(second.task.id).toBe(first.task.id);
    expect(await events(first.task.id)).toHaveLength(1);
    expect(await reminders(first.task.id)).toHaveLength(1);
  });

  it("creates one task when the same key arrives at the same moment", async () => {
    const input = { createKey: "race", heading: "One" };
    const results = await Promise.all([createTask(db, input, at), createTask(db, input, at)]);
    expect(results.filter((result) => result.created)).toHaveLength(1);
    expect(await events(results[0].task.id)).toHaveLength(1);
  });

  it.each([
    ["heading_required", { heading: " \n " }],
    ["heading_too_long", { heading: "x".repeat(201) }],
    ["description_too_long", { description: "x".repeat(3001) }],
    ["due_date_invalid", { dueDate: "2027-02-30" }],
    ["due_date_past", { dueDate: "2026-12-16" }],
    ["reminder_past", { remindAt: NOW }],
    ["reminder_past", { remindAt: Number.NaN }],
    ["project_not_found", { projectId: 999 }],
  ])("rejects with %s and saves nothing", async (code, input) => {
    await expect(add(input)).rejects.toMatchObject({ code });
    expect(await db.prepare("SELECT count(*) AS n FROM tasks").first("n")).toBe(0);
  });
});

describe("editTask", () => {
  it("records only the fields that changed", async () => {
    const task = await add({ description: "old" });
    const result = await editTask(db, task.id, { heading: "Send invoice", description: "new", priority: "high" }, at);
    expect(result).toMatchObject({ changed: true, task: { description: "new", priority: "high" } });
    expect((await events(task.id))[1]).toEqual({
      type: "modified",
      details: { description: { from: "old", to: "new" }, priority: { from: null, to: "high" } },
    });
  });

  it("writes no event when nothing changes", async () => {
    const task = await add();
    expect((await editTask(db, task.id, { heading: " Send  invoice " }, at)).changed).toBe(false);
    expect(await events(task.id)).toHaveLength(1);
  });

  it("can clear optional fields and move the task to another project", async () => {
    const project = await createProject(db, 1, "Errands", NOW);
    const task = await add({ description: "text", priority: "low" });
    const result = await editTask(db, task.id, { description: "", priority: null, projectId: project.id }, at);
    expect(result.task).toMatchObject({ description: null, priority: null, projectName: "Errands" });
    await expect(editTask(db, task.id, { projectId: 999 }, at)).rejects.toMatchObject({ code: "project_not_found" });
  });

  it("writes exactly one event per successful edit when two overlap", async () => {
    const task = await add();
    const results = await Promise.all([
      editTask(db, task.id, { heading: "A" }, at),
      editTask(db, task.id, { heading: "B" }, at),
    ]);
    const changed = results.filter((result) => result.changed).length;
    // One or both can succeed, depending on how they interleave.
    expect(changed).toBeGreaterThan(0);
    expect(await events(task.id)).toHaveLength(1 + changed);
  });
});

describe("rescheduleTask", () => {
  it("moves the due date and leaves the reminder alone", async () => {
    const task = await add({ dueDate: "2026-12-17", remindAt: NOW + HOUR });
    const { task: moved } = await rescheduleTask(db, task.id, { dueDate: "2026-12-20" }, at);
    expect(moved).toMatchObject({ dueDate: "2026-12-20", remindAt: NOW + HOUR });
    expect(await reminders(task.id)).toHaveLength(1);
    expect((await events(task.id))[1]).toEqual({
      type: "rescheduled",
      details: { dueDate: { from: "2026-12-17", to: "2026-12-20" } },
    });
  });

  it("replaces the reminder, then removes it", async () => {
    const task = await add({ dueDate: "2026-12-17", remindAt: NOW + HOUR });
    await rescheduleTask(db, task.id, { remindAt: NOW + 2 * HOUR }, at);
    expect((await reminders(task.id)).map((r) => r.status)).toEqual(["cancelled", "pending"]);
    const { task: cleared } = await rescheduleTask(db, task.id, { remindAt: null }, at);
    expect(cleared).toMatchObject({ remindAt: null, dueDate: "2026-12-17" });
    expect((await reminders(task.id)).map((r) => r.status)).toEqual(["cancelled", "cancelled"]);
    expect(await events(task.id)).toHaveLength(3);
  });

  it("can change a reminder on an overdue task", async () => {
    const task = await add({ dueDate: "2026-12-17" });
    const later = NOW + 48 * HOUR;
    const result = await rescheduleTask(db, task.id, { remindAt: later + HOUR }, { now: later });
    expect(result).toMatchObject({ changed: true, task: { dueDate: "2026-12-17" } });
  });

  it("rejects past dates and times", async () => {
    const task = await add();
    await expect(rescheduleTask(db, task.id, { dueDate: "2026-12-16" }, at)).rejects.toMatchObject({ code: "due_date_past" });
    await expect(rescheduleTask(db, task.id, { remindAt: NOW - 1 }, at)).rejects.toMatchObject({ code: "reminder_past" });
  });
});

describe("closing and reopening", () => {
  it.each([["completed", completeTask], ["cancelled", cancelTask]] as const)("marks a task %s once", async (status, close) => {
    const task = await add();
    const first = await close(db, task.id, at);
    const second = await close(db, task.id, at);
    expect(first).toMatchObject({ changed: true, task: { status, closedAt: NOW } });
    expect(second).toMatchObject({ changed: false, task: { status } });
    expect((await events(task.id)).map((e) => e.type)).toEqual(["created", status]);
  });

  it("writes one event for two taps at the same moment", async () => {
    const task = await add();
    const results = await Promise.all([completeTask(db, task.id, at), cancelTask(db, task.id, at)]);
    expect(results.filter((result) => result.changed)).toHaveLength(1);
    expect(await events(task.id)).toHaveLength(2);
  });

  it("restores a reminder that is still ahead", async () => {
    const task = await add({ remindAt: NOW + HOUR });
    await completeTask(db, task.id, at);
    const { task: reopened } = await reopenTask(db, task.id, at);
    expect(reopened).toMatchObject({ status: "open", closedAt: null, remindAt: NOW + HOUR });
    expect((await events(task.id))[2]).toEqual({
      type: "reopened",
      details: { status: { from: "completed", to: "open" } },
    });
  });

  it("drops a reminder whose time passed while closed", async () => {
    const task = await add({ remindAt: NOW + HOUR });
    await cancelTask(db, task.id, at);
    const { task: reopened } = await reopenTask(db, task.id, { now: NOW + 2 * HOUR });
    expect(reopened).toMatchObject({ status: "open", remindAt: null });
  });

  it("refuses to edit or reschedule a closed task", async () => {
    const task = await add();
    await completeTask(db, task.id, at);
    expect((await editTask(db, task.id, { heading: "New" }, at)).changed).toBe(false);
    expect((await rescheduleTask(db, task.id, { dueDate: "2026-12-20" }, at)).changed).toBe(false);
    expect(await getTask(db, task.id)).toMatchObject({ heading: "Send invoice", dueDate: null });
  });

  it("handles a task that does not exist", async () => {
    expect(await completeTask(db, 999, at)).toEqual({ changed: false, task: null });
  });

  it("keeps the version increasing within one millisecond", async () => {
    const task = await add();
    const { task: closed } = await completeTask(db, task.id, at);
    const { task: reopened } = await reopenTask(db, task.id, at);
    expect(closed!.updatedAt).toBeGreaterThan(task.updatedAt);
    expect(reopened!.updatedAt).toBeGreaterThan(closed!.updatedAt);
  });
});

describe("statements saved alongside a change", () => {
  it("rolls back the change if they fail", async () => {
    const task = await add();
    await markProcessed(db, 1, NOW).run();
    await expect(completeTask(db, task.id, { now: NOW, also: [markProcessed(db, 1, NOW)] })).rejects.toThrow();
    expect(await getTask(db, task.id)).toMatchObject({ status: "open" });
    expect(await events(task.id)).toHaveLength(1);
  });

  it("saves them even when the task does not change", async () => {
    const task = await add({ createKey: "k" });
    await completeTask(db, task.id, at);
    await completeTask(db, task.id, { now: NOW, also: [markProcessed(db, 1, NOW)] });
    await createTask(db, { createKey: "k", heading: "x" }, { now: NOW, also: [markProcessed(db, 2, NOW)] });
    expect([await isProcessed(db, 1), await isProcessed(db, 2)]).toEqual([true, true]);
  });
});

describe("listTasks", () => {
  it("sorts open tasks into views by IST date", async () => {
    const yesterday = NOW - 24 * HOUR;
    await add({ heading: "today", dueDate: "2026-12-17" });
    await add({ heading: "today urgent", dueDate: "2026-12-17", priority: "urgent" });
    await add({ heading: "overdue", dueDate: "2026-12-16" }, yesterday);
    await add({ heading: "tomorrow", dueDate: "2026-12-18" });
    await add({ heading: "someday" });
    const closed = await add({ heading: "closed", dueDate: "2026-12-17" });
    await completeTask(db, closed.id, at);

    expect(await headings({ type: "due" })).toEqual(["overdue", "today urgent", "today"]);
    expect(await headings({ type: "upcoming" })).toEqual(["tomorrow"]);
    expect(await headings({ type: "unscheduled" })).toEqual(["someday"]);
    expect(await headings({ type: "closed" })).toEqual(["closed"]);
    expect(await headings({ type: "project", projectId: 1 })).toEqual([
      "overdue", "today urgent", "today", "tomorrow", "someday",
    ]);
  });

  it("pages through results without repeats", async () => {
    for (let i = 1; i <= PAGE_SIZE + 1; i++) await add({ heading: `Task ${i}` });
    const view = { type: "unscheduled" } as const;
    expect(await listTasks(db, view, at)).toMatchObject({ hasMore: true, tasks: { length: PAGE_SIZE } });
    expect(await headings(view, 1)).toEqual([`Task ${PAGE_SIZE + 1}`]);
  });

  it("lists a task once, however many old reminders it has", async () => {
    const task = await add({ remindAt: NOW + HOUR });
    await rescheduleTask(db, task.id, { remindAt: NOW + 2 * HOUR }, at);
    expect(await headings({ type: "unscheduled" })).toHaveLength(1);
  });
});

describe("categories and projects", () => {
  it("starts with General and Inbox", async () => {
    expect(await listCategories(db)).toEqual([{ id: 1, name: "General" }]);
    expect(await listProjects(db, 1)).toEqual([{ id: 1, categoryId: 1, name: "Inbox" }]);
  });

  it("reuses a name that differs only in case or spacing", async () => {
    const category = await createCategory(db, "Job", NOW);
    expect(await createCategory(db, " JOB ", NOW)).toEqual(category);
    const project = await createProject(db, category.id, "Web  site", NOW);
    expect(await createProject(db, category.id, "web site", NOW)).toEqual(project);
  });

  it("allows the same project name in two categories", async () => {
    const category = await createCategory(db, "Job", NOW);
    expect((await createProject(db, category.id, "Inbox", NOW)).id).not.toBe(1);
  });

  it("rejects bad names and unknown categories", async () => {
    await expect(createCategory(db, " ", NOW)).rejects.toMatchObject({ code: "name_required" });
    await expect(createProject(db, 1, "x".repeat(51), NOW)).rejects.toMatchObject({ code: "name_too_long" });
    await expect(createProject(db, 999, "X", NOW)).rejects.toMatchObject({ code: "category_not_found" });
  });
});
