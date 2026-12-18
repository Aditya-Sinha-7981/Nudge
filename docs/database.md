# Database

Cloudflare D1 (SQLite). This is the source of truth for the schema; the plan steps refer to it.

## Structure

```text
categories --< projects --< tasks --< reminders
                   |          |
                   |          +----< task_events
                   +--< recurrences --< tasks (one per occurrence)

digest_runs, telegram_session, processed_updates, app_state, web_tokens   (supporting tables)
```

## Schema

```sql
CREATE TABLE categories (
  id         INTEGER PRIMARY KEY,
  name       TEXT NOT NULL COLLATE NOCASE UNIQUE,
  created_at INTEGER NOT NULL
);

CREATE TABLE projects (
  id          INTEGER PRIMARY KEY,
  category_id INTEGER NOT NULL REFERENCES categories(id),
  name        TEXT NOT NULL COLLATE NOCASE,
  created_at  INTEGER NOT NULL,
  UNIQUE (category_id, name)
);

-- Defaults. Project 1 is used when no project is selected.
INSERT INTO categories (id, name, created_at) VALUES (1, 'General', 0);
INSERT INTO projects (id, category_id, name, created_at) VALUES (1, 1, 'Inbox', 0);

-- The repeating rule and the values copied into each new occurrence.
CREATE TABLE recurrences (
  id            INTEGER PRIMARY KEY,
  project_id    INTEGER NOT NULL DEFAULT 1 REFERENCES projects(id),
  heading       TEXT NOT NULL,
  description   TEXT,
  priority      TEXT CHECK (priority IN ('low', 'medium', 'high', 'urgent')),
  frequency     TEXT NOT NULL CHECK (frequency IN ('daily', 'weekly', 'monthly')),
  start_date    TEXT NOT NULL,   -- IST date, YYYY-MM-DD
  reminder_time TEXT,            -- IST time, HH:MM
  next_date     TEXT NOT NULL,   -- next occurrence to generate
  ended_at      INTEGER,
  created_at    INTEGER NOT NULL
);
CREATE INDEX recurrences_next ON recurrences (next_date) WHERE ended_at IS NULL;

CREATE TABLE tasks (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  create_key      TEXT NOT NULL UNIQUE,   -- makes creation safe to retry
  project_id      INTEGER NOT NULL DEFAULT 1 REFERENCES projects(id),
  heading         TEXT NOT NULL CHECK (length(trim(heading)) > 0),
  description     TEXT,
  priority        TEXT CHECK (priority IN ('low', 'medium', 'high', 'urgent')),
  status          TEXT NOT NULL DEFAULT 'open'
                  CHECK (status IN ('open', 'completed', 'cancelled')),
  due_date        TEXT,                   -- IST date; NULL means unscheduled
  recurrence_id   INTEGER REFERENCES recurrences(id),
  occurrence_date TEXT,                   -- original date; survives rescheduling
  created_at      INTEGER NOT NULL,
  updated_at      INTEGER NOT NULL,
  closed_at       INTEGER,
  UNIQUE (recurrence_id, occurrence_date),
  CHECK ((recurrence_id IS NULL) = (occurrence_date IS NULL)),
  CHECK ((status = 'open') = (closed_at IS NULL))
);
CREATE INDEX tasks_status_due ON tasks (status, due_date);
CREATE INDEX tasks_project ON tasks (project_id, status);

-- One row per individual notification, which is also its delivery record.
-- A snooze adds a row.
CREATE TABLE reminders (
  id              INTEGER PRIMARY KEY,
  task_id         INTEGER NOT NULL REFERENCES tasks(id),
  remind_at       INTEGER NOT NULL,       -- the time the user chose
  status          TEXT NOT NULL DEFAULT 'pending'
                  CHECK (status IN ('pending', 'sent', 'cancelled')),
  next_attempt_at INTEGER NOT NULL,       -- starts equal to remind_at
  attempts        INTEGER NOT NULL DEFAULT 0,
  sent_at         INTEGER,
  created_at      INTEGER NOT NULL
);
CREATE UNIQUE INDEX reminders_one_pending ON reminders (task_id) WHERE status = 'pending';
CREATE INDEX reminders_due ON reminders (next_attempt_at) WHERE status = 'pending';

CREATE TABLE task_events (
  id         INTEGER PRIMARY KEY,
  task_id    INTEGER NOT NULL REFERENCES tasks(id),
  type       TEXT NOT NULL CHECK (type IN (
               'created', 'modified', 'completed', 'reopened',
               'snoozed', 'rescheduled', 'cancelled')),
  details    TEXT,                        -- JSON: old and new values
  created_at INTEGER NOT NULL
);
CREATE INDEX task_events_task ON task_events (task_id, created_at);

-- One row per digest slot per day, so a slot is never sent twice.
CREATE TABLE digest_runs (
  digest_date     TEXT NOT NULL,          -- IST date
  slot            TEXT NOT NULL,          -- IST time, HH:MM
  status          TEXT NOT NULL CHECK (status IN ('pending', 'sent', 'empty')),
  next_attempt_at INTEGER NOT NULL,
  attempts        INTEGER NOT NULL DEFAULT 0,
  finished_at     INTEGER,
  PRIMARY KEY (digest_date, slot)
);

-- The one conversation in progress. Telegram only; not part of the task model.
CREATE TABLE telegram_session (
  id         INTEGER PRIMARY KEY CHECK (id = 1),
  flow_key   INTEGER NOT NULL,            -- update ID that started the flow
  flow       TEXT NOT NULL CHECK (flow IN ('create', 'edit', 'snooze')),
  step       TEXT NOT NULL,
  task_id    INTEGER REFERENCES tasks(id),
  data       TEXT NOT NULL,               -- JSON: answers so far, and the message showing the step
  updated_at INTEGER NOT NULL
);

CREATE TABLE processed_updates (
  update_id    INTEGER PRIMARY KEY,
  processed_at INTEGER NOT NULL
);

CREATE TABLE app_state (
  key        TEXT PRIMARY KEY,
  value      TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);

-- Sign-in for the browser view. Only SHA-256 hashes of the tokens are stored.
-- A link is used up in the same batch that creates its session.
CREATE TABLE web_tokens (
  hash       TEXT PRIMARY KEY,
  kind       TEXT NOT NULL CHECK (kind IN ('link', 'session')),
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
```

