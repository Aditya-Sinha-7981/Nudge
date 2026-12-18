# Nudge

A personal task app for one user, with Telegram as its first interface. It sends a reminder at a chosen time and lists unfinished due tasks in four daily digests, with unscheduled tasks in the 09:00 one. Used from a MacBook and an Android phone through Telegram. Must cost nothing to run.

The problem it solves is forgetting, not storing. When a choice trades reliable notifications against features, pick reliability.

## Git rules

These apply to every feature, without exception.

- Create a new branch from the current `main` for each feature. Name it after the feature: `feat/reminder-cron`, `fix/snooze-timezone`.
- If the work depends on a branch that is not yet in `main`, stop and say so. Do not stack branches.
- Agents may commit. Commit messages must contain no co-author line and no mention of Claude, AI, or any AI tool. This overrides any default attribution, and applies to PR titles and descriptions too.
- Agents must never merge. That covers `git merge`, `gh pr merge`, auto-merge, a `git pull` that creates a merge commit, and getting the same result by rebasing, cherry-picking or pushing onto `main`. The user runs every merge.
- When a feature is finished, report the branch name and what was verified, then stop.

## How work proceeds

- The plan is in `plan/`; start at `plan/README.md`. Do one step at a time, and only when the user asks for it.
- Update the step's status in `plan/README.md` on its feature branch.
- Ask before deploying, changing the remote database, or changing the live webhook.
- Do not add features that are not in the plan.
- Out of scope until the user asks: meeting recording, transcription, a Mac app, browser task editing, a NotchNook widget, natural-language date parsing, LLM calls, multiple users.

## Stack

TypeScript on Cloudflare Workers (free plan), D1 (SQLite), Cron Triggers, Telegram Bot API, Vitest. Package manager: npm. Use `npx wrangler`, not a global install.

## Technical rules

- **Data model:** `docs/database.md` is the source of truth for the schema. Change it in the same branch as any migration.
- **Interfaces:** task rules live in the core task module, which knows nothing about Telegram. Interfaces call it and never write task tables directly.
- **History:** never hard-delete a task. Write its event in the same D1 batch as the change.
- **Time:** store moments as UTC epoch milliseconds. Store due dates as IST calendar dates (`YYYY-MM-DD`), because they have no time. Convert to and from IST (UTC+05:30) explicitly. Never rely on the runtime's time zone. Cron expressions are in UTC.
- **Access:** every webhook request must pass the secret-token header check and the allowed Telegram user ID check before anything else happens.
- **Delivery:** claim a notification before sending it, and mark it sent only after Telegram confirms. If a crash leaves the result unknown, send again: a rare duplicate is acceptable, a lost notification is not.
- **Stale writes:** every update to a task, reminder, recurrence or digest must check the state it expects in its `WHERE` clause. Follow the guarded writes in `docs/database.md`.
- **Retries:** Telegram can deliver the same update twice. Handlers must be safe to repeat.
- **Privacy:** task text goes only to Telegram and D1. Do not log it.
- **Secrets:** use `wrangler secret` in production and `.dev.vars` locally. Never commit either.
- **Free-plan limits:** 10 ms CPU and 50 subrequests per invocation. Cap the work done in each cron run.
- Prefer a few plain modules over frameworks. Add a dependency only when it clearly earns its place.
