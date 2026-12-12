/**
 * ROADMAP-2 goal 121: `pledge dev --https` generates its own self-signed
 * certificate with node:crypto (no openssl, no download, no trust store).
 */
import { describe, it, expect, afterEach } from 'vitest';
import { X509Certificate, createPrivateKey } from 'node:crypto';
import { createServer, request } from 'node:https';
import { mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { createSelfSignedCertificate, devCertHosts, loadOrCreateDevCertificate } from './dev-cert';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe('dev https certificate (goal 121)', () => {
  it('is a valid self-signed X.509 v3 certificate for localhost, 127.0.0.1 and ::1', () => {
    const { cert, key, hosts } = createSelfSignedCertificate(devCertHosts('dev.localhost'));
    expect(hosts).toEqual(['localhost', '127.0.0.1', '::1', 'dev.localhost']);
    const x = new X509Certificate(cert);
    expect(x.checkHost('localhost')).toBe('localhost');
    expect(x.checkHost('dev.localhost')).toBe('dev.localhost');
    expect(x.checkIP('127.0.0.1')).toBe('127.0.0.1');
    expect(x.checkIP('::1')).toBeDefined();
    expect(x.checkHost('example.com')).toBeUndefined();
    expect(x.checkPrivateKey(createPrivateKey(key))).toBe(true);
    expect(x.verify(x.publicKey)).toBe(true); // self-signed
    expect(x.issuer).toBe(x.subject);
    expect(x.ca).toBe(false);
    expect(x.keyUsage).toContain('1.3.6.1.5.5.7.3.1');
    const days = (new Date(x.validTo).getTime() - Date.now()) / 86_400_000;
    expect(days).toBeGreaterThan(29);
    expect(days).toBeLessThan(31);
  });

  it('serves TLS that a client trusting only this certificate accepts', async () => {
    const { cert, key } = createSelfSignedCertificate(devCertHosts());
    const server = createServer({ key, cert }, (_req, res) => res.end('secure'));
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const port = (server.address() as AddressInfo).port;
    try {
      const body = await new Promise<string>((resolve, reject) => {
        const req = request({ host: '127.0.0.1', port, path: '/', ca: cert, servername: 'localhost' }, (res) => {
          let b = '';
          res.on('data', (c) => (b += c));
          res.on('end', () => resolve(b));
        });
        req.on('error', reject);
        req.end();
      });
      expect(body).toBe('secure');
    } finally {
      server.close();
    }
  });

  it('caches the certificate under .pledge/dev-https and regenerates it for new hosts', () => {
    const root = mkdtempSync(join(tmpdir(), 'pledge-devcert-'));
    dirs.push(root);
    const first = loadOrCreateDevCertificate(root, 'localhost');
    expect(first.created).toBe(true);
    if (process.platform !== 'win32') expect(statSync(join(root, '.pledge', 'dev-https', 'key.pem')).mode & 0o077).toBe(0);
    const again = loadOrCreateDevCertificate(root, 'localhost');
    expect(again.created).toBe(false);
    expect(again.cert).toBe(first.cert);
    const other = loadOrCreateDevCertificate(root, 'app.localhost');
    expect(other.created).toBe(true);
    expect(new X509Certificate(other.cert).checkHost('app.localhost')).toBe('app.localhost');
  });
});
