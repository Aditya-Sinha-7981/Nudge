import { calendar } from "./calendar";
import type { Context, Screen } from "./context";
import { createCategory, createProject, getProject, listCategories, listProjects } from "./projects";
import type { Frequency } from "./recurrences";
import { PRIORITIES, describeRepeat, describeTask, notice, shorten, taskScreen } from "./screens";
import { type Answers, type Session, type Step, deleteSession, getSession, saveMessageId, saveSession } from "./session";
import { type Priority, createTask, editTask, findByCreateKey, getTask, rescheduleTask, snoozeTask } from "./tasks";
import type { Button } from "./telegram";
import { addDays, formatDate, formatDateTime, isValidDate, istDate, istToEpoch, parseTime } from "./time";
import {
  MAX_DESCRIPTION, MAX_HEADING, MAX_NAME, ValidationError, type ValidationCode, cleanDescription, cleanHeading,
} from "./validation";

export const CLOSED_TASK = "This task is closed, so it can't be snoozed.";

const NO_LONGER_ACTIVE = "This is no longer active.";

const PROBLEMS: Record<ValidationCode, string> = {
  heading_required: "The heading can't be empty.",
  heading_too_long: `That heading is too long. The limit is ${MAX_HEADING} characters.`,
  description_too_long: `That description is too long. The limit is ${MAX_DESCRIPTION} characters.`,
  name_required: "The name can't be empty.",
  name_too_long: `That name is too long. The limit is ${MAX_NAME} characters.`,
  due_date_invalid: "That isn't a valid date.",
  due_date_past: "That due date has passed. Choose another.",
  reminder_past: "That reminder time has passed. Choose another.",
  time_invalid: "I couldn't read that time.",
  repeat_needs_due_date: "A repeating task needs a due date.",
  repeat_reminder_date: "A repeating task's reminder must be on its due date.",
  project_not_found: "That project no longer exists.",
  category_not_found: "That category no longer exists.",
};

const FREQUENCIES: Record<Frequency, string> = { daily: "Daily", weekly: "Weekly", monthly: "Monthly" };

const EDIT_STEPS: readonly string[] = ["heading", "description", "category", "priority", "due", "remind"];

/** A new set of answers, and where to go next. "done" applies an edit or a snooze. */
interface Move {
  answers: Answers;
  next: Step | "done";
}

// ---------- Entry points ----------

/** Starts a flow: "new", "snooze.12" for a custom snooze, or a field and task such as "heading.12". */
export async function startFlow(ctx: Context, target: string, discard?: string): Promise<string | void> {
  const current = await getSession(ctx.db);
  if (ctx.alreadyProcessed) return showCurrent(ctx, current);

  if (current && hasAnswers(current) && discard !== String(current.flowKey)) {
    return ctx.show({
      text: current.flow === "create" ? "You have an unfinished new task." : "You have an unfinished change.",
      buttons: [
        [{ text: "Continue it", callback_data: data(current, "show") }],
        [{ text: "Discard it and start again", callback_data: `discard:${current.flowKey}:${target}` }],
      ],
    });
  }

  const session = await newSession(ctx, target);
  if (!session) return NO_LONGER_ACTIVE;
  // The unfinished flow's message is replaced too.
  session.data.messageId = current?.data.messageId;
  await ctx.db.batch([saveSession(ctx.db, session, ctx.now), ctx.mark()]);
  await showStep(ctx, session);
}

