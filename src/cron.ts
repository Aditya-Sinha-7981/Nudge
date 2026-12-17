import { findDueRecurrences, generateOccurrence } from "./recurrences";
import { type DueReminder, cancelMissedReminders, claimReminder, confirmSent, findDueReminders, retryLater } from "./reminders";
import { reminderScreen } from "./screens";
import { Telegram, TelegramError } from "./telegram";

/** Runs every minute. A job that fails does not stop the ones after it. */
export async function runCron(env: Env): Promise<void> {
  // Occurrences come first, so that a new one's reminder can go out in the same run.
  for (const job of [createDueOccurrences, sendDueReminders]) {
    try {
      await job(env);
    } catch (error) {
      console.error("cron_job_error", { job: job.name, name: errorName(error) });
    }
  }
}

async function createDueOccurrences(env: Env): Promise<void> {
  for (const recurrence of await findDueRecurrences(env.DB, Date.now())) {
    try {
      await generateOccurrence(env.DB, recurrence, Date.now());
    } catch (error) {
      // The batch saved nothing, so the next run tries again.
      console.error("recurrence_error", { recurrenceId: recurrence.id, name: errorName(error) });
    }
  }
}

async function sendDueReminders(env: Env): Promise<void> {
  const telegram = new Telegram(env.BOT_TOKEN);
  await cancelMissedReminders(env.DB, Date.now());
  for (const reminder of await findDueReminders(env.DB, Date.now())) {
    try {
      if ((await sendReminder(env, telegram, reminder)) === "rate_limited") return;
    } catch (error) {
      // The claim expires by itself, so this reminder is retried without holding up the others.
      console.error("reminder_error", { reminderId: reminder.id, taskId: reminder.taskId, name: errorName(error) });
    }
  }
}

async function sendReminder(env: Env, telegram: Telegram, reminder: DueReminder): Promise<"rate_limited" | void> {
  // Claimed just before sending, so a task completed since the search is skipped.
  const claim = await claimReminder(env.DB, reminder.id, Date.now());
  if (!claim) return;

  const { text, buttons } = reminderScreen(reminder);
  try {
    // In a private chat, the chat ID is the user ID.
    await telegram.sendMessage(Number(env.ALLOWED_USER_ID), text, buttons);
  } catch (error) {
    if (!(error instanceof TelegramError)) throw error;
    console.error("reminder_not_sent", { reminderId: reminder.id, taskId: reminder.taskId, status: error.status });
    const { retryAfterSeconds } = error;
    await retryLater(env.DB, claim, Date.now(), retryAfterSeconds && retryAfterSeconds * 1000);
    return error.status === 429 ? "rate_limited" : undefined;
  }
  await confirmSent(env.DB, claim, Date.now());
}

function errorName(error: unknown): string {
  return error instanceof Error ? error.name : "unknown";
}
