import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { testApp, type TestApp } from '../../../../test/app';
import { vercelConfig, vercelHosts } from '../vercel-function';
import { buildVercelOutput } from './vercel-output';

let app: TestApp;
beforeEach(() => vi.stubEnv('PLEDGE_SECRET', 'x'.repeat(40)));
afterEach(() => { app?.remove(); vi.unstubAllEnvs(); });

const pkg = (name: string, version: string, more: object = {}) => JSON.stringify({ name, version, ...more });
const FILES = {
  'package.json': pkg('shop', '1.0.0', { dependencies: { a: '1', b: '1', pledgepack: '1', pledgestack: '1' }, devDependencies: { tool: '1' }, optionalDependencies: { 'native-linux': '1', 'native-win': '1' } }),
  '.env.example': 'PLEDGE_SECRET=\n# PLEDGE_SESSION_SECRET=\n# a note = no name\n', 'app/page.tsx': '', 'app/api/pay/route.ts': '', 'app/lib/.env.local': 'X=1',
  '.env': 'SECRET=1', '.env.production': 'SECRET=1', 'cert.pem': 'key', 'notes.md': 'x', 'data/app.db': 'rows', 'content/post.json': '{}',
  '.pledge/server/page.js': 'export default 1', '.pledge/server/page.js.map': '{}', '.pledge/static/index.html': 'x',
  '.pledge/client/route.0a1b2c3d.js': 'route', '.pledge/client/route.0a1b2c3d.js.br': 'br',
  '.pledge/public/logo.png': 'png', '.pledge/public/a b.txt': 'txt', '.pledge/public/drawing.svg': '<svg/>', '.pledge/public/old.html': '<p>', '.pledge/public/.well-known/security.txt': 'x',
  'node_modules/pledgestack/package.json': pkg('pledgestack', '1.0.0'), 'node_modules/pledgepack/package.json': pkg('pledgepack', '1.0.0'), 'node_modules/tool/package.json': pkg('tool', '1.0.0'),
  'node_modules/a/package.json': pkg('a', '1.0.0', { dependencies: { c: '1' } }), 'node_modules/a/index.js': 'a', 'node_modules/a/index.js.map': '{}',
  'node_modules/b/package.json': pkg('b', '1.0.0', { dependencies: { c: '2' } }), 'node_modules/b/node_modules/c/package.json': pkg('c', '2.0.0'),
  'node_modules/c/package.json': pkg('c', '1.0.0'),
  'node_modules/native-linux/package.json': pkg('native-linux', '1.0.0', { os: ['linux'], cpu: ['x64'] }), 'node_modules/native-win/package.json': pkg('native-win', '1.0.0', { os: ['win32'] }),
};
const LIMIT = { rateLimit: { allowPerProcessStore: true } };
const output = (file: string) => join(app.config.rootDir, '.vercel/output', file);
const inFunction = (file: string) => existsSync(output(`functions/__pledge.func/${file}`));
interface Rule { src?: string; dest?: string; handle?: string; headers?: Record<string, string> }
const rules = (): Rule[] => (JSON.parse(readFileSync(output('config.json'), 'utf8')) as { routes: Rule[] }).routes;

