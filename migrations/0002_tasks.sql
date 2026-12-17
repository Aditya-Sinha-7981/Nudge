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

-- The one conversation in progress. Telegram only; not part of the task model.
CREATE TABLE telegram_session (
  id         INTEGER PRIMARY KEY CHECK (id = 1),
  flow_key   INTEGER NOT NULL,            -- update ID that started the flow
  flow       TEXT NOT NULL CHECK (flow IN ('create', 'edit', 'snooze')),
  step       TEXT NOT NULL,
  task_id    INTEGER REFERENCES tasks(id),
  data       TEXT NOT NULL,               -- JSON: answers so far
  updated_at INTEGER NOT NULL
);
