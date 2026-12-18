import { type Task, getTaskEvents, listAllTasks } from "./tasks";
import { istDate } from "./time";

/** A sign-in link from the bot works once, within this time. */
export const LINK_LIFETIME_MS = 10 * 60_000;
const SESSION_LIFETIME_MS = 30 * 24 * 60 * 60_000;
const COOKIE = "nudge_session";
const TOKEN = /^[A-Za-z0-9_-]{43}$/;

const PAGE_HEADERS = {
  "content-type": "text/html; charset=utf-8",
  "cache-control": "no-store",
  "referrer-policy": "no-referrer",
  "x-content-type-options": "nosniff",
  "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'",
};
const JSON_HEADERS = { "cache-control": "no-store", "x-content-type-options": "nosniff" };

/** The browser view's routes. Returns null for any other path. */
export async function handleWeb(request: Request, env: Env): Promise<Response | null> {
  const url = new URL(request.url);
  const { method } = request;
  const now = Date.now();

  if (url.pathname === "/login") {
    if (method === "GET") return loginPage(url.searchParams.get("t") ?? "");
    if (method === "POST") return logIn(env.DB, request, now);
  }
  if (url.pathname === "/logout" && method === "POST") return logOut(env.DB, request);
  if (!url.pathname.startsWith("/api/") || method !== "GET") return null;

  if (!(await hasSession(env.DB, request, now))) return Response.json({ error: "signed_out" }, { status: 401, headers: JSON_HEADERS });
  if (url.pathname === "/api/tasks") {
    const tasks = await listAllTasks(env.DB);
    return Response.json({ today: istDate(now), now, tasks: tasks.map(forBrowser) }, { headers: JSON_HEADERS });
  }
  const events = /^\/api\/tasks\/(\d+)\/events$/.exec(url.pathname);
  if (events) return Response.json({ events: await getTaskEvents(env.DB, Number(events[1])) }, { headers: JSON_HEADERS });
  return Response.json({ error: "not_found" }, { status: 404, headers: JSON_HEADERS });
}

/** Creates a one-time sign-in link. */
export async function createLoginLink(db: D1Database, origin: string, now: number): Promise<string> {
  const token = randomToken();
  await db
    .prepare("INSERT INTO web_tokens (hash, kind, expires_at, created_at) VALUES (?, 'link', ?, ?)")
    .bind(await hash(token), now + LINK_LIFETIME_MS, now)
    .run();
  return `${origin}/login?t=${token}`;
}

/** Link previews and scanners open links, so the GET only shows a button and changes nothing. */
function loginPage(token: string): Response {
  const body = TOKEN.test(token)
    ? `<form method="post" action="/login"><input type="hidden" name="t" value="${token}">` +
      `<button style="font:inherit;padding:.6em 1.4em">Open my tasks</button></form>`
    : "<p>This link is not valid. Send /dashboard to Nudge in Telegram for a new one.</p>";
  return new Response(page(body), { headers: PAGE_HEADERS });
}

async function logIn(db: D1Database, request: Request, now: number): Promise<Response> {
  const token = String((await request.formData()).get("t") ?? "");
  if (!TOKEN.test(token)) return expired();
  const session = randomToken();
  const linkHash = await hash(token);
  // The session exists only if the link was unused and in time, and the link is used up in the same batch.
  const [created] = await db.batch([
    db
      .prepare(
        `INSERT INTO web_tokens (hash, kind, expires_at, created_at)
         SELECT ?, 'session', ?, ? WHERE EXISTS (SELECT 1 FROM web_tokens WHERE hash = ? AND kind = 'link' AND expires_at > ?)`,
      )
      .bind(await hash(session), now + SESSION_LIFETIME_MS, now, linkHash, now),
    db.prepare("DELETE FROM web_tokens WHERE hash = ? AND kind = 'link'").bind(linkHash),
    db.prepare("DELETE FROM web_tokens WHERE expires_at <= ?").bind(now),
  ]);
  if (!created!.meta.changes) return expired();
  return new Response(null, {
    status: 303,
    headers: {
      location: "/",
      "set-cookie": `${COOKIE}=${session}; Path=/; Max-Age=${SESSION_LIFETIME_MS / 1000}; HttpOnly; Secure; SameSite=Strict`,
    },
  });
}

async function logOut(db: D1Database, request: Request): Promise<Response> {
  const session = sessionToken(request);
  if (session) await db.prepare("DELETE FROM web_tokens WHERE hash = ? AND kind = 'session'").bind(await hash(session)).run();
  return new Response(null, {
    status: 303,
    headers: { location: "/", "set-cookie": `${COOKIE}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Strict` },
  });
}

async function hasSession(db: D1Database, request: Request, now: number): Promise<boolean> {
  const session = sessionToken(request);
  if (!session) return false;
  const row = await db
    .prepare("SELECT 1 FROM web_tokens WHERE hash = ? AND kind = 'session' AND expires_at > ?")
    .bind(await hash(session), now)
    .first();
  return row !== null;
}

function sessionToken(request: Request): string | null {
  const cookies = request.headers.get("cookie") ?? "";
  const value = cookies.split(/;\s*/).find((c) => c.startsWith(`${COOKIE}=`))?.slice(COOKIE.length + 1) ?? "";
  return TOKEN.test(value) ? value : null;
}

function expired(): Response {
  return new Response(page("<p>This link has expired or was already used. Send /dashboard to Nudge in Telegram for a new one.</p>"), {
    status: 403,
    headers: PAGE_HEADERS,
  });
}

function page(body: string): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Nudge</title></head><body style="font:16px system-ui,sans-serif;max-width:32em;margin:15vh auto;padding:0 1em;text-align:center"><h1>Nudge</h1>${body}</body></html>`;
}

/** Only what the page shows. */
function forBrowser(task: Task) {
  const { id, heading, description, priority, status, dueDate, remindAt, projectName, categoryName, frequency, repeatEndedAt, createdAt, closedAt } = task;
  return {
    id, heading, description, priority, status, dueDate, remindAt, categoryName, projectName,
    repeats: frequency && repeatEndedAt === null ? frequency : null,
    createdAt, closedAt,
  };
}

function randomToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

async function hash(token: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
