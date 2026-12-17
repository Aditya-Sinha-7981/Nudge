# Nudge

A personal task and reminder bot for Telegram, running on Cloudflare Workers and D1. To use the bot, read [USAGE.md](USAGE.md). For how it was built, see [the plan](plan/README.md) and [the database design](docs/database.md).

## Develop

Needs Node 22.19 or later. Tests need no accounts or secrets.

```sh
npm install
npm test
npm run typecheck
```

## First-time setup

1. In Telegram, send `/newbot` to `@BotFather`. Open your new bot, press Start and send it any message.
2. Run `cp .dev.vars.example .dev.vars`. Fill in `BOT_TOKEN`, and set `WEBHOOK_SECRET` to the output of `openssl rand -hex 32`.
3. Run `npm run telegram:user-id` and put your ID in `ALLOWED_USER_ID`. This works only before the webhook is set.
4. Run `npx wrangler login`.
5. Run `npx wrangler d1 create nudge` and add the `database_id` it prints to `wrangler.jsonc`.

## Deploy

```sh
npm run db:migrate:remote
npx wrangler deploy --secrets-file .dev.vars
npm run telegram:set-webhook -- https://nudge.<your-subdomain>.workers.dev
```

Later deploys need only `npm run db:migrate:remote` and `npm run deploy`. Set the webhook again only if its address or secret changes.

To check it, send `/start` to the bot. Run `npx wrangler tail` to watch live logs.

## Check that it works

Send `/status` to the bot. If it doesn't answer, or the 09:00 digest is missing, look at `npx wrangler tail` and [Cloudflare's status page](https://www.cloudflarestatus.com).

## Back up

```sh
npm run backup
```

This saves the live database to `backups/`, then loads the file into a temporary database to check it. Run it weekly, and copy the files somewhere other than this Mac. They contain all your task text in readable form and are ignored by git.

The database may not respond for a moment during the export. Reminders and digests due at that time are retried.

## Restore

**To undo a mistake from the last 7 days**, use D1's own history. This replaces the live data, so back up first:

```sh
npx wrangler d1 time-travel restore DB --timestamp=2026-12-17T09:00:00+05:30
```

**To restore a backup file**, load it into a new database and leave the old one alone:

1. `npx wrangler d1 create nudge-restored`
2. In `wrangler.jsonc`, change `database_name` and `database_id` to the new ones.
3. `npx wrangler d1 execute DB --remote --file backups/<file>.sql`
4. `npm run db:migrate:remote`, in case the backup is older than the latest migration.
5. `npm run deploy`, then send `/status` and check your tasks.

Reminders that were pending in the backup and are now overdue are sent late. Delete the old database only once you are sure.

To practise without touching anything live, do step 3 with `--local --persist-to /tmp/nudge-restore` in place of `--remote`.

## Replace the secrets

**Bot token:** send `/revoke` to `@BotFather` and put the new token in `.dev.vars`.
**Webhook secret:** put a new `openssl rand -hex 32` value in `.dev.vars`.

Then, for either one:

```sh
npx wrangler deploy --secrets-file .dev.vars
npm run telegram:set-webhook -- https://nudge.<your-subdomain>.workers.dev
```

Run both without a long gap. Messages sent in between are refused, and Telegram delivers them again afterwards.
