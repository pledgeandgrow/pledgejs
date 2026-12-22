/**
 * public/ file serving through the Node server (PJR-13, PJR-14, PJR-15):
 * the shared MIME table, GET/HEAD only, a size+mtime ETag with 304 before
 * the file is read, and HEAD answers with headers only.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { request as httpRequest, type Server } from 'node:http';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type { AddressInfo } from 'node:net';
import type { PledgeConfig } from 'pledgestack-shared';
import { startNodeServer } from './node';
import { getMimeType } from './mime-types';

interface Reply { status: number; headers: Record<string, string | string[] | undefined>; body: string }

function send(port: number, path: string, method = 'GET', headers: Record<string, string> = {}): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const req = httpRequest({ host: '127.0.0.1', port, path, method, headers: { connection: 'close', ...headers } }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (c: string) => { body += c; });
      res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body }));
    });
    req.on('error', reject);
    req.end();
  });
}

let rootDir: string;
let server: Server;
let port: number;

beforeAll(async () => {
  rootDir = mkdtempSync(join(tmpdir(), 'pledge-static-'));
  mkdirSync(join(rootDir, 'app'), { recursive: true });
  mkdirSync(join(rootDir, 'public'), { recursive: true });
  writeFileSync(join(rootDir, 'public', 'site.webmanifest'), '{"name":"x"}');
  writeFileSync(join(rootDir, 'public', 'LOGO.PNG'), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
  writeFileSync(join(rootDir, 'public', 'data.txt'), 'hello static');
  const config = {
    rootDir, appDir: 'app', publicDir: 'public', outDir: '.pledge',
    rsc: false, tailwind: false, output: 'standalone', rateLimit: false,
  } as unknown as PledgeConfig;
  server = startNodeServer({ config, port: 0, hostname: '127.0.0.1', isDev: false });
  port = await new Promise<number>((resolve) => {
    server.on('listening', () => resolve((server.address() as AddressInfo).port));
  });
});

afterAll(async () => {
  server.closeAllConnections?.();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  rmSync(rootDir, { recursive: true, force: true });
});

describe('public/ files', () => {
  it('use the shared MIME table, case-insensitively, including .webmanifest', async () => {
    expect(getMimeType('/x/site.webmanifest')).toBe('application/manifest+json');
    expect((await send(port, '/site.webmanifest')).headers['content-type']).toBe('application/manifest+json');
    expect((await send(port, '/LOGO.PNG')).headers['content-type']).toBe('image/png');
  });

  it('finds a file added after it was asked for, once the short memory of the miss is over', async () => {
    expect((await send(port, '/late.txt')).status).toBe(404);
    writeFileSync(join(rootDir, 'public', 'late.txt'), 'here now');
    await new Promise((r) => setTimeout(r, 1100));
    expect((await send(port, '/late.txt')).body).toBe('here now');
  });

  it('refuses a link out of public/, and hidden files, every time they are asked for', async () => {
    mkdirSync(join(rootDir, 'private'), { recursive: true });
    writeFileSync(join(rootDir, 'private', 'secret.txt'), 'secret');
    writeFileSync(join(rootDir, 'public', '.env'), 'KEY=secret');
    symlinkSync(join(rootDir, 'private'), join(rootDir, 'public', 'link'), 'junction');
    for (let i = 0; i < 3; i++) {
      for (const path of ['/link/secret.txt', '/.env', '/%2e%2e/private/secret.txt']) {
        const reply = await send(port, path);
        expect(reply.status).toBeGreaterThanOrEqual(400);
        expect(reply.body).not.toContain('secret');
      }
    }
  });

  it('answers 304 to a matching If-None-Match and serves the body otherwise', async () => {
    const first = await send(port, '/data.txt');
    expect(first.status).toBe(200);
    expect(first.body).toBe('hello static');
    const etag = String(first.headers.etag);
    expect(etag).toMatch(/^W\/"[0-9a-f]+-[0-9a-f]+"$/);
    const again = await send(port, '/data.txt', 'GET', { 'if-none-match': `"other", ${etag}` });
    expect(again.status).toBe(304);
    expect(again.body).toBe('');
  });

  it('HEAD sends the headers and no body', async () => {
    const head = await send(port, '/data.txt', 'HEAD');
    expect(head.status).toBe(200);
    expect(head.headers['content-length']).toBe(String('hello static'.length));
    expect(head.body).toBe('');
  });

  it('other methods are not served from public/', async () => {
    const post = await send(port, '/data.txt', 'POST', { 'content-type': 'text/plain', origin: `http://127.0.0.1:${port}` });
    expect(post.body).not.toBe('hello static');
  });
});
