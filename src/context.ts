import { type Button, type Telegram, TelegramError } from "./telegram";
import { markProcessed } from "./updates";

export interface Screen {
  text: string;
  buttons?: Button[][];
}

/** One Telegram update being handled. */
export class Context {
  private marked: boolean;

  constructor(
    readonly db: D1Database,
    private readonly telegram: Telegram,
    private readonly chatId: number,
    private readonly updateId: number,
    readonly now: number,
    /** True if an earlier delivery already made this update's change, but its reply may be missing. */
    readonly alreadyProcessed: boolean,
    /** The message whose button was tapped, if any. */
    private readonly messageId?: number,
  ) {
    this.marked = alreadyProcessed;
  }

  /** A key for something this update starts. */
  get key(): number {
    return this.updateId;
  }

  /** Put this in the same batch as the update's change, so a repeat cannot make it twice. */
  mark(): D1PreparedStatement {
    this.marked = true;
    return markProcessed(this.db, this.updateId, this.now);
  }

  /** For updates that changed nothing. Call after replying, so that a failed reply is tried again. */
  async markIfNeeded(): Promise<void> {
    if (!this.marked) await this.mark().run();
  }

  /** Updates the tapped message, or sends a new one when the user typed something. */
  async show({ text, buttons }: Screen): Promise<void> {
    if (this.messageId !== undefined) {
      try {
        await this.telegram.editMessageText(this.chatId, this.messageId, text, buttons);
        return;
      } catch (error) {
        if (!(error instanceof TelegramError) || error.retryable) throw error;
        if (error.notModified) return;
        // The message can no longer be edited, for example because it was deleted.
      }
    }
    await this.telegram.sendMessage(this.chatId, text, buttons);
  }
}