describe('.vercel/output', () => {
  it('has a server function with the app and its packages, and nothing secret', async () => {
    app = testApp(FILES, { ...LIMIT, capabilities: { defaultApp: ['fs:write:./data'] } });
    const result = await buildVercelOutput(app.config);
    expect(result.server).toBe(true);
    expect(result.warnings.join()).toContain('.env files are not uploaded (project settings, Environment Variables): PLEDGE_SECRET, PLEDGE_SESSION_SECRET');
    expect(result.warnings.join()).toMatch(/rate limits count per function instance.*may write in data/);
    expect(JSON.parse(readFileSync(output('functions/__pledge.func/.vc-config.json'), 'utf8'))).toMatchObject({ runtime: 'nodejs22.x', handler: 'index.mjs', launcherType: 'Nodejs', supportsResponseStreaming: true });
    const there = ['index.mjs', 'app/page.tsx', 'content/post.json', '.pledge/server/page.js', 'node_modules/a/index.js', 'node_modules/pledgestack/package.json', 'node_modules/native-linux/package.json'];
    expect(there.filter((f) => !inFunction(f))).toEqual([]);
    const gone = ['.env', '.env.production', 'app/lib/.env.local', 'cert.pem', 'notes.md', 'data/app.db', '.pledge/static', '.pledge/server/page.js.map', 'node_modules/a/index.js.map', 'node_modules/pledgepack', 'node_modules/tool', 'node_modules/native-win'];
    expect(gone.filter(inFunction)).toEqual([]);
    // Each package finds the version it finds here.
    const version = (file: string) => (JSON.parse(readFileSync(output(`functions/__pledge.func/node_modules/${file}/package.json`), 'utf8')) as { version: string }).version;
    expect([version('c'), version('b/node_modules/c')]).toEqual(['1.0.0', '2.0.0']);
  });

  it('sends scripts and plain files from the CDN with their headers, the rest from the server', async () => {
    app = testApp(FILES, LIMIT);
    await buildVercelOutput(app.config);
    const file = (path: string) => existsSync(output(`static/${path}`));
    expect(['__pledge__/client/route.0a1b2c3d.js', 'logo.png', 'a b.txt'].filter((f) => !file(f))).toEqual([]);
    expect(['__pledge__/client/route.0a1b2c3d.js.br', 'drawing.svg', 'old.html', 'index.html', '.well-known/security.txt'].filter(file)).toEqual([]);
    const headers = (path: string) => rules().find((r) => r.headers && new RegExp(r.src!).test(path))?.headers;
    expect(headers('/__pledge__/client/route.0a1b2c3d.js')).toMatchObject({ 'Cache-Control': 'public, max-age=31536000, immutable', 'X-Content-Type-Options': 'nosniff' });
    expect(headers('/a%20b.txt')?.['Cache-Control']).toBe('public, max-age=3600, must-revalidate');
    expect([headers('/'), headers('/logoxpng'), headers('/api/logo.png')]).toEqual([undefined, undefined, undefined]);
    expect(rules().slice(-2)).toEqual([{ handle: 'filesystem' }, { src: '/.*', dest: '/__pledge' }]);
  });

  it('names on Vercel only the variables that are missing there', async () => {
    vi.stubEnv('VERCEL', '1');
    app = testApp(FILES, LIMIT);
    expect((await buildVercelOutput(app.config)).warnings.join()).toContain('not set on Vercel (project settings, Environment Variables): PLEDGE_SESSION_SECRET');
  });

  it('leaves every file to the server when countries are blocked', async () => {
    app = testApp(FILES, { ...LIMIT, geoRestriction: { mode: 'block', countries: ['RU'] } });
    await buildVercelOutput(app.config);
    expect([existsSync(output('static/logo.png')), rules().length]).toEqual([false, 2]);
  });

  it('is a static site when nothing needs a server, or with --force', async () => {
    const { 'app/api/pay/route.ts': _api, ...pages } = FILES;
    app = testApp(pages, LIMIT);
    expect(await buildVercelOutput(app.config)).toEqual({ server: false, warnings: [] });
    expect([existsSync(output('functions')), existsSync(output('static/index.html'))]).toEqual([false, true]);
    app.remove();
    app = testApp(FILES, LIMIT);
    expect((await buildVercelOutput(app.config, { staticOnly: true })).server).toBe(false);
  });

  it('refuses what cannot work there', async () => {
    app = testApp({ ...FILES, 'app/ws/chat/route.ts': '' }, LIMIT);
    await expect(buildVercelOutput(app.config)).rejects.toThrow(/keep no WebSocket open[\s\S]*app\/ws\/chat\/route\.ts/);
    app.remove();
    const { 'node_modules/a/package.json': _a, ...without } = FILES;
    app = testApp(without, LIMIT);
    await expect(buildVercelOutput(app.config)).rejects.toThrow('not installed: a');
  });
});

describe('the config inside the function', () => {
  const base = { siteUrl: 'https://shop.example', allowedHosts: ['m.shop.example'], trustedProxies: ['203.0.113.0/24'] } as never;
  const env = { VERCEL_PROJECT_PRODUCTION_URL: 'shop.example', VERCEL_BRANCH_URL: 'shop-git-x.vercel.app', VERCEL_URL: 'shop-abc.vercel.app' };

  it('answers under the names Vercel gives the deployment', () => {
    expect(vercelHosts({ ...env, VERCEL_URL: 'evil.example/x' })).toEqual(['shop.example', 'shop-git-x.vercel.app']);
    expect(vercelConfig(base, { ...env, VERCEL_ENV: 'production' })).toMatchObject({ siteUrl: 'https://shop.example', allowedHosts: ['m.shop.example', 'shop.example', 'shop-git-x.vercel.app', 'shop-abc.vercel.app'], trustedProxies: ['127.0.0.1'] });
    expect(vercelConfig({} as never, { ...env, VERCEL_ENV: 'production' }).siteUrl).toBe('https://shop.example');
  });

  it('a preview is a site of its own', () => {
    expect(vercelConfig(base, { ...env, VERCEL_ENV: 'preview' }).siteUrl).toBe('https://shop-abc.vercel.app');
    expect(vercelConfig(base, {}).siteUrl).toBe('https://shop.example');
  });
});
