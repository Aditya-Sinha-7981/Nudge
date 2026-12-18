import { SNOOZE_TOMORROW_TIME } from "./config";
import type { Context } from "./context";
import { CLOSED_TASK, pressButton, showCurrent, snoozeAndDescribe, startFlow, typeAnswer } from "./flow";
import { getHealth } from "./health";
import { stopRecurrence } from "./recurrences";
import { HELP, MENU, categoriesScreen, choicesScreen, listScreen, notice, parsePlace, projectsScreen, statusScreen, stopScreen, taskScreen } from "./screens";
import { getSession } from "./session";
import { cancelTask, completeTask, getTask, reopenTask } from "./tasks";
import { addDays, istDate, istToEpoch } from "./time";
import { createLoginLink } from "./web";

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
    case "status":
      if (ctx.alreadyProcessed) return;
      return ctx.show(statusScreen(await getHealth(ctx.db, ctx.now), ctx.now));
    case "dashboard": {
      // Not marked as processed until it is sent, so a lost reply sends a fresh link.
      if (ctx.alreadyProcessed) return;
      const link = await createLoginLink(ctx.db, ctx.origin, ctx.now);
      return ctx.show(notice(`Your tasks in the browser:\n${link}\n\nThe link works once, within 10 minutes. The browser stays signed in for 30 days.`));
    }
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
    case "stop": {
      const task = await getTask(ctx.db, Number(first));
      if (!task?.recurrenceId) return GONE;
      const repeating = task.repeatEndedAt === null;
      return ctx.show(repeating ? stopScreen(task, second) : taskScreen(task, ctx.now, { place: second }));
    }
    case "stopped":
      return stopRepeating(ctx, Number(first), second);
    case "snooze":
      return snooze(ctx, Number(first), second);
    case "done":
    case "cancel":
    case "reopen":
      return changeTask(ctx, action, Number(first), second);
  }
  return GONE;
}

async function stopRepeating(ctx: Context, taskId: number, place: string): Promise<string | void> {
  const task = await getTask(ctx.db, taskId);
  if (!task?.recurrenceId) return GONE;
  if (!ctx.alreadyProcessed) await stopRecurrence(ctx.db, task.recurrenceId, { now: ctx.now, also: [ctx.mark()] });
  await ctx.show(taskScreen((await getTask(ctx.db, taskId))!, ctx.now, { place }));
  return "It won't repeat again.";
}

async function snooze(ctx: Context, id: number, choice: string): Promise<string | void> {
  const task = await getTask(ctx.db, id);
  if (!task) return GONE;
  if (task.status !== "open") return ctx.show(taskScreen(task, ctx.now, { note: CLOSED_TASK }));
  if (choice === "custom") return startFlow(ctx, `snooze.${id}`);
  // A repeated update has already snoozed the task. Its time must not move on again.
  if (ctx.alreadyProcessed) return ctx.show(taskScreen(task, ctx.now));

  const minutes = Number(choice);
  const remindAt =
    choice === "tomorrow" ? istToEpoch(addDays(istDate(ctx.now), 1), SNOOZE_TOMORROW_TIME) : ctx.now + minutes * 60_000;
  if (!(remindAt > ctx.now)) return GONE;
  return ctx.show(await snoozeAndDescribe(ctx, id, remindAt, [ctx.mark()]));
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
