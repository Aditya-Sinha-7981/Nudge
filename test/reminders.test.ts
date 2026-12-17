import { env, exports } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { sendDueReminders } from "../src/cron";
import { claimReminder, confirmSent, retryLater } from "../src/reminders";
import { completeTask, createTask, getTask, reopenTask, snoozeTask } from "../src/tasks";
import { istToEpoch } from "../src/time";

const db = env.DB;
const START = istToEpoch("2026-12-17", "10:00");
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

interface Sent {
  method: string;
  chat_id: number;
  text: string;
  reply_markup?: { inline_keyboard: { text: string; callback_data: string }[][] };
}

let sent: Sent[] = [];
/** Replaces Telegram's normal reply for each send in turn. */
let replies: (() => Response | Promise<Response>)[] = [];
let updateId = 5000;
let key = 0;

const telegram = vi.fn<typeof fetch>(async (url, init) => {
  const method = String(url).split("/").pop()!;
  if (method === "answerCallbackQuery" || method === "deleteMessages") return Response.json({ ok: true, result: true });
  const reply = replies.shift();
  const response = reply ? await reply() : Response.json({ ok: true, result: { message_id: 1 } });
  if (response.ok) sent.push({ method, ...JSON.parse(String(init?.body)) });
  return response;
});

const fails = (status: number, parameters?: object) => () => Response.json({ ok: false, parameters }, { status });

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: START });
  vi.stubGlobal("fetch", telegram);
  vi.spyOn(console, "error").mockImplementation(() => {});
  sent = [];
  replies = [];
  await db.batch(
    ["digest_runs", "telegram_session", "reminders", "task_events", "tasks", "processed_updates"].map((table) =>
      db.prepare(`DELETE FROM ${table}`),
    ),
  );
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const setTime = (at: number) => vi.setSystemTime(at);
/** Only the reminder job, so that digests do not mix with the messages being checked. */
const runCron = () => sendDueReminders(env);

async function add(remindAt: number | null = START + HOUR, heading = "Send invoice", description: string | null = null) {
  const { task } = await createTask(
    db,
    { createKey: `r${++key}`, heading, description, dueDate: "2026-12-17", remindAt },
    { now: Date.now() },
  );
  return task.id;
}

async function reminders(taskId: number) {
  const { results } = await db
    .prepare("SELECT id, status, remind_at, next_attempt_at, attempts, sent_at FROM reminders WHERE task_id = ? ORDER BY id")
    .bind(taskId)
    .all<{ id: number; status: string; remind_at: number; next_attempt_at: number; attempts: number; sent_at: number | null }>();
  return results;
}

async function eventTypes(taskId: number) {
  const { results } = await db
    .prepare("SELECT type FROM task_events WHERE task_id = ? ORDER BY id")
    .bind(taskId)
    .all<{ type: string }>();
  return results.map(({ type }) => type);
}

function tapUpdate(label: string, message = sent.at(-1)!) {
  const button = message.reply_markup!.inline_keyboard.flat().find(({ text }) => text.startsWith(label));
  if (!button) throw new Error(`No button "${label}"`);
  const chat = { id: 42, type: "private" };
  return {
    update_id: ++updateId,
    callback_query: { id: "q", from: { id: 42 }, message: { message_id: 1, date: 0, chat }, data: button.callback_data },
  };
}

async function deliver(update: object) {
  const response = await exports.default.fetch("https://nudge.test/webhook", {
    method: "POST",
    headers: { "X-Telegram-Bot-Api-Secret-Token": "test-secret" },
    body: JSON.stringify(update),
  });
  return response.status;
}

const type = (text: string) => {
  const chat = { id: 42, type: "private" };
  return deliver({ update_id: ++updateId, message: { message_id: 2, date: 0, chat, from: { id: 42 }, text } });
};

