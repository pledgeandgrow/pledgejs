CREATE TABLE IF NOT EXISTS "orders" (
  "tenant_id" TEXT NOT NULL,
  "id" TEXT PRIMARY KEY,
  "email" TEXT NOT NULL,
  "lines" TEXT NOT NULL,
  "total" BIGINT NOT NULL,
  "status" TEXT,
  "provider_ref" TEXT,
  "payment_ref" TEXT,
  "refunded" BIGINT NOT NULL,
  "problem" TEXT,
  "reserved_until" TEXT NOT NULL,
  "placed_at" TEXT NOT NULL
);
-- Unpaid reservations, and refunds that only name their payment.
CREATE INDEX IF NOT EXISTS "orders_status_idx" ON "orders" ("tenant_id", "status", "reserved_until");
CREATE INDEX IF NOT EXISTS "orders_payment_idx" ON "orders" ("tenant_id", "payment_ref");
