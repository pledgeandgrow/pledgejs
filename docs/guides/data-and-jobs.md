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

- SQLite is built into Node 22.13 and later. An older Node needs the package
  `better-sqlite3`.
- `openSqlite('data/app.db', { wal: true })` creates the folder, waits up to 5
  seconds for another process that writes (`busyTimeoutMs`), and with `wal`
  lets others read meanwhile. With `wal`, a backup made by copying needs the
  `-wal` file too.
- `openPostgres(url, { max, connectTimeoutMs, queryTimeoutMs })` gives up on a
  connection after 5 seconds and on a query after 30. Migrations have no limit.
- Queries that take over a second are logged by their text, never their values.
  `PLEDGE_SLOW_QUERY_MS` changes the limit; 0 turns it off.

`tx.transaction()` inside a transaction is a savepoint: when the inner one fails
and you catch the error, only its part is undone. Use `tx` for everything
inside. On SQLite, `db`, `db.transaction()` and the stores below join the open
transaction too. On Postgres they use another connection: what they write
stays when the transaction is undone, and many such requests at once can use up
the pool. `tx` ends with its transaction; a later call is an error.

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

## Writing files in production

`pledge start` runs the app in a sandbox that refuses to write files. Allow one
folder in `pledge.config.ts`, and keep everything the app writes in it:

<!-- docs-example: compile-only — a config file -->
```ts
import { defineConfig } from 'pledgestack/config';

export default defineConfig({
  capabilities: { defaultApp: ['db', 'env', 'fs:write:./data'] },
});
```

Then build again. `pledge dev` has no sandbox, so a missing grant shows up in
production only: with an error that names the grant to add. It covers:

- `openSqlite('data/app.db')`, with the `-wal` file next to it, and so every
  store that keeps its rows there (`sqlAuditLog`, `sqlJobBackend`, …).
- `localDiskStorage('data/uploads')`, `jsonlAuditSink('data/audit.jsonl')`,
  `fileTransport('data/mail')`, `AuditLogger({ filePath: 'data/audit.log' })`
  and `handleUpload(request, { uploadDir: 'data/uploads' })`. The last two have
  other folders by default; `AuditLogger` reports once that its entries are lost.
- A folder outside the app: `fs:write:/var/lib/my-app`. The app may read it too.

These need no grant: table exports (sent as they are made), resized images (kept
in memory), and what `pledge build` and your own scripts write. The summary of
CSP reports that `pledge doctor` reads is only kept on disk where the build
folder may be written; otherwise it stays in the memory of the server.

`pledge docker` and `pledge deploy init` make each of these folders a volume of
the compose file, and leave the ones on your machine out of the image. In a
container the app lives in `/app`, so `data/app.db` is `/app/data/app.db`. A
release (`pledge build --release`) changes the build folder only: `data/` stays.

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
- A job belongs to the tenant of the request that adds it, or to `{ tenant }`.
  Its handler runs as that tenant, and two tenants may use the same `key`.
  `loadJobsDashboard()` shows a tenant its own jobs; the page of the people who
  run the platform passes `{ tenant: 'all' }`.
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

Failed sign-ins are counted in one step in the database, so none is lost when
several arrive at once, on one instance or on several. The list of a person's
sessions and one-time codes are read and then written, one request after the
other within one `SessionManager` or `TotpReplayGuard`: create each once per
process, as `defineAuth` does, and not once per request. With several instances
on Postgres two requests at the same moment can overlap: a one-time code sent to
two instances at once may pass on both.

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
