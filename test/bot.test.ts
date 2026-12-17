import { env, exports } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { istToEpoch } from "../src/time";

interface Shown {
  method: string;
  text: string;
  buttons: { text: string; callback_data: string }[];
}

const db = env.DB;
let updateId = 1000;
let shown: Shown[] = [];
let toasts: (string | undefined)[] = [];
/** The messages in the chat, by ID. The user's own hold just their text. */
let messages = new Map<number, string>();
let messageId = 0;
/** The message holding the buttons that `tap` uses. */
let lastId = 0;
let failDelete = false;
/** Set to make the next message or edit fail with this HTTP status. */
let failNext: { status: number; description?: string } | null = null;

const telegram = vi.fn<typeof fetch>(async (url, init) => {
  const method = String(url).split("/").pop()!;
  const body = JSON.parse(String(init?.body));
  if (method === "answerCallbackQuery") {
    toasts.push(body.text);
    return Response.json({ ok: true, result: true });
  }
  if (method === "deleteMessages") {
    if (failDelete) return Response.json({ ok: false, description: "Bad Request" }, { status: 400 });
    for (const id of body.message_ids) messages.delete(id);
    return Response.json({ ok: true, result: true });
  }
  if (failNext) {
    const { status, description } = failNext;
    failNext = null;
    return Response.json({ ok: false, description }, { status });
  }
  const buttons = (body.reply_markup?.inline_keyboard ?? []).flat();
  for (const { text, callback_data } of buttons) {
    expect(text.length, "button text").toBeGreaterThan(0);
    expect(new TextEncoder().encode(callback_data).length, callback_data).toBeLessThanOrEqual(64);
  }
  expect(body.text.length).toBeLessThanOrEqual(4096);
  shown.push({ method, text: body.text, buttons });
  lastId = body.message_id ?? ++messageId;
  messages.set(lastId, body.text);
  return Response.json({ ok: true, result: { message_id: lastId } });
});

function setTime(date: string, time: string) {
  vi.setSystemTime(istToEpoch(date, time));
}

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  setTime("2026-12-17", "10:00");
  vi.stubGlobal("fetch", telegram);
  vi.spyOn(console, "error").mockImplementation(() => {});
  shown = [];
  toasts = [];
  messages = new Map();
  failDelete = false;
  failNext = null;
  await db.batch(
    [
      "DELETE FROM telegram_session", "DELETE FROM reminders", "DELETE FROM task_events", "DELETE FROM tasks", "DELETE FROM recurrences",
      "DELETE FROM processed_updates", "DELETE FROM projects WHERE id > 1", "DELETE FROM categories WHERE id > 1",
    ].map((sql) => db.prepare(sql)),
  );
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function deliver(update: object): Promise<number> {
  const response = await exports.default.fetch("https://nudge.test/webhook", {
    method: "POST",
    headers: { "X-Telegram-Bot-Api-Secret-Token": "test-secret" },
    body: JSON.stringify(update),
  });
  return response.status;
}

const chat = { id: 42, type: "private" };

function textUpdate(text?: string) {
  messages.set(++messageId, text ?? "(photo)");
  return { update_id: ++updateId, message: { message_id: messageId, date: 0, chat, from: { id: 42 }, text } };
}

function tapUpdate(label: string, screen = last(), id = lastId) {
  const button = screen.buttons.find(({ text }) => text.startsWith(label));
  if (!button) throw new Error(`No button "${label}" in ${JSON.stringify(screen.buttons.map((b) => b.text))}`);
  return {
    update_id: ++updateId,
    callback_query: { id: "q", from: { id: 42 }, message: { message_id: id, date: 0, chat }, data: button.callback_data },
  };
}

const last = () => shown.at(-1)!;
const labels = () => last().buttons.map(({ text }) => text);

async function type(text?: string) {
  expect(await deliver(textUpdate(text))).toBe(200);
}

async function tap(...names: string[]) {
  for (const name of names) expect(await deliver(tapUpdate(name))).toBe(200);
}

async function tasks() {
  return (await db.prepare("SELECT * FROM tasks ORDER BY id").all<Record<string, unknown>>()).results;
}

async function eventTypes() {
  return (await db.prepare("SELECT type FROM task_events ORDER BY id").all<{ type: string }>()).results.map((e) => e.type);
}

/** Creates a task due today with nothing optional, ending on its screen. */
async function addTask(heading = "Send invoice", due = "Today") {
  await type("/new");
  await tap(due, "No reminder");
  await type(heading);
  await tap("Skip", "Skip", "Skip", "Save");
}

