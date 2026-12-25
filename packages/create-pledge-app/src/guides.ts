/** The parts of README.md and AGENTS.md that differ per starter. */
import type { Template } from './index.js';

interface Guide {
  /** File or folder → what it is for. */
  files: [string, string][];
  /** Things to try in development. */
  tryIt?: string[];
  /** What to do before the app goes live, besides what every app needs. */
  live: string[];
  /** How `pledge add auth` becomes the sign-in of this starter. */
  signIn?: SignIn;
}

interface SignIn {
  /** The placeholder that `pledge add auth` replaces, when the starter has one. */
  replaces?: string;
  /** The starter's own roles, the least powerful last. */
  roles: string;
  /** Role and tenant of the first account. */
  first: string;
  /** Replaces the demo session: the function of the same name in app/lib/app.ts. */
  code: string[];
  notes?: string[];
  /** The starter has no database of its own, so its config does not allow one yet. */
  needsDataFolder?: boolean;
}

const SIGN_IN = 'Replace the demo session with real accounts: see “Real sign-in” above. It works in development only; in production these pages answer 401 until you do this.';
const DATABASE = 'Set `SQLITE_PATH` to `data/app.db`, keep that folder on a disk that is backed up (in a container: a volume), or switch `app/lib/app.ts` to Postgres. Without it all data is in memory and gone after a restart. The app may write in `data/` only; for another folder, add its `fs:write:<folder>` to `capabilities` in `pledge.config.ts`.';
const AUDIT = 'Give the audit log a durable sink in `app/lib/app.ts` (such as `jsonlAuditSink("data/audit.jsonl")` from `pledgestack/kit`): it is in memory too.';
const REMOVE_DEMO = 'Delete the demo switch: `app/DemoBar.tsx`, its use in `app/layout.tsx` and `app/api/demo-session/`.';
/** For starters whose sign-in function returns the account as it is. */
const CURRENT_USER = [
  "import { getSessionUser } from './session';",
  '',
  '/** The signed-in user, from the session cookie; null when signed out. */',
  'export async function currentUser(): Promise<User | null> {',
  '  const session = await getSessionUser();',
  "  return session && { ...session, role: session.role as User['role'] };",
  '}',
];
const CONTENT = 'Replace the sample texts, names and links with your own.';

