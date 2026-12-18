# Nudge plan

**Status: documentation approved. Each step begins only when you ask for it.**

The [original conversation](../docs/free_cross-platform_task_reminder_app.md) is background only. Where it differs, this plan and [the database design](../docs/database.md) take precedence.

## Steps

| # | Step | Branch | Result | Status |
|---|---|---|---|---|
| 1 | [Foundation](01-foundation.md) | `feat/foundation` | A deployed bot that answers only you | Deployed |
| 2 | [Tasks](02-tasks.md) | `feat/task-core`, then `feat/task-telegram` | Guided task creation, projects, editing and history | Deployed; some checks postponed |
| 3 | [Recurring tasks](03-recurring-tasks.md) | `feat/recurring-tasks` | Daily, weekly and monthly occurrences | Deployed |
| 4 | [Reminders](04-reminders.md) | `feat/reminders` | One notification at the chosen time, with snooze | Deployed; phone check pending |
| 5 | [Daily digests](05-daily-digest.md) | `feat/daily-digest` | Unfinished tasks, four times a day | Deployed; two-day check pending |
| 6 | [Reliability](06-reliability.md) | `feat/reliability` | Backup, restore, failure checks, one-week trial | Deployed; one-week trial pending |
| 7 | [Browser view](07-browser-view.md) | `feat/dashboard` | A read-only table of all tasks in a browser | Code complete; not deployed |

Step 4 is built before step 3.

### Postponed checks

- [ ] Highest CPU time on the live Worker (limit 10 ms)
- [ ] A task completed from the Mac
- [ ] A reminder arriving once on a locked phone
- [ ] All four digests on two consecutive days
- [ ] Whether the Mac app keeps failing to redraw edited messages

### Later improvements

- [One-message flow](02-tasks.md#one-message-at-a-time-featsingle-message-flow) (`feat/single-message-flow`): adding or editing a task leaves one message in the chat. Deployed; phone and Mac check pending.

Each branch starts from `main` after you have merged the previous one.

## Requirements

| Topic | Decision |
|---|---|
| Users | One. No accounts, workspaces or permissions |
| Interface | Telegram for everything, plus a read-only browser view. The core task model also supports a later Mac app |
| Task creation | Guided, button-driven flow. Plain text alone never creates a task |
| Date entry | Buttons and fixed formats. No natural-language parsing |
| Organisation | Category → Project → Task, with optional Low, Medium, High or Urgent priority. Tasks with no project selected go to `Inbox` |
| Individual reminder | Fires once at the chosen time, with heading and description. No automatic repeat |
| Snooze | 15 minutes, 30 minutes, 1 hour, Tomorrow or custom. Never changes the due date |
| Daily digests | 09:00, 12:30, 17:00 and 21:00 IST. Headings of open tasks due today or overdue. Future tasks wait for their due date |
| Unscheduled tasks | In the 09:00 digest only |
| Recurrence | Daily, weekly and monthly. Every occurrence is a separate task |
| History | Closed tasks are kept permanently, with a simple event log |

## Architecture

```text
Telegram --webhook--> Telegram handlers --> core task module --> D1

Cron, every minute:   1. generate recurring occurrences
                      2. send due reminders ----> Telegram
                      3. send the current digest -> Telegram
```

The three cron jobs are isolated, so a failure in one does not stop the others.

## Other decisions

| # | Question | Decision |
|---|---|---|
| 1 | Where is recurrence chosen? The seven creation steps don't include it | A Repeat button on the confirmation screen |
| 2 | Which category holds `Inbox`? | A default category called `General` |
| 3 | What time does "Tomorrow" snooze to? | 09:00 IST |
| 4 | What happens when a digest has no tasks? | 09:00 says there is nothing to do; the other slots stay silent |
| 5 | Can a digest have buttons, given that it contains headings only? | One View tasks button, and no per-task buttons |
| 6 | What if a monthly task falls on the 29th, 30th or 31st? | Shorter months use their last day |
| 7 | How is a whole recurring series edited? | Stop it and create a new one |
| 8 | Can categories and projects be renamed or removed? | Not in the MVP; only creation was requested |

## Free-plan check

Read from Cloudflare's docs on 2026-12-16.

| Limit | Free plan | Nudge |
|---|---|---|
| Worker requests | 100,000/day | Tiny; the cron is 1,440 runs/day |
| CPU per invocation | 10 ms | Measured in steps 2 and 5 |
| Subrequests per invocation | 50 | At most 10 reminders and 1 digest per run |
| D1 queries per invocation | 50 | Work per run is capped to stay below this |
| Cron Triggers | 5 per account | 1 |
| D1 rows read / written | 5 million / 100,000 per day | Tiny, with the indexes in the schema |
| D1 storage | 500 MB per database | Ample for permanent text history |

## Not planned

Natural-language dates, LLM calls, meeting recording, a Mac app, editing tasks in the browser, a NotchNook widget and multiple users.