describe("sending", () => {
  it("sends the heading and description once, at the chosen time", async () => {
    const id = await add(START + HOUR, "Send invoice", "For November");
    setTime(START + HOUR - 1);
    await runCron();
    expect(sent).toHaveLength(0);

    setTime(START + HOUR);
    await runCron();
    expect(sent).toMatchObject([{ method: "sendMessage", chat_id: 42, text: "⏰ Send invoice\n\nFor November" }]);
    expect(sent[0]!.reply_markup!.inline_keyboard.flat().map(({ text }) => text)).toEqual([
      "Done", "15 min", "30 min", "1 hour", "Tomorrow", "Custom",
    ]);

    setTime(START + 48 * HOUR);
    await runCron();
    expect(sent).toHaveLength(1);
    expect(await reminders(id)).toMatchObject([{ status: "sent", sent_at: START + HOUR, attempts: 1 }]);
    expect(await getTask(db, id)).toMatchObject({ status: "open" });
  });

  it("sends one message when two runs overlap", async () => {
    await add();
    setTime(START + HOUR);
    await Promise.all([runCron(), runCron()]);
    expect(sent).toHaveLength(1);
  });

  it("sends late after an outage, 10 per run, oldest first", async () => {
    for (let i = 1; i <= 12; i++) await add(START + i * MINUTE, `Task ${i}`);
    setTime(START + 5 * HOUR);
    await runCron();
    expect(sent.map(({ text }) => text)).toEqual(Array.from({ length: 10 }, (_, i) => `⏰ Task ${i + 1}`));
    await runCron();
    expect(sent).toHaveLength(12);
  });

  it("fits the longest allowed task", async () => {
    await add(START + HOUR, "h".repeat(200), "d".repeat(3000));
    setTime(START + HOUR);
    await runCron();
    expect(sent[0]!.text.length).toBeLessThanOrEqual(4096);
  });
});

describe("failures", () => {
  it("retries with growing delays, up to an hour, without holding up others", async () => {
    const id = await add(START + HOUR, "First");
    await add(START + HOUR, "Second");
    replies = [fails(500)];
    setTime(START + HOUR);
    await runCron();
    expect(sent.map(({ text }) => text)).toEqual(["⏰ Second"]);

    const delays = [];
    for (let i = 0; i < 8; i++) {
      const [reminder] = await reminders(id);
      delays.push((reminder!.next_attempt_at - Date.now()) / MINUTE);
      setTime(reminder!.next_attempt_at);
      replies = [() => Promise.reject(new Error("network"))];
      await runCron();
    }
    expect(delays).toEqual([1, 2, 4, 8, 16, 32, 60, 60]);

    setTime((await reminders(id))[0]!.next_attempt_at);
    await runCron();
    expect(sent).toHaveLength(2);
  });

  it("waits as long as Telegram asks after a 429, and stops the run", async () => {
    const id = await add(START + HOUR, "First");
    await add(START + HOUR, "Second");
    replies = [fails(429, { retry_after: 300 })];
    setTime(START + HOUR);
    await runCron();
    expect(sent).toHaveLength(0);
    expect((await reminders(id))[0]!.next_attempt_at).toBe(START + HOUR + 300_000);
    await runCron();
    expect(sent.map(({ text }) => text)).toEqual(["⏰ Second"]);
  });

  it("sends again if the Worker stopped after sending but before confirming", async () => {
    const id = await add();
    setTime(START + HOUR);
    await claimReminder(db, (await reminders(id))[0]!.id, Date.now());
    await runCron();
    expect(sent).toHaveLength(0);
    setTime(START + HOUR + 2 * MINUTE);
    await runCron();
    expect(sent).toHaveLength(1);
  });

  it("logs no task text or token", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    await add(START + HOUR, "Private words");
    replies = [fails(500)];
    setTime(START + HOUR);
    await runCron();
    expect(log).toHaveBeenCalledOnce();
    expect(JSON.stringify(log.mock.calls)).not.toMatch(/Private words|test-token/);
  });
});

describe("changes while a reminder is being sent", () => {
  async function claimed() {
    const id = await add();
    setTime(START + HOUR);
    const claim = await claimReminder(db, (await reminders(id))[0]!.id, Date.now());
    return { id, claim: claim! };
  }

  it("keeps a task completed", async () => {
    const { id, claim } = await claimed();
    await completeTask(db, id, { now: Date.now() });
    await confirmSent(db, claim, Date.now());
    expect(await getTask(db, id)).toMatchObject({ status: "completed" });
  });

  it.each([["confirmation", confirmSent], ["retry", retryLater]] as const)("keeps a snooze after a late %s", async (_name, finish) => {
    const { id, claim } = await claimed();
    const later = Date.now() + HOUR;
    await snoozeTask(db, id, later, { now: Date.now() });
    await finish(db, claim, Date.now());
    expect(await reminders(id)).toMatchObject([
      { status: "cancelled" },
      { status: "pending", remind_at: later, next_attempt_at: later },
    ]);
  });
});

