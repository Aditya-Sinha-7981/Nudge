import type { Context } from "./context";
import { pressButton, showCurrent, startFlow, typeAnswer } from "./flow";
import { HELP, MENU, categoriesScreen, choicesScreen, listScreen, notice, parsePlace, projectsScreen, taskScreen } from "./screens";
import { getSession } from "./session";
import { cancelTask, completeTask, getTask, reopenTask } from "./tasks";

const GONE = "This is no longer active.";

const CHANGES = {
  done: { apply: completeTask, changed: "Done." },
  cancel: { apply: cancelTask, changed: "Task cancelled." },
  reopen: { apply: reopenTask, changed: "Reopened." },
} as const;

export async function handleMessage(ctx: Context, text: string | undefined): Promise<void> {
  const command = /^\/(\w+)/.exec(text ?? "")?.[1];
  switch (command) {
    // These change nothing, so a processed one has already had its reply.
    case "start":
      if (ctx.alreadyProcessed) return;
      return ctx.show(HELP);
    case "tasks":
      if (ctx.alreadyProcessed) return;
      return ctx.show(MENU);
    case "new":
      await startFlow(ctx, "new");
      return;
  }

  const session = await getSession(ctx.db);
  if (ctx.alreadyProcessed) return showCurrent(ctx, session);
  if (session) return typeAnswer(ctx, session, text);
  return ctx.show(notice("I didn't save that. To add a task, tap New task."));
}

/** Handles a button tap. Returns text to show briefly over the chat, if any. */
export async function handleButton(ctx: Context, data: string): Promise<string | void> {
  const [action = "", ...args] = data.split(":");
  const [first = "", second = ""] = args;

  switch (action) {
    case "noop":
      return;
    case "menu":
      return ctx.show(MENU);
    case "categories":
      return ctx.show(await categoriesScreen(ctx));
    case "projects":
      return ctx.show(await projectsScreen(ctx, Number(first)));
    case "list": {
      const place = parsePlace(first);
      return place ? ctx.show(await listScreen(ctx, place)) : GONE;
    }
    case "go":
      return startFlow(ctx, first);
    case "discard":
      return startFlow(ctx, second, first);
    case "flow":
      return pressButton(ctx, first, second, args[2] ?? "", args[3]);
    case "task":
    case "edit":
    case "reschedule": {
      const task = await getTask(ctx.db, Number(first));
      if (!task) return GONE;
      const choosing = action !== "task" && task.status === "open";
      return ctx.show(
        choosing ? choicesScreen(task, action, second) : taskScreen(task, ctx.now, { place: second }),
      );
    }
    case "done":
    case "cancel":
    case "reopen":
      return changeTask(ctx, action, Number(first), second);
  }
  return GONE;
}

async function changeTask(ctx: Context, action: keyof typeof CHANGES, id: number, place: string): Promise<string | void> {
  const { apply, changed: message } = CHANGES[action];
  // A repeated update has already made its change and only needs the screen again.
  const { changed, task } = ctx.alreadyProcessed
    ? { changed: false, task: await getTask(ctx.db, id) }
    : await apply(ctx.db, id, { now: ctx.now, also: [ctx.mark()] });
  if (!task) return GONE;
  await ctx.show(taskScreen(task, ctx.now, { place }));
  return changed ? message : undefined;
}
