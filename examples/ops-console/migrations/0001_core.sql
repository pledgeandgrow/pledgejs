-- Staff, customers, orders and refunds. Columns mirror app/lib/schema.ts
-- (checked by test/schema-migrations.test.ts); constraints add what the
-- schema cannot express.
CREATE TABLE staff (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('admin', 'support', 'viewer')),
  password_hash TEXT NOT NULL,
  totp_secret TEXT NOT NULL,
  disabled INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE customers (
  id TEXT PRIMARY KEY,
  name TEXT,
  email TEXT UNIQUE,
  phone TEXT,
  address TEXT,
  country TEXT NOT NULL,
  plan TEXT NOT NULL CHECK (plan IN ('free', 'pro', 'enterprise')),
  created_at TEXT NOT NULL,
  last_seen_at TEXT,
  erased_at TEXT
);
CREATE INDEX customers_last_seen ON customers (last_seen_at);

CREATE TABLE orders (
  id TEXT PRIMARY KEY,
  customer_id TEXT NOT NULL REFERENCES customers (id),
  number TEXT NOT NULL UNIQUE,
  total INTEGER NOT NULL CHECK (total >= 0),
  refunded INTEGER NOT NULL DEFAULT 0 CHECK (refunded >= 0 AND refunded <= total),
  status TEXT NOT NULL CHECK (status IN ('paid', 'shipped', 'refunded', 'partially_refunded')),
  placed_at TEXT NOT NULL
);
CREATE INDEX orders_customer ON orders (customer_id);

-- The two-person rule is enforced in app/lib/refunds.ts and, as a backstop,
-- here: a decided refund must name a decider who is not the requester.
CREATE TABLE refunds (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL REFERENCES orders (id),
  customer_id TEXT NOT NULL REFERENCES customers (id),
  amount INTEGER NOT NULL CHECK (amount > 0),
  reason TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending', 'approved', 'rejected')),
  requested_by TEXT NOT NULL REFERENCES staff (id),
  requested_at TEXT NOT NULL,
  decided_by TEXT REFERENCES staff (id),
  decided_at TEXT,
  decision_note TEXT,
  CHECK ((status = 'pending' AND decided_by IS NULL) OR (status <> 'pending' AND decided_by IS NOT NULL AND decided_by <> requested_by))
);
CREATE INDEX refunds_status ON refunds (status, requested_at);
CREATE INDEX refunds_order ON refunds (order_id);
