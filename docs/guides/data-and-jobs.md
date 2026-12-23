# Data and jobs

What `pledgestack/kit` does when a database is slow, locked or away, and how to
do work once.

## Opening a database

```ts
import { openSqlite, sql } from 'pledgestack/kit';

const db = await openSqlite(':memory:');
await db.exec('CREATE TABLE items (id TEXT PRIMARY KEY, stock INTEGER)');
await db.execute(sql`INSERT INTO items VALUES (${'lamp'}, ${3})`);
```

- `openSqlite('data/app.db', { wal: true })` creates the folder, waits up to 5
  seconds for another process that writes (`busyTimeoutMs`), and with `wal`
  lets others read meanwhile. With `wal`, a backup made by copying needs the
  `-wal` file too.
- `openPostgres(url, { max, connectTimeoutMs, queryTimeoutMs })` gives up on a
  connection after 5 seconds and on a query after 30. Migrations have no limit.
- Queries that take over a second are logged by their text, never their values.
  `PLEDGE_SLOW_QUERY_MS` changes the limit; 0 turns it off.

A transaction inside a transaction is a savepoint: when the inner one fails and
you catch the error, only its part is undone.

Tell the load balancer when the database is away:

<!-- docs-example: compile-only — it belongs in app/instrumentation.ts -->
```ts
import { openSqlite, pingDatabase } from 'pledgestack/kit';
import { addReadinessCheck } from 'pledgestack/server';

export async function register() {
  const db = await openSqlite('data/app.db');
  addReadinessCheck('database', () => pingDatabase(db));
}
```

## Jobs

```ts
import { createQueue, openSqlite, sqlJobBackend } from 'pledgestack/kit';

const db = await openSqlite(':memory:');
const queue = createQueue({ backend: sqlJobBackend(db), concurrency: 4 });
const sendInvoice = queue.job<{ id: number }>('invoice', ({ id }) => {
  console.log(`invoice ${id}`);
});
await sendInvoice.enqueue({ id: 42 }, { key: 'invoice-42' });
await queue.drain();
```

- `key` puts the same work in the queue once. When the job is done, the key is
  free again.
- A job may run longer than its lease; the claim is renewed meanwhile. If the
  process stops, another instance takes the job over, so make handlers safe to
  repeat.
- After its attempts (5), a job stays in the list as failed and is logged.
  Finished jobs are deleted after 7 days (`keepDoneMs`).
- When the database is away, the queue says so once and goes on when it is back.

## Requests that must not count twice

```ts
import { memoryKeyValueStore, withIdempotency } from 'pledgestack/kit';

export const POST = withIdempotency(async () => Response.json({ ok: true }, { status: 201 }), {
  store: memoryKeyValueStore(),
  scope: (request) => request.headers.get('authorization') ?? 'anonymous',
});
```

A client sends `Idempotency-Key: <something unique>` and may repeat the request
until it gets an answer. The work is done once. `scope` must say who is asking,
from the session: a key belongs to one caller. With several instances use
`sqlKeyValueStore(db)`.

## Shared by all instances

| Store | For |
|---|---|
| `sqlKeyValueStore(db)` | sessions, account lockout, one-time codes, `withIdempotency` |
| `sqlIdempotencyStore(db)` | `webhook({ store })` |
| `sqlFlagStore(db)` | `defineFlags(…, { store })` |
| `sqlJobBackend(db)`, `sqlScheduleStore(db)` | jobs and schedules |
| `sqlAuditLog(db)` | the audit log, one hash chain; `verify()` checks it |

Each creates its table on first use.

## Importing CSV

```ts
import { defineSchema, f, importCsv } from 'pledgestack/kit';

const Product = defineSchema('product', { name: f.string(), stock: f.int() });
const { rows, errors } = importCsv(Product, 'Name;Stock\nLamp;3\nChair;many');
console.log(rows.length, errors);
```

Columns are found by field name or label. `errors` names the line and the
field. Nothing is written: create the rows in one `db.transaction` once there
are no errors.
