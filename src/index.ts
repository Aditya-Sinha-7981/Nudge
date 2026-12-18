import { runCron } from "./cron";
import { handleWeb } from "./web";
import { handleWebhook } from "./webhook";

export default {
  async fetch(request, env) {
    const { pathname } = new URL(request.url);
    if (request.method === "POST" && pathname === "/webhook") return handleWebhook(request, env);
    return (await handleWeb(request, env)) ?? new Response("Not found", { status: 404 });
  },

  async scheduled(_controller, env) {
    await runCron(env);
  },
} satisfies ExportedHandler<Env>;
