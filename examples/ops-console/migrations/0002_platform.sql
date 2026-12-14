-- Platform tables: the session/security key-value store, the hash-chained
-- audit log, feature-flag rules and the retention run log.
CREATE TABLE kv_store (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  expires_at INTEGER
);
CREATE INDEX kv_store_expiry ON kv_store (expires_at);

-- One row per audit event. `entry` is the exact JSON the hash covers; the
-- other columns are copies for filtering. Rows are never updated.
CREATE TABLE audit_events (
  seq INTEGER PRIMARY KEY,
  at TEXT NOT NULL,
  actor TEXT,
  action TEXT NOT NULL,
  target TEXT,
  outcome TEXT NOT NULL,
  prev_hash TEXT NOT NULL,
  hash TEXT NOT NULL UNIQUE,
  entry TEXT NOT NULL
);
CREATE INDEX audit_events_at ON audit_events (at);
CREATE INDEX audit_events_target ON audit_events (target);

-- When old audit events are pruned, the hash the next retained event
-- points at is kept here so the rest of the chain still verifies.
CREATE TABLE audit_anchor (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  prev_hash TEXT NOT NULL,
  pruned_through INTEGER NOT NULL,
  pruned_at TEXT NOT NULL
);

CREATE TABLE flag_rules (
  flag TEXT NOT NULL,
  tenant TEXT NOT NULL DEFAULT '',
  role TEXT NOT NULL DEFAULT '',
  enabled INTEGER NOT NULL,
  PRIMARY KEY (flag, tenant, role)
);

CREATE TABLE retention_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ran_at TEXT NOT NULL,
  results TEXT NOT NULL
);
