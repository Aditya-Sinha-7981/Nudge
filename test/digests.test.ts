import { createScheduledController } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { claimDigest, currentSlot, finishDigest } from "../src/digests";
import worker from "../src/index";
import { type NewTask, cancelTask, completeTask, createTask } from "../src/tasks";
import { istToEpoch } from "../src/time";

const db = env.DB;
const MINUTE = 60_000;
const TODAY = "2026-12-17";
const SLOTS = ["09:00", "12:30", "17:00", "21:00"];

let sent: { text: string; buttons: { text: string; callback_data: string }[] }[] = [];
let replies: (() => Response | Promise<Response>)[] = [];
let key = 0;

const telegram = vi.fn<typeof fetch>(async (_url, init) => {
  const reply = replies.shift();
  const response = reply ? await reply() : Response.json({ ok: true, result: { message_id: 1 } });
  if (response.ok) {
    const body = JSON.parse(String(init?.body));
    sent.push({ text: body.text, buttons: body.reply_markup.inline_keyboard.flat() });
  }
  return response;
});

const fails = (status: number, parameters?: object) => () => Response.json({ ok: false, parameters }, { status });
const setTime = (time: string, date = TODAY) => vi.setSystemTime(istToEpoch(date, time));
const runCron = () => worker.scheduled(createScheduledController(), env);
const texts = () => sent.map(({ text }) => text);

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  setTime("00:01");
  vi.stubGlobal("fetch", telegram);
  vi.spyOn(console, "error").mockImplementation(() => {});
  sent = [];
  replies = [];
  await db.batch(
    ["digest_runs", "telegram_session", "reminders", "task_events", "tasks", "recurrences"].map((table) =>
      db.prepare(`DELETE FROM ${table}`),
    ),
  );
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function add(heading: string, dueDate: string | null, extra: Partial<NewTask> = {}) {
  // Created just after midnight on the due date, so that past dates are accepted.
  const now = istToEpoch(dueDate && dueDate < TODAY ? dueDate : TODAY, "00:00");
  return (await createTask(db, { createKey: `d${++key}`, heading, dueDate, ...extra }, { now })).task;
}

async function runs() {
  return (await db.prepare("SELECT digest_date, slot, status, attempts FROM digest_runs ORDER BY 1, 2").all()).results;
}

describe("currentSlot", () => {
  it.each([
    ["00:00", undefined], ["08:59", undefined], ["09:00", "09:00"], ["12:29", "09:00"], ["12:30", "12:30"],
    ["16:59", "12:30"], ["17:00", "17:00"], ["20:59", "17:00"], ["21:00", "21:00"], ["23:59", "21:00"],
  ])("at %s is %s", (time, expected) => {
    expect(currentSlot(istToEpoch(TODAY, time))?.time).toBe(expected);
  });
});

describe("contents", () => {
  it("lists each kind of task in the right slots", async () => {
    await add("Overdue task", "2026-12-16");
    await add("Today task", TODAY);
    await add("Future task", "2026-12-18");
    await add("Someday task", null);
    await completeTask(db, (await add("Completed task", TODAY)).id, { now: Date.now() });
    await cancelTask(db, (await add("Cancelled task", "2026-12-15")).id, { now: Date.now() });

    for (const slot of SLOTS) {
      setTime(slot);
      await runCron();
    }
    const due = "Overdue\n- Overdue task\n\nDue today\n- Today task";
    expect(texts()).toEqual([`${due}\n\nUnscheduled\n- Someday task`, due, due, due]);
  });

  it("starts listing a future task on its due date, then as overdue", async () => {
    await add("Task", "2026-12-18");
    for (const date of ["2026-12-17", "2026-12-18", "2026-12-19"]) {
      setTime("12:30", date);
      await runCron();
    }
    expect(texts()).toEqual(["Due today\n- Task", "Overdue\n- Task"]);
  });

  it("shows headings only, by date and then priority", async () => {
    await add("Low", TODAY, { priority: "low", description: "Secret details" });
    await add("None", TODAY);
    await add("Urgent", TODAY, { priority: "urgent" });
    await add("Older", "2026-12-15");
    await add("Newer, urgent", "2026-12-16", { priority: "urgent" });
    await add("First idea", null);
    await add("Urgent idea", null, { priority: "urgent" });
    setTime("09:00");
    await runCron();
    expect(texts()).toEqual([
      "Overdue\n- Older\n- Newer, urgent\n\nDue today\n- Urgent\n- Low\n- None\n\nUnscheduled\n- First idea\n- Urgent idea",
    ]);
  });

  it("includes a repeating task created in the same run, listing each occurrence", async () => {
    await add("Water plants", "2026-12-16", { frequency: "daily" });
    setTime("09:00");
    await runCron();
    expect(texts()).toEqual(["Overdue\n- Water plants\n\nDue today\n- Water plants"]);
  });

  it("is unaffected by reminders", async () => {
    await add("Task", TODAY, { remindAt: istToEpoch(TODAY, "12:30") });
    setTime("12:30");
    await runCron();
    expect(texts()).toEqual(["⏰ Task", "Due today\n- Task"]);
  });

  it("opens the view that has the tasks", async () => {
    await add("Idea", null);
    setTime("09:00");
    await runCron();
    await add("Task", TODAY);
    setTime("12:30");
    await runCron();
    expect(sent.map(({ buttons }) => buttons)).toEqual([
      [{ text: "View tasks", callback_data: "list:n.0" }],
      [{ text: "View tasks", callback_data: "list:d.0" }],
    ]);
  });

  it("stays within Telegram's limit and counts the rest", async () => {
    const now = Date.now();
    await db.batch(
      Array.from({ length: 150 }, (_, i) =>
        db
          .prepare("INSERT INTO tasks (create_key, heading, due_date, created_at, updated_at) VALUES (?, ?, ?, ?, ?)")
          .bind(`long${i}`, "x".repeat(200), i < 20 ? "2026-12-16" : TODAY, now, now),
      ),
    );
    setTime("12:30");
    await runCron();
    const text = sent[0]!.text;
    const listed = text.split("\n").filter((line) => line.startsWith("- "));
    expect(text.length).toBeLessThanOrEqual(4096);
    expect(listed.every((line) => line.length === 82 && line.endsWith("…"))).toBe(true);
    expect(text).toMatch(new RegExp(`\\n\\n\\+${150 - listed.length} more$`));
  });
});

