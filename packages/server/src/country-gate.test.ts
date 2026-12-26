/** `geoRestriction` in `pledge start` and on the edge: pages, files and sockets, and who may name the country. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import WebSocket from 'ws';
import { validateConfig, type GeoRestrictionSettings } from 'pledgestack-shared';
import { EL, serve, testApp, type Running } from '../../../test/app';
import { createCountryGate } from './country-gate';
import { createEdgeHandler } from './edge';

const cleanups: Array<() => unknown> = [];
afterEach(async () => { for (const c of cleanups.splice(0).reverse()) await c(); vi.restoreAllMocks(); });

const FILES = {
  'app/page.tsx': `${EL}export default () => el('p', { children: 'hello' });`,
  'app/api/x/route.ts': "export const GET = () => new Response('hello');",
  'app/ws/echo/route.ts': "export default { onOpen(ws) { ws.send('hello'); } };",
  'public/file.txt': 'hello',
};
async function start(geoRestriction: GeoRestrictionSettings, config: object = {}, isDev = false): Promise<Running> {
  const app = testApp(FILES, { geoRestriction, ...config });
  const s = await serve(app, { isDev });
  cleanups.push(() => app.remove(), () => s.close());
  return s;
}

describe('geoRestriction', () => {
  it('pledge start refuses the listed countries on every address but the probes', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const s = await start({ mode: 'block', countries: ['ru', 'KP'], blockMessage: 'Not <here>' });
    for (const path of ['/', '/api/x', '/file.txt', '/nowhere']) {
      expect([path, (await s.send(path, { headers: { 'cf-ipcountry': 'RU' } })).status]).toEqual([path, 403]);
      expect([path, (await s.send(path, { headers: { 'cf-ipcountry': 'FR' } })).status]).toEqual([path, path === '/nowhere' ? 404 : 200]);
    }
    expect((await s.send('/')).status).toBe(200);
    for (const path of ['/health', '/ready']) expect((await s.send(path, { headers: { 'cf-ipcountry': 'RU' } })).status).toBe(200);
    const page = await s.send('/', { headers: { 'cf-ipcountry': 'RU', accept: 'text/html' } });
    expect(page.headers['cache-control']).toBe('no-store');
    expect(page.text).toContain('Not &lt;here&gt;');
    expect(JSON.parse((await s.send('/api/x', { headers: { 'cf-ipcountry': 'RU' } })).text)).toEqual({ error: 'Not <here>' });
    const socket = (country: string) => new Promise<string>((resolve) => {
      const c = new WebSocket(`ws://127.0.0.1:${s.port}/ws/echo`, { headers: { 'cf-ipcountry': country } });
      c.on('message', (m) => { resolve(String(m)); c.terminate(); });
      c.on('unexpected-response', (_req, res) => { resolve(String(res.statusCode)); c.terminate(); });
      c.on('error', () => resolve('error'));
    });
    expect([await socket('RU'), await socket('FR')]).toEqual(['403', 'hello']);
  });

  it('allow refuses whoever has no known country, and says why once', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const s = await start({ mode: 'allow', countries: ['FR'] });
    expect((await s.send('/api/x', { headers: { 'x-vercel-ip-country': 'FR' } })).status).toBe(200);
    expect((await s.send('/api/x')).status).toBe(403);
    expect((await s.send('/api/x')).status).toBe(403);
    expect(warn.mock.calls.flat().filter((m) => String(m).includes('names no country'))).toHaveLength(1);
  });

  it('reads the country only from a trusted peer, and a visitor cannot add a better one', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const direct = await start({ mode: 'allow', countries: ['FR'] }, { trustedProxies: ['203.0.113.10'] });
    expect((await direct.send('/api/x', { headers: { 'cf-ipcountry': 'FR' } })).status).toBe(403);
    const gate = createCountryGate({ geoRestriction: { mode: 'allow', countries: ['FR'] } } as never);
    const sent = (h: Record<string, string>) => gate((n) => h[n], true)?.status ?? 200;
    expect([sent({ 'cf-ipcountry': 'FR' }), sent({ 'cf-ipcountry': 'RU', 'x-vercel-ip-country': 'FR' }), sent({ 'cf-ipcountry': 'FR, RU' })]).toEqual([200, 403, 403]);
    const own = createCountryGate({ geoRestriction: { mode: 'block', countries: ['RU'], countryHeader: 'X-Country' } } as never);
    expect([own((n) => ({ 'x-country': 'RU' })[n], true)?.status, own((n) => ({ 'cf-ipcountry': 'RU' })[n], true)]).toEqual([403, null]);
  });

  it('pledge dev lets everyone in, and the edge handler applies it', async () => {
    const dev = await start({ mode: 'allow', countries: ['FR'] }, {}, true);
    expect((await dev.send('/api/x')).status).toBe(200);
    const app = testApp(FILES, { geoRestriction: { mode: 'block', countries: ['RU'] } });
    cleanups.push(() => app.remove());
    const edge = createEdgeHandler({ config: app.config });
    const status = async (country: string) => (await edge(new Request('https://site.test/api/x', { headers: { 'cf-ipcountry': country } }))).status;
    expect([await status('RU'), await status('FR')]).toEqual([403, 200]);
  });

  it('settings that would block nobody or everybody by mistake are refused', () => {
    const errors = (geoRestriction: unknown) => {
      try { return (validateConfig({ rootDir: '/x', appDir: 'app', publicDir: 'public', outDir: '.pledge', output: 'standalone', defaultRuntime: 'node', geoRestriction } as never) as unknown as string[] | undefined) ?? []; } catch (e) { return [String(e)]; }
    };
    const about = (g: unknown) => JSON.stringify(errors(g)).includes('geoRestriction');
    expect([about({ mode: 'allow', countries: [] }), about({ mode: 'deny', countries: ['FR'] }), about({ mode: 'block', countries: ['France'] }), about({ mode: 'block', countries: ['FR'], countryHeader: 'a b' }), about({ mode: 'block', countries: ['FR'] })]).toEqual([true, true, true, true, false]);
  });
});