describe("creating a task", () => {
  it("goes through every step and saves only at the end", async () => {
    await type("/new");
    expect(labels()).toEqual(["Today, Thu 17 Dec", "Tomorrow, Fri 18 Dec", "Pick date", "Unscheduled", "Discard"]);
    await tap("Tomorrow", "On the due date");
    expect(last().text).toContain("What time on Fri 18 Dec?");
    await type("6:30 PM");
    await type("Send invoice");
    await type("For November\nand December");
    await tap("New category");
    await type("Freelance");
    await tap("New project");
    await type("Acme");
    await tap("High");
    expect(last().text).toBe(
      "Save this task?\n\nSend invoice\n\nFor November\nand December\n\nDue: Fri 18 Dec\n" +
        "Reminder: Fri 18 Dec, 6:30 PM\nProject: Freelance / Acme\nPriority: High\nRepeats: No",
    );
    expect(await tasks()).toHaveLength(0);

    await tap("Save");
    expect(last().text).toMatch(/^Saved\.\n\n#\d+ Send invoice/);
    expect(await tasks()).toMatchObject([
      { heading: "Send invoice", description: "For November\nand December", due_date: "2026-12-18", priority: "high" },
    ]);
    expect(await db.prepare("SELECT remind_at FROM reminders").first("remind_at")).toBe(istToEpoch("2026-12-18", "18:30"));
    expect(await db.prepare("SELECT count(*) AS n FROM telegram_session").first("n")).toBe(0);
  });

  it("saves to Inbox when the category is skipped", async () => {
    await addTask();
    expect(await tasks()).toMatchObject([{ project_id: 1, description: null, priority: null, due_date: "2026-12-17" }]);
    expect(last().text).toContain("Project: General / Inbox");
  });

  it("saves to Inbox when only the project is skipped", async () => {
    await type("/new");
    await tap("Unscheduled", "No reminder");
    await type("Task");
    await tap("Skip", "New category");
    await type("Job");
    await tap("Skip (Inbox)", "Skip", "Save");
    expect(await tasks()).toMatchObject([{ project_id: 1 }]);
  });

  it("offers an unscheduled task a reminder date, but not the due date", async () => {
    await type("/new");
    await tap("Unscheduled");
    expect(labels()).toEqual(["No reminder", "Pick a date", "‹ Back", "Discard"]);
    await tap("Pick a date", "20");
    await type("09:00");
    await type("Task");
    await tap("Skip", "Skip", "Skip", "Save");
    expect(last().text).toContain("Due: Unscheduled\nReminder: Sun 20 Dec, 9:00 AM");
  });

  it("picks a date from another month, without offering past days", async () => {
    await type("/new");
    await tap("Pick date");
    expect(labels()).not.toContain("16");
    expect(labels()).toContain("17");
    expect(labels()).not.toContain("‹");
    await tap("›");
    expect(labels()).toContain("January 2027");
    await tap("31");
    expect(last().text).toContain("Due: Sun 31 Jan 2027");
  });

  it("goes back and replaces an answer", async () => {
    await type("/new");
    await tap("Today", "No reminder");
    await type("First");
    await tap("‹ Back");
    await type("Second");
    await tap("Skip", "Skip", "Skip", "‹ Back", "Urgent", "Save");
    expect(await tasks()).toMatchObject([{ heading: "Second", priority: "urgent" }]);
  });

  it("discards without saving", async () => {
    await type("/new");
    await tap("Today", "Discard");
    expect(last().text).toBe("Discarded. Nothing was saved.");
    await type("Stray text");
    expect(last().text).toContain("I didn't save that");
    expect(await tasks()).toHaveLength(0);
  });

  it.each([
    ["25:00", "couldn't read that time"],
    ["tomorrow", "couldn't read that time"],
    ["9:59", "has passed"],
  ])("asks for the time again after %j", async (text, problem) => {
    await type("/new");
    await tap("Today", "On the due date");
    await type(text);
    expect(last().text).toContain(problem);
    await type("10:01");
    expect(last().text).toBe("New task\nDue: Thu 17 Dec\nReminder: Thu 17 Dec, 10:01 AM\n\nType the task heading.");
  });

  it("explains other mistakes and stays on the step", async () => {
    await type("/new");
    await type("Typed too early");
    expect(last().text).toContain("Use the buttons");
    await tap("Today", "No reminder");
    await type(undefined);
    expect(last().text).toContain("I can only read text");
    await type("x".repeat(201));
    expect(last().text).toContain("limit is 200");
    await type("Fine");
    expect(last().text).toMatch(/\n\nType a description\.$/);
  });

  it("accepts text with formatting characters", async () => {
    await addTask("a_b *c* <b> [x](y) & 🎉");
    expect(last().text).toContain("a_b *c* <b> [x](y) & 🎉");
  });

  it("fits the longest allowed task in one message", async () => {
    await type("/new");
    await tap("Today", "No reminder");
    await type("h".repeat(200));
    await type("d".repeat(3000));
    await tap("Skip", "Skip", "Save");
    expect(last().text).toMatch(/^Saved\./);
  });
});

describe("one message at a time", () => {
  const texts = () => [...messages.values()];

  it("leaves only the saved task in the chat", async () => {
    await type("/new");
    expect(texts()).toEqual(["When is it due?"]);
    await tap("Today", "On the due date");
    await type("18:00");
    await type("Send invoice");
    await type("For\nNovember");
    expect(texts()).toEqual([
      "New task\nDue: Thu 17 Dec\nReminder: Thu 17 Dec, 6:00 PM\nHeading: Send invoice\nDescription: For November\n\n" +
        "Which category? Tap one, or type a name.",
    ]);
    await type("Work");
    await type("Freelance");
    expect(last().text).toContain("Project: Work / Freelance\n\nWhat priority?");
    expect(messages.size).toBe(1);
    await tap("Skip", "Save");
    expect(texts()).toEqual([expect.stringMatching(/^Saved\./)]);
  });

  it("leaves only the task after an edit", async () => {
    await addTask();
    await tap("Edit", "Heading");
    await type("New heading");
    expect(texts()).toEqual([expect.stringMatching(/^Updated\./)]);
  });

  it("keeps text that was not accepted", async () => {
    await type("/new");
    await tap("Today", "No reminder");
    const long = "x".repeat(201);
    await type(long);
    expect(texts()).toEqual([long, expect.stringContaining("limit is 200")]);
  });

  it("keeps the unfinished flow's message out of the way when continuing or starting again", async () => {
    await type("/new");
    await tap("Today");
    await type("/new");
    await tap("Continue it");
    expect(texts()).toEqual(["/new", expect.stringContaining("Do you want a reminder")]);
    await type("/new");
    await tap("Discard it");
    expect(texts()).toEqual(["/new", "/new", "When is it due?"]);
  });

  it("carries on when Telegram refuses to delete", async () => {
    failDelete = true;
    await addTask();
    expect(await tasks()).toHaveLength(1);
    expect(last().text).toMatch(/^Saved\./);
  });

  it("does not touch messages outside a flow", async () => {
    await type("/tasks");
    await type("Stray text");
    expect(messages.size).toBe(4);
  });

  it("picks an existing category and project by name, ignoring case", async () => {
    for (const [category, project] of [["Work", "Freelance"], ["work", "FREELANCE"]] as const) {
      await type("/new");
      await tap("Today", "No reminder");
      await type("Task");
      await tap("Skip");
      await type(category);
      await type(project);
      await tap("Skip", "Save");
      expect(last().text).toContain("Project: Work / Freelance");
    }
    expect(await db.prepare("SELECT count(*) AS n FROM projects").first("n")).toBe(2);
  });

  it("forgets the project when another category is chosen", async () => {
    await type("/new");
    await tap("Today", "No reminder");
    await type("Task");
    await tap("Skip");
    await type("Work");
    await type("Freelance");
    await tap("‹ Back", "‹ Back");
    await type("Home");
    expect(last().text).toContain("Category: Home");
    expect(last().text).not.toContain("Freelance");
  });
});

describe("time passing during a flow", () => {
  it("asks for dates again if the reminder expires before Save, and keeps the rest", async () => {
    await type("/new");
    await tap("Today", "On the due date");
    await type("10:30");
    await type("Task");
    await tap("Skip", "Skip", "High");
    setTime("2026-12-17", "11:00");
    await tap("Save");
    expect(last().text).toContain("That reminder time has passed");
    expect(await tasks()).toHaveLength(0);
    await tap("On the due date");
    await type("12:00");
    expect(last().text).toContain("Save this task?");
    await tap("Save");
    expect(await tasks()).toMatchObject([{ heading: "Task", priority: "high" }]);
  });

  it("asks for the due date again after midnight", async () => {
    await type("/new");
    await tap("Today", "No reminder");
    await type("Task");
    await tap("Skip", "Skip", "Skip");
    setTime("2026-12-18", "00:01");
    await tap("Save");
    expect(last().text).toContain("That due date has passed");
    await tap("Today, Fri 18 Dec", "No reminder", "Save");
    expect(await tasks()).toMatchObject([{ heading: "Task", due_date: "2026-12-18" }]);
  });
});

describe("old buttons and unfinished flows", () => {
  it("ignores a button from an earlier step", async () => {
    await type("/new");
    const first = last();
    await tap("Today");
    await deliver(tapUpdate("Tomorrow", first));
    expect(toasts.at(-1)).toBe("This is no longer active.");
    await tap("No reminder");
    await type("Task");
    await tap("Skip", "Skip", "Skip", "Save");
    expect(await tasks()).toMatchObject([{ due_date: "2026-12-17" }]);
  });

  it("ignores a button from a discarded flow", async () => {
    await type("/new");
    await tap("Today");
    const old = last();
    await tap("Discard");
    await deliver(tapUpdate("No reminder", old));
    expect(toasts.at(-1)).toBe("This is no longer active.");
  });

  it("asks before discarding an unfinished task", async () => {
    await type("/new");
    await tap("Today", "No reminder");
    await type("Keep me");
    await type("/new");
    expect(last().text).toBe("You have an unfinished new task.");
    const question = last();
    await tap("Continue it");
    expect(last().text).toMatch(/\n\nType a description\.$/);
    await deliver(tapUpdate("Discard it", question));
    expect(last().text).toBe("When is it due?");
  });

  it("starts again without asking if nothing was answered", async () => {
    await type("/new");
    await type("/new");
    expect(last().text).toBe("When is it due?");
  });

  it("still shows the task if Save is tapped again", async () => {
    await type("/new");
    await tap("Today", "No reminder");
    await type("Task");
    await tap("Skip", "Skip", "Skip");
    const confirm = last();
    await tap("Save");
    await deliver(tapUpdate("Save", confirm));
    expect(last().text).toMatch(/^Saved\./);
    expect(await tasks()).toHaveLength(1);
  });
});

describe("repeated updates", () => {
  it("does not use a repeated heading as the description", async () => {
    await type("/new");
    await tap("Today", "No reminder");
    const heading = textUpdate("Send invoice");
    failNext = { status: 500 };
    expect(await deliver(heading)).toBe(500);
    expect(await deliver(heading)).toBe(200);
    expect(last().text).toMatch(/\n\nType a description\.$/);
    await tap("Skip", "Skip", "Skip", "Save");
    expect(await tasks()).toMatchObject([{ heading: "Send invoice", description: null }]);
  });

  it("shows the saved task if the reply to Save was lost", async () => {
    await type("/new");
    await tap("Today", "No reminder");
    await type("Task");
    await tap("Skip", "Skip", "Skip");
    const save = tapUpdate("Save");
    failNext = { status: 500 };
    expect(await deliver(save)).toBe(500);
    expect(await deliver(save)).toBe(200);
    expect(last().text).toMatch(/^Saved\./);
    expect(await tasks()).toHaveLength(1);
    expect(await eventTypes()).toEqual(["created"]);
  });

  it("does not complete a task again after it was reopened", async () => {
    await addTask();
    const done = tapUpdate("Done");
    await deliver(done);
    await tap("Reopen");
    await deliver(done);
    expect(await tasks()).toMatchObject([{ status: "open" }]);
    expect(await eventTypes()).toEqual(["created", "completed", "reopened"]);
  });
});

describe("viewing and changing tasks", () => {
  it("finds a task in the list, completes it and reopens it from Closed", async () => {
    await addTask();
    await type("/tasks");
    await tap("Due", "Send invoice", "Done");
    expect(toasts.at(-1)).toBe("Done.");
    expect(last().text).toContain("Status: Completed Thu 17 Dec, 10:00 AM");
    await tap("‹ Back to list");
    expect(last().text).toContain("No tasks here.");
    await tap("All views", "Closed", "✓ Send invoice", "Reopen");
    expect(last().text).toContain("Status: Open");
    expect(await eventTypes()).toEqual(["created", "completed", "reopened"]);
  });

  it("cancels a task and keeps it in Closed", async () => {
    await addTask();
    await tap("Cancel task", "Tasks", "Closed");
    expect(labels()[0]).toBe("✕ Send invoice · Thu 17 Dec");
  });

  it("browses by category and project", async () => {
    await addTask();
    await tap("Tasks", "By project", "General", "Inbox");
    expect(last().text).toContain("Project: Inbox");
    expect(labels()[0]).toBe("Send invoice · Thu 17 Dec");
  });

  it("marks overdue tasks", async () => {
    await addTask();
    setTime("2026-12-18", "09:00");
    await tap("Tasks", "Due");
    expect(labels()[0]).toBe("⚠ Send invoice · Thu 17 Dec");
    await tap("⚠ Send invoice");
    expect(last().text).toContain("Status: Overdue");
  });

  it("pages through a long list and back", async () => {
    await db.batch(
      Array.from({ length: 11 }, (_, i) =>
        db.prepare("INSERT INTO tasks (create_key, heading, created_at, updated_at) VALUES (?, ?, 0, 0)").bind(`p${i}`, `Task ${i}`),
      ),
    );
    await type("/tasks");
    await tap("Unscheduled", "Next ›");
    expect(labels()[0]).toBe("Task 10");
    await tap("Task 10", "Done", "‹ Back to list");
    expect(labels()[0]).toBe("Task 0");
  });

  it("edits each field", async () => {
    await addTask();
    await tap("Edit", "Heading");
    await type("New heading");
    expect(last().text).toMatch(/^Updated\./);
    await tap("Edit", "Description");
    await type("Details");
    await tap("Edit", "Priority", "Low");
    await tap("Edit", "Project", "New category");
    await type("Job");
    await tap("New project");
    await type("Website");
    expect(last().text).toContain("Project: Job / Website");
    expect(await tasks()).toMatchObject([{ heading: "New heading", description: "Details", priority: "low" }]);
    expect(await eventTypes()).toEqual(["created", "modified", "modified", "modified", "modified"]);
  });

  it("reschedules the due date, then offers to move the reminder", async () => {
    await type("/new");
    await tap("Today", "On the due date");
    await type("18:00");
    await type("Task");
    await tap("Skip", "Skip", "Skip", "Save", "Reschedule", "Due date", "Tomorrow");
    expect(last().text).toContain("The reminder has not moved.");
    expect(last().text).toContain("Due: Fri 18 Dec\nReminder: Thu 17 Dec, 6:00 PM");
    await tap("Change reminder", "On the due date");
    await type("08:00");
    expect(last().text).toContain("Reminder: Fri 18 Dec, 8:00 AM");
    expect(await eventTypes()).toEqual(["created", "rescheduled", "rescheduled"]);
  });

  it("leaves a task alone when an edit is abandoned", async () => {
    await addTask();
    await tap("Edit", "Heading", "Keep as it is");
    expect(last().text).toMatch(/^Nothing changed\./);
    expect(await eventTypes()).toEqual(["created"]);
  });

  it("does not edit a task that was closed meanwhile", async () => {
    await addTask();
    const card = last();
    await tap("Edit", "Heading");
    await deliver(tapUpdate("Done", card));
    await type("Too late");
    expect(last().text).toMatch(/^Nothing changed\./);
    expect(await tasks()).toMatchObject([{ heading: "Send invoice", status: "completed" }]);
  });
});

describe("message updates", () => {
  it("edits the tapped message, and sends a new one for typed text", async () => {
    await type("/new");
    expect(last().method).toBe("sendMessage");
    await tap("Today");
    expect(last().method).toBe("editMessageText");
  });

  it("sends a new message if the old one cannot be edited", async () => {
    await type("/new");
    failNext = { status: 400, description: "Bad Request: message to edit not found" };
    await tap("Today");
    expect(last().method).toBe("sendMessage");
  });

  it("accepts an edit that changes nothing", async () => {
    await type("/tasks");
    const before = shown.length;
    failNext = { status: 400, description: "Bad Request: message is not modified" };
    await tap("Closed");
    expect(shown).toHaveLength(before);
  });

  it.each(["", "nonsense", "list:zzz", "task:abc", "go:confirm.1", "flow:1:due:date:2026-12-17", "done:999:d.0"])(
    "safely refuses the button data %j",
    async (data) => {
      const update = { update_id: ++updateId, callback_query: { id: "q", from: { id: 42 }, message: { message_id: 9, date: 0, chat }, data } };
      expect(await deliver(update)).toBe(200);
      expect(toasts.at(-1)).toBe("This is no longer active.");
      expect(await tasks()).toHaveLength(0);
    },
  );
});