describe("nothing to list", () => {
  it("says so at 09:00 and stays silent in the other slots", async () => {
    for (const slot of SLOTS) {
      setTime(slot);
      await runCron();
    }
    expect(texts()).toEqual(["Nothing to do today."]);
    expect((await runs()).map(({ status }) => status)).toEqual(["sent", "empty", "empty", "empty"]);
  });

  it("does not send an empty slot later, when a task appears", async () => {
    setTime("12:30");
    await runCron();
    await add("New", TODAY);
    setTime("12:31");
    await runCron();
    expect(sent).toHaveLength(0);
  });
});

describe("delivery", () => {
  it("sends each slot once, however many times the cron runs", async () => {
    await add("Task", TODAY);
    setTime("08:59");
    await runCron();
    expect(sent).toHaveLength(0);
    setTime("09:00");
    await Promise.all([runCron(), runCron(), runCron()]);
    setTime("12:29");
    await runCron();
    expect(sent).toHaveLength(1);
  });

  it("sends one digest after an outage across several slots", async () => {
    await add("Task", TODAY);
    await add("Idea", null);
    setTime("18:00");
    await runCron();
    await runCron();
    expect(texts()).toEqual(["Due today\n- Task"]);
    expect(await runs()).toMatchObject([{ slot: "17:00", status: "sent" }]);
  });

  it("retries a failed digest until the next slot replaces it", async () => {
    await add("Task", TODAY);
    replies = [fails(500), () => Promise.reject(new Error("network"))];
    setTime("09:00");
    await runCron();
    await runCron();
    expect(telegram).toHaveBeenCalledTimes(1);
    setTime("09:01");
    await runCron();
    setTime("09:03");
    await runCron();
    expect(sent).toHaveLength(1);
    expect(await runs()).toMatchObject([{ status: "sent", attempts: 3 }]);

    replies = [fails(500)];
    setTime("12:30");
    await runCron();
    setTime("17:00");
    await runCron();
    await runCron();
    expect(sent).toHaveLength(2);
  });

  it("waits as long as Telegram asks after a 429", async () => {
    replies = [fails(429, { retry_after: 600 })];
    setTime("09:00");
    await runCron();
    setTime("09:09");
    await runCron();
    expect(sent).toHaveLength(0);
    setTime("09:10");
    await runCron();
    expect(sent).toHaveLength(1);
  });

  it("sends again if the Worker stopped before confirming, and ignores the late confirmation", async () => {
    setTime("09:00");
    const lost = await claimDigest(db, Date.now());
    vi.setSystemTime(Date.now() + 2 * MINUTE);
    const retry = await claimDigest(db, Date.now());
    expect(retry).toMatchObject({ attempts: 2 });
    await finishDigest(db, lost!, "sent", Date.now());
    expect(await runs()).toMatchObject([{ status: "pending" }]);
  });

  it("starts fresh each day", async () => {
    for (const date of [TODAY, "2026-12-18"]) {
      setTime("09:00", date);
      await runCron();
    }
    expect(sent).toHaveLength(2);
  });

  it("logs no task text", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    await add("Private words", TODAY);
    replies = [fails(500)];
    setTime("12:30");
    await runCron();
    expect(log).toHaveBeenCalledOnce();
    expect(JSON.stringify(log.mock.calls)).not.toMatch(/Private words|test-token/);
  });
});
