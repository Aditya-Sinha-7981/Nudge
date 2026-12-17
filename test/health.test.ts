import { createScheduledController } from "cloudflare:test";
import { env, exports } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import worker from "../src/index";
import { createTask, getTask } from "../src/tasks";
import { istToEpoch } from "../src/time";

const db = env.DB;
const TODAY = "2026-12-17";
const chat = { id: 42, type: "private" };

interface Shown {
  text: string;
  buttons: { text: string; callback_data: string }[];
}

let shown: Shown[] = [];
let failing = false;
let updateId = 20_000;

const telegram = vi.fn<typeof fetch>(async (url, init) => {
  if (/(answerCallbackQuery|deleteMessages)$/.test(String(url))) return Response.json({ ok: true, result: true });
  if (failing) return Response.json({ ok: false }, { status: 500 });
  const body = JSON.parse(String(init?.body));
  shown.push({ text: body.text, buttons: (body.reply_markup?.inline_keyboard ?? []).flat() });
  return Response.json({ ok: true, result: { message_id: 1 } });
});

const setTime = (time: string, date = TODAY) => vi.setSystemTime(istToEpoch(date, time));
const runCron = () => worker.scheduled(createScheduledController(), env);
const last = () => shown.at(-1)!;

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
    const button = last().buttons.find(({ text }) => text.includes(label));
    if (!button) throw new Error(`No button "${label}" in ${JSON.stringify(last())}`);
    await deliver({
      update_id: ++updateId,
      callback_query: { id: "q", from: { id: 42 }, message: { message_id: 1, date: 0, chat }, data: button.callback_data },
    });
  }
}

async function status() {
  await type("/status");
  return last().text;
}

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  setTime("08:00");
  vi.stubGlobal("fetch", telegram);
  vi.spyOn(console, "error").mockImplementation(() => {});
  shown = [];
  failing = false;
  await db.batch(
    [
      "app_state", "digest_runs", "telegram_session", "reminders", "task_events", "tasks", "recurrences",
      "processed_updates",
    ].map((table) => db.prepare(`DELETE FROM ${table}`)),
  );
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("/status", () => {
  it("warns if the timer has never run", async () => {
    expect(await status()).toContain("⚠ The timer is not working");
    expect(last().text).toContain("Last timer check: Never");
  });

  it("shows the last run, last digest and next reminder", async () => {
    await createTask(db, { createKey: "s1", heading: "Call Sam", remindAt: istToEpoch(TODAY, "18:00") }, { now: Date.now() });
    setTime("09:00");
    await runCron();
    expect(await status()).toBe(
      "Everything is working.\n\nLast timer check: Thu 17 Dec, 9:00 AM (saved every 15 minutes)\n" +
        "Last digest: Thu 17 Dec, 09:00\nNext reminder: Call Sam, Thu 17 Dec, 6:00 PM",
    );
    setTime("12:30");
    await runCron();
    expect(await status()).toContain("Last digest: Thu 17 Dec, 12:30 (nothing to send)");
  });

  it("stays healthy between saves, and warns once the timer stops", async () => {
    for (const time of ["10:00", "10:05", "10:14"]) {
      setTime(time);
      await runCron();
    }
    expect(await db.prepare("SELECT updated_at FROM app_state").first("updated_at")).toBe(istToEpoch(TODAY, "10:00"));
    expect(await status()).toContain("Everything is working.");
    setTime("10:15");
    await runCron();
    expect(await db.prepare("SELECT updated_at FROM app_state").first("updated_at")).toBe(istToEpoch(TODAY, "10:15"));
    setTime("10:36");
    expect(await status()).toContain("⚠ The timer is not working");
  });

  it("reports reminders and digests that fail to send, until they succeed", async () => {
    await createTask(db, { createKey: "s2", heading: "Task", dueDate: TODAY, remindAt: istToEpoch(TODAY, "09:00") }, { now: Date.now() });
    failing = true;
    setTime("09:00");
    await runCron();
    failing = false;
    const text = await status();
    expect(text).toContain("⚠ Reminders failing to send: 1");
    expect(text).toContain("⚠ The 09:00 digest has not been sent yet.");
    setTime("09:01");
    await runCron();
    expect(await status()).toContain("Everything is working.");
  });

  it("warns if repeating tasks keep failing", async () => {
    await createTask(db, { createKey: "s3", heading: "Daily", dueDate: TODAY, frequency: "daily" }, { now: Date.now() });
    setTime("10:00", "2026-12-18");
    await db.exec("CREATE TRIGGER fail BEFORE UPDATE ON recurrences BEGIN SELECT RAISE(ABORT, 'test'); END");
    try {
      await runCron();
      expect(await status()).toContain("⚠ The timer is not working");
    } finally {
      await db.exec("DROP TRIGGER fail");
    }
  });
});

describe("cleanup", () => {
  it("removes processed updates after seven days and nothing else", async () => {
    const day = 24 * 3_600_000;
    await db.batch([
      db.prepare("INSERT INTO processed_updates VALUES (1, ?)").bind(Date.now() - 8 * day),
      db.prepare("INSERT INTO processed_updates VALUES (2, ?)").bind(Date.now() - 6 * day),
    ]);
    const { task } = await createTask(db, { createKey: "old", heading: "Old" }, { now: Date.now() - 400 * day });
    await runCron();
    expect((await db.prepare("SELECT update_id FROM processed_updates").all()).results).toEqual([{ update_id: 2 }]);
    expect(await getTask(db, task.id)).not.toBeNull();
    expect(await db.prepare("SELECT COUNT(*) AS n FROM task_events").first("n")).toBe(1);
  });
});

describe("the whole system", () => {
  it("takes a repeating task from creation to its next occurrence", async () => {
    await type("/new");
    await tap("Today", "On the due date");
    await type("10:00");
    await type("Water plants");
    await type("All of them");
    await tap("Skip", "High", "Repeat", "Daily", "Save");
    expect(last().text).toContain("Repeats: Every day");

    setTime("09:00");
    await runCron();
    expect(last().text).toBe("Due today\n- Water plants");

    setTime("10:00");
    await runCron();
    expect(last().text).toBe("⏰ Water plants\n\nAll of them");
    await tap("30 min");
    setTime("10:30");
    await runCron();
    expect(last().text).toBe("⏰ Water plants\n\nAll of them");

    setTime("12:30");
    await runCron();
    expect(last().text).toBe("Due today\n- Water plants");
    await tap("View tasks", "Water plants", "Done");
    expect(last().text).toContain("Status: Completed");

    setTime("17:00");
    const before = shown.length;
    await runCron();
    expect(shown).toHaveLength(before);

    setTime("00:00", "2026-12-18");
    await runCron();
    setTime("10:00", "2026-12-18");
    await runCron();
    expect(shown.slice(before).map(({ text }) => text)).toEqual([
      "⏰ Water plants\n\nAll of them",
      "Due today\n- Water plants",
    ]);

    const { results } = await db
      .prepare("SELECT t.occurrence_date, e.type FROM task_events e JOIN tasks t ON t.id = e.task_id ORDER BY e.id")
      .all();
    expect(results).toEqual([
      { occurrence_date: "2026-12-17", type: "created" },
      { occurrence_date: "2026-12-17", type: "snoozed" },
      { occurrence_date: "2026-12-17", type: "completed" },
      { occurrence_date: "2026-12-18", type: "created" },
    ]);
  });
});
