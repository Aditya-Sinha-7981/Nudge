import { env, exports } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const telegram = vi.fn<typeof fetch>();
const errorLog = vi.fn();

const ok = () => Response.json({ ok: true, result: { message_id: 1 } });
const failure = (status: number) => Response.json({ ok: false }, { status });

beforeEach(async () => {
  telegram.mockReset().mockImplementation(async () => ok());
  errorLog.mockReset();
  vi.stubGlobal("fetch", telegram);
  vi.spyOn(console, "error").mockImplementation(errorLog);
  await env.DB.exec("DELETE FROM processed_updates");
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function message({ id = 1, from = 42, chat = "private", text = "/start" as string | undefined } = {}) {
  return {
    update_id: id,
    message: { message_id: 5, date: 0, chat: { id: from, type: chat }, from: { id: from }, text },
  };
}

function post(body: unknown, secret: string | null = "test-secret") {
  return exports.default.fetch("https://nudge.test/webhook", {
    method: "POST",
    headers: secret === null ? {} : { "X-Telegram-Bot-Api-Secret-Token": secret },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

const sent = (call = 0) => JSON.parse(String(telegram.mock.calls[call]?.[1]?.body));
const processedCount = () => env.DB.prepare("SELECT count(*) FROM processed_updates").first("count(*)");

describe("routing", () => {
  it("returns 404 for anything except POST /webhook", async () => {
    expect((await exports.default.fetch("https://nudge.test/webhook")).status).toBe(404);
    expect((await exports.default.fetch("https://nudge.test/", { method: "POST" })).status).toBe(404);
  });
});

describe("access", () => {
  it.each([null, "", "wrong"])("rejects the secret %j", async (secret) => {
    expect((await post(message(), secret)).status).toBe(401);
    expect(telegram).not.toHaveBeenCalled();
  });

  it("checks the secret before reading the body", async () => {
    expect((await post("not json", "wrong")).status).toBe(401);
    expect((await post("not json")).status).toBe(400);
  });

  it.each([
    ["another user", message({ from: 7 })],
    ["a group chat", message({ chat: "group" })],
    ["another user's button", { update_id: 1, callback_query: { id: "a", from: { id: 7 }, message: message().message } }],
    ["an update with no sender", { update_id: 1 }],
  ])("silently ignores %s", async (_name, update) => {
    expect((await post(update)).status).toBe(200);
    expect(telegram).not.toHaveBeenCalled();
    expect(await processedCount()).toBe(0);
  });
});

describe("messages", () => {
  it("answers /start in the same chat", async () => {
    expect((await post(message())).status).toBe(200);
    expect(telegram.mock.calls[0]?.[0]).toBe("https://api.telegram.org/bottest-token/sendMessage");
    expect(sent()).toMatchObject({ chat_id: 42, text: expect.stringContaining("/new adds a task") });
  });

  it.each(["buy milk", "/startle", undefined])("says that %j was not saved", async (text) => {
    const update = message();
    update.message.text = text;
    await post(update);
    expect(sent().text).toContain("didn't save");
  });

  it("answers a repeated update once", async () => {
    await post(message());
    expect((await post(message())).status).toBe(200);
    expect(telegram).toHaveBeenCalledTimes(1);
    expect(await processedCount()).toBe(1);
  });
});

describe("Telegram failures", () => {
  it.each([
    ["a server error", async () => failure(500)],
    ["a rate limit", async () => failure(429)],
    ["a network error", async () => Promise.reject(new Error("https://api.telegram.org/bottest-token"))],
    ["a response that is not JSON", async () => new Response("<html>", { status: 502 })],
  ])("asks for another delivery after %s, then succeeds", async (_name, respond) => {
    telegram.mockImplementationOnce(respond);
    expect((await post(message())).status).toBe(500);
    expect(await processedCount()).toBe(0);
    expect((await post(message())).status).toBe(200);
    expect(telegram).toHaveBeenCalledTimes(2);
  });

  it("does not ask for another delivery when retrying cannot help", async () => {
    telegram.mockImplementationOnce(async () => failure(403));
    expect((await post(message())).status).toBe(200);
  });

  it("logs neither the token nor the message", async () => {
    telegram.mockImplementationOnce(() => Promise.reject(new Error("https://api.telegram.org/bottest-token")));
    await post(message({ text: "private words" }));
    expect(errorLog).toHaveBeenCalledOnce();
    expect(JSON.stringify(errorLog.mock.calls)).not.toMatch(/test-token|private words/);
  });
});
