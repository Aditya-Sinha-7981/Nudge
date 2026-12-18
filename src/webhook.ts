import { handleButton, handleMessage } from "./bot";
import { Context } from "./context";
import { Telegram, TelegramError, type TelegramUpdate } from "./telegram";
import { isProcessed } from "./updates";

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
    await handleUpdate(update, env, new URL(request.url).origin);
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

async function handleUpdate(update: TelegramUpdate, env: Env, origin: string): Promise<void> {
  const telegram = new Telegram(env.BOT_TOKEN);
  const { message, callback_query: query } = update;
  const alreadyProcessed = await isProcessed(env.DB, update.update_id);
  const context = (chatId: number, messages: { tapped?: number; typed?: number }) =>
    new Context(env.DB, telegram, chatId, update.update_id, Date.now(), alreadyProcessed, messages, origin);

  if (message) {
    const ctx = context(message.chat.id, { typed: message.message_id });
    await handleMessage(ctx, message.text);
    await ctx.markIfNeeded();
  } else if (query?.message) {
    const toast = await handleButton(context(query.message.chat.id, { tapped: query.message.message_id }), query.data ?? "");
    try {
      await telegram.answerCallbackQuery(query.id, toast ?? undefined);
    } catch (error) {
      // This only stops the button's loading animation. The work is done, so don't repeat it.
      if (!(error instanceof TelegramError)) throw error;
    }
  }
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