/** Handles a flow button. Returns text to show briefly over the chat, if any. */
export async function pressButton(ctx: Context, key: string, step: string, action: string, value = ""): Promise<string | void> {
  const session = await getSession(ctx.db);
  if (String(session?.flowKey) !== key || !session) {
    // Save ends the flow, so a repeated Save finds the task instead.
    const saved = action === "save" ? await findByCreateKey(ctx.db, createKey(key)) : null;
    if (saved) return ctx.show(taskScreen(saved, ctx.now, { note: "Saved." }));
    return ctx.alreadyProcessed ? showCurrent(ctx, session) : NO_LONGER_ACTIVE;
  }
  if (ctx.alreadyProcessed || action === "show") return showStep(ctx, session);
  if (session.step !== step) return NO_LONGER_ACTIVE;

  switch (action) {
    case "discard":
      return discardFlow(ctx, session);
    case "back":
      return goBack(ctx, session);
    case "month":
      return showStep(ctx, session, { month: value });
    case "save":
      return step === "confirm" ? save(ctx, session) : NO_LONGER_ACTIVE;
  }
  return attempt(ctx, session, () => answerWithButton(ctx, session, action, value));
}

/** Handles typed text while a flow is open. `text` is undefined for photos, stickers and so on. */
export async function typeAnswer(ctx: Context, session: Session, text: string | undefined): Promise<void> {
  if (text === undefined) {
    return showStep(ctx, session, { problem: "I can only read text." });
  }
  await attempt(ctx, session, () => answerWithText(ctx, session, text));
}

/** Shows where things stand, for an update whose change was made but whose reply was lost. */
export async function showCurrent(ctx: Context, session: Session | null): Promise<void> {
  if (session) return showStep(ctx, session);
  await ctx.show(notice("That was already handled."));
}

// ---------- Showing one message at a time ----------

async function showStep(ctx: Context, session: Session, options?: { problem?: string; month?: string }): Promise<void> {
  const shown = await ctx.place(await stepScreen(ctx, session, options));
  const previous = session.data.messageId;
  if (shown !== previous) await saveMessageId(ctx.db, session.flowKey, shown);
  await ctx.tidy(shown === previous ? undefined : previous);
}

/** Shows the result of a flow that has ended. */
async function showEnd(ctx: Context, session: Session, screen: Screen): Promise<void> {
  const shown = await ctx.place(screen);
  const previous = session.data.messageId;
  await ctx.tidy(shown === previous ? undefined : previous);
}

// ---------- Moving between steps ----------

async function newSession(ctx: Context, target: string): Promise<Session | null> {
  if (target === "new") {
    return { flowKey: ctx.key, flow: "create", step: "due", taskId: null, data: { answers: {}, history: [] } };
  }
  const [name = "", id] = target.split(".");
  const snoozing = name === "snooze";
  const task = snoozing || EDIT_STEPS.includes(name) ? await getTask(ctx.db, Number(id)) : null;
  if (task?.status !== "open") return null;
  return {
    flowKey: ctx.key,
    flow: snoozing ? "snooze" : "edit",
    step: snoozing ? "remind_pick" : (name as Step),
    taskId: task.id,
    data: { answers: {}, history: [], currentDueDate: task.dueDate },
  };
}

/** Applies an answer. A mistake the user can fix shows the same step again with the reason. */
async function attempt(ctx: Context, session: Session, answer: () => Promise<Move | null>): Promise<string | void> {
  try {
    const move = await answer();
    if (!move) {
      return showStep(ctx, session, { problem: "Use the buttons for this step." });
    }
    if (move.next === "done") return await applyChange(ctx, session, move.answers);
    return await moveTo(ctx, session, move.next, move.answers);
  } catch (error) {
    if (!(error instanceof ValidationError)) throw error;
    return showStep(ctx, session, { problem: PROBLEMS[error.code] });
  }
}

async function moveTo(ctx: Context, session: Session, step: Step, answers: Answers): Promise<void> {
  // Repeat is a side step from the confirmation, so Back from there must not return to it.
  const history =
    session.step === "repeat" ? session.data.history.slice(0, -1) : [...session.data.history, session.step];
  const next: Session = { ...session, step, data: { ...session.data, answers, history } };
  await ctx.db.batch([saveSession(ctx.db, next, ctx.now), ctx.mark()]);
  await showStep(ctx, next);
}

