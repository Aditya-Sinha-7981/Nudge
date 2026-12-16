# Nudge

A personal task and reminder bot for Telegram, running on Cloudflare Workers and D1. See [the plan](plan/README.md) and [the database design](docs/database.md).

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
