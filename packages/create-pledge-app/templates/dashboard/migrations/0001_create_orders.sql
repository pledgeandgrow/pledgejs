-- For SQLite and Postgres. A file that has run is never edited: add a new one.
CREATE TABLE IF NOT EXISTS "orders" (
  "tenant_id" TEXT NOT NULL,
  "id" TEXT PRIMARY KEY,
  "customer" TEXT NOT NULL,
  "email" TEXT NOT NULL,
  "total" BIGINT NOT NULL,
  "status" TEXT,
  "placed_on" TIMESTAMPTZ
);
