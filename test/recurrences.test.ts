import { createScheduledController } from "cloudflare:test";
import { env, exports } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import worker from "../src/index";
import { type Frequency, findDueRecurrences, followingDate, generateOccurrence, stopRecurrence } from "../src/recurrences";
import { cancelTask, completeTask, createTask, editTask, getTask, rescheduleTask } from "../src/tasks";
import { istToEpoch } from "../src/time";

const db = env.DB;
const at = (date: string, time = "10:00") => istToEpoch(date, time);

interface Shown {
  text: string;
  buttons: { text: string; callback_data: string }[];
}

let shown: Shown[] = [];
let updateId = 9000;
let key = 0;

const telegram = vi.fn<typeof fetch>(async (url, init) => {
  const body = JSON.parse(String(init?.body));
  if (!/(answerCallbackQuery|deleteMessages)$/.test(String(url))) {
    const buttons = (body.reply_markup?.inline_keyboard ?? []).flat();
    // Digests arrive from the same cron runs and have their own tests.
    if (buttons[0]?.text !== "View tasks") shown.push({ text: body.text, buttons });
  }
  return Response.json({ ok: true, result: { message_id: 1 } });
});

const setTime = (date: string, time?: string) => vi.setSystemTime(at(date, time));
const runCron = () => worker.scheduled(createScheduledController(), env);

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  setTime("2026-12-17");
  vi.stubGlobal("fetch", telegram);
  vi.spyOn(console, "error").mockImplementation(() => {});
  shown = [];
  await db.batch(
    ["digest_runs", "telegram_session", "reminders", "task_events", "tasks", "recurrences", "processed_updates"].map((table) =>
      db.prepare(`DELETE FROM ${table}`),
    ),
  );
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function add(frequency: Frequency, dueDate = "2026-12-17", reminder?: string) {
  const { task } = await createTask(
    db,
    {
      createKey: `c${++key}`, heading: "Water plants", description: "All of them", priority: "low", dueDate, frequency,
      remindAt: reminder ? at(dueDate, reminder) : null,
    },
    { now: Date.now() },
  );
  return task;
}

async function occurrences() {
  const { results } = await db
    .prepare("SELECT id, status, due_date, occurrence_date, heading, description, priority FROM tasks ORDER BY occurrence_date")
    .all<{ id: number; status: string; due_date: string; occurrence_date: string }>();
  return results;
}

const dates = async () => (await occurrences()).map((task) => task.occurrence_date);
const count = (table: string) => db.prepare(`SELECT count(*) AS n FROM ${table}`).first<number>("n");

describe("followingDate", () => {
  function series(frequency: Frequency, start: string, length: number) {
    const all = [start];
    while (all.length < length) all.push(followingDate(frequency, start, all.at(-1)!));
    return all;
  }

  it.each([
    ["daily", "2026-12-30", ["2026-12-30", "2026-12-31", "2027-01-01"]],
    ["weekly", "2026-12-24", ["2026-12-24", "2026-12-31", "2027-01-07"]],
    ["monthly", "2026-11-15", ["2026-11-15", "2026-12-15", "2027-01-15"]],
    ["monthly", "2026-12-31", ["2026-12-31", "2027-01-31", "2027-02-28", "2027-03-31", "2027-04-30", "2027-05-31"]],
    ["monthly", "2027-12-29", ["2027-12-29", "2028-01-29", "2028-02-29", "2028-03-29"]],
  ] as const)("%s from %s", (frequency, start, expected) => {
    expect(series(frequency, start, expected.length)).toEqual(expected);
  });
});

describe("creating a repeating task", () => {
  it("saves the rule and the first occurrence together", async () => {
    const task = await add("weekly", "2026-12-17", "18:00");
    expect(task).toMatchObject({ frequency: "weekly", repeatStart: "2026-12-17", repeatEndedAt: null });
    expect(await db.prepare("SELECT * FROM recurrences").first()).toMatchObject({
      id: task.recurrenceId, start_date: "2026-12-17", next_date: "2026-12-24", reminder_time: "18:00", ended_at: null,
    });
    expect(await dates()).toEqual(["2026-12-17"]);
  });

  it("links each task to its own rule", async () => {
    const first = await add("daily");
    const second = await add("monthly");
    expect(second.recurrenceId).not.toBe(first.recurrenceId);
    expect((await getTask(db, first.id))!.frequency).toBe("daily");
  });

  it("creates one rule when the request is repeated", async () => {
    const input = { createKey: "same", heading: "x", dueDate: "2026-12-17", frequency: "daily" } as const;
    await Promise.all([createTask(db, input, { now: Date.now() }), createTask(db, input, { now: Date.now() })]);
    expect([await count("recurrences"), await count("tasks")]).toEqual([1, 1]);
  });

  it("needs a due date, with any reminder on that date", async () => {
    const base = { heading: "x", frequency: "daily" } as const;
    await expect(createTask(db, { ...base, createKey: "a" }, { now: Date.now() })).rejects.toMatchObject({
      code: "repeat_needs_due_date",
    });
    await expect(
      createTask(db, { ...base, createKey: "b", dueDate: "2026-12-20", remindAt: at("2026-12-19") }, { now: Date.now() }),
    ).rejects.toMatchObject({ code: "repeat_reminder_date" });
    expect(await count("recurrences")).toBe(0);
  });
});

