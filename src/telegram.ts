const TIMEOUT_MS = 10_000;

export interface Button {
  text: string;
  callback_data: string;
}

export interface TelegramUser {
  id: number;
}

export interface TelegramMessage {
  message_id: number;
  date: number;
  chat: { id: number; type: string };
  from?: TelegramUser;
  text?: string;
}

export interface TelegramUpdate {
  update_id: number;
  message?: TelegramMessage;
  callback_query?: {
    id: string;
    from: TelegramUser;
    message?: TelegramMessage;
    data?: string;
  };
}

/** Never carries message text or the request URL, because the URL contains the bot token. */
export class TelegramError extends Error {
  constructor(
    readonly method: string,
    /** HTTP status, or undefined when no usable response arrived. */
    readonly status?: number,
    readonly retryAfterSeconds?: number,
    /** An edit that would leave the message exactly as it is. */
    readonly notModified = false,
  ) {
    super(`Telegram ${method} failed (${status ?? "no response"})`);
    this.name = "TelegramError";
  }

  /** False when sending the same request again cannot succeed. */
  get retryable(): boolean {
    return this.status === undefined || this.status === 429 || this.status >= 500;
  }
}

interface ApiResponse<T> {
  ok: boolean;
  description?: string;
  result?: T;
  parameters?: { retry_after?: number };
}

export class Telegram {
  constructor(private readonly token: string) {}

  sendMessage(chatId: number, text: string, buttons?: Button[][]): Promise<TelegramMessage> {
    return this.call("sendMessage", { chat_id: chatId, text, ...NO_PREVIEW, ...keyboard(buttons) });
  }

  /** Leaving out `buttons` removes any the message had. */
  editMessageText(
    chatId: number,
    messageId: number,
    text: string,
    buttons?: Button[][],
  ): Promise<TelegramMessage> {
    return this.call("editMessageText", {
      chat_id: chatId,
      message_id: messageId,
      text,
      ...NO_PREVIEW,
      ...keyboard(buttons),
    });
  }

  /** Skips messages that no longer exist. Telegram refuses messages older than 48 hours. */
  deleteMessages(chatId: number, messageIds: number[]): Promise<true> {
    return this.call("deleteMessages", { chat_id: chatId, message_ids: messageIds });
  }

  answerCallbackQuery(id: string, text?: string): Promise<true> {
    return this.call("answerCallbackQuery", { callback_query_id: id, text });
  }

  private async call<T>(method: string, params: object): Promise<T> {
    let status: number | undefined;
    let body: ApiResponse<T>;
    try {
      const response = await fetch(`https://api.telegram.org/bot${this.token}/${method}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(params),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      status = response.status;
      body = await response.json();
    } catch {
      // The original error is dropped on purpose: it may include the URL.
      throw new TelegramError(method, status);
    }
    if (!body.ok) {
      const notModified = body.description?.includes("message is not modified");
      throw new TelegramError(method, status, body.parameters?.retry_after, notModified);
    }
    return body.result as T;
  }
}

/** Telegram would otherwise fetch links in task text, and could use up a sign-in link. */
const NO_PREVIEW = { link_preview_options: { is_disabled: true } };

function keyboard(buttons?: Button[][]) {
  return buttons && { reply_markup: { inline_keyboard: buttons } };
}
