/** The parts of README.md and AGENTS.md that differ per starter. */
import type { Template } from './index.js';

interface Guide {
  /** File or folder → what it is for. */
  files: [string, string][];
  /** Things to try in development. */
  tryIt?: string[];
  /** What to do before the app goes live, besides what every app needs. */
  live: string[];
}

const SIGN_IN =
  'Add real sign-in with `npx pledge add auth`, then return your user from `app/lib/app.ts`. The demo session works in development only: in production these pages answer 401 until you do this.';
const DATABASE = 'Set `SQLITE_PATH` to a file on a disk that is kept and backed up, or switch `app/lib/app.ts` to Postgres. Without it all data is in memory and gone after a restart.';
const AUDIT = 'Give the audit log a durable sink in `app/lib/app.ts` (such as `jsonlAuditSink` from `pledgestack/kit`): it is in memory too.';
const REMOVE_DEMO = 'Delete the demo switch: `app/DemoBar.tsx`, its use in `app/layout.tsx` and `app/api/demo-session/`.';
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
      ['app/lib/session.ts', 'How sessions are kept: how long, and where'],
      ['app/api/session/route.ts', 'Issue, check and revoke a session (issuing works in development only)'],
    ],
    live: [
      CONTENT + ' The product, its plans and its prices are made up.',
      'Set `PLEDGE_SESSION_SECRET` (32+ random characters).',
      'Replace the demo `POST /api/session` with real sign-in: `npx pledge add auth`.',
    ],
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
  },
  ecommerce: {
    files: [
      ['app/lib/schema.ts', 'Products and orders'],
      ['app/lib/cart.ts', 'The cart cookie; prices always come from the database'],
      ['app/lib/payments.ts', 'The payment provider: test mode until you connect yours'],
      ['app/api/webhooks/payments/route.ts', 'Where the provider confirms payments and refunds'],
      ['app/lib/permissions.ts', 'What customers, staff and admins may do'],
    ],
    tryIt: [
      'Buy something: the test checkout takes no money.',
      'Switch the demo role to admin at the bottom of the page, change a stock level and refund your order.',
    ],
    live: [
      'Connect a payment provider in `app/lib/payments.ts` and set `PAYMENTS_WEBHOOK_SECRET` to the one it gives you. The test checkout refuses to run in production.',
      SIGN_IN.replace('in production these pages answer 401', 'in production `/admin` answers 403'),
      DATABASE,
      AUDIT,
      REMOVE_DEMO,
      'Add your terms, privacy and contact pages, and send order confirmations by email.',
    ],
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
      'Set `DOWNLOAD_URL_SECRET` (32+ random characters), `UPLOAD_DIR` and `PUBLIC_URL`.',
      'Send real email: replace `devInbox()` in `app/lib/app.ts` with `smtpTransport(…)`.',
      AUDIT,
      REMOVE_DEMO,
    ],
  },
  admin: {
    files: [
      ['app/lib/permissions.ts', 'Roles and what each may do'],
      ['app/lib/schema.ts', 'Users, tenants and settings'],
      ['app/lib/app.ts', 'Database, session, jobs, feature flags and notifications'],
      ['app/SignupsChart.sprout.tsx', 'The only code that runs in the browser'],
    ],
    tryIt: [
      'Switch the demo role at the top of the page: managers may change roles but cannot make anyone an admin.',
      'Open `/dev/emails` to see every email template with sample data.',
    ],
    live: [SIGN_IN, DATABASE, AUDIT, 'Run the job queue in a worker, with `sqlJobBackend(db)` instead of memory.', REMOVE_DEMO],
  },
};

const NEEDS_SECRET: ReadonlySet<Template> = new Set(['saas', 'dashboard', 'ecommerce', 'portal', 'admin']);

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
    '',
    '## Before you go live',
    '',
    ...[
      ...guide.live,
      ...(NEEDS_SECRET.has(template) ? ['Set `PLEDGE_SECRET` (32+ random characters) on the server: it signs forms and cookies.'] : []),
      'Set `siteUrl` in `pledge.config.ts` to your public address.',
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
    'A PledgeStack app: TypeScript, file-based routes in `app/`, rendered on the server.',
    '',
    '## Commands',
    '',
    `- \`${script('dev')}\`: development server on http://localhost:3000`,
    `- \`${script('typecheck')}\`: types, routes and links. Run it after every change.`,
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