async function goBack(ctx: Context, session: Session): Promise<string | void> {
  const history = [...session.data.history];
  const step = history.pop();
  if (!step) return NO_LONGER_ACTIVE;
  const previous: Session = { ...session, step, data: { ...session.data, history } };
  await ctx.db.batch([saveSession(ctx.db, previous, ctx.now), ctx.mark()]);
  await showStep(ctx, previous);
}

async function discardFlow(ctx: Context, session: Session): Promise<void> {
  await ctx.db.batch([deleteSession(ctx.db, session.flowKey), ctx.mark()]);
  const task = session.taskId === null ? null : await getTask(ctx.db, session.taskId);
  const kept = task && taskScreen(task, ctx.now, { note: "Nothing changed." });
  await showEnd(ctx, session, kept ?? notice("Discarded. Nothing was saved."));
}

async function save(ctx: Context, session: Session): Promise<void> {
  const { answers } = session.data;
  try {
    const { task } = await createTask(
      ctx.db,
      {
        createKey: createKey(session.flowKey),
        heading: answers.heading ?? "",
        description: answers.description,
        priority: answers.priority,
        dueDate: answers.dueDate,
        remindAt: answers.remindAt,
        projectId: answers.project?.id,
        frequency: answers.frequency,
      },
      { now: ctx.now, also: [deleteSession(ctx.db, session.flowKey), ctx.mark()] },
    );
    await showEnd(ctx, session, taskScreen(task, ctx.now, { note: "Saved." }));
  } catch (error) {
    if (!(error instanceof ValidationError)) throw error;
    // Time moved on while the confirmation was open. Ask for the dates again and keep the rest.
    const step = error.code === "due_date_past" ? "due" : error.code === "reminder_past" ? "remind" : null;
    if (!step) return showStep(ctx, session, { problem: PROBLEMS[error.code] });
    const fixing: Session = { ...session, step, data: { ...session.data, history: ["confirm"], fixingDates: true } };
    await ctx.db.batch([saveSession(ctx.db, fixing, ctx.now), ctx.mark()]);
    await showStep(ctx, fixing, { problem: PROBLEMS[error.code] });
  }
}

async function applyChange(ctx: Context, session: Session, answers: Answers): Promise<void> {
  const id = session.taskId!;
  const options = { now: ctx.now, also: [deleteSession(ctx.db, session.flowKey), ctx.mark()] };
  const { dueDate, remindAt } = answers;
  if (session.flow === "snooze") {
    return showEnd(ctx, session, await snoozeAndDescribe(ctx, id, remindAt!, options.also));
  }

  const scheduling = dueDate !== undefined || remindAt !== undefined;
  const { changed, task } = scheduling
    ? await rescheduleTask(ctx.db, id, { dueDate, remindAt }, options)
    : await editTask(
        ctx.db,
        id,
        {
          heading: answers.heading,
          description: answers.description,
          priority: answers.priority,
          projectId: answers.project?.id,
        },
        options,
      );
  if (!task) return showEnd(ctx, session, notice("That task no longer exists."));

  const screen = taskScreen(task, ctx.now, { note: changed ? "Updated." : "Nothing changed." });
  if (changed && dueDate !== undefined && task.remindAt !== null) {
    screen.text = screen.text.replace("Updated.", "Updated. The reminder has not moved.");
    screen.buttons!.unshift([{ text: "Change reminder", callback_data: `go:remind.${task.id}` }]);
  }
  await showEnd(ctx, session, screen);
}

/** Schedules the snooze and returns the task's screen. `also` is saved in the same batch. */
export async function snoozeAndDescribe(
  ctx: Context,
  taskId: number,
  remindAt: number,
  also: D1PreparedStatement[],
): Promise<Screen> {
  const { task } = await snoozeTask(ctx.db, taskId, remindAt, { now: ctx.now, also });
  if (!task) return notice("That task no longer exists.");
  const note =
    task.status === "open" ? `Snoozed until ${formatDateTime(task.remindAt ?? remindAt, ctx.now)}.` : CLOSED_TASK;
  return taskScreen(task, ctx.now, { note });
}

