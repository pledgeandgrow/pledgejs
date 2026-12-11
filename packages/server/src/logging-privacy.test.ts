/**
 * ROADMAP goal 58: minimal logging — client IPs truncated (or omitted) by
 * default, user identifiers redacted (request IDs instead), full IPs only
 * via `unsafe.fullIpLogging`. ROADMAP goal 60: pii() values never logged.
 */
import { describe, it, expect, afterEach, vi } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { pii, listSecurityOptOuts, type PledgeConfig } from 'pledgestack-shared';
import { logger, configureLogger, applyLoggingPrivacy, createRequestLogger, getLoggerConfig } from './observability';
import { createRequestHandler } from './handler';

function capture(fn: () => void): Record<string, unknown>[] {
  const lines: string[] = [];
  const out = vi.spyOn(process.stdout, 'write').mockImplementation((chunk: unknown) => {
    lines.push(String(chunk));
    return true;
  });
  const err = vi.spyOn(process.stderr, 'write').mockImplementation((chunk: unknown) => {
    lines.push(String(chunk));
    return true;
  });
  try {
    fn();
  } finally {
    out.mockRestore();
    err.mockRestore();
  }
  return lines.map((l) => JSON.parse(l) as Record<string, unknown>);
}

afterEach(() => configureLogger({}));

describe('goal 58: request logger privacy', () => {
  it('truncates IPs by default (IPv4 /24, IPv6 /48), including forwarded chains', () => {
    configureLogger({ otelCompatible: false, prettyPrint: false });
    const [entry] = capture(() =>
      logger.info('req', {
        ip: '203.0.113.77',
        'client.address': '2001:db8:85a3:1:2:3:4:5',
        'x-forwarded-for': '198.51.100.23, 10.0.0.1',
        path: '/x',
      }),
    );
    expect(entry.ip).toBe('203.0.113.0');
    expect(entry['client.address']).toBe('2001:db8:85a3::');
    expect(entry['x-forwarded-for']).toBe('198.51.100.0, 10.0.0.0');
    expect(JSON.stringify(entry)).not.toContain('203.0.113.77');
  });

  it("logging.ip: 'omit' drops addresses; unsafe.fullIpLogging keeps them (and is reported)", () => {
    configureLogger({ otelCompatible: false, prettyPrint: false });
    applyLoggingPrivacy({ logging: { ip: 'omit' } });
    const [omitted] = capture(() => logger.info('req', { ip: '203.0.113.77', path: '/x' }));
    expect('ip' in omitted).toBe(false);
    expect(omitted.path).toBe('/x');

    const full: Partial<PledgeConfig> = { unsafe: { fullIpLogging: true } };
    applyLoggingPrivacy(full);
    expect(getLoggerConfig().unsafeFullIp).toBe(true);
    const [kept] = capture(() => logger.info('req', { ip: '203.0.113.77' }));
    expect(kept.ip).toBe('203.0.113.77');
    expect(listSecurityOptOuts(full)).toContain('unsafe.fullIpLogging: full client IP addresses are written to logs');
  });

  it('uses request IDs, not user identifiers', () => {
    configureLogger({ otelCompatible: false, prettyPrint: false });
    const reqLog = createRequestLogger({ requestId: 'req-123', method: 'GET', path: '/a' });
    const [entry] = capture(() => reqLog.info('done', { userId: 'u_42', email: 'ada@example.com', username: 'ada' }));
    expect(entry.requestId).toBe('req-123');
    expect(entry.userId).toBe('[REDACTED]');
    expect(entry.email).toBe('[REDACTED]');
    expect(entry.username).toBe('[REDACTED]');
    expect(JSON.stringify(entry)).not.toMatch(/u_42|ada@example\.com/);
  });

  it('goal 60: values marked pii() are redacted wherever they appear', () => {
    configureLogger({ otelCompatible: false, prettyPrint: false });
    const [entry] = capture(() => logger.warn('signup', { note: pii('lives at 1 Main St'), nested: { list: [pii('+33 6 12 34 56 78')] } }));
    expect(entry.note).toBe('[PII]');
    expect(entry.nested).toEqual({ list: ['[PII]'] });
  });

  it('action audit events carry a truncated client address by default', async () => {
    const events: Array<{ clientIdentifier: string }> = [];
    const root = mkdtempSync(join(tmpdir(), 'pledge-logpriv-'));
    mkdirSync(join(root, 'app'), { recursive: true });
    writeFileSync(join(root, 'app', 'page.tsx'), 'export default function Page() { return null; }');
    const config = {
      rootDir: root, appDir: 'app', publicDir: 'public', outDir: '.pledge',
      rsc: false, rateLimit: false, csrf: false,
      actionAudit: (e: { clientIdentifier: string }) => events.push(e),
    } as unknown as PledgeConfig;
    const { handler } = createRequestHandler({ config, isDev: false });
    try {
      await handler({
      url: new URL('http://localhost/__pledge__/action'),
      method: 'POST',
      headers: { host: 'localhost', 'x-pledge-action-id': 'nope', 'content-type': 'application/json', origin: 'http://localhost' },
      body: '[]',
      remoteAddress: '203.0.113.77',
      });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
    expect(events.length).toBeGreaterThan(0);
    for (const e of events) expect(e.clientIdentifier).toBe('203.0.113.0');
  });
});
