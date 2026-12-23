-- For SQLite and Postgres. A file that has run is never edited: add a new one.
CREATE TABLE IF NOT EXISTS "projects" (
  "tenant_id" TEXT NOT NULL,
  "id" TEXT PRIMARY KEY,
  "name" TEXT NOT NULL,
  "status" TEXT,
  "due_on" TIMESTAMPTZ
);
