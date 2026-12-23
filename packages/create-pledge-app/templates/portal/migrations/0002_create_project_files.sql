CREATE TABLE IF NOT EXISTS "project_files" (
  "tenant_id" TEXT NOT NULL,
  "id" TEXT PRIMARY KEY,
  "project_id" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "storage_key" TEXT NOT NULL,
  "size" BIGINT NOT NULL,
  "uploaded_at" TEXT NOT NULL,
  "uploaded_by" TEXT NOT NULL
);
