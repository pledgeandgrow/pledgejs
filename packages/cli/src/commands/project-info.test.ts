/** `pledge routes`, `pledge support`, the launch checks of `pledge doctor`, and the config file's typos. */
import { homedir } from 'node:os';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { validateConfig, unknownConfigKeys } from 'pledgestack-shared';
import { testApp, type TestApp } from '../../../../test/app';
import { loadConfig } from '../config-loader';
import { parseJsonc } from '../jsonc';
import { runDoctorChecks, type Diagnostic } from './doctor';
import { checkLaunch, checkNodeVersion } from './doctor-launch';
import { formatRoutes, listRoutes } from './routes';
import { supportInfo } from './support';
import { syncAliasesCommand } from './sync-aliases';

const apps: TestApp[] = [];
const make = (...args: Parameters<typeof testApp>) => { const a = testApp(...args); apps.push(a); return a; };
afterEach(() => { for (const a of apps.splice(0)) a.remove(); vi.restoreAllMocks(); });

describe('pledge routes', () => {
  it('lists pages, API methods and layouts with their files', async () => {
    const app = make({
      'app/layout.tsx': '', 'app/page.tsx': '', 'app/(shop)/items/[item-id]/page.tsx': '', 'app/docs/[...path]/page.tsx': '',
      'app/api/orders/route.ts': 'export async function GET() {}\nexport const POST = 1;\nconst x = 1; export { x as DELETE };',
    });
    const { routes } = await listRoutes(app.config);
    expect(routes).toEqual([
      { kind: 'page', path: '/', params: [], file: 'app/page.tsx' },
      { kind: 'page', path: '/docs/[...path]', params: ['path'], file: 'app/docs/[...path]/page.tsx' },
      { kind: 'page', path: '/items/[item-id]', params: ['item-id'], file: 'app/(shop)/items/[item-id]/page.tsx' },
      { kind: 'api', path: '/api/orders', methods: ['GET', 'POST', 'DELETE'], params: [], file: 'app/api/orders/route.ts' },
      { kind: 'layout', path: '/', params: [], file: 'app/layout.tsx' },
    ]);
    expect(formatRoutes(routes).join('\n')).toMatch(/API routes \(1\)\n {4}\/api\/orders\s+GET POST DELETE {2}app\/api/);
  });
});

describe('pledge support', () => {
  it('holds versions and the shape of the config, never its values, paths or names', async () => {
    const app = make({ 'app/page.tsx': '' }, { siteUrl: 'https://secret-client.example', session: { secret: 'hunter2hunter2' }, trustedProxies: ['10.1.2.3'], csrf: true });
    const text = JSON.stringify(await supportInfo(app.config));
    for (const secret of ['secret-client', 'hunter2', '10.1.2.3', app.root, homedir(), JSON.stringify(homedir()).slice(1, -1)]) expect(text).not.toContain(secret);
    const info = JSON.parse(text) as Record<string, Record<string, unknown>>;
    expect(info.versions.node).toBe(process.versions.node);
    expect(info.config).toMatchObject({ siteUrl: 'string', session: { secret: 'string' }, trustedProxies: 'list of 1', csrf: true });
    expect(info.app).toMatchObject({ pages: 1, apiRoutes: 0 });
  });
});

describe('pledge doctor', () => {
  const at = (day: string, version: string) => { const d: Diagnostic[] = []; checkNodeVersion(d, version, new Date(day)); return d[0]; };
  it('says when the Node version stops getting security fixes', () => {
    expect(at('2026-12-23', '20.11.0')).toMatchObject({ level: 'warning', message: expect.stringContaining('2026-04-30') as string });
    expect(at('2027-03-01', '22.1.0').level).toBe('info');
    expect(at('2026-12-23', '24.10.0').level).toBe('ok');
    expect(at('2026-12-23', '99.0.0').level).toBe('ok');
  });

  it('lists what a site lacks before launch, and nothing when it is complete', () => {
    const bad: Diagnostic[] = [];
    checkLaunch(make({ 'app/page.tsx': '' }, { siteUrl: 'http://localhost:3000' }).config, bad);
    expect(bad.map((d) => d.message).join('\n')).toMatch(/not a public address[\s\S]*No favicon[\s\S]*do not exist[\s\S]*whole app[\s\S]*No security contact/);
    const good: Diagnostic[] = [];
    checkLaunch(make({
      'app/not-found.tsx': '', 'app/global-error.tsx': '', 'public/favicon.svg': '<svg/>',
      'public/.well-known/security.txt': 'Contact: mailto:security@acme.com\nExpires: 2999-01-01T00:00:00Z\n',
    }, { siteUrl: 'https://www.acme.com' }).config, good);
    expect(good.filter((d) => d.level !== 'ok')).toEqual([]);
  });

  it('reads a tsconfig.json with comments and trailing commas', async () => {
    const app = make({ 'app/page.tsx': '', 'tsconfig.json': '{\n  // made by tsc --init\n  "compilerOptions": { "jsx": "react-jsx", /* x */ "baseUrl": "http://a//b", },\n}' });
    expect((await runDoctorChecks(app.config)).filter((d) => d.category === 'TypeScript').map((d) => d.level)).toEqual(['ok']);
    expect(parseJsonc('{"a":"// no, \\" /* x */ ,}",}')).toEqual({ a: '// no, " /* x */ ,}' });
  });

  it('an app of HTML pages does not need React', async () => {
    const app = make({ 'app/page.tsx': '' });
    const about = (d: Diagnostic[]) => d.some((x) => x.message.includes('react/react-dom'));
    expect(about(await runDoctorChecks(app.config))).toBe(false);
    expect(about(await runDoctorChecks({ ...app.config, render: 'react' }))).toBe(true);
  });
});

describe('aliases and a commented tsconfig.json', () => {
  it('are printed for the user to add, and the comments stay', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const text = '{ // keep me\n "compilerOptions": {} }';
    const app = make({ 'tsconfig.json': text }, { alias: { '@/app/*': 'app/*' } });
    await syncAliasesCommand(app.config);
    expect((await import('node:fs')).readFileSync(`${app.root}/tsconfig.json`, 'utf8')).toBe(text);
    expect(log.mock.calls.flat().join('\n')).toContain('"@/app/*": ["./app/*"]');
  });
});

describe('the config file', () => {
  it('a setting that does not exist is mentioned with the one it resembles', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const app = make({ 'pledge.config.mjs': "export default { siteURL: 'https://a.test', csrf: true, i18n: undefined };" });
    await loadConfig(app.root);
    expect(warn.mock.calls.flat()).toEqual(['  ⚠ pledge.config: "siteURL" is not a setting, so it does nothing. Did you mean "siteUrl"?']);
    expect(unknownConfigKeys(app.config)).toEqual([]);
  });
  it('a redirect loop, a bad crawler policy and a bad switch stop the start', () => {
    const app = make({});
    const errors = validateConfig({ ...app.config, redirects: [{ from: '/a', to: '/a' }], aiCrawlers: 'maybe', indexable: 'no' } as never).join('\n');
    expect(errors).toMatch(/leads back to itself[\s\S]*aiCrawlers[\s\S]*indexable/);
  });
});
