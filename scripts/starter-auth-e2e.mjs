#!/usr/bin/env node
/**
 * From the demo session to real accounts, as each starter's README says.
 *
 * Follows the section "Real sign-in" of the generated README.md for every
 * starter that has one: runs its commands, applies its code, removes the
 * demo as its go-live list says. Then it type-checks and builds the app, and
 * uses it in production with two accounts of different tenants: `pledge start`
 * in its sandbox, with the database and the uploads on disk. After a restart
 * everything must still be there.
 *
 *   PLEDGEPACK_BINARY=… node scripts/starter-auth-e2e.mjs [starter …] [--keep]
 */
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { buildStarter, cleanup, fail, pledge, requireBuiltWorkspace, ROOT, scaffoldStarter, withServer } from './starter-fixture.mjs';
import { applyReplace, client, hiddenFields, signIn } from './tutorial-e2e.mjs';

const keep = process.argv.includes('--keep');
const PORT = Number(process.env.STARTER_AUTH_E2E_PORT ?? 4193);

const ok = (what, passed, detail = '') => {
  console.log(`  ${passed ? '✓' : '✗'} ${what}`);
  if (!passed) fail(`${what}: ${detail}`);
};
async function open(c, path, status, contains = [], without = []) {
  const res = await c.get(path);
  const html = await res.text();
  const wrong = [...contains.filter((t) => !html.includes(t)).map((t) => `no "${t}"`), ...without.filter((t) => html.includes(t)).map((t) => `has "${t}"`)];
  ok(`${path} → ${status}`, res.status === status && wrong.length === 0, `status ${res.status}, ${wrong.join(', ')}\n${html.slice(0, 1500)}`);
  return html;
}
/** Sends the form of a page that posts to `action`. */
async function submit(c, path, action, fields) {
  const res = await c.post(action, { ...hiddenFields(await (await c.get(path)).text(), action), ...fields });
  ok(`POST ${action} from ${path}`, res.status === 303 && !/error/.test(res.headers.get('location') ?? ''), `status ${res.status} ${res.headers.get('location')}\n${(await res.text()).slice(0, 600)}`);
}

/** What is still there after a restart. `kept` is what the check of the same starter returned. */
const AFTER_RESTART = {
  async saas({ first }) {
    await open(first, '/members', 200, ['admin of main']);
  },
  async dashboard({ first }) {
    await open(first, '/orders', 200, ['Grace Hopper']);
  },
  async ecommerce({ anon }) {
    await open(anon, '/', 200, ['Oak Table']);
  },
  async portal({ first, kept }) {
    await open(first, kept.project, 200, ['Übersicht.png']);
    const file = await first.get(kept.link);
    ok('the uploaded file is still there', file.status === 200 && (await file.arrayBuffer()).byteLength === 2 * 1024 * 1024 + 8, `status ${file.status}`);
  },
  async admin({ first, signedIn, kept }) {
    await open(first, '/tenants', 200, ['Globex']);
    // Moved to another tenant while signed in as a member of the old one.
    const moved = await signedIn('boss@globex.example', kept.password);
    await open(moved, '/', 200, ['Members'], ['Failed jobs']);
    await open(moved, '/settings', 403);
  },
};

