import { Telegram, TelegramError, type TelegramUpdate } from "./telegram";
import { isProcessed, markProcessed } from "./updates";

const HELP = "Nudge is running.\n\nYou can't create tasks yet. That comes in the next step.";
const NOT_SAVED = "I didn't save that. You can't create tasks yet.";

export async function handleWebhook(request: Request, env: Env): Promise<Response> {
  const secret = request.headers.get("X-Telegram-Bot-Api-Secret-Token");
  if (!(await secretMatches(secret, env.WEBHOOK_SECRET))) {
    return new Response("Unauthorized", { status: 401 });
  }

  let update: TelegramUpdate;
  try {
    update = await request.json();
  } catch {
    return new Response("Bad request", { status: 400 });
  }

  // 200 tells Telegram not to send the update again.
  if (!isAllowed(update, env.ALLOWED_USER_ID)) return new Response("OK");

  try {
    await handleUpdate(update, env);
  } catch (error) {
    if (!(error instanceof TelegramError)) throw error;
    console.error("telegram_error", {
      updateId: update.update_id,
      method: error.method,
      status: error.status,
    });
    // An error status makes Telegram deliver the update again.
    if (error.retryable) return new Response("Try again", { status: 500 });
  }
  return new Response("OK");
}

async function handleUpdate(update: TelegramUpdate, env: Env): Promise<void> {
  const { message } = update;
  if (!message || (await isProcessed(env.DB, update.update_id))) return;

  const isStart = message.text?.split(/\s/, 1)[0] === "/start";
  await new Telegram(env.BOT_TOKEN).sendMessage(message.chat.id, isStart ? HELP : NOT_SAVED);

  // Recorded after the reply, so that a failed reply is tried again.
  await markProcessed(env.DB, update.update_id, Date.now()).run();
}

function isAllowed(update: TelegramUpdate, allowedUserId: string): boolean {
  const source = update.message ?? update.callback_query;
  const chat = update.message?.chat ?? update.callback_query?.message?.chat;
  return source?.from !== undefined && String(source.from.id) === allowedUserId && chat?.type === "private";
}

/** Compares hashes so that the time taken reveals nothing about the secret. */
async function secretMatches(given: string | null, expected: string): Promise<boolean> {
  if (!given || !expected) return false;
  const encoder = new TextEncoder();
  const [a, b] = await Promise.all([
    crypto.subtle.digest("SHA-256", encoder.encode(given)),
    crypto.subtle.digest("SHA-256", encoder.encode(expected)),
  ]);
  return crypto.subtle.timingSafeEqual(a, b);
}