Each migration adds only the tables its step needs: step 1 `processed_updates`; step 2 everything else except `digest_runs` (step 5) and `app_state` (step 6). `web_tokens` arrives with step 7. `recurrences` exists from step 2 because `tasks` refers to it.

## Rules

**Dates and times**
- Columns ending in `_at` are UTC epoch milliseconds.
- `due_date` is an IST calendar date, not a moment. A task is overdue when it is open and `due_date` is before today in IST.
- `remind_at` is independent of `due_date`. Snoozing never changes `due_date`.

**Projects**
- Every task has a project. With none selected, it goes to `Inbox`, which sits in the default `General` category because every project needs one.

**Tasks**
- Tasks are never hard-deleted. Cancelling sets a status.
- Every change and its event are written in one D1 batch, so neither exists without the other.
- `modified` covers heading, description, project and priority. `rescheduled` covers the due date and any reminder change that is not a snooze.
- `create_key` is supplied by the caller: `telegram:<flow_key>` or `recurrence:<id>:<date>`. A future Mac or browser client supplies its own unique key.

**Reminders**
- A task has at most one pending reminder. Setting a new one cancels the pending one first.
- Closing a task leaves its pending reminder in place, but only open tasks are sent. Reopening before that time therefore keeps the reminder. If the time has already passed, reopening cancels it, and the cron does the same for tasks that stay closed.

