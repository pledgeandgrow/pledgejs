/** `pledge privacy`: the generated privacy manifest. */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildPrivacyManifest, findSchemas, privacyCommand, renderPrivacyManifestMarkdown, routeCapabilities } from './privacy-manifest';

let root: string;
const write = (path: string, text: string) => {
  mkdirSync(join(root, path, '..'), { recursive: true });
  writeFileSync(join(root, path), text);
};

const SCHEMA = `
import { defineSchema, f } from '@pledgestack/kit';
export const Customer = defineSchema('customers', {
  id: f.id(),
  name: f.string({ max: 120 }),
  email: f.email().pii().optional().retain('2y').purpose('account', 'billing'),
  iban: f.string().encrypted().optional().retain("90d").purpose('billing'),
  notes: f.text().pii().optional(),
  created_at: f.date(),
}, { tenantColumn: 'tenant_id', ownerColumn: 'user_id', retentionColumn: 'created_at' });
export const Country = defineSchema('countries', { id: f.id(), name: f.string() });
`;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'pledge-privacy-'));
  write('app/lib/schema.ts', SCHEMA);
  write('app/api/pay/route.ts', `export const capabilities = ['db', 'net:api.stripe.com'] as const;\nexport async function POST() { return new Response('ok'); }\n`);
  write('app/lib/mail.ts', `import { Customer } from './schema';\nexport function hello() { console.log(Customer); }\n`);
});
afterEach(() => { rmSync(root, { recursive: true, force: true }); vi.restoreAllMocks(); process.exitCode = undefined; });