// ---------- Answers ----------

/** Returns null for a button that does not belong to the step. */
async function answerWithButton(ctx: Context, session: Session, action: string, value: string): Promise<Move | null> {
  const { answers } = session.data;
  switch (`${session.step}:${action}`) {
    case "due:date":
    case "due_pick:date":
      return answerDue(ctx, session, value);
    case "due:none":
      return answerDue(ctx, session, null);
    case "due:pick":
      return { answers, next: "due_pick" };

    case "remind:none":
      return after(session, "remind", { ...answers, remindAt: null });
    case "remind:due": {
      const date = dueDateOf(session);
      return date ? { answers: { ...answers, remindDate: date }, next: "remind_time" } : null;
    }
    case "remind:pick":
      return { answers, next: "remind_pick" };
    case "remind_pick:date":
      checkDate(value, ctx.now, "reminder_past");
      return { answers: { ...answers, remindDate: value }, next: "remind_time" };

    case "description:skip":
      return after(session, "description", { ...answers, description: null });

    case "category:skip":
    case "project:skip":
      return session.flow === "create" ? after(session, "project", { ...answers, project: null }) : null;
    case "category:new":
      return { answers, next: "category_name" };
    case "category:id": {
      const category = (await listCategories(ctx.db)).find(({ id }) => String(id) === value);
      if (!category) throw new ValidationError("category_not_found");
      return chooseCategory(answers, category);
    }
    case "project:new":
      return { answers, next: "project_name" };
    case "project:id": {
      const project = await getProject(ctx.db, Number(value));
      if (!project) throw new ValidationError("project_not_found");
      return after(session, "project", { ...answers, project: { id: project.id, name: project.name } });
    }

    case "priority:skip":
      return after(session, "priority", { ...answers, priority: null });
    case "priority:set":
      return value in PRIORITIES ? after(session, "priority", { ...answers, priority: value as Priority }) : null;

    case "confirm:repeat":
      checkCanRepeat(answers);
      return { answers, next: "repeat" };
    case "repeat:none":
      return { answers: { ...answers, frequency: undefined }, next: "confirm" };
    case "repeat:set":
      return Object.hasOwn(FREQUENCIES, value)
        ? { answers: { ...answers, frequency: value as Frequency }, next: "confirm" }
        : null;
  }
  return null;
}

async function answerWithText(ctx: Context, session: Session, text: string): Promise<Move | null> {
  const { answers } = session.data;
  switch (session.step) {
    case "remind_time": {
      const time = parseTime(text);
      if (!time) throw new ValidationError("time_invalid");
      const remindAt = istToEpoch(answers.remindDate!, time);
      if (remindAt <= ctx.now) throw new ValidationError("reminder_past");
      return after(session, "remind", { ...answers, remindAt });
    }
    case "heading":
      return after(session, "heading", { ...answers, heading: cleanHeading(text) });
    case "description":
      return after(session, "description", { ...answers, description: cleanDescription(text) });
    // A name typed instead of tapping a button picks the one with that name, or creates it.
    case "category":
    case "category_name":
      return chooseCategory(answers, await createCategory(ctx.db, text, ctx.now));
    case "project":
    case "project_name": {
      const { id, name } = await createProject(ctx.db, answers.category!.id, text, ctx.now);
      return after(session, "project", { ...answers, project: { id, name } });
    }
  }
  return null;
}

/** Clears the project, which belonged to the previous category. */
function chooseCategory(answers: Answers, category: Answers["category"]): Move {
  return { answers: { ...answers, category, project: undefined }, next: "project" };
}

function answerDue(ctx: Context, session: Session, dueDate: string | null): Move {
  if (dueDate !== null) checkDate(dueDate, ctx.now, "due_date_past");
  return after(session, "due", { ...session.data.answers, dueDate });
}

