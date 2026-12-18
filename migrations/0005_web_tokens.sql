-- Sign-in for the browser view. Only SHA-256 hashes of the tokens are stored.
CREATE TABLE web_tokens (
  hash       TEXT PRIMARY KEY,
  kind       TEXT NOT NULL CHECK (kind IN ('link', 'session')),
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
