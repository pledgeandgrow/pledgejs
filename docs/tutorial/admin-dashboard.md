# Build a secure admin dashboard in 10 minutes

You will build an internal admin app with real sign-in, a role-protected
orders page with a data table, a validated form, and an audit log. After
each step, a short **"Secured for you"** note lists what PledgeJS did
without you writing it, and links the test that proves it.

What you need: Node.js 22.13 or newer (the app uses `node:sqlite`, and
`pledge start` runs under Node's permission model from 22.13), and a
terminal. No account, database server or cloud service.

> This page is tested. `scripts/tutorial-e2e.mjs` reads it, runs every
> command, writes every file shown here into a fresh app, builds it in
> strict mode with pledgepack, and signs in as both users below to check
> what each step promises. If a step stops working, CI fails.

## 1. Create the app (1 minute)

<!-- tutorial: run -->
```sh
npx create-pledge-app my-admin --template admin
cd my-admin
```

The admin starter has users, roles, tenants, settings, jobs and an audit
log, all server-rendered. Look at `pledge.config.ts`: it uses
`security: 'strict'`, the high-security profile.

**Secured for you:**

- A strict Content-Security-Policy with hashes and Trusted Types, and the
  security headers (`nosniff`, frame denial, `Referrer-Policy: no-referrer`,
  COOP/CORP/COEP). Strict mode turns any attempt to switch one off into a
  config error ([`runtime-security.test.ts`](../../packages/server/src/runtime-security.test.ts),
  [`security.spec.ts`](../../e2e/security/security.spec.ts)).
- Rate limiting on every `POST`, `PUT`, `PATCH` and `DELETE`.
- The build fails if server-only code or a secret is reachable from a
  browser bundle ([`contract.test.ts`](../../packages/bundler-pledgepack/src/contract.test.ts)).

The starter signs everyone in as a demo admin while you develop. The next
step replaces that with real accounts.

## 2. Sign in with real sessions (2 minutes)

<!-- tutorial: run -->
```sh
npx pledge add auth admin editor viewer
```

This writes a password sign-in: `app/login/page.tsx`, the
`/api/auth/login` and `/api/auth/logout` routes, `app/lib/login.ts` (the
sign-in action), `app/lib/auth.ts` (auth as configuration),
`app/lib/session.ts`, a `users` table migration and
`tools/create-user.mjs`, which applies the migrations and creates accounts.

An account in `users` proves who someone is. The starter's own `members`
table says what they are called and what they may do. For this tutorial, a
small script prepares both at once and writes the secrets too. Save it as
`tools/setup.mjs`:

<!-- tutorial: write tools/setup.mjs -->
```js
// Prepares the local database and creates one user:
//   node tools/setup.mjs <email> <admin|editor|viewer> [name]
// Writes .env with random secrets (first run only), applies the SQL files
// in migrations/, and prints a one-time random password.
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { loadMigrations, openSqlite, runMigrations, sql } from 'pledgestack/kit';
import { hashPassword } from 'pledgestack/auth';

const [email, role, name = email] = process.argv.slice(2);
if (!/^[^@\s]+@[^@\s]+$/.test(email ?? '') || !['admin', 'editor', 'viewer'].includes(role)) {
  console.error('usage: node tools/setup.mjs <email> <admin|editor|viewer> [name]');
  process.exit(1);
}

if (!existsSync('.env')) {
  const secret = () => randomBytes(32).toString('hex');
  writeFileSync('.env', `PLEDGE_SESSION_SECRET=${secret()}\nPLEDGE_SECRET=${secret()}\nSQLITE_PATH=data/app.db\n`, { mode: 0o600 });
  console.log('wrote .env (session and signing secrets)');
}

mkdirSync('data', { recursive: true });
const db = await openSqlite('data/app.db');
await runMigrations(db, loadMigrations('migrations'));

// Short ids (u-ada, u-alan), easy to find in the audit log.
const id = `u-${email.split('@')[0].toLowerCase().replace(/[^a-z0-9]/g, '')}`;
const password = randomBytes(12).toString('base64url');
await db.execute(sql`DELETE FROM users WHERE email = ${email}`);
await db.execute(sql`INSERT INTO users (id, email, password_hash, role, tenant_id)
  VALUES (${id}, ${email}, ${await hashPassword(password)}, ${role}, ${'acme'})`);
// The starter calls its middle role "manager".
await db.execute(sql`INSERT INTO members (tenant_id, id, name, email, role)
  VALUES (${'acme'}, ${id}, ${name}, ${email}, ${role === 'editor' ? 'manager' : role})
  ON CONFLICT (id) DO UPDATE SET role = excluded.role`);
console.log(`${role} ${email} (id ${id}), password: ${password}`);
await db.close?.();
```

Create an admin and a read-only viewer. Note the two passwords it prints:

<!-- tutorial: run -->
```sh
node tools/setup.mjs ada@acme.example admin "Ada Lovelace"
node tools/setup.mjs alan@acme.example viewer "Alan Turing"
```

<!-- tutorial: expect-output -->
```text
wrote .env (session and signing secrets)
admin ada@acme.example (id u-ada), password:
viewer alan@acme.example (id u-alan), password:
```

Now make the starter use the session instead of the demo user. In
`app/lib/app.ts`, add the import and replace `signedInUser()`:

<!-- tutorial: replace app/lib/app.ts -->
```ts
import { getSessionUser } from './session';

/** The signed-in member, from the session cookie (null when signed out). */
export async function signedInUser(): Promise<SignedInUser | null> {
  const session = await getSessionUser();
  if (!session) return null;
  // The role comes from the members table, so a change on /users counts at once.
  const member = await (await users()).get(tenantScope(session.tenantId), session.id);
  return member && { id: member.id, name: member.name, role: member.role, tenantId: session.tenantId };
}
```

Then, in `app/layout.tsx`, replace `RootLayout` to add an Orders link and a
sign-in or sign-out control:

<!-- tutorial: replace app/layout.tsx -->
```tsx
export default async function RootLayout({ children }: { children: ReactNode }) {
  const user = await currentUser();
  const inbox = user ? await notifications.inbox({ user, tenant: tenantScope(user.tenantId) }, { limit: 10 }) : null;
  const token = await csrfToken();
  return (
    <html lang="en">
      <head>
        <style>{CSS}</style>
      </head>
      <body>
        <div className="layout">
          <aside className="sidebar">
            <strong>Admin</strong>
            <nav aria-label="Admin sections">
              <a href="/">Overview</a>
              <a href="/orders">Orders</a>
              <a href="/users">Users</a>
              <a href="/roles">Roles</a>
              <a href="/audit">Audit log</a>
              <a href="/settings">Settings</a>
            </nav>
          </aside>
          <div className="main">
            <header className="topbar">
              <span className="who">{user ? `${user.name} (${user.role})` : 'Signed out'}</span>
              {inbox && <NotificationBell items={inbox.items} unread={inbox.unread} markReadAction="/api/notifications/read" csrfToken={token} />}
              {user ? (
                <form method="post" action="/api/auth/logout">
                  <input type="hidden" name="_csrf" value={token} />
                  <button type="submit">Sign out</button>
                </form>
              ) : <a href="/login">Sign in</a>}
            </header>
            {children}
          </div>
        </div>
      </body>
    </html>
  );
}
```

The starter's Tenants and Jobs pages have no link here: they show every
customer, so only members of the tenant `operator`, the people who run the
platform, can open them.

Start the development server and sign in at <http://localhost:3000/login>
as `ada@acme.example`:

<!-- tutorial: serve -->
```sh
npx pledge dev
```

**Secured for you:**

- Passwords are hashed with scrypt and a random salt
  ([`crypto-fixes.test.ts`](../../packages/auth/src/crypto-fixes.test.ts)).
  An unknown email still costs a full hash comparison, so response times do
  not reveal which accounts exist.
- Repeated failures lock the account with exponential backoff
  ([`lockout.test.ts`](../../packages/auth/src/lockout.test.ts)), and the
  starter's rate limit applies to every sign-in attempt, like every other
  `POST`.
- The login form is a [hardened form](../guides/hardened-forms.md)
  (`protect: 'strict'`). It carries a CSRF token and a signed single-use form
  token, has a honeypot and a minimum fill time, and the browser solves a
  small proof-of-work puzzle before it posts; the puzzle gets harder for an
  IP after failures. That puzzle is the page's only JavaScript (the
  `GuardFields` sprout, about 2 KB, no React).