const GUIDES: Record<Template, Guide> = {
  default: {
    files: [
      ['app/page.tsx', 'The home page'],
      ['app/posts.ts', 'The sample posts, read by the list and by each post'],
      ['app/blog/[slug]/page.tsx', 'A page with a parameter, built ahead of time for every post'],
      ['app/api/health/route.ts', 'An API route, handy for uptime checks'],
    ],
    live: [CONTENT],
  },
  blog: {
    files: [
      ['app/posts.ts', 'Your posts: everything else reads them from here'],
      ['app/feed.ts', 'The feed at `/rss.xml`, `/atom.xml` and `/feed.json`'],
      ['app/site.ts', 'The name and description of the blog'],
      ['app/blog/[slug]/ShareButton.sprout.tsx', 'The only code that runs in the browser'],
    ],
    live: [CONTENT, 'Set `siteUrl` in `pledge.config.ts`: without it there is no feed and no sitemap.'],
  },
  api: {
    files: [
      ['app/api/items/store.ts', 'The schema every request is checked against, and the in-memory store'],
      ['app/api/items/route.ts', 'List and create'],
      ['app/api/items/[id]/route.ts', 'Read, change and delete one item'],
      ['app/api/openapi/route.ts', 'The OpenAPI description, for clients and tools'],
      ['app/page.tsx', 'The documentation page'],
    ],
    live: [
      'Decide who may write: every endpoint is open to anyone until you add a check.',
      'Replace the `Map` in `app/api/items/store.ts` with a database: it is empty after every restart.',
    ],
  },
  saas: {
    files: [
      ['app/content.ts', 'All texts, plans and questions of the landing page'],
      ['app/page.tsx', 'The landing page'],
      ['app/lib/session-options.ts', 'How sessions are kept: how long, and where'],
      ['app/api/session/route.ts', 'Issue, check and revoke a session (issuing works in development only)'],
    ],
    live: [
      CONTENT + ' The product, its plans and its prices are made up.',
      'Set `PLEDGE_SESSION_SECRET` (32+ random characters).',
      'Replace the demo `POST /api/session` with real sign-in: see “Real sign-in” above.',
    ],
    signIn: { roles: 'admin member', first: 'admin main', code: [], needsDataFolder: true, notes: ['Delete `app/api/session/`: it is a demonstration, and the new routes in `app/api/auth/` take its place.', 'In a page for members, call `getSessionUser()` from `app/lib/session.ts`; it returns null when nobody is signed in. Link to `/login` where visitors should find it.'] },
  },
  portfolio: {
    files: [
      ['app/content.ts', 'Everything the page shows: name, projects, skills, links'],
      ['app/page.tsx', 'The page itself'],
    ],
    live: [CONTENT + ' The person and the projects are made up.'],
  },
  dashboard: {
    files: [
      ['app/lib/schema.ts', 'Orders: the table, the form and the validation from one definition'],
      ['app/lib/actions.ts', 'Create and refund, with permission, validation and audit'],
      ['app/lib/permissions.ts', 'What each role may do'],
      ['app/lib/app.ts', 'Database, session and audit log'],
      ['app/lib/flash.ts', 'Messages after a form, without JavaScript'],
    ],
    tryIt: [
      'Switch the demo role at the top of the page: support cannot create orders, viewers cannot refund.',
      'Refund a paid order, then look at its history and at the audit log.',
    ],
    live: [SIGN_IN, DATABASE, AUDIT, REMOVE_DEMO],
    signIn: { roles: 'admin support viewer', first: 'admin main', code: CURRENT_USER, replaces: 'app/lib/accounts.ts' },
  },
  ecommerce: {
    files: [
      ['app/lib/schema.ts', 'Products and orders'],
      ['app/lib/cart.ts', 'The cart cookie; prices always come from the database'],
      ['app/lib/payments.ts', 'The payment provider: test mode until you connect yours'],
      ['app/api/webhooks/payments/route.ts', 'Where the provider confirms payments and refunds'],
      ['app/lib/payment-events.ts', 'What each of those events does to its order'],
      ['app/lib/permissions.ts', 'What customers, staff and admins may do'],
    ],
    tryIt: [
      'Buy something: the test checkout takes no money.',
      'Switch the demo role to admin at the bottom of the page, add a product, change a stock level and refund your order.',
    ],
    live: [
      'Connect a payment provider in `app/lib/payments.ts` and set `PAYMENTS_WEBHOOK_SECRET` to the one it gives you. The test checkout refuses to run in production.',
      'With Stripe, send these events to `/api/webhooks/payments`: `checkout.session.completed`, `.expired`, `.async_payment_succeeded` and `.async_payment_failed`, and `charge.refunded`. Their fields come from the public documentation of Stripe; the starter was never tried with a Stripe account, so make a payment and a full and a partial refund in the test mode of Stripe first.',
      'Put shipping, taxes and discounts in the total of the order before the payment. A payment of another amount or currency does not count as paid: it is listed at `/admin/orders`, for you to look into.',
      SIGN_IN.replace('in production these pages answer 401', 'in production `/admin` answers 403'),
      DATABASE,
      'Add your products at `/admin/products/new`: the sample products exist in development only, and the shop starts empty.',
      AUDIT,
      REMOVE_DEMO,
      'Add your terms, privacy and contact pages, and send order confirmations by email.',
    ],
    signIn: {
      roles: 'admin staff customer',
      first: 'admin shop',
      code: [
        "import { getSessionUser } from './session';",
        '',
        '/** The signed-in person; everyone else shops as a guest. */',
        'export async function requireContext(): Promise<{ user: User; tenant: TenantScope }> {',
        '  const session = await getSessionUser();',
        "  const user: User = session ? { id: session.id, role: session.role as User['role'] } : { id: 'guest', role: 'customer' };",
        '  return { user, tenant: STORE };',
        '}',
      ],
      notes: ['Accounts are for `staff` and `admin`: customers buy without one.'],
    },
  },
  portal: {
    files: [
      ['app/lib/schema.ts', 'Projects, files and invites; every query is limited to one organisation'],
      ['app/lib/invites.ts', 'Invite links: single use, expiring, stored as a hash'],
      ['app/lib/app.ts', 'Database, session, file storage and email'],
      ['app/lib/permissions.ts', 'What members, client admins and staff may do'],
    ],
    tryIt: [
      'Switch the demo organisation: Globex never sees the projects of Acme.',
      'As client admin, invite someone, then open `/dev-inbox` to read the email and follow its link.',
      'As staff, create a project and change its status.',
    ],
    live: [
      SIGN_IN,
      DATABASE,
      'Set `DOWNLOAD_URL_SECRET` (32+ random characters) and `PUBLIC_URL`. Uploaded files go to `data/uploads`, or to `UPLOAD_DIR`: back them up with the database.',
      'Set `PLEDGE_MAX_BODY_SIZE=11534336` on the server, and allow requests of that size in the proxy in front of it: otherwise uploads over 1 MB are refused.',
      'Create your first project at `/projects`, signed in as staff: the sample projects exist in development only.',
      'Send real email: replace `devInbox()` in `app/lib/app.ts` with `smtpTransport(…)`.',
      AUDIT,
      REMOVE_DEMO,
    ],
    signIn: {
      roles: 'staff client_admin member',
      first: 'staff acme',
      code: CURRENT_USER,
      notes: [
        'An account belongs to one organisation: the last word of the command. Staff who look after several clients need an account with another address for each.',
        'An accepted invite is recorded, but does not make an account. Create it with the address, role and organisation of the invite.',
      ],
    },
  },
  admin: {
    files: [
      ['app/lib/permissions.ts', 'Roles and what each may do, and what only the operators of the platform may do'],
      ['app/lib/schema.ts', 'Members, tenants and settings'],
      ['app/lib/app.ts', 'Database, session, jobs, feature flags and notifications'],
      ['app/MembersChart.sprout.tsx', 'The only code that runs in the browser'],
    ],
    tryIt: [
      'Switch the demo role at the top of the page: managers may change roles but cannot make anyone an admin.',
      'Switch to “Platform operator”: only this member sees the tenants and the jobs of all customers.',
      'Open `/dev/emails` to see every email template with sample data.',
    ],
    live: [
      SIGN_IN,
      'Decide who runs the platform. Members of the tenant `operator` see every tenant and all jobs; everyone else sees their own tenant only. Give accounts there to nobody else (`platformPermissions` in `app/lib/permissions.ts`).',
      DATABASE,
      AUDIT,
      'Run the job queue in a worker, with `sqlJobBackend(db)` instead of memory.',
      'Give notifications and feature flags a store of their own in `app/lib/app.ts`: both are in memory, so a restart forgets them.',
      REMOVE_DEMO,
    ],
    signIn: {
      roles: 'admin manager viewer',
      first: 'admin operator',
      code: [
        "import { getSessionUser } from './session';",
        '',
        '/**',
        ' * The signed-in member. The account proves who it is; from then on the',
        ' * members table decides the role, so a change at /users counts at once.',
        ' */',
        'export async function signedInUser(): Promise<SignedInUser | null> {',
        '  const session = await getSessionUser();',
        '  if (!session) return null;',
        '  const { id, tenantId } = session;',
        '  const db = await getDb();',
        '  const [account] = await db.query<{ email: string; role: Role }>(sql`SELECT email, role FROM users WHERE id = ${id}`);',
        '  if (!account) return null;',
        '  // The first time, the account becomes a member of its tenant.',
        '  await db.execute(sql`INSERT INTO members (tenant_id, id, name, email, role)',
        '    VALUES (${tenantId}, ${id}, ${account.email}, ${account.email}, ${account.role}) ON CONFLICT (id) DO NOTHING`);',
        '  const member = await (await users()).get(tenantScope(tenantId), id);',
        '  return member && { id, name: member.name, role: member.role, tenantId };',
        '}',
      ],
      notes: ['The first account runs the platform. It creates a customer at `/tenants`; use the id shown there as the last word to make that customer’s first account.'],
    },
  },
};