describe("closed tasks", () => {
  it("sends nothing, and reopening after the time does not fire it", async () => {
    const id = await add();
    await completeTask(db, id, { now: Date.now() });
    setTime(START + HOUR);
    await runCron();
    expect(await reminders(id)).toMatchObject([{ status: "cancelled" }]);
    await reopenTask(db, id, { now: Date.now() });
    await runCron();
    expect(sent).toHaveLength(0);
  });

  it("sends it if the task is reopened in time", async () => {
    const id = await add();
    await completeTask(db, id, { now: Date.now() });
    await runCron();
    await reopenTask(db, id, { now: Date.now() });
    setTime(START + HOUR);
    await runCron();
    expect(sent).toHaveLength(1);
  });
});

describe("the reminder's buttons", () => {
  async function remind() {
    const id = await add();
    setTime(START + HOUR);
    await runCron();
    return id;
  }

  it("completes the task", async () => {
    const id = await remind();
    await deliver(tapUpdate("Done"));
    expect(await getTask(db, id)).toMatchObject({ status: "completed" });
  });

  it.each([
    ["15 min", START + HOUR + 10 * MINUTE + 15 * MINUTE],
    ["30 min", START + HOUR + 10 * MINUTE + 30 * MINUTE],
    ["1 hour", START + HOUR + 10 * MINUTE + HOUR],
    ["Tomorrow", istToEpoch("2026-12-18", "09:00")],
  ])("snoozes for %s from the tap, then sends once more", async (label, expected) => {
    const id = await remind();
    setTime(START + HOUR + 10 * MINUTE);
    await deliver(tapUpdate(label));
    expect(sent.at(-1)!.text).toMatch(/^Snoozed until /);
    expect(await getTask(db, id)).toMatchObject({ dueDate: "2026-12-17", remindAt: expected });
    expect(await eventTypes(id)).toEqual(["created", "snoozed"]);

    sent = [];
    setTime(expected - 1);
    await runCron();
    expect(sent).toHaveLength(0);
    setTime(expected);
    await runCron();
    await runCron();
    expect(sent).toHaveLength(1);
  });

  it("snoozes to a custom date and time", async () => {
    const id = await remind();
    await deliver(tapUpdate("Custom"));
    await deliver(tapUpdate("20"));
    await type("10:15 PM");
    expect(sent.at(-1)!.text).toMatch(/^Snoozed until Sun 20 Dec, 10:15 PM\./);
    expect(await getTask(db, id)).toMatchObject({ dueDate: "2026-12-17", remindAt: istToEpoch("2026-12-20", "22:15") });
    expect(await eventTypes(id)).toEqual(["created", "snoozed"]);
  });

  it("rejects a custom time in the past and asks again", async () => {
    const id = await remind();
    await deliver(tapUpdate("Custom"));
    await deliver(tapUpdate("17"));
    await type("09:00");
    expect(sent.at(-1)!.text).toContain("has passed");
    await type("23:00");
    expect(await getTask(db, id)).toMatchObject({ remindAt: istToEpoch("2026-12-17", "23:00") });
  });

  it("keeps one pending reminder when snoozed twice", async () => {
    const id = await remind();
    const message = sent.at(-1)!;
    await deliver(tapUpdate("15 min", message));
    await deliver(tapUpdate("1 hour", message));
    expect((await reminders(id)).map(({ status }) => status)).toEqual(["sent", "cancelled", "pending"]);
  });

  it("does not snooze again when the same tap is delivered twice", async () => {
    const id = await remind();
    const update = tapUpdate("15 min");
    replies = [fails(500)];
    expect(await deliver(update)).toBe(500);
    const { remindAt } = (await getTask(db, id))!;
    setTime(Date.now() + MINUTE);
    expect(await deliver(update)).toBe(200);
    expect(await getTask(db, id)).toMatchObject({ remindAt });
    expect(await eventTypes(id)).toEqual(["created", "snoozed"]);
  });

  it.each(["15 min", "Custom"])("refuses %s on a closed task", async (label) => {
    const id = await remind();
    const message = sent.at(-1)!;
    await completeTask(db, id, { now: Date.now() });
    await deliver(tapUpdate(label, message));
    expect(sent.at(-1)!.text).toContain("closed, so it can't be snoozed");
    expect(await eventTypes(id)).toEqual(["created", "completed"]);
  });
});
