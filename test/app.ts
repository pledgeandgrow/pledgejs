/**
 * A small app on disk, served by the real Node server or called through the
 * request handler. For tests only; lives outside `packages/` like fuzz.ts.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { request, type IncomingHttpHeaders, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { PledgeConfig } from '../packages/shared/src/index';
import { createRequestHandler, startNodeServer, type NodeServerOptions } from '../packages/server/src/index';

/** Creates nodes for `render: 'html'` pages written as plain JavaScript. */
export const EL = "const el = (type, props) => ({ $$html: Symbol.for('pledgestack.html.node'), type, props: props ?? {} });\n";

export interface TestApp {
  root: string;
  config: PledgeConfig;
  put(file: string, body: string | Buffer): void;
  remove(): void;
}

/**
 * `app/` files are written twice, like a build does: the source, and the
 * module the production server loads (`.pledge/server/*.js`).
 */
export function testApp(files: Record<string, string | Buffer>, config: Partial<PledgeConfig> | Record<string, unknown> = {}): TestApp {
  const root = mkdtempSync(join(tmpdir(), 'pledge-app-'));
  const write = (file: string, body: string | Buffer) => { mkdirSync(dirname(join(root, file)), { recursive: true }); writeFileSync(join(root, file), body); };
  const put = (file: string, body: string | Buffer) => {
    write(file, body);
    if (file.startsWith('app/') && /\.tsx?$/.test(file)) write(join('.pledge/server', file.slice(4).replace(/\.tsx?$/, '.js')), body);
  };
  put('package.json', JSON.stringify({ type: 'module', name: 'test-app' }));
  mkdirSync(join(root, 'app'), { recursive: true });
  for (const [file, body] of Object.entries(files)) put(file, body);
  return {
    root,
    put,
    config: { rootDir: root, appDir: 'app', publicDir: 'public', outDir: '.pledge', render: 'html', defaultRuntime: 'node', rsc: false, tailwind: false, output: 'standalone', rateLimit: false, csrf: true, ...config } as unknown as PledgeConfig,
    remove: () => rmSync(root, { recursive: true, force: true }),
  };
}

export const handlerFor = (app: TestApp, isDev = false) => createRequestHandler({ config: app.config, isDev }).handler;

export const get = (path: string, headers: Record<string, string> = {}, method = 'GET') => ({ url: new URL(`http://localhost:3000${path}`), method, headers, body: null });

export interface Reply {
  status: number;
  headers: IncomingHttpHeaders;
  bytes: Buffer;
  text: string;
}

export interface Running {
  port: number;
  server: Server;
  send(path: string, opts?: { method?: string; headers?: Record<string, string>; body?: string | Buffer }): Promise<Reply>;
  close(): Promise<void>;
}

export async function serve(app: TestApp, options: Partial<NodeServerOptions> = {}): Promise<Running> {
  const server = startNodeServer({ config: app.config, port: 0, hostname: '127.0.0.1', isDev: false, ...options });
  if (!server.listening) await new Promise<void>((resolve) => server.once('listening', () => resolve()));
  const { port } = server.address() as AddressInfo;
  return {
    port,
    server,
    send: (path, { method = 'GET', headers = {}, body } = {}) => new Promise((resolve, reject) => {
      const req = request({ host: '127.0.0.1', port, path, method, headers: { connection: 'close', ...headers } }, (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('error', reject);
        res.on('end', () => {
          const bytes = Buffer.concat(chunks);
          resolve({ status: res.statusCode ?? 0, headers: res.headers, bytes, text: bytes.toString('utf8') });
        });
      });
      req.on('error', reject);
      req.end(body);
    }),
    close: async () => {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}
