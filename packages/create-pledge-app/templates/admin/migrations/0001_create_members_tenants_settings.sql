-- For SQLite and Postgres. A file that has run is never edited: add a new one.
CREATE TABLE IF NOT EXISTS "members" (
  "tenant_id" TEXT NOT NULL,
  "id" TEXT PRIMARY KEY,
  "name" TEXT NOT NULL,
  "email" TEXT NOT NULL,
  "role" TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS "tenants" (
  "tenant_id" TEXT NOT NULL,
  "id" TEXT PRIMARY KEY,
  "name" TEXT NOT NULL,
  "plan" TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS "settings" (
  "tenant_id" TEXT NOT NULL,
  "id" TEXT PRIMARY KEY,
  "org_name" TEXT NOT NULL,
  "support_email" TEXT NOT NULL,
  "require_mfa" BOOLEAN NOT NULL
);