function checkDate(date: string, now: number, code: ValidationCode): void {
  if (!isValidDate(date)) throw new ValidationError("due_date_invalid");
  if (date < istDate(now)) throw new ValidationError(code);
}

/** The step that follows a finished answer. */
function after(
  session: Session,
  answered: "due" | "remind" | "heading" | "description" | "project" | "priority",
  answers: Answers,
): Move {
  if (session.flow !== "create") return { answers, next: "done" };
  // Going back can change the dates so that the task can no longer repeat. The confirmation shows it.
  if (answers.frequency && !canRepeat(answers)) answers = { ...answers, frequency: undefined };
  const order = {
    due: "remind", remind: "heading", heading: "description", description: "category", project: "priority", priority: "confirm",
  } as const;
  return { answers, next: session.data.fixingDates && answered === "remind" ? "confirm" : order[answered] };
}

function canRepeat({ dueDate, remindAt }: Answers): boolean {
  return Boolean(dueDate) && (remindAt == null || istDate(remindAt) === dueDate);
}

function checkCanRepeat(answers: Answers): void {
  if (!answers.dueDate) throw new ValidationError("repeat_needs_due_date");
  if (!canRepeat(answers)) throw new ValidationError("repeat_reminder_date");
}

// ---------- Screens ----------

async function stepScreen(
  ctx: Context,
  session: Session,
  { problem, month }: { problem?: string; month?: string } = {},
): Promise<Screen> {
  const { text, buttons } = await question(ctx, session, month);
  const controls: Button[] = [];
  if (session.data.history.length > 0) controls.push({ text: "‹ Back", callback_data: data(session, "back") });
  controls.push({ text: session.flow === "create" ? "Discard" : "Keep as it is", callback_data: data(session, "discard") });
  const parts = [progress(session, ctx.now), problem, text].filter(Boolean);
  return { text: parts.join("\n\n"), buttons: [...buttons, controls] };
}

/** The new task's answers so far. The confirmation shows them in full instead. */
function progress({ flow, step, data: { answers } }: Session, now: number): string {
  if (flow !== "create" || step === "confirm") return "";
  const { dueDate, remindAt, heading, description, category, project, priority, frequency } = answers;
  const lines: string[] = [];
  if (dueDate !== undefined) lines.push(`Due: ${dueDate ? formatDate(dueDate, now) : "Unscheduled"}`);
  if (remindAt !== undefined) lines.push(`Reminder: ${remindAt === null ? "None" : formatDateTime(remindAt, now)}`);
  if (heading !== undefined) lines.push(`Heading: ${heading}`);
  if (description) lines.push(`Description: ${shorten(description.replace(/\s+/g, " "), 100)}`);
  if (project !== undefined) lines.push(`Project: ${projectLabel(answers)}`);
  else if (category) lines.push(`Category: ${category.name}`);
  if (priority) lines.push(`Priority: ${PRIORITIES[priority]}`);
  if (frequency && dueDate) lines.push(`Repeats: ${describeRepeat(frequency, dueDate)}`);
  return lines.length > 0 ? ["New task", ...lines].join("\n") : "";
}

function projectLabel({ category, project }: Answers): string {
  return project ? `${category!.name} / ${project.name}` : "General / Inbox";
}