describe("generating occurrences", () => {
  it("creates the next one at IST midnight, with its own event and reminder", async () => {
    await add("daily", "2026-12-17", "18:00");
    setTime("2026-12-17", "23:59");
    await runCron();
    expect(await dates()).toEqual(["2026-12-17"]);

    setTime("2026-12-18", "00:00");
    await runCron();
    const [, next] = await occurrences();
    expect(next).toMatchObject({
      status: "open", due_date: "2026-12-18", heading: "Water plants", description: "All of them", priority: "low",
    });
    expect(await getTask(db, next!.id)).toMatchObject({ remindAt: at("2026-12-18", "18:00") });
    expect(await count("task_events")).toBe(2);
  });

  it("creates one when runs overlap or repeat", async () => {
    await add("daily", "2026-12-17", "18:00");
    setTime("2026-12-18");
    const [due] = await findDueRecurrences(db, Date.now());
    await Promise.all([generateOccurrence(db, due!, Date.now()), generateOccurrence(db, due!, Date.now()), runCron()]);
    await runCron();
    expect(await dates()).toEqual(["2026-12-17", "2026-12-18"]);
    expect([await count("task_events"), await count("reminders")]).toEqual([2, 2]);
  });

  it("creates nothing for a run that overlaps with stopping", async () => {
    const task = await add("daily");
    setTime("2026-12-18");
    const [due] = await findDueRecurrences(db, Date.now());
    await stopRecurrence(db, task.recurrenceId!, { now: Date.now() });
    await generateOccurrence(db, due!, Date.now());
    expect(await dates()).toEqual(["2026-12-17"]);
  });

  it("leaves nothing behind if it fails partway, then succeeds", async () => {
    await add("daily", "2026-12-17", "18:00");
    setTime("2026-12-18");
    await db.exec("CREATE TRIGGER fail BEFORE UPDATE ON recurrences BEGIN SELECT RAISE(ABORT, 'test'); END");
    try {
      await runCron();
    } finally {
      await db.exec("DROP TRIGGER fail");
    }
    expect([await count("tasks"), await count("task_events"), await count("reminders")]).toEqual([1, 1, 1]);
    await runCron();
    expect([await count("tasks"), await count("task_events"), await count("reminders")]).toEqual([2, 2, 2]);
  });

  it("creates every occurrence missed in an outage, with a reminder only for today", async () => {
    const first = await add("daily", "2026-12-17", "18:00");
    await completeTask(db, first.id, { now: Date.now() });
    setTime("2026-12-20", "19:00");
    for (let i = 0; i < 4; i++) await runCron();
    expect(await dates()).toEqual(["2026-12-17", "2026-12-18", "2026-12-19", "2026-12-20"]);
    // Today's reminder time had already passed, so it goes out late rather than being dropped.
    expect(shown.map(({ text }) => text)).toEqual(["⏰ Water plants\n\nAll of them"]);
  });

  it("still sends reminders when generation fails", async () => {
    await createTask(db, { createKey: "plain", heading: "Plain", remindAt: at("2026-12-18") }, { now: Date.now() });
    await add("daily");
    setTime("2026-12-18");
    await db.exec("ALTER TABLE recurrences RENAME COLUMN reminder_time TO broken");
    try {
      await runCron();
    } finally {
      await db.exec("ALTER TABLE recurrences RENAME COLUMN broken TO reminder_time");
    }
    expect(shown.map(({ text }) => text)).toEqual(["⏰ Plain"]);
  });
});

