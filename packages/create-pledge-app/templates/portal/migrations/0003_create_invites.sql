CREATE TABLE IF NOT EXISTS "invites" (
  "tenant_id" TEXT NOT NULL,
  "id" TEXT PRIMARY KEY,
  "email" TEXT NOT NULL,
  "role" TEXT,
  "token_hash" TEXT NOT NULL,
  "expires_at" TEXT NOT NULL,
  "accepted_at" TEXT
);
