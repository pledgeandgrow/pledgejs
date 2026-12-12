/** ROADMAP-2 goal 164: `pledge qualify` lists where each `.pii()` field can flow. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { findPiiSchemas, piiFlowReport } from './pii-flow';
import { qualify, qualifyCommand } from './qualify';

const repoRoot = fileURLToPath(new URL('../../../../', import.meta.url));
const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  vi.restoreAllMocks();
  process.exitCode = undefined;
});

function app(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), 'pledge-piiflow-'));
  dirs.push(root);
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(join(root, rel, '..'), { recursive: true });
    writeFileSync(join(root, rel), text);
  }
  return root;
}

describe('goal 164: PII flow report', () => {
  it('finds .pii() fields in schema declarations', () => {
    expect(findPiiSchemas(`
      export const User = defineSchema('users', {
        id: f.id(),
        email: f.email().pii().label('Email, "work"'),
        'phone': f.string({ max: 20 }).optional().pii(),
        plan: f.enum(['free', 'pro'] as const),
      }, { ownerColumn: 'id' });
      const Plain = defineSchema('plain', { a: f.string() });
    `)).toEqual([{ name: 'User', table: 'users', piiFields: ['email', 'phone'] }]);
  });

  it('follows schemas through local imports and derived bindings to each kind of sink', () => {
    const root = app({
      'app/lib/schema.ts': `import { defineSchema, f } from '@pledgestack/kit';\nexport const Customer = defineSchema('customers', { id: f.id(), email: f.email().pii(), name: f.string().pii(), tier: f.string() });\nexport const Product = defineSchema('products', { id: f.id(), title: f.string() });\n`,
      'app/lib/app.ts': `import { createRepository } from '@pledgestack/kit';\nimport { Customer, Product } from './schema';\nexport const customers = createRepository(Customer);\nexport const products = createRepository(Product);\nexport const mailer = createMailer({});\n`,
      'app/api/customers/route.ts': `import { csvResponse, toCsv } from '@pledgestack/kit';\nimport { customers } from '../../lib/app';\nexport async function GET() {\n  const rows = await customers.list();\n  console.log('exporting', rows.length);\n  return csvResponse(toCsv(cols, rows), 'c.csv');\n}\n`,
      'app/api/signup/route.ts': `import * as lib from '../../lib/app';\nimport { createThirdPartySender } from 'pledgestack-privacy';\nconst track = createThirdPartySender(send, { destination: 'crm' });\nexport async function POST() {\n  logger.info('signup');\n  await lib.mailer.email('welcome', to, {});\n  await fetch('https://crm.example/api');\n  await auditLog.record({ action: 'x' });\n}\n`,
      'app/products/page.tsx': `import { products } from '../lib/app';\nexport default function P() { console.log(products); return null; }\n`,
      'app/lib/helpers.test.ts': `import { Customer } from './schema';\nconsole.log(Customer);\n`,
    });
    const report = piiFlowReport(join(root, 'app'), 'app');
    expect(report.fields.map((f) => f.field)).toEqual(['customers.email', 'customers.name']);
    const flows = report.flows.filter((f) => f.field === 'customers.email').map((f) => `${f.sink} ${f.via} ${f.file}:${f.line}`);
    expect(flows).toEqual([
      'analytics createThirdPartySender api/signup/route.ts:3',
      'audit auditLog.record api/signup/route.ts:8',
      'email lib.mailer.email api/signup/route.ts:6',
      'exports csvResponse api/customers/route.ts:6',
      'logs console.log api/customers/route.ts:5',
      'logs logger.info api/signup/route.ts:5',
      'network fetch api/signup/route.ts:7',
    ].map((s) => s.replace('lib.mailer.email', 'mailer.email')));
    // Products carry no PII: the products page is not a flow; tests are ignored.
    expect(report.flows.some((f) => f.file.startsWith('products/') || f.file.includes('.test.'))).toBe(false);
    // Each flow says what the framework does on that path.
    const byVia = Object.fromEntries(report.flows.map((f) => [f.via, f.protection]));
    expect(byVia['logger.info']).toMatch(/^redacted/);
    expect(byVia['console.log']).toMatch(/^not redacted/);
    expect(byVia.createThirdPartySender).toMatch(/^consent-gated/);
    expect(byVia.csvResponse).toMatch(/^included in clear/);
  });

  it('qualify evidence includes the flows for the kit fixtures (the toolkit starters)', () => {
    const ev = qualify({ dir: repoRoot, run: false });
    const byApp = Object.fromEntries(ev.piiFlows.map((r) => [r.app, r]));
    // Every starter that declares PII is reported; starters without PII are not.
    expect(Object.keys(byApp)).toEqual(expect.arrayContaining(['templates/dashboard', 'templates/ecommerce', 'templates/portal']));
    expect(ev.piiFlows.every((r) => r.fields.length > 0)).toBe(true);
    const has = (app: string, field: string, sink: string, file: string) =>
      byApp[app].flows.some((f) => f.field === field && f.sink === sink && f.file === file);
    expect(byApp['templates/dashboard'].fields.map((f) => f.field)).toContain('orders.email');
    expect(has('templates/dashboard', 'orders.email', 'exports', 'api/orders/route.ts')).toBe(true);
    expect(has('templates/dashboard', 'orders.email', 'audit', 'lib/actions.ts')).toBe(true);
    expect(has('templates/ecommerce', 'checkout.email', 'audit', 'api/checkout/route.ts')).toBe(true);
    expect(has('templates/portal', 'invites.email', 'email', 'api/invites/route.ts')).toBe(true);
    for (const r of ev.piiFlows) for (const f of r.flows) expect(f.protection.length).toBeGreaterThan(10);
  });

  it('outside the framework repo the project\'s own app/ is reported, in the printed JSON', async () => {
    const root = app({
      'docs/security.md': '| ID | Exploit class | Mechanism | Test that must fail | Status |\n| --- | --- | --- | --- | --- |\n| `x` | X | m | — | open |\n',
      'app/lib/schema.ts': `export const Lead = defineSchema('leads', { id: f.id(), phone: f.string().pii() });\n`,
      'app/api/leads/route.ts': `import { Lead } from '../../lib/schema';\nexport async function GET() { return exportResponse(Lead); }\n`,
    });
    const out: string[] = [];
    vi.spyOn(console, 'log').mockImplementation((s: string) => { out.push(s); });
    await qualifyCommand({ dir: root });
    const printed = JSON.parse(out.join('')) as { piiFlows: Array<{ app: string; flows: Array<{ field: string; sink: string }> }> };
    expect(printed.piiFlows).toEqual([expect.objectContaining({ app: 'app' })]);
    expect(printed.piiFlows[0].flows).toEqual([expect.objectContaining({ field: 'leads.phone', sink: 'exports' })]);
  });
});