describe('privacy manifest', () => {
  it('reads schemas: personal fields with retention, purposes and encryption', () => {
    const [customers, countries] = findSchemas(SCHEMA, 'app/lib/schema.ts');
    expect(customers.schema).toEqual({ table: 'customers', file: 'app/lib/schema.ts', tenantColumn: 'tenant_id', ownerColumn: 'user_id', retentionColumn: 'created_at', personalFields: 3, totalFields: 6 });
    expect(customers.fields.map(({ file: _f, table: _t, name: _n, ...rest }) => rest)).toEqual([
      { field: 'customers.email', kind: 'email', encrypted: false, retain: '2y', purposes: ['account', 'billing'] },
      { field: 'customers.iban', kind: 'string', encrypted: true, retain: '90d', purposes: ['billing'] },
      { field: 'customers.notes', kind: 'text', encrypted: false, retain: null, purposes: null },
    ]);
    expect(countries.schema).toMatchObject({ table: 'countries', personalFields: 0, tenantColumn: null });
    expect(routeCapabilities(`export const capabilities = ['db', "net:a.example"] as const;`)).toEqual(['db', 'net:a.example']);
  });

  it('lists every host the app may contact, with where each grant comes from', () => {
    const m = buildPrivacyManifest({
      rootDir: root, security: 'strict',
      capabilities: { defaultApp: ['db', 'env', 'net:API.Stripe.com'], packages: { 'some-sdk': ['net:telemetry.example'] } },
      egress: { allow: ['hooks.example'], enforce: true },
    });
    expect(m.network).toEqual({
      unrestricted: false, enforced: true,
      hosts: [
        { host: 'api.stripe.com', grantedBy: ['app/api/pay/route.ts', 'capabilities.defaultApp'] },
        { host: 'hooks.example', grantedBy: ['egress.allow'] },
        { host: 'telemetry.example', grantedBy: ['capabilities.packages["some-sdk"]'] },
      ],
    });
    expect(m.findings.map((f) => f.code)).toEqual(['no-retention', 'no-purpose']);
    expect(m.findings.every((f) => f.message.includes('customers.notes'))).toBe(true);
    expect(m.schemas.map((s) => s.table)).toEqual(['countries', 'customers']);
    expect(m.settings).toEqual({ security: 'strict', analytics: 'off', fullIpLogging: false, globalPrivacyControl: 'honoured' });
  });

  it('says so when the network is not restricted: the standard default grants bare "net"', () => {
    const m = buildPrivacyManifest({ rootDir: root });
    expect(m.network.unrestricted).toBe(true);
    expect(m.network.enforced).toBe(false);
    expect(m.findings[0]).toMatchObject({ level: 'error', code: 'unrestricted-network' });
    expect(m.findings[0].message).toContain('capabilities.defaultApp (default)');
    expect(buildPrivacyManifest({ rootDir: root, capabilities: { defaultApp: ['db'] }, unsafe: { egress: false } } as never).findings[0].message).toMatch(/unsafe\.egress/);
  });

  it('includes where personal fields can flow, and flags weaker settings', () => {
    const m = buildPrivacyManifest({ rootDir: root, capabilities: { defaultApp: ['db'] }, privacy: { fullIpLogging: true, honorGpc: false, analytics: {} } } as never);
    expect(m.flows).toContainEqual(expect.objectContaining({ field: 'customers.email', sink: 'logs', file: 'lib/mail.ts' }));
    expect(m.findings.map((f) => f.code)).toEqual(expect.arrayContaining(['full-ip-logging', 'gpc-off']));
    expect(m.settings).toMatchObject({ analytics: 'configured', fullIpLogging: true, globalPrivacyControl: 'ignored' });
  });

  it('is deterministic and has no timestamps, so it can be committed and diffed', () => {
    const cfg = { rootDir: root, capabilities: { defaultApp: ['db', 'net:b.example', 'net:a.example'] } };
    expect(JSON.stringify(buildPrivacyManifest(cfg))).toBe(JSON.stringify(buildPrivacyManifest(cfg)));
    expect(buildPrivacyManifest(cfg).network.hosts.map((h) => h.host)).toEqual(['a.example', 'api.stripe.com', 'b.example']);
    expect(JSON.stringify(buildPrivacyManifest(cfg))).not.toContain(root.replace(/\\/g, '/'));
  });

  it('renders a readable page and escapes table cells', () => {
    const md = renderPrivacyManifestMarkdown(buildPrivacyManifest({ rootDir: root, security: 'strict', capabilities: { defaultApp: ['db', 'net:api.stripe.com'] } }));
    expect(md).toContain('| `customers.email` | email | no | 2y | account, billing | `app/lib/schema.ts` |');
    expect(md).toContain('| `customers.iban` | string | yes | 90d | billing |');
    expect(md).toContain('| `customers.notes` | text | no | until deleted | not limited |');
    expect(md).toContain('Outbound requests to any other host are refused at run time.');
    expect(md).toContain('| `api.stripe.com` |');
    expect(md).toContain('Read 2 schema(s).');
    const empty = renderPrivacyManifestMarkdown(buildPrivacyManifest({ rootDir: join(root, 'nowhere'), capabilities: { defaultApp: [] } }));
    expect(empty).toContain('No outbound host: the app contacts nobody.');
    expect(empty).toContain('None found.');
  });

  it('the command writes .pledge/privacy-manifest.json, and --check fails on gaps', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    await privacyCommand({ rootDir: root, outDir: '.pledge', capabilities: { defaultApp: ['db'] } }, { check: true });
    const written = JSON.parse(readFileSync(join(root, '.pledge', 'privacy-manifest.json'), 'utf8'));
    expect(written.manifestVersion).toBe(1);
    expect(written.personalData).toHaveLength(3);
    expect(process.exitCode).toBe(1);
    expect(err.mock.calls.flat().join('\n')).toMatch(/no-retention: customers\.notes/);

    process.exitCode = undefined;
    write('app/lib/schema.ts', SCHEMA.replace("notes: f.text().pii().optional(),", "notes: f.text().pii().optional().retain('30d').purpose('support'),"));
    await privacyCommand({ rootDir: root, outDir: '.pledge', capabilities: { defaultApp: ['db'] } }, { check: true, markdown: true, output: 'PRIVACY.md' });
    expect(process.exitCode).toBeUndefined();
    expect(readFileSync(join(root, 'PRIVACY.md'), 'utf8')).toContain('# Privacy manifest');
  });
});
