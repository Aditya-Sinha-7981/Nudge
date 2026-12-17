# Step 2: Tasks

**Goal:** create, organise, edit and close tasks through Telegram, using a core module that other interfaces can reuse later.

The tables are in [the database design](../docs/database.md).

## Part A: core (`feat/task-core`)

1. Add the migration for this step's tables, including the default `General` category and `Inbox` project.
2. `src/time.ts`: IST conversion, display, and strict date and time validation, with the current time passed in.
3. `src/tasks.ts`: create, edit, reschedule, set reminder, complete, reopen, cancel, list and read. No Telegram types.
4. `src/projects.ts`: create and list categories and projects. Creating a task without a project assigns it to `Inbox`.
5. Write each change and its event in one D1 batch. Only a real change writes an event, so a second Done tap does nothing.
6. Make creation safe to retry through `create_key`: a repeated call returns the existing task.
7. Limit headings to 200 characters and descriptions to 3,000, so a reminder fits in one Telegram message.

## Part B: Telegram (`feat/task-telegram`)

### Creating a task

`/new` or the New task button starts the flow:

| Step | Input | Required |
|---|---|---|
| 1. Due date | Today, Tomorrow, Pick Date (a button calendar) or Unscheduled | Yes |
| 2. Notification | No reminder, On the due date, or Another date; then type a time | No |
| 3. Heading | Typed text | Yes |
| 4. Description | Typed text, or Skip | No |
| 5. Category, then project | Choose one, create one by typing its name, or Skip to use `Inbox` | No |
| 6. Priority | Low, Medium, High, Urgent or Skip | No |
| 7. Confirm | Full summary with Save, Back and Discard | Yes |

- Times use a fixed format: `18:30` or `6:30 PM`. Anything else gets an example and another try.
- Unscheduled tasks can have a reminder, but not On the due date.
- Due dates before today and reminder times in the past are rejected. Both are checked again on Save, in case time has moved on.
- Nothing becomes a task until Save.

### One message at a time (`feat/single-message-flow`)

- A flow keeps one bot message in the chat. After typed text, the next question is sent as a new message, then the old question and the typed text are deleted. Editing the old message instead would leave it above the typed text, and the Mac app may not redraw edits.
- Text is deleted only after it is saved. Text that was not accepted stays, so that it can be copied.
- If Telegram refuses a deletion, the extra messages stay and nothing else changes.
- Each question of a new task lists the answers so far.
- Typing a name at the category or project question picks the match, ignoring case, or creates it.

### Conversation state

- Workers keep no memory between requests, so progress lives in `telegram_session`.
- There is one flow at a time. Starting another asks whether to discard the unfinished one.
- Buttons carry the flow's key. Buttons from an old flow reply "This is no longer active."
- A repeated update must not be taken as the answer to the next step. If it was already processed, show the current step again.
- Text sent outside a flow is not saved. The bot says so and shows the New task button.

### Viewing and changing tasks

- `/tasks` has these views: Due (today and overdue), Upcoming, Unscheduled, By project, and Closed. Ten tasks per page.
- Opening a task shows all its fields, with Done, Edit, Reschedule and Cancel. Closed tasks show Reopen.
- Rescheduling the due date leaves the reminder alone, shows its current time and offers to change it.
- Acknowledge every button tap. Send user text without a Telegram parse mode.
- Keep button data within Telegram's 64-byte limit.

## Done when

- [x] Core tests run without any Telegram code.
- [x] Skipping the project, at either the category or project choice, saves the task to `Inbox`.
- [x] Every change writes exactly one correct event, including when it is retried.
- [x] Tests cover each creation step, Back, Discard, old buttons, repeated updates and times that expire before Save.
- [x] Completed and cancelled tasks remain visible and can be reopened.
- [ ] A task created on the phone can be completed from the Mac.
- [ ] CPU time for the slowest handler is recorded here: ____ ms (limit 10).
