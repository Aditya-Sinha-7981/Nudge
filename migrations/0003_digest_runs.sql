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
