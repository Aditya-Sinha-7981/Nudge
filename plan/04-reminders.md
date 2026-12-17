# Step 4: Reminders

Built before step 3, because reminders are what makes Nudge useful and they don't depend on recurring tasks.

**Goal:** send one notification at the time you chose, with the option to snooze it.

## Behaviour

- The message contains the task's heading and description.
- It is sent once and does not repeat. If you ignore it, the task stays open and appears in the digests from its due date onwards. An unscheduled task appears in the 09:00 digest.
- Reminders and digests are independent. Neither one changes or suppresses the other.
- Buttons: Done, 15 min, 30 min, 1 hour, Tomorrow and Custom.

## Snooze

- Snoozing schedules one new reminder and records a `snoozed` event. The due date does not change, so a snoozed task can still become overdue and still appears in digests.
- The minute and hour options count from when you tap.
- Tomorrow means 09:00 IST the next day.
- Custom asks for a date with buttons, then a time in the same fixed format as task creation. It must be in the future.
- Snoozing again replaces the pending reminder, so a task never has two.
- Snoozing a closed task is refused, with a short explanation.

## Build

1. Add the `* * * * *` Cron Trigger and the reminder job.
2. Mark pending reminders cancelled if their time has passed and their task is closed.
3. Find up to 10 due reminders. For each one, use the [guarded writes](../docs/database.md#deliver-a-reminder): claim it, send it, then mark it sent after Telegram confirms.
4. Claim each reminder just before its own send, not all at once, so a task completed meanwhile is skipped.
5. If a send fails, retry with growing delays of up to one hour. On a 429, wait as long as Telegram asks and stop the batch.
6. One failure must not stop the others. After an outage, send late reminders instead of dropping them.

Telegram offers no way to detect a message it has already accepted. If the Worker crashes between the send and the update, or Telegram's reply is lost, that reminder is sent again. This rare duplicate is the only exception to "fires once".

## Done when

- [x] Tests cover a failed send, a 429, overlapping runs, more than 10 due reminders and a crash after sending.
- [x] Tests complete or snooze a task between the claim and the confirmation. The task stays completed and the new reminder stays pending.
- [x] Tests cover every snooze option and confirm the due date is unchanged.
- [x] Completing a task prevents its reminder. Reopening it before the reminder time restores it.
- [ ] A real reminder reaches a locked Android phone within about a minute of its time, and is not repeated.

On Android, exempt Telegram from battery optimisation, or the phone may delay notifications.
