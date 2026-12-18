import { env, exports } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { completeTask, createTask, editTask } from "../src/tasks";
import { istToEpoch } from "../src/time";

const db = env.DB;
let updateId = 5000;
let sent: string[] = [];

const telegram = vi.fn<typeof fetch>(async (url, init) => {
  const body = JSON.parse(String(init?.body));
  if (String(url).endsWith("sendMessage")) {
    expect(body.link_preview_options).toEqual({ is_disabled: true });
    sent.push(body.text);
  }
  return Response.json({ ok: true, result: { message_id: 1 } });
});

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(istToEpoch("2026-12-18", "10:00"));
  vi.stubGlobal("fetch", telegram);
  sent = [];
  await db.batch(
    ["DELETE FROM web_tokens", "DELETE FROM reminders", "DELETE FROM task_events", "DELETE FROM tasks", "DELETE FROM processed_updates"].map(
      (sql) => db.prepare(sql),
    ),
  );
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const request = (path: string, init?: RequestInit) => exports.default.fetch(`https://nudge.test${path}`, init);

async function askForLink(): Promise<string> {
  const response = await request("/webhook", {
    method: "POST",
    headers: { "X-Telegram-Bot-Api-Secret-Token": "test-secret" },
    body: JSON.stringify({
      update_id: ++updateId,
      message: { message_id: 1, date: 0, chat: { id: 42, type: "private" }, from: { id: 42 }, text: "/dashboard" },
    }),
  });
  expect(response.status).toBe(200);
  return /https:\/\/nudge\.test\/login\?t=([\w-]+)/.exec(sent.at(-1)!)![1]!;
}

function logIn(token: string) {
  return request("/login", { method: "POST", body: new URLSearchParams({ t: token }), redirect: "manual" });
}

async function signIn(): Promise<string> {
  const response = await logIn(await askForLink());
  expect(response.status).toBe(303);
  return /nudge_session=([\w-]+)/.exec(response.headers.get("set-cookie")!)![0];
}

const api = (path: string, cookie?: string) => request(path, { headers: cookie ? { cookie } : {} });

describe("signing in", () => {
  it("needs a session for the data", async () => {
    expect((await api("/api/tasks")).status).toBe(401);
    expect((await api("/api/tasks", "nudge_session=" + "a".repeat(43))).status).toBe(401);
    expect((await api("/api/tasks/1/events")).status).toBe(401);
  });

  it("sends a one-time link that leads to a session", async () => {
    const token = await askForLink();
    expect(sent.at(-1)).toContain("works once, within 10 minutes");

    // Opening the link changes nothing, so link previews can't use it up.
    const page = await request(`/login?t=${token}`);
    expect(await page.text()).toContain(`value="${token}"`);
    expect(page.headers.get("referrer-policy")).toBe("no-referrer");

    const response = await logIn(token);
    expect(response.status).toBe(303);
    expect(response.headers.get("set-cookie")).toMatch(/HttpOnly; Secure; SameSite=Strict/);
    const cookie = /nudge_session=[\w-]+/.exec(response.headers.get("set-cookie")!)![0];
    expect((await api("/api/tasks", cookie)).status).toBe(200);

    expect((await logIn(token)).status).toBe(403);
  });

  it("refuses an expired link", async () => {
    const token = await askForLink();
    vi.setSystemTime(Date.now() + 10 * 60_000);
    expect((await logIn(token)).status).toBe(403);
  });

  it("refuses a made-up link and shows a harmless page for a strange one", async () => {
    expect((await logIn("x".repeat(43))).status).toBe(403);
    const page = await (await request(`/login?t=${encodeURIComponent('"><script>')}`)).text();
    expect(page).not.toContain("<script>");
  });

  it("ends the session after 30 days, or on sign-out", async () => {
    const cookie = await signIn();
    vi.setSystemTime(Date.now() + 30 * 24 * 60 * 60_000);
    expect((await api("/api/tasks", cookie)).status).toBe(401);

    const second = await signIn();
    const out = await request("/logout", { method: "POST", headers: { cookie: second }, redirect: "manual" });
    expect(out.headers.get("set-cookie")).toContain("Max-Age=0");
    expect((await api("/api/tasks", second)).status).toBe(401);
  });

  it("does not answer /dashboard twice for a repeated update", async () => {
    const update = {
      update_id: ++updateId,
      message: { message_id: 1, date: 0, chat: { id: 42, type: "private" }, from: { id: 42 }, text: "/dashboard" },
    };
    for (let i = 0; i < 2; i++) {
      await request("/webhook", {
        method: "POST",
        headers: { "X-Telegram-Bot-Api-Secret-Token": "test-secret" },
        body: JSON.stringify(update),
      });
    }
    expect(sent).toHaveLength(1);
  });
});

describe("the data", () => {
  it("lists every task with what the page shows, and each task's history", async () => {
    const now = Date.now();
    const { task: open } = await createTask(
      db,
      { createKey: "w1", heading: "Send invoice", priority: "high", dueDate: "2026-12-18", remindAt: now + 3_600_000, frequency: "weekly" },
      { now },
    );
    const { task: done } = await createTask(db, { createKey: "w2", heading: "Old" }, { now });
    await completeTask(db, done.id, { now });
    await editTask(db, open.id, { heading: "Send invoices" }, { now: now + 1 });

    const cookie = await signIn();
    const data = (await (await api("/api/tasks", cookie)).json()) as { today: string; tasks: Record<string, unknown>[] };
    expect(data.today).toBe("2026-12-18");
    expect(data.tasks).toEqual([
      expect.objectContaining({ heading: "Old", status: "completed", closedAt: now }),
      {
        id: open.id, heading: "Send invoices", description: null, priority: "high", status: "open", dueDate: "2026-12-18",
        remindAt: now + 3_600_000, categoryName: "General", projectName: "Inbox", repeats: "weekly", createdAt: now, closedAt: null,
      },
    ]);

    const history = await (await api(`/api/tasks/${open.id}/events`, cookie)).json();
    expect(history).toEqual({
      events: [
        { type: "created", details: null, createdAt: now },
        { type: "modified", details: { heading: { from: "Send invoice", to: "Send invoices" } }, createdAt: now + 1 },
      ],
    });
  });

  it("is never cached", async () => {
    const response = await api("/api/tasks", await signIn());
    expect(response.headers.get("cache-control")).toBe("no-store");
  });
});