describe("independent occurrences", () => {
  it("changes to one leave the others and the rule alone", async () => {
    await add("daily");
    for (const date of ["2026-12-18", "2026-12-19", "2026-12-20"]) {
      setTime(date);
      await runCron();
    }
    const [a, b, c] = await occurrences();
    const now = { now: Date.now() };
    await completeTask(db, a!.id, now);
    await cancelTask(db, b!.id, now);
    await rescheduleTask(db, c!.id, { dueDate: "2026-12-25" }, now);
    await editTask(db, c!.id, { heading: "Changed" }, now);

    setTime("2026-12-21");
    await runCron();
    expect(await occurrences()).toMatchObject([
      { occurrence_date: "2026-12-17", status: "completed" },
      { occurrence_date: "2026-12-18", status: "cancelled" },
      { occurrence_date: "2026-12-19", status: "open", due_date: "2026-12-25", heading: "Changed" },
      { occurrence_date: "2026-12-20", status: "open", due_date: "2026-12-20", heading: "Water plants" },
      { occurrence_date: "2026-12-21", status: "open", due_date: "2026-12-21", heading: "Water plants" },
    ]);
  });
});

describe("in Telegram", () => {
  const chat = { id: 42, type: "private" };

  async function deliver(update: object) {
    const response = await exports.default.fetch("https://nudge.test/webhook", {
      method: "POST",
      headers: { "X-Telegram-Bot-Api-Secret-Token": "test-secret" },
      body: JSON.stringify(update),
    });
    expect(response.status).toBe(200);
  }

  const type = (text: string) =>
    deliver({ update_id: ++updateId, message: { message_id: 1, date: 0, chat, from: { id: 42 }, text } });

  async function tap(...labels: string[]) {
    for (const label of labels) {
      const button = last().buttons.find(({ text }) => text.startsWith(label));
      if (!button) throw new Error(`No button "${label}" in ${JSON.stringify(last().buttons.map((b) => b.text))}`);
      expect(new TextEncoder().encode(button.callback_data).length).toBeLessThanOrEqual(64);
      await deliver({
        update_id: ++updateId,
        callback_query: { id: "q", from: { id: 42 }, message: { message_id: 1, date: 0, chat }, data: button.callback_data },
      });
    }
  }

  const last = () => shown.at(-1)!;

  it("creates a repeating task and stops it", async () => {
    await type("/new");
    await tap("Today", "No reminder");
    await type("Water plants");
    await tap("Skip", "Skip", "Skip", "Repeat", "Weekly");
    expect(last().text).toContain("Save this task?");
    expect(last().text).toContain("Repeats: Every Thu");
    await tap("Save");
    expect(last().text).toContain("Repeats: Every Thu");
    await tap("Edit");
    expect(last().text).toContain("only this occurrence");
    await tap("‹ Back", "Stop repeating");
    expect(last().text).toContain("Stop repeating this task?");
    await tap("‹ Back", "Stop repeating", "Stop repeating");
    expect(last().text).toContain("Repeats: Stopped");
    expect(last().buttons.map(({ text }) => text)).not.toContain("Stop repeating");

    setTime("2026-12-24");
    await runCron();
    expect(await occurrences()).toMatchObject([{ occurrence_date: "2026-12-17", status: "open" }]);
  });

  it("can change its mind, and Back from the confirmation skips the repeat step", async () => {
    await type("/new");
    await tap("Today", "No reminder");
    await type("Task");
    await tap("Skip", "Skip", "Skip", "Repeat", "Monthly");
    expect(last().text).toContain("Repeats: Every month on day 17");
    await tap("Repeat", "Doesn't repeat");
    expect(last().text).toContain("Repeats: No");
    await tap("Repeat", "‹ Back");
    expect(last().text).toContain("Save this task?");
    await tap("‹ Back");
    expect(last().text).toMatch(/\n\nWhat priority\?$/);
  });

  it("explains why an unscheduled task can't repeat", async () => {
    await type("/new");
    await tap("Unscheduled", "No reminder");
    await type("Task");
    await tap("Skip", "Skip", "Skip", "Repeat");
    expect(last().text).toContain("needs a due date");
    expect(last().text).toContain("Save this task?");
  });

  it("explains why a reminder on another date can't repeat", async () => {
    await type("/new");
    await tap("Tomorrow", "Another date", "20");
    await type("09:00");
    await type("Task");
    await tap("Skip", "Skip", "Skip", "Repeat");
    expect(last().text).toContain("must be on its due date");
  });

  it("turns repeating off if going back removes the due date", async () => {
    await type("/new");
    await tap("Today", "No reminder");
    await type("Task");
    await tap("Skip", "Skip", "Skip", "Repeat", "Daily");
    await tap("‹ Back", "‹ Back", "‹ Back", "‹ Back", "‹ Back", "‹ Back", "Unscheduled", "No reminder");
    await type("Task");
    await tap("Skip", "Skip", "Skip");
    expect(last().text).toContain("Repeats: No");
    await tap("Save");
    expect(last().text).toMatch(/^Saved\./);
  });
});