async function question(ctx: Context, session: Session, month?: string): Promise<{ text: string; buttons: Button[][] }> {
  const { now, db } = ctx;
  const { answers } = session.data;
  const today = istDate(now);
  const button = (text: string, action: string, value?: string | number): Button => ({
    text,
    callback_data: data(session, action, value),
  });
  const pickDate = () => calendar(month ?? today.slice(0, 7), now, (action, value) => data(session, action, value));

  switch (session.step) {
    case "due": {
      const tomorrow = addDays(today, 1);
      // The dates are in the buttons, so a tap after midnight still means the day that was shown.
      return {
        text: "When is it due?",
        buttons: [
          [button(`Today, ${formatDate(today, now)}`, "date", today)],
          [button(`Tomorrow, ${formatDate(tomorrow, now)}`, "date", tomorrow)],
          [button("Pick date", "pick"), button("Unscheduled", "none")],
        ],
      };
    }
    case "due_pick":
      return { text: "Pick the due date.", buttons: pickDate() };
    case "remind": {
      const dueDate = dueDateOf(session);
      const due = dueDate ? `Due: ${formatDate(dueDate, now)}` : "Unscheduled";
      return {
        text: `${session.flow === "create" ? "" : `${due}\n\n`}Do you want a reminder at a set time?`,
        buttons: [
          [button("No reminder", "none")],
          ...(dueDate && dueDate >= today ? [[button("On the due date", "due")]] : []),
          [button(dueDate ? "Another date" : "Pick a date", "pick")],
        ],
      };
    }
    case "remind_pick":
      return { text: "Pick the reminder date.", buttons: pickDate() };
    case "remind_time":
      return {
        text: `What time on ${formatDate(answers.remindDate!, now)}?\n\nType it like 18:30 or 6:30 PM.`,
        buttons: [],
      };
    case "heading":
      return { text: "Type the task heading.", buttons: [] };
    case "description":
      return {
        text: "Type a description.",
        buttons: [[button(session.flow === "create" ? "Skip" : "No description", "skip")]],
      };
    case "category":
      return {
        text: "Which category? Tap one, or type a name.",
        buttons: [
          ...(await listCategories(db)).map(({ id, name }) => [button(name, "id", id)]),
          [button("New category", "new"), ...(session.flow === "create" ? [button("Skip (Inbox)", "skip")] : [])],
        ],
      };
    case "category_name":
      return { text: "Type a name for the new category.", buttons: [] };
    case "project":
      return {
        text: `Which project in ${answers.category!.name}? Tap one, or type a name.`,
        buttons: [
          ...(await listProjects(db, answers.category!.id)).map(({ id, name }) => [button(name, "id", id)]),
          [button("New project", "new"), ...(session.flow === "create" ? [button("Skip (Inbox)", "skip")] : [])],
        ],
      };
    case "project_name":
      return { text: `Type a name for the new project in ${answers.category!.name}.`, buttons: [] };
    case "priority":
      return {
        text: "What priority?",
        buttons: [
          [button("Low", "set", "low"), button("Medium", "set", "medium")],
          [button("High", "set", "high"), button("Urgent", "set", "urgent")],
          [button(session.flow === "create" ? "Skip" : "No priority", "skip")],
        ],
      };
    case "repeat":
      return {
        text: `How often does it repeat?\n\nThe first one is ${formatDate(answers.dueDate!, now)}.`,
        buttons: [
          Object.entries(FREQUENCIES).map(([value, text]) => button(text, "set", value)),
          [button("Doesn't repeat", "none")],
        ],
      };
    case "confirm": {
      const fields = {
        heading: answers.heading!,
        description: answers.description ?? null,
        dueDate: answers.dueDate ?? null,
        remindAt: answers.remindAt ?? null,
        project: projectLabel(answers),
        priority: answers.priority ?? null,
        repeats: answers.frequency ? describeRepeat(answers.frequency, answers.dueDate!) : "No",
      };
      return {
        text: `Save this task?\n\n${describeTask(fields, now)}`,
        buttons: [[button("Save", "save"), button("Repeat", "repeat")]],
      };
    }
  }
}

function data(session: Session, action: string, value?: string | number): string {
  return `flow:${session.flowKey}:${session.step}:${action}${value === undefined ? "" : `:${value}`}`;
}

function dueDateOf({ flow, data: { answers, currentDueDate } }: Session): string | null {
  return (flow === "create" ? answers.dueDate : currentDueDate) ?? null;
}

function hasAnswers({ data: { history } }: Session): boolean {
  return history.length > 0;
}

function createKey(flowKey: string | number): string {
  return `telegram:${flowKey}`;
}
