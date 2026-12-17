# Step 3: Recurring tasks

**Goal:** repeat tasks daily, weekly or monthly without losing unfinished occurrences.

This replaces the earlier date-parsing step, which is no longer needed.

## Behaviour

- The confirmation screen gains a Repeat button: Daily, Weekly or Monthly.
- Recurring tasks need a due date, which becomes the first occurrence. Any reminder must be on the due date.
- Weekly repeats on the same weekday, and monthly on the same day of the month.
- In a shorter month, a task for the 31st falls on the last day, then returns to the 31st.
- Every occurrence is a separate task. Completing one does not affect any other.
- A new occurrence appears on its date whether or not earlier ones are finished. Unfinished ones stay open and become overdue.
- Opening an occurrence offers Stop repeating. This ends future occurrences and leaves existing ones unchanged.

## Build

1. On Save, create the recurrence and its first occurrence in one D1 batch, and set `next_date` to the following occurrence.
2. Add occurrence generation to the minute cron, before reminders, so that a new occurrence's reminder can be sent in the same run.
3. Each run finds active recurrences where `next_date` is today or earlier in IST, with a limit of five occurrences per run. The rest follow in later runs.
4. For each one, create the task, its `created` event and its reminder, and advance `next_date`, using the [guarded batch](../docs/database.md#generate-an-occurrence). Repeated and overlapping runs change nothing.
5. Calculate monthly dates from `start_date`, not from the previous occurrence, so the 31st is not lost after February.
6. After an outage, create every missed occurrence. Those from earlier days get no reminder and appear as overdue in the digest.

## Done when

- [x] Tests cover all three frequencies, month ends, leap years and the IST midnight boundary.
- [x] Repeated and overlapping cron runs create one occurrence, one `created` event and one reminder.
- [x] A failure partway through a batch leaves nothing behind, and the next run succeeds.
- [x] A run that overlaps with Stop repeating creates nothing after it.
- [x] A three-day outage produces three separate daily occurrences.
- [x] Completing, rescheduling or cancelling one occurrence leaves the others unchanged.
- [x] Stop repeating prevents new occurrences and keeps all history.