/** What the first account and one of another tenant see. `account(email, role, tenant)` creates one more. */
const CHECKS = {
  async saas({ first }) {
    await open(first, '/members', 200, ['admin of main']);
  },
  async dashboard({ first, anon, account }) {
    await open(anon, '/orders', 401);
    await open(first, '/orders', 200, ['There are no orders yet']);
    await submit(first, '/orders/new', '/api/orders', { customer: 'Grace Hopper', email: 'grace@example.com', total: '12.50' });
    await open(first, '/orders', 200, ['Grace Hopper', '>you@example.com<'], ['Anna Liu']);
    // The log holds the id of the account; the page shows whose it is.
    await open(first, '/audit', 200, ['<td>you@example.com</td>', 'orders.create']);
    const viewer = await account('viewer@example.com', 'viewer', 'main');
    await open(viewer, '/orders', 200, ['Grace Hopper']);
    await open(viewer, '/orders/new', 403);
    await open(await account('other@example.com', 'admin', 'other'), '/orders', 200, ['There are no orders yet'], ['Grace Hopper']);
  },
  async ecommerce({ first, anon, account }) {
    await open(anon, '/', 200, ['nothing for sale yet'], ['Desk Lamp']);
    await open(anon, '/admin/products', 403);
    await open(first, '/', 200, ['Add the first product']);
    await submit(first, '/admin/products/new', '/api/products', { name: 'Oak Table', category: 'home', price: '89.50', stock: '4' });
    await open(anon, '/', 200, ['Oak Table']);
    await open(await account('staff@example.com', 'staff', 'shop'), '/admin/products', 200, ['Oak Table']);
  },
  async portal({ first, anon, account }) {
    await open(anon, '/projects', 401);
    await open(first, '/projects', 200, [], ['Website relaunch']);
    await submit(first, '/projects', '/api/projects', { name: 'New website', status: 'active' });
    const project = /href="(\/projects\/[^"/]+)"/.exec(await open(first, '/projects', 200, ['New website']))[1];
    const upload = async (name, megabytes) => {
      const form = new FormData();
      form.set('_csrf', hiddenFields(await (await first.get(project)).text(), `/api${project}/files`)._csrf);
      form.set('file', new File([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(megabytes * 1024 * 1024)], name, { type: 'image/png' }));
      return first.send(`/api${project}/files`, form);
    };
    ok('a file of 2 MB is accepted', (await upload('Übersicht.png', 2)).status === 303);
    const link = /href="(\/files\/[^"]+)"/.exec(await open(first, project, 200, ['Übersicht.png', 'The file was uploaded']))[1].replaceAll('&amp;', '&');
    ok('its link opens nothing for a visitor', (await anon.get(link)).status === 403);
    const file = await first.get(link);
    ok('it is downloaded under its own name', file.status === 200 && /filename\*=UTF-8''%C3%9Cbersicht\.png/.test(file.headers.get('content-disposition')), `${file.status} ${file.headers.get('content-disposition')}`);
    ok('a file of 10.5 MB is refused', (await upload('large.png', 10.5)).status === 303);
    await open(first, project, 200, ['This file is larger than 10 MB']);
    const globex = await account('globex@example.com', 'client_admin', 'globex');
    await open(globex, '/projects', 200, [], ['New website']);
    ok('nor for another customer', (await globex.get(link)).status === 403);
    await open(globex, project, 404);
    return { project, link };
  },
  async admin({ first, anon, account, createUser }) {
    await open(anon, '/', 401);
    await open(first, '/', 200, ['Tenants', 'Failed jobs']);
    await open(first, '/users', 200, ['you@example.com'], ['Ada Lovelace']);
    await submit(first, '/tenants', '/api/tenants', { name: 'Globex', plan: 'free' });
    const tenant = /<code>([^<]+)<\/code>/.exec(await open(first, '/tenants', 200, ['Globex']))[1];
    const customer = await account('boss@globex.example', 'admin', tenant);
    await open(customer, '/users', 200, ['boss@globex.example'], ['you@example.com']);
    await open(customer, '/', 200, ['Members'], ['Failed jobs', 'href="/tenants"', 'href="/jobs"']);
    for (const path of ['/tenants', '/jobs']) await open(customer, path, 403, [], ['Globex']);
    const form = hiddenFields(await (await customer.get('/settings')).text(), '/api/settings');
    const created = await customer.post('/api/tenants', { _csrf: form._csrf, name: 'Initech', plan: 'free' }, { accept: 'application/json' });
    ok('a customer cannot create a tenant', created.status === 403, `status ${created.status}`);
    // The members table decides the role from now on, not the account.
    await open(first, '/jobs', 200, [], ['Retry job']);
    return { password: createUser('boss@globex.example', 'viewer', 'acme') };
  },
};

/** The section of README.md, taken apart into what the reader does. */
function signInSteps(readme) {
  const section = readme.split('\n## Real sign-in\n')[1]?.split('\n## ')[0];
  if (!section) return null;
  const blocks = [...section.matchAll(/```(\w+)\n([\s\S]*?)```/g)].map(([, lang, code]) => ({ lang, code }));
  const of = (lang) => blocks.filter((b) => b.lang === lang).map((b) => b.code);
  return { commands: of('bash').flatMap((c) => c.trim().split('\n')), env: of('ini')[0], config: of('js')[0], code: of('ts')[0], accountBar: of('tsx')[0] };
}

function typecheck(dir) {
  mkdirSync(join(dir, 'node_modules/@types'), { recursive: true });
  for (const t of ['react', 'react-dom', 'node']) {
    const at = join(dir, 'node_modules/@types', t);
    if (!existsSync(at)) symlinkSync(realpathSync(join(ROOT, 'node_modules/@types', t)), at, 'junction');
  }
  const r = spawnSync(process.execPath, [join(ROOT, 'node_modules/typescript/bin/tsc'), '--noEmit', '-p', '.'], { cwd: dir, encoding: 'utf8' });
  ok('the types are right', r.status === 0, r.stdout);
}