const NEEDS_SECRET: ReadonlySet<Template> = new Set(['saas', 'dashboard', 'ecommerce', 'portal', 'admin']);

/** The steps from the demo session to real accounts. `scripts/starter-auth-e2e.mjs` follows them as written. */
function signInGuide(signIn: SignIn | undefined): string[] {
  if (!signIn) return [];
  const demoBar = signIn.code.length > 0;
  return [
    '',
    '## Real sign-in',
    '',
    'Accounts, sessions and a sign-in page come from the command line tool. The accounts are kept in SQLite, which needs Node 22.13 or later:',
    '',
    '```bash',
    `npx pledge add auth ${signIn.roles}`,
    '```',
    '',
    signIn.replaces ? `It adds files and a migration. Of yours it replaces only \`${signIn.replaces}\`, a placeholder.` : 'It adds files and a migration, and changes none of yours.',
    '',
    ...(signIn.needsDataFolder
      ? ['In production the app may not write files yet. Allow the folder of the database, in `pledge.config.ts`:', '', '```js', "capabilities: { defaultApp: ['db', 'env', 'fs:write:./data'] },", '```', '']
      : []),
    'Put two lines in `.env` (git-ignored; on the server, set them as variables):',
    '',
    '```ini',
    'SQLITE_PATH=data/app.db',
    'PLEDGE_SESSION_SECRET=<32 or more random characters>',
    '```',
    '',
    'Create the first account. This also applies the SQL files in `migrations/`, and prints the password once:',
    '',
    '```bash',
    `node tools/create-user.mjs you@example.com ${signIn.first}`,
    '```',
    '',
    `The last two words are the role (${signIn.roles.split(' ').map((r) => `\`${r}\``).join(', ')}) and the tenant, the organisation whose data the account sees.`,
    ...(demoBar
      ? [
          '',
          'Then use the account in place of the demo session. In `app/lib/app.ts`, replace the function of the same name:',
          '',
          '```ts',
          ...signIn.code,
          '```',
          '',
          'Save this as `app/AccountBar.tsx`, and use `<AccountBar />` in `app/layout.tsx` where `<DemoBar … />` is:',
          '',
          '```tsx',
          ...ACCOUNT_BAR,
          '```',
          '',
          'Sign in at `/login`. `tests/app.test.mjs` opens the pages as the demo user: change it to expect a 401 from them, or to sign in first.',
        ]
      : ['', 'Sign in at `/login`.']),
    ...(signIn.notes ?? []).flatMap((note) => ['', note]),
    '',
    'Sessions are kept in memory, so a restart signs everyone out. With more than one server, set a shared store in `app/lib/auth.ts`.',
  ];
}

