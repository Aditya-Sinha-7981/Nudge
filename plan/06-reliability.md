# Step 6: Reliability

**Goal:** prove that Nudge can be trusted as the only place you keep tasks.

Idempotency, retries and deduplication are built in steps 1 to 5. This step adds backup and visibility, then tests the whole system.

## Build

1. Record the last successful cron run in `app_state`, at most every 15 minutes to avoid pointless writes.
2. `/status`: last cron run, last digest, next reminder, and any reminder or digest that is failing.
3. Log failures with the task ID and error code, never the task text or bot token.
4. Delete `processed_updates` rows older than seven days. Never clean up tasks or events.
5. Add `npm run backup`, which exports D1 to a git-ignored local file. D1's own history covers only 7 days on the free plan, so permanent history depends on these exports.
6. Document the restore steps, and restore a backup into a local database to prove that they work.
7. Document how to rotate the bot token and webhook secret.

## Known gap

If Cloudflare or the Worker is completely down, Nudge cannot tell you. A missing 09:00 digest is the signal, because that slot always sends a message.

## One-week trial

Use only Nudge for seven days and note:

- Any reminder or digest that was late, missing or duplicated
- Any part of the creation flow that makes you avoid adding a task
- Whether four digests a day lead you to act or to mute the bot

## Done when

- [ ] A restored backup has the same tasks, events and recurrences as the original.
- [ ] A test covers one recurring task from creation through reminder, snooze, digest, completion and the next occurrence.
- [ ] Seven days pass with no missed reminder or digest.
