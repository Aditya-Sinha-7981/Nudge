// Setup helpers. Run through the npm scripts, which load .dev.vars.
const [command, url] = process.argv.slice(2);
const { BOT_TOKEN, WEBHOOK_SECRET } = process.env;

function fail(message) {
  console.error(message);
  process.exit(1);
}

async function call(method, params = {}) {
  let body;
  try {
    const response = await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/${method}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(params),
      signal: AbortSignal.timeout(15_000),
    });
    body = await response.json();
  } catch {
    // The original error is dropped on purpose: it may include the token.
    fail(`Could not reach Telegram (${method}).`);
  }
  if (!body.ok) fail(`Telegram ${method} failed: ${body.description}`);
  return body.result;
}

if (!BOT_TOKEN) fail("BOT_TOKEN is missing from .dev.vars.");

if (command === "user-id") {
  const updates = await call("getUpdates");
  const users = new Map(updates.flatMap((u) => (u.message?.from ? [[u.message.from.id, u.message.from]] : [])));
  if (users.size === 0) fail("No messages found. Send your bot a message, then run this again.");
  for (const user of users.values()) console.log(`${user.id}  ${user.first_name}`);
} else if (command === "set-webhook") {
  if (!WEBHOOK_SECRET) fail("WEBHOOK_SECRET is missing from .dev.vars.");
  if (!url?.startsWith("https://")) fail("Usage: npm run telegram:set-webhook -- https://<your-worker-address>");
  await call("setWebhook", {
    url: new URL("/webhook", url).href,
    secret_token: WEBHOOK_SECRET,
    allowed_updates: ["message", "callback_query"],
    max_connections: 1, // Deliver updates one at a time.
  });
  const { url: active } = await call("getWebhookInfo");
  console.log(`Webhook set: ${active}`);
} else {
  fail("Commands: user-id, set-webhook");
}