// Apart from the import: the release check reads this file as code, and this package does not use the framework.
const KIT = 'pledgestack/kit';
const ACCOUNT_BAR = [
  `import { CSRF_FIELD } from '${KIT}';`,
  "import { csrfToken } from './lib/app';",
  "import { getSessionUser } from './lib/session';",
  '',
  '/** A way in, or out. */',
  'export async function AccountBar() {',
  '  if (!(await getSessionUser())) return <a href="/login">Sign in</a>;',
  '  return (',
  '    <form method="post" action="/api/auth/logout">',
  '      <input type="hidden" name={CSRF_FIELD} value={await csrfToken()} />',
  '      <button type="submit">Sign out</button>',
  '    </form>',
  '  );',
  '}',
];

/** README.md: where things are, what to try, and what to do before going live. */
export function readmeGuide(template: Template): string[] {
  const guide = GUIDES[template];
  return [
    '## Where things are',
    '',
    '| File | What it is |',
    '| --- | --- |',
    ...guide.files.map(([file, what]) => `| \`${file}\` | ${what} |`),
    '| `app/layout.tsx`, `app/globals.css` | The frame around every page, and its styles |',
    '| `pledge.config.ts` | Security, rate limits and what the app may access |',
    ...(guide.tryIt ? ['', '## Try it', '', ...guide.tryIt.map((line) => `- ${line}`)] : []),
    ...signInGuide(guide.signIn),
    '',
    '## Before you go live',
    '',
    ...[
      ...guide.live,
      ...(NEEDS_SECRET.has(template) ? ['Set `PLEDGE_SECRET` (32+ random characters) on the server: it signs forms and cookies.'] : []),
      'Set `siteUrl` in `pledge.config.ts` to your public address: in production, forms sent from any other address are refused.',
      'Put your own contact in `public/.well-known/security.txt`: it is not published until you do.',
      'Run `npx pledge doctor` and `npx pledge audit`: they list what is still open.',
    ].map((line) => `- [ ] ${line}`),
  ];
}

/** AGENTS.md: what a coding assistant (or a new colleague) must know to change this app safely. */
export function generateAgentsMd(template: Template, script: (name: string) => string): string {
  const html = template === 'blog';
  return [
    '# Working on this app',
    '',
    'A PledgeJS app: TypeScript, file-based routes in `app/`, rendered on the server.',
    '',
    '## Commands',
    '',
    `- \`${script('dev')}\`: development server on http://localhost:3000`,
    `- \`${script('typecheck')}\`: types, routes and links. Run it after every change.`,
    `- \`${script('lint')}\`: request input that no schema has checked, and other security rules. Fix what it reports with a schema (\`export const input\` in a page, \`Schema.parseForm(form)\` in a route, \`cookie(name, schema)\`), not with a disable comment.`,
    `- \`${script('test')}\`: starts the app and checks its pages`,
    `- \`${script('build')}\`: production build; it stops on security problems`,
    '- `npx pledge audit`: lists every escape hatch; keep the list empty',
    '',
    '## Rules',
    '',
    '- A page is `app/<path>/page.tsx`, an API route is `app/api/<path>/route.ts` with exported `GET`, `POST`, ….',
    '- Pages send no JavaScript. Code that must run in the browser goes in a `*.sprout.tsx` file' +
      (html ? ' that starts with `/** @jsxImportSource react */`; other files use the JSX of `pledgestack/html`, not React.' : '.'),
    '- Never import `pledgestack/server`, the database or a secret from a sprout.',
    '- Give every page its own `metadata.title`, one `<h1>` and a label for every form field.',
    '- Forms are plain `<form method="post">` with a CSRF field, so they work without JavaScript.',
    '- Do not turn off a protection in `pledge.config.ts` to make an error go away: the message names the fix.',
    ...(GUIDES[template].files.some(([f]) => f === 'app/lib/permissions.ts')
      ? ['- Every page and route calls `permissions.assert(…)` and passes the tenant to every query. Writes go through `action()`, which checks, validates and logs.']
      : []),
    '',
    'README.md says where things are and what is left to do before the app goes live.',
    '',
  ].join('\n');
}
