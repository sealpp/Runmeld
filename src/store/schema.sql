CREATE TABLE IF NOT EXISTS tasks (
  id TEXT PRIMARY KEY,
  snapshot TEXT NOT NULL CHECK (json_valid(snapshot)),
  lease_owner TEXT,
  lease_until INTEGER,
  CHECK ((lease_owner IS NULL) = (lease_until IS NULL))
) STRICT;

CREATE TABLE IF NOT EXISTS events (
  seq INTEGER PRIMARY KEY,
  task_id TEXT NOT NULL REFERENCES tasks(id),
  id TEXT NOT NULL,
  ticket_id TEXT,
  attempt_id TEXT,
  type TEXT NOT NULL,
  actor TEXT,
  source TEXT,
  payload TEXT NOT NULL CHECK (json_valid(payload)),
  created_at TEXT NOT NULL,
  UNIQUE (task_id, id)
) STRICT;

CREATE INDEX IF NOT EXISTS events_by_task ON events (task_id, seq);

CREATE TABLE IF NOT EXISTS conversations (
  id TEXT PRIMARY KEY,
  snapshot TEXT NOT NULL CHECK (json_valid(snapshot))
) STRICT;

CREATE TABLE IF NOT EXISTS channel_details (
  project_id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT NOT NULL,
  archived INTEGER NOT NULL CHECK (archived IN (0, 1))
) STRICT;
