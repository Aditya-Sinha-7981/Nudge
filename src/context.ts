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
    /** The message whose button was tapped, or the one the user typed. */
    private readonly messages: { tapped?: number; typed?: number },
    /** Where this Worker is served, for links to the browser view. */
    readonly origin = "",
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
  async show(screen: Screen): Promise<void> {
    await this.place(screen);
  }

  /** Does the same as `show`, and returns the message's ID. */
  async place({ text, buttons }: Screen): Promise<number> {
    const { tapped } = this.messages;
    if (tapped !== undefined) {
      try {
        await this.telegram.editMessageText(this.chatId, tapped, text, buttons);
        return tapped;
      } catch (error) {
        if (!(error instanceof TelegramError) || error.retryable) throw error;
        if (error.notModified) return tapped;
        // The message can no longer be edited, for example because it was deleted.
      }
    }
    return (await this.telegram.sendMessage(this.chatId, text, buttons)).message_id;
  }

  /**
   * Deletes a replaced message, and the user's own once what it said is saved. Text that was not
   * accepted stays, so that it can be copied. Call after showing the replacement.
   */
  async tidy(replaced?: number): Promise<void> {
    const { typed } = this.messages;
    const saved = this.marked && !this.alreadyProcessed;
    const ids = [replaced, saved ? typed : undefined].filter((id) => id !== undefined);
    if (ids.length === 0) return;
    try {
      await this.telegram.deleteMessages(this.chatId, ids);
    } catch (error) {
      // Only clutter is left behind, so this is not worth repeating the update for.
      if (!(error instanceof TelegramError)) throw error;
    }
  }
}
