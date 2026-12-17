# Step 5: Daily digests

**Goal:** show unfinished tasks that are due today or overdue four times a day, and unscheduled tasks once a day.

## Behaviour

- Slots are 09:00, 12:30, 17:00 and 21:00 IST, set in one place: `src/config.ts`.
- Reminders make no difference to which tasks are included.

| Open task | 09:00 | 12:30 | 17:00 | 21:00 |
|---|---|---|---|---|
| Overdue | Yes | Yes | Yes | Yes |
| Due today | Yes | Yes | Yes | Yes |
| Unscheduled | Yes | No | No | No |
| Due in the future | No | No | No | No |

- Completed and cancelled tasks never appear.
- Show headings only: no description, project, priority or time.

```text
Overdue
- Send invoice

Due today
- Call Sam
- Submit report

Unscheduled
- Fix the navbar
```

- Order by oldest due date, then by priority with Urgent first. Unscheduled tasks come last, oldest first.
- Unfinished occurrences of the same recurring task are listed separately.
- One View tasks button opens the Due view from step 2, where tasks can be completed. If the digest has only unscheduled tasks, it opens the Unscheduled view.
- With no eligible tasks, 09:00 says "Nothing to do today." The other slots are recorded as empty and stay silent.

## Build

1. Add the digest job to the minute cron, after occurrence generation, so today's recurring tasks are included.
2. Each run looks only at the latest slot that has passed today. If `digest_runs` shows it as unfinished or missing, claim it and send it.
3. Claim, confirm and retry in the same way as reminders. The primary key on date and slot prevents a second send, except in the [crash case](../docs/database.md#what-this-cannot-prevent) that Telegram makes unavoidable.
4. This also recovers from failures: a missed slot is sent late until the next slot begins, then skipped, because the newer digest covers the same due tasks. If the 09:00 slot is skipped this way, unscheduled tasks wait until the next morning.
5. Shorten headings to 80 characters in the digest. If the message would still pass Telegram's 4,096-character limit, end it with `+N more`.

## Done when

- [x] Tests cover all four slots, the IST day boundary, every cell in the table above, an empty digest and a very long one.
- [x] Overlapping cron runs send one digest.
- [x] A slot missed during an outage is sent late, and several missed slots produce only one message.
- [ ] All four digests arrive on two consecutive days.