async function check(template, readme) {
  const steps = signInSteps(readme);
  const dir = await scaffoldStarter(template);
  try {
    const edit = (file, change) => {
      const before = readFileSync(join(dir, file), 'utf8');
      const after = change(before);
      if (after === before) fail(`nothing to change in ${file}`);
      writeFileSync(join(dir, file), after);
    };
    const known = new Set();
    const createUser = (...args) => {
      const r = spawnSync(process.execPath, ['tools/create-user.mjs', ...args], { cwd: dir, encoding: 'utf8' });
      const password = /password: (\S+)/.exec(r.stdout)?.[1];
      ok(`create-user ${args.join(' ')}`, r.status === 0 && password, `${r.stdout}${r.stderr}`);
      ok('  it says when a restart is needed', known.has(args[0]) === /restart the app now/.test(r.stdout), r.stdout);
      known.add(args[0]);
      return password;
    };
    const [add, create] = steps.commands;
    const added = pledge(dir, add.split(' ').slice(2));
    ok(add, added.status === 0);
    // Only an app that may not write in data/ yet is told so, by the command and by the README.
    ok('the command names the missing grant', /add 'fs:write:\.\/data'/.test(added.stdout) === Boolean(steps.config), added.stdout);
    if (steps.config) edit('pledge.config.ts', (s) => s.replace("capabilities: { defaultApp: ['db', 'env'] },", steps.config.trim()));
    writeFileSync(join(dir, '.env'), steps.env.replace(/<32[^>]*>/, randomBytes(32).toString('hex')));
    const [email, ...rest] = create.split(' ').slice(2);
    const password = createUser(email, ...rest);
    if (steps.code) {
      edit('app/lib/app.ts', (s) => applyReplace(s, steps.code));
      writeFileSync(join(dir, 'app/AccountBar.tsx'), steps.accountBar);
      edit('app/layout.tsx', (s) => s.replace(/<DemoBar [^>]*\/>/, '<AccountBar />').replace(/\{user && (<AccountBar \/>)\}/, '$1').replace("import { DemoBar } from './DemoBar';", "import { AccountBar } from './AccountBar';"));
      for (const f of ['app/DemoBar.tsx', 'app/api/demo-session']) rmSync(join(dir, f), { recursive: true });
    } else {
      rmSync(join(dir, 'app/api/session'), { recursive: true });
      mkdirSync(join(dir, 'app/members'));
      writeFileSync(join(dir, 'app/members/page.tsx'), "import { getSessionUser } from '../lib/session';\nexport default async function Members() {\n  const user = await getSessionUser();\n  return <h1>{user ? `${user.role} of ${user.tenantId}` : 'nobody'}</h1>;\n}\n");
    }
    typecheck(dir);
    buildStarter(dir);
    const env = template === 'portal'
      ? { DOWNLOAD_URL_SECRET: randomBytes(32).toString('hex'), PUBLIC_URL: 'https://portal.example', PLEDGE_MAX_BODY_SIZE: /PLEDGE_MAX_BODY_SIZE=(\d+)/.exec(readme)[1] }
      : {};
    const people = (base) => {
      const visitor = () => {
        const c = client(base);
        return Object.assign(c, {
          send: async (path, body) => {
            const res = await fetch(new URL(path, base), { method: 'POST', body, redirect: 'manual', headers: { cookie: [...c.jar].map(([k, v]) => `${k}=${v}`).join('; '), origin: base, accept: 'text/html' } });
            for (const line of res.headers.getSetCookie()) { const [k, ...v] = line.split(';')[0].split('='); c.jar.set(k, v.join('=')); }
            return res;
          },
        });
      };
      const signedIn = async (who, pw) => {
        const c = visitor();
        await signIn(c, who, pw);
        return c;
      };
      return { visitor, signedIn };
    };
    let kept;
    await withServer(dir, PORT, env, async (base) => {
      const { visitor, signedIn } = people(base);
      const login = await (await visitor().get('/login')).text();
      ok('the sign-in page has one main area and one heading', login.match(/<main[\s>]/g)?.length === 1 && login.match(/<h1[\s>]/g)?.length === 1);
      // Typed with a capital: still the same account.
      const first = await signedIn(email.replace(/^./, (c) => c.toUpperCase()), password);
      kept = await CHECKS[template]({ first, anon: visitor(), createUser, account: async (who, role, tenant) => signedIn(who, createUser(who, role, tenant)) });
      if (steps.code) {
        const res = await first.post('/api/auth/logout', hiddenFields(await (await first.get('/')).text(), '/api/auth/logout'));
        ok('sign out', res.status === 303 && ![...first.jar.keys()].some((k) => /pledge_session$/.test(k)), `status ${res.status}`);
      }
    });
    // A new release lies in another folder; the data stays where it is.
    if (template === 'dashboard') ok('pledge build --release', pledge(dir, ['build', '--release'], { NODE_ENV: 'production' }).status === 0);
    console.log('  restart');
    await withServer(dir, PORT, env, async (base) => {
      const { visitor, signedIn } = people(base);
      await AFTER_RESTART[template]({ first: await signedIn(email, password), anon: visitor(), signedIn, kept });
    });
  } finally {
    cleanup(dir, keep);
  }
}

requireBuiltWorkspace();
const { generateReadme } = await import(pathToFileURL(join(ROOT, 'packages/create-pledge-app/dist/index.js')).href);
const only = process.argv.slice(2).filter((a) => !a.startsWith('--'));
const failed = [];
for (const template of readdirSync(join(ROOT, 'packages/create-pledge-app/templates')).filter((t) => !t.startsWith('.'))) {
  if (only.length && !only.includes(template)) continue;
  const readme = generateReadme(`${template}-e2e`, template, 'npm');
  if (!signInSteps(readme)) continue;
  console.log(`\n${template}`);
  // One after the other: a failure does not hide the next.
  await check(template, readme).catch((e) => { failed.push(template); console.error(`  ${e?.message ?? e}`); });
}
console.log(failed.length ? `\nstarter-auth-e2e: ${failed.join(', ')} failed` : '\nstarter-auth-e2e: ok');
process.exit(failed.length ? 1 : 0);
