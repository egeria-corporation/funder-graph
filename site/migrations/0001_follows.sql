-- Track-this-funder follows. The only request-time write on this site.
-- Unique on email+ein so a second submit is a no-op, not a second row.

CREATE TABLE IF NOT EXISTS follows (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  email         TEXT NOT NULL,
  ein           TEXT NOT NULL,
  role          TEXT NOT NULL,          -- funder | recipient
  page_path     TEXT,
  referrer      TEXT,
  utm_source    TEXT,
  utm_medium    TEXT,
  utm_campaign  TEXT,
  utm_content   TEXT,
  created_at    TEXT NOT NULL,
  UNIQUE (email, ein)
);
CREATE INDEX IF NOT EXISTS idx_follows_ein ON follows(ein);
