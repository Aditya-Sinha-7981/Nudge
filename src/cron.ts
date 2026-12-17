import { claimDigest, finishDigest, loadDigest, retryDigestLater } from "./digests";
import { recordCronSuccess } from "./health";
import { findDueRecurrences, generateOccurrence } from "./recurrences";
import { type DueReminder, cancelMissedReminders, claimReminder, confirmSent, findDueReminders, retryLater } from "./reminders";
import { digestScreen, reminderScreen } from "./screens";
import { Telegram, TelegramError } from "./telegram";

/** Runs every minute. A job that fails does not stop the ones after it. */
export async function runCron(env: Env): Promise<void> {
  let healthy = true;
  // Occurrences come first, so that new ones are included in this run's reminders and digest.
  for (const job of [createDueOccurrences, sendDueReminders, sendCurrentDigest]) {
    try {
      await job(env);
    } catch (error) {
      healthy = false;
      console.error("cron_job_error", { job: job.name, name: errorName(error) });
    }
  }
  // Skipped after any error, so that /status shows the timer as stuck if the problem continues.
  if (healthy) await recordCronSuccess(env.DB, Date.now());
}

async function createDueOccurrences(env: Env): Promise<void> {
  let failed = 0;
  for (const recurrence of await findDueRecurrences(env.DB, Date.now())) {
    try {
      await generateOccurrence(env.DB, recurrence, Date.now());
    } catch (error) {
      // The batch saved nothing, so the next run tries again.
      failed++;
      console.error("recurrence_error", { recurrenceId: recurrence.id, name: errorName(error) });
    }
  }
  if (failed > 0) throw new Error("Some occurrences were not created");
}

export async function sendDueReminders(env: Env): Promise<void> {
  const telegram = new Telegram(env.BOT_TOKEN);
  let failed = 0;
  await cancelMissedReminders(env.DB, Date.now());
  for (const reminder of await findDueReminders(env.DB, Date.now())) {
    try {
      if ((await sendReminder(env, telegram, reminder)) === "rate_limited") return;
    } catch (error) {
      // The claim expires by itself, so this reminder is retried without holding up the others.
      failed++;
      console.error("reminder_error", { reminderId: reminder.id, taskId: reminder.taskId, name: errorName(error) });
    }
  }
  if (failed > 0) throw new Error("Some reminders were not processed");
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

async function sendCurrentDigest(env: Env): Promise<void> {
  const claim = await claimDigest(env.DB, Date.now());
  if (!claim) return;

  const digest = await loadDigest(env.DB, claim);
  if (digest.total === 0 && !claim.slot.sendWhenEmpty) {
    return finishDigest(env.DB, claim, "empty", Date.now());
  }

  const { text, buttons } = digestScreen(digest);
  try {
    await new Telegram(env.BOT_TOKEN).sendMessage(Number(env.ALLOWED_USER_ID), text, buttons);
  } catch (error) {
    if (!(error instanceof TelegramError)) throw error;
    console.error("digest_not_sent", { date: claim.date, slot: claim.slot.time, status: error.status });
    const { retryAfterSeconds } = error;
    return retryDigestLater(env.DB, claim, Date.now(), retryAfterSeconds && retryAfterSeconds * 1000);
  }
  await finishDigest(env.DB, claim, "sent", Date.now());
}

function errorName(error: unknown): string {
  return error instanceof Error ? error.name : "unknown";
}
