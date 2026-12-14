/**
 * Typed routes: a `definePage()` page served by the real request handler
 * gets its search params validated by its schema — repeated keys decoded,
 * invalid values replaced by the defaults, unknown keys dropped — and its
 * loader's data. Never the raw strings.
 */
import { describe, it, expect, afterEach } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type { PledgeConfig } from 'pledgestack-shared';
import { defineSearchParams, sp } from '@pledgestack/kit';
import { definePage } from 'pledgestack-client';
import { createRequestHandler } from './handler';

let dirs: string[] = [];
afterEach(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
  dirs = [];
});

const search = defineSearchParams({
  page: sp.int({ min: 1 }).default(1),
  status: sp.array(sp.enum(['open', 'paid'] as const)),
  sort: sp.enum(['created', 'total'] as const).default('created'),
});

// Components return text (this package has no React of its own); the page
// modules are loaded from a temp app directory: bridged through globals.
const g = globalThis as Record<string, unknown>;
g.__typedOrdersPage = definePage('/orders', {
  search,
  component: ({ search: s }) => `STATE${JSON.stringify(s)}END`,
});
g.__typedOrderPage = definePage('/orders/:id', {
  async loader({ params }) {
    return { id: params.id, lines: 3 };
  },
  component: ({ data }) => `DATA:${data.id}:${data.lines}`,
});

function makeApp(rsc = false): PledgeConfig {
  const root = mkdtempSync(join(tmpdir(), 'pledge-typed-page-'));
  dirs.push(root);
  writeFileSync(join(root, 'package.json'), JSON.stringify({ type: 'module' }));
  const page = (dir: string, global: string) => {
    mkdirSync(join(root, 'app', dir), { recursive: true });
    writeFileSync(join(root, 'app', dir, 'page.tsx'), `export default globalThis.${global};`);
    mkdirSync(join(root, '.pledge', 'server', dir), { recursive: true });
    writeFileSync(join(root, '.pledge', 'server', dir, 'page.js'), `export default globalThis.${global};`);
  };
  page('orders', '__typedOrdersPage');
  page(join('orders', '[id]'), '__typedOrderPage');
  return {
    rootDir: root, appDir: 'app', publicDir: 'public', outDir: '.pledge', defaultRuntime: 'node',
    rsc, tailwind: false, output: 'standalone', rateLimit: false,
  } as unknown as PledgeConfig;
}

function get(path: string) {
  return { url: new URL(`http://localhost:3000${path}`), method: 'GET', headers: { host: 'localhost:3000' } };
}

/** The page's JSON as rendered (React escapes the quotes). */
function state(body: unknown): unknown {
  const m = /STATE(.*?)END/.exec(String(body));
  if (!m) throw new Error(`no state in ${String(body).slice(0, 500)}`);
  return JSON.parse(m[1].replace(/&quot;/g, '"'));
}

describe.each([false, true])('typed pages through the request handler (rsc: %s)', (rsc) => {
  it('decodes repeated keys and typed values from the request', async () => {
    const { handler } = createRequestHandler({ config: makeApp(rsc), isDev: false });
    const res = await handler(get('/orders?page=3&status=open&status=paid&sort=total'));
    expect(res.status).toBe(200);
    expect(state(res.body)).toEqual({ page: 3, status: ['open', 'paid'], sort: 'total' });
  });

  it('invalid values become the defaults, unknown keys are dropped (defined behaviour, no error)', async () => {
    const { handler } = createRequestHandler({ config: makeApp(rsc), isDev: false });
    const res = await handler(get('/orders?page=-4&status=refunded&status=paid&sort=%3Cscript%3E&admin=1&__proto__=x'));
    expect(res.status).toBe(200);
    expect(state(res.body)).toEqual({ page: 1, status: ['paid'], sort: 'created' });
    expect(String(res.body)).not.toContain('<script>');
  });

  it('runs the loader on the server and renders its data', async () => {
    const { handler } = createRequestHandler({ config: makeApp(rsc), isDev: false });
    const res = await handler(get('/orders/o-42'));
    expect(res.status).toBe(200);
    expect(String(res.body)).toContain('DATA:o-42:3');
  });
});