- The session cookie is signed (HMAC-SHA256), `HttpOnly` and `SameSite`,
  gets the `__Host-` prefix over HTTPS, and is recorded server-side, so
  signing out really revokes it
  ([`session-factory.test.ts`](../../packages/auth/src/session-factory.test.ts),
  [`session.test.ts`](../../packages/auth/src/session.test.ts)).
- The secrets live in `.env`, which the starter's `.gitignore` already
  excludes.

## 3. A role-protected orders page with a data table (2 minutes)

<!-- tutorial: run -->
```sh
npx pledge add resource orders customer:string total:money:EUR "status:enum:open|paid|refunded"
node tools/setup.mjs ada@acme.example admin
```

The generator writes one schema (`app/orders/schema.ts`), permissions,
list, detail, new and edit pages, the API routes, a migration and a test
file. Running `tools/setup.mjs` again applies the new migration (it also
resets Ada's password; use the new one).

Open <http://localhost:3000/orders>. The page is a server-rendered
`<DataTable>`: sorting, paging, search and CSV export are links and plain
forms, and the page ships no JavaScript (`export const hydration = 'none'`).
Its first lines are the protection:

<!-- tutorial: excerpt app/orders/page.tsx -->
```tsx
const ctx = await requireContext();          // 401 when signed out
ordersPermissions.assert(ctx.user, 'orders.read');   // 403 without the permission
const state = ordersTable.parse(searchParams);       // validated URL state
```

`app/orders/permissions.ts` gives `admin` everything, `editor` read, create
and update, and `viewer` read only. The "New order" link is only rendered
for roles that may create, and the server checks again on every request.

> **Typed routes.** The generated page reads `searchParams` as a plain
> `Record<string, string>`, validated by `ordersTable.parse()`. PledgeJS
> also has typed routes: a page written with `definePage()` from
> `pledgestack/client` declares its search schema once, receives typed
> values, and links to it are checked by the compiler (see
> [typed routes](../guides/typed-routes.md)). `pledge add resource` does not
> generate pages in that form yet.

**Secured for you:**

- Permissions are enforced on the server for the page, the JSON API and
  the CSV export, not only hidden in the UI
  ([`permissions.test.ts`](../../packages/kit/src/permissions.test.ts)).
- The generated pages and routes query through a tenant-scoped repository:
  an id from another tenant is simply not found
  ([`tenancy.test.ts`](../../packages/kit/src/tenancy.test.ts)).
- Table parameters from the URL are parsed against an allowlist of
  sortable columns, and the CSV export neutralises spreadsheet formulas
  ([`data-table.test.tsx`](../../packages/kit/src/data-table.test.tsx)).
- Queries are built with the `sql` tagged template, never by string
  concatenation ([`sql.test.ts`](../../packages/shared/src/sql.test.ts)).

## 4. A validated form with CSRF protection (2 minutes)

The "New order" form at `/orders/new` is generated from the schema. Tighten
the schema and the form, the server validation and the API follow. Replace
`app/orders/schema.ts`:

<!-- tutorial: write app/orders/schema.ts -->
```ts
import { defineSchema, f, type InferInput, type InferRow } from 'pledgestack/kit';

/** One schema: database row, form fields, server validation, API type and URL filters. */
export const Order = defineSchema('orders', {
  id: f.id(),
  customer: f.string({ min: 2, max: 120 }).label('Customer'),
  total: f.money('EUR').label('Total (EUR)'),
  status: f.enum(['open', 'paid', 'refunded'] as const).default('open'),
}, { tenantColumn: 'tenant_id' });

export type OrderRow = InferRow<typeof Order>;
export type OrderInput = InferInput<typeof Order>;
```

The generated page sends a failed submission back to `/orders/new?error=1`
but does not say so. Replace `app/orders/new/page.tsx` to show a message:

<!-- tutorial: write app/orders/new/page.tsx -->
```tsx
import type { PageInputProps } from 'pledgestack';
import { defineSearchParams, sp } from 'pledgestack/kit';
import { Form } from 'pledgestack/kit/react';
import { csrfToken, requireContext } from '../../lib/app-context';
import { Order } from '../schema';
import { ordersPermissions } from '../permissions';

// Server-rendered: the form works without client JS.
export const hydration = 'none';

/** Checked before the page runs: a value the schema refuses is a 400. */
export const input = { searchParams: defineSearchParams({ error: sp.boolean() }) };

export default async function NewOrderPage({ searchParams }: PageInputProps<typeof input>) {
  const ctx = await requireContext();
  ordersPermissions.assert(ctx.user, 'orders.create');
  return (
    <main>
      <h1>New order</h1>
      {searchParams.error && <p role="alert">The order was not saved. The customer needs 2 to 120 characters and the total an amount such as 12.50.</p>}
      <Form action="/api/orders" schema={Order} csrfToken={await csrfToken()} redirectTo="/orders" submitLabel="Create" />
    </main>
  );
}
```

Submit the form with a one-letter customer name: the server refuses it and
the page says so. Submit a valid order and it appears in the table. (The
page only learns *that* the post failed. Showing the error next to each
field without JavaScript needs the errors passed back, for example in a
short-lived cookie; the generator does not do that yet.)

**Secured for you:**

- Every submission is checked against a CSRF token (a double-submit cookie
  and a hidden field); a forged post from another site is refused
  ([`csrf.test.ts`](../../packages/auth/src/csrf.test.ts),
  [`forms-without-js.test.ts`](../../packages/server/src/forms-without-js.test.ts)).
- Input is validated on the server from the same schema, whatever the
  browser sent; the form works with JavaScript turned off.
- `total` is a `Money` value in cents: a float such as `0.1 + 0.2` is never
  stored ([`money.test.ts`](../../packages/kit/src/money.test.ts)).
- A double click does not create two orders: the action remembers each
  form submission.

## 5. Record who changed what (1 minute)

Actions write an audit event for every outcome by default. Send the orders
actions to the starter's audit log, so they show up on `/audit`. Replace
`app/orders/actions.ts`:

<!-- tutorial: write app/orders/actions.ts -->
```ts
import { action, createRepository, HttpError } from 'pledgestack/kit';
import { auditLog } from '../lib/app';
import { getDb } from '../lib/app-context';
import { Order } from './schema';
import { ordersPermissions } from './permissions';

async function repo() {
  return createRepository(await getDb(), Order);
}

/** Create: CSRF, permission, validation and an audit entry are part of the definition. */
export const createOrder = action(
  { name: 'orders.create', input: Order, permission: 'orders.create', permissions: ordersPermissions, revalidate: ['orders'], audit: { log: auditLog } },
  async (input, ctx) => (await repo()).create(ctx.tenant!, input),
);

/** Update one order; the audit entry records the fields that changed. */
export const updateOrder = (id: string) => action(
  {
    name: 'orders.update', input: Order, permission: 'orders.update', permissions: ordersPermissions, revalidate: ['orders'],
    audit: { log: auditLog, target: () => `orders/${id}`, before: async (_input, ctx) => (await repo()).get(ctx.tenant!, id) },
  },
  async (input, ctx) => {
    const row = await (await repo()).update(ctx.tenant!, id, input);
    if (!row) throw new HttpError(404, 'Order not found');
    return row;
  },
);

export const deleteOrder = (id: string) => action(
  { name: 'orders.delete', permission: 'orders.delete', permissions: ordersPermissions, revalidate: ['orders'], audit: { log: auditLog, target: () => `orders/${id}` } },
  async (_input, ctx) => {
    if (!(await (await repo()).remove(ctx.tenant!, id))) throw new HttpError(404, 'Order not found');
    return { id, deleted: true };
  },
);
```

Create an order, then open <http://localhost:3000/audit>: the entry names
the actor, the action, the target and the outcome. The rejected submission
from step 4 is there too, as `invalid`.

**Secured for you:**

- Denied, invalid and failed attempts are recorded, not only successes.
- Fields marked as personal data (`.pii()`) are redacted in the diff
  ([`pii-audit.test.ts`](../../packages/kit/src/pii-audit.test.ts)).
- The audit page itself requires the `audit.read` permission, which only
  admins have.

## 6. Build, run and audit (2 minutes)

Stop the dev server (Ctrl+C), then build and start the production server:

<!-- tutorial: run -->
```sh
npx pledge build
```

<!-- tutorial: serve -->
```sh
npx pledge start
```

Sign in as `alan@acme.example`, the viewer. Orders are listed, but there is
no "New order" link, `/orders/new` and `/audit` answer 403 Forbidden, and
a hand-crafted post to `/api/orders` is refused (an API client gets a 403,
a browser form is sent back with an error). Sign out, sign in as Ada, and
everything is back.

Finally, list every security escape hatch in the code:

<!-- tutorial: run -->
```sh
npx pledge audit
```

On this app it finds nothing to justify:

<!-- tutorial: expect-output -->
```text
No escape hatches found.
```

`pledge audit` finds every `dangerouslySetInnerHTML`, raw SQL string,
relaxed CSP source, granted capability and disabled protection, and exits
with an error if one has no `// SAFETY:` comment explaining it. Run it in
CI.

**Secured for you:**

- `pledge build` stops on security diagnostics instead of warning: for
  example, a page that ships to the browser and reads a server-only
  environment variable fails the build (`PP-SEC-002`).
- `pledge start` runs Node under its permission model: the app reads its
  own directory and writes files only where a capability grants it: here
  in `data/`, the `fs:write:./data` in `pledge.config.ts`
  ([`runtime-security.test.ts`](../../packages/server/src/runtime-security.test.ts)).
  One gap we measured on Node 24.10: `node:sqlite` writes its database
  file without a write grant, so the permission model does not protect
  `data/app.db`.
- The build is reproducible: `npx pledge verify` rebuilds and compares the
  output byte for byte ([`verify.test.ts`](../../packages/cli/src/commands/verify.test.ts)).

## What you still own

PledgeJS does not do everything, and this tutorial takes shortcuts:

- **Migrations** run through your own script; there is no `pledge migrate`.
- **Sessions** live in memory: restarting the server signs everyone out,
  and several instances need a shared store (`session: { store: 'redis' }`,
  see [security.md](../security.md#5-sessions-stateless-vs-revocable)).
- **Rate limits** use a per-process store (`allowPerProcessStore: true` in
  the starter config). Run more than one instance and you need Redis.
- **MFA and passkeys** are turned on in `app/lib/auth.ts`, but no
  enrolment screens are generated yet.
- **The audit log, jobs, notifications and feature flags** of the starter
  are in memory and empty again after a restart. Users, members, tenants,
  settings and orders are in `data/app.db`.
- **Authorization policy** is yours: PledgeJS enforces the permissions
  you declare, it cannot tell whether they are the right ones.

Next: the [dashboards guide](../guides/dashboards.md), the
[ops hardening checklist](../ops-hardening.md) before you deploy, and the
[security overview](../security.md).
