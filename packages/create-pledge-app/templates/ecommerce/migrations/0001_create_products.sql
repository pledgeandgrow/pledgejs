-- For SQLite and Postgres. A file that has run is never edited: add a new one.
CREATE TABLE IF NOT EXISTS "products" (
  "tenant_id" TEXT NOT NULL,
  "id" TEXT PRIMARY KEY,
  "slug" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "category" TEXT NOT NULL,
  "price" BIGINT NOT NULL,
  "stock" BIGINT NOT NULL
);
-- One product per address.
CREATE UNIQUE INDEX IF NOT EXISTS "products_slug_idx" ON "products" ("tenant_id", "slug");
