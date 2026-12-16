# Step 1: Foundation

**Goal:** a deployed Worker that replies to you on Telegram and ignores everyone else.

## You need to do

1. Install Telegram on the Mac and phone, if it isn't there already.
2. Create a bot with `@BotFather`. Keep the token private; don't paste it into chat.
3. Open the new bot and press Start. A bot cannot message you first.
4. Create a free Cloudflare account and run `npx wrangler login`.

## Build

1. Scaffold TypeScript, Wrangler, and Vitest with the Workers test pool.
2. `src/index.ts`: accept `POST /webhook`; return 404 for everything else.
3. `src/telegram.ts`: a small typed client for `sendMessage`, `editMessageText` and `answerCallbackQuery`, with a timeout and an error on any failed response.
4. Check access in this order:
   - Wrong or missing `X-Telegram-Bot-Api-Secret-Token`: return 401.
   - Wrong user ID, or not a private chat: return 200 and do nothing, so Telegram doesn't retry.
5. Create the D1 database with the `processed_updates` table. Record each update ID in the same D1 batch as the change it causes, and skip that change if the ID is already there.
6. Reply to `/start` with short help text. Other text gets a short reply and is not saved as a task.
7. Add secrets: `BOT_TOKEN`, `WEBHOOK_SECRET`, `ALLOWED_USER_ID`. Include a `.dev.vars.example` with no real values.
8. Add a script that registers the webhook for `message` and `callback_query` updates only.
9. Write setup, test and deploy commands in a root `README.md`.

Keep Telegram code separate from the core modules from the start, so later interfaces can reuse them.

To find your user ID, read it from the bot's `getUpdates` response before registering the webhook.

## Done when

- [ ] Tests cover a bad secret, a wrong user, a group chat, a valid message and a repeated update.
- [ ] `/start` gets a reply on both Mac and Android.
- [ ] A message from another Telegram account gets no reply.
- [ ] No secret appears in git.