**Recurrence**
- Each occurrence is an ordinary task with its own status, reminder and events.
- Editing, rescheduling or cancelling an occurrence affects only that occurrence.

## Guarded writes

Cron runs can overlap, and you can tap a button while one is running. Each write therefore checks that the state is still what it expects. A stale write changes zero rows and is ignored.

### Generate an occurrence

Run as one D1 batch. Every statement requires `next_date` to still be the date being generated, and the last one moves it on. A repeated or overlapping run then matches nothing. The unique `(recurrence_id, occurrence_date)` is a second safeguard.

```sql generate
INSERT INTO tasks (create_key, project_id, heading, description, priority,
                   due_date, recurrence_id, occurrence_date, created_at, updated_at)
SELECT 'recurrence:' || id || ':' || next_date, project_id, heading, description, priority,
       next_date, id, next_date, :now, :now
FROM recurrences WHERE id = :id AND next_date = :date AND ended_at IS NULL;

INSERT INTO task_events (task_id, type, created_at)
SELECT t.id, 'created', :now
FROM recurrences r JOIN tasks t ON t.recurrence_id = r.id AND t.occurrence_date = r.next_date
WHERE r.id = :id AND r.next_date = :date AND r.ended_at IS NULL;

-- Only when the occurrence has a reminder and is for today.
INSERT INTO reminders (task_id, remind_at, next_attempt_at, created_at)
SELECT t.id, :remind_at, :remind_at, :now
FROM recurrences r JOIN tasks t ON t.recurrence_id = r.id AND t.occurrence_date = r.next_date
WHERE r.id = :id AND r.next_date = :date AND r.ended_at IS NULL AND :remind_at IS NOT NULL;

UPDATE recurrences SET next_date = :following_date
WHERE id = :id AND next_date = :date AND ended_at IS NULL;
```

### Deliver a reminder

Claim one reminder immediately before sending it. Send only if a row is returned.

```sql claim
UPDATE reminders SET next_attempt_at = :claim, attempts = attempts + 1
WHERE id = :id AND status = 'pending' AND next_attempt_at <= :now
  AND EXISTS (SELECT 1 FROM tasks WHERE id = reminders.task_id AND status = 'open')
RETURNING id, task_id;
```

`:claim` is two minutes after `:now`. After Telegram confirms:

```sql confirm
UPDATE reminders SET status = 'sent', sent_at = :now
WHERE id = :id AND status = 'pending' AND next_attempt_at = :claim;
```

After a failed send, set only `next_attempt_at`, with the same `WHERE` clause. Delivery never writes to `tasks`, so it cannot undo a completion. A snooze cancels the old row and adds a new one, so a late confirmation of the old row cannot affect it.

### Snooze

A snooze is an ordinary task change, so it follows the rules below: one D1 batch writes the `snoozed` event, cancels any pending reminder, adds the new one and increases `updated_at`. A closed task is refused.

### Other writes

- **Task changes:** `updated_at` doubles as a version number, so every change must increase it, even within the same millisecond. Write the event and any reminder changes first and the task last, all requiring the `updated_at` that was read. If anything changed in between, nothing is written. A second Done tap finds the task already closed and writes nothing.
- **Digests:** claim, confirm and retry `digest_runs` rows in the same way as reminders.

### What this cannot prevent

Telegram cannot tell us whether it accepted a message before a crash. If the Worker stops after Telegram accepts a reminder or digest but before the confirmation is saved, it is sent again when the claim expires. The same happens if Telegram accepts a message but its reply never arrives. Exactly-once delivery across a crash is not possible. A task closed at the very moment its reminder is being sent may also still receive that message.

## Interface independence

`src/tasks.ts` provides create, edit, reschedule, snooze, complete, reopen, cancel and list operations. They take plain values and never Telegram types. Telegram calls them directly. A later Mac or browser interface would call them through authenticated HTTP routes, with no change to the task tables.
