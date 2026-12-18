# Using Nudge

Nudge is your private Telegram bot for tasks. It reminds you at a time you choose, and lists what's still open four times a day. Only your Telegram account can use it.

## Commands in Telegram

| Send | What happens |
|---|---|
| `/new` | Adds a task, step by step |
| `/tasks` | Shows your tasks |
| `/status` | Tells you whether reminders and digests are working |
| `/start` | Shows a short help message |

Everything else is done with buttons. Plain text on its own is never saved as a task; the bot tells you so.

## Adding a task

Send `/new`. Only the due date question and the heading need a real answer.

| Step | Your choices |
|---|---|
| 1. Due date | Today, Tomorrow, Pick date, or Unscheduled |
| 2. Reminder | None, on the due date, or on another date. Then type a time, like `18:30` or `6:30 PM` |
| 3. Heading | Up to 200 characters |
| 4. Description | Optional, up to 3,000 characters |
| 5. Category and project | Tap one, type a name, or skip to use `Inbox` |
| 6. Priority | Low, Medium, High, Urgent, or skip |
| 7. Confirm | **Save**, or **Repeat** to make it a repeating task first |

- The chat keeps one Nudge message. Each question replaces the last one and lists your answers so far, and what you typed is deleted once it's accepted.
- An answer the bot couldn't accept stays in the chat, so you can copy and fix it.
- Typing a category or project name picks the matching one, ignoring capitals, or creates it. Check the spelling, because you can't rename or delete them.
- Nothing is saved until you tap **Save**.
- **Back** returns to the previous step, and **Discard** throws the task away.
- You can leave halfway and carry on later. If you start something else, the bot asks what to do with the unfinished one.

## Finding and changing tasks

Send `/tasks` and pick a view:

| View | Shows |
|---|---|
| Due | Due today or overdue |
| Upcoming | Due later |
| Unscheduled | No due date |
| By project | Open tasks in one project |
| Closed | Completed (✓) and cancelled (✕) tasks |

⚠ in a list means overdue. Tap a task to open it:

| Button | What it does |
|---|---|
| Done | Completes it |
| Edit | Changes the heading, description, project or priority |
| Reschedule | Changes the due date or the reminder. Moving one does not move the other |
| Cancel task | Closes it without completing it |
| Reopen | Brings back a completed or cancelled task |
| Stop repeating | Ends a repeating task. Existing ones stay, and you can't turn it back on |

Tasks are never deleted. If one seems to be missing, look in **Closed**.

Editing also keeps to one message: what you type is deleted, and the updated task takes the question's place.

## Reminders

A reminder arrives once, at the time you chose, with the heading and description. If you ignore it, it doesn't repeat, but the task stays open and keeps appearing in the digests.

Its buttons are **Done** and these snoozes:

- **15 min, 30 min, 1 hour:** counted from when you tap
- **Tomorrow:** 09:00 the next day
- **Custom:** any date and time

Snoozing never changes the due date.

## Daily digests

| Open tasks | 09:00 | 12:30 | 17:00 | 21:00 |
|---|---|---|---|---|
| Overdue | Yes | Yes | Yes | Yes |
| Due today | Yes | Yes | Yes | Yes |
| Unscheduled | Yes | – | – | – |
| Due later | – | – | – | – |

- Tap **View tasks** to open the list and complete things.
- With nothing to list, 09:00 says "Nothing to do today." and the others stay silent.
- **If 09:00 sends nothing at all, something is broken.** Send `/status`.

## Repeating tasks

On the confirmation screen, tap **Repeat** and choose Daily, Weekly or Monthly.

- The task needs a due date, and any reminder must be on that date.
- A new, separate task appears on each date, even if you haven't finished the last one.
- Editing or rescheduling changes only the task you opened. To change them all, stop repeating and create a new one.
- A monthly task on the 31st uses the last day of shorter months.

## When something looks wrong

| Problem | Try this |
|---|---|
| A message vanished or looks stuck on the Mac | Check your phone, switch to another chat and back, or use [web.telegram.org](https://web.telegram.org) |
| "This is no longer active" | You tapped an old button. Send `/tasks` or `/new` again |
| Old questions stay in the chat | Harmless. Telegram won't let the bot delete messages older than 48 hours. Delete them yourself |
| A reminder came late on the phone | Turn off battery optimisation for Telegram on Android |
| The same reminder came twice | Rare and harmless. Nudge sends again when it can't tell whether the first one arrived |
| `/status` says the timer is not working | Wait a few minutes and try again, then watch the logs (below) |
| The bot doesn't answer at all | Check [Cloudflare's status](https://www.cloudflarestatus.com), then watch the logs |

## Commands on the Mac

Run these in a terminal, from the project folder:

```sh
cd ~/Files/Codes/Nudge
```

| Command | What it does | When |
|---|---|---|
| `npm run backup` | Saves all your tasks to `backups/` and checks the file | Weekly. Copy the file somewhere else too |
| `npx wrangler tail` | Shows live logs. Stop it with Ctrl+C | When something is wrong |
| `npx wrangler login` | Signs in to Cloudflare again | If a command says you're not logged in |
| `npx wrangler rollback` | Puts the previous version of the bot back | If a new version breaks something |

These are only for changing the code:

| Command | What it does |
|---|---|
| `npm install` | Installs what the project needs, after a fresh download |
| `npm test` | Runs all the tests. Safe, and never touches your live tasks |
| `npm run typecheck` | Checks the code for type mistakes |
| `npm run db:migrate:remote` | Updates the live database. Always run it before deploying |
| `npm run deploy` | Puts the current code live. Merging alone doesn't |

Restoring a backup and replacing your secrets are explained in [README.md](README.md).

## Good to know

- **Cost:** nothing. It runs on Cloudflare's free plan.
- **Privacy:** your tasks are stored in your own Cloudflare database and pass through Telegram. Backup files contain all your text, so keep them private.
- **Secrets:** `.dev.vars` holds your bot token. Never share or commit it.
- **Times** are always Indian time, even when you travel.
- **Digest times** are set in `src/config.ts`. After changing them, run `npm test`, because some tests expect the current times, and then `npm run deploy`.

## What it can't do

Understand dates written in a sentence, record meetings, repeat on custom schedules such as every two weeks, rename or delete categories and projects, or save photos and files.

## Seeing all tasks in a browser

Send `/dashboard` in Telegram. Open the link it sends, then tap **Open my tasks**.

- The link works once, within 10 minutes. After that, the browser stays signed in for 30 days, so bookmark the page. Send `/dashboard` again when it signs you out.
- The counts at the top filter the table when you tap them. Tap again to show everything.
- Click a column heading to sort by it, and click a task to see its description and history.
- The page is view-only. Add and change tasks in Telegram, then tap **Refresh**.
- **Sign out** ends the session in that browser. Use it on a computer that isn't yours.
