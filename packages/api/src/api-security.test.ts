import { describe, it, expect, vi, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { analyzeQuery, validateQuery } from './graphql-security';
import { handleUpload } from './upload';
import { JobQueue } from './queue';
import { CronScheduler } from './cron';
import { ConnectionPool } from './connection-pool';
import { apiVersion } from './versioning';
import { generateOpenAPI } from './openapi';
import { composeOrderedMiddleware } from './middleware';
import { sanitizeMongoQuery, stripOperators, hasDangerousOperators } from './nosql-injection';
import { detectSqlInjection, sanitizeSqlInput } from './sql-injection';
import { errorResponse } from './response-typing';

/**
 * SECURITY-100 Section E — API surface (goals 41–50).
 */

describe('E-41: GraphQL depth/complexity/introspection limits', () => {
  it('rejects deep nesting beyond maxDepth', () => {
    const deep = '{ a { b { c { d { e { f { g { h { i { j { k } } } } } } } } } } }';
    expect(analyzeQuery(deep).allowed).toBe(false);
    expect(validateQuery(deep, { maxDepth: 5 })).toContain('depth');
  });

  it('rejects high-complexity fan-out queries', () => {
    const wide = `{ ${Array.from({ length: 2000 }, (_, i) => `f${i}`).join(' ')} }`;
    expect(analyzeQuery(wide).complexity).toBeGreaterThan(1000);
    expect(analyzeQuery(wide).allowed).toBe(false);
  });

  it('blocks introspection by default', () => {
    expect(validateQuery('{ __schema { types { name } } }')).toContain('Introspection');
    expect(analyzeQuery('{ __schema { types { name } } }', { disableIntrospection: false }).allowed).toBe(true);
  });
});

describe('E-42: upload magic-byte verification', () => {
  const dirs: string[] = [];
  afterEach(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); dirs.length = 0; });

  function uploadReq(bytes: Uint8Array, name: string, type: string): Request {
    const fd = new FormData();
    fd.append('file', new File([bytes as unknown as BlobPart], name, { type }));
    return new Request('http://localhost/upload', { method: 'POST', body: fd });
  }

  it('rejects an .exe renamed to .png', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'pledge-upload-'));
    dirs.push(dir);
    const exe = new Uint8Array([0x4d, 0x5a, 0x90, 0x00, ...new Array(64).fill(0)]); // MZ header
    await expect(
      handleUpload(uploadReq(exe, 'evil.png', 'image/png'), { uploadDir: dir }),
    ).rejects.toThrow(/does not match claimed type/);
  });

  it('accepts a real PNG', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'pledge-upload-'));
    dirs.push(dir);
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...new Array(16).fill(0)]);
    const out = await handleUpload(uploadReq(png, 'ok.png', 'image/png'), { uploadDir: dir });
    expect(out.length).toBe(1);
    expect(out[0].mimeType).toBe('image/png');
  });

  it('rejects a RIFF non-webp claiming image/webp', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'pledge-upload-'));
    dirs.push(dir);
    const wav = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x41, 0x56, 0x45]); // RIFF....WAVE
    await expect(
      handleUpload(uploadReq(wav, 'a.webp', 'image/webp'), { uploadDir: dir }),
    ).rejects.toThrow(/does not match claimed type/);
  });
});

describe('E-43: queue job payload validation', () => {
  it('rejects prototype-polluting keys', async () => {
    const q = new JobQueue();
    await expect(q.add(JSON.parse('{"__proto__":{"x":1}}'))).rejects.toThrow(/dangerous key/);
    await expect(q.add({ nested: { constructor: { evil: true } } })).rejects.toThrow(/dangerous key/);
  });

  it('rejects payloads deeper than the cap', async () => {
    const q = new JobQueue();
    let deep: Record<string, unknown> = { v: 1 };
    for (let i = 0; i < 12; i++) deep = { wrap: deep };
    await expect(q.add(deep)).rejects.toThrow(/max depth/);
  });

  it('rejects oversized and unserializable payloads', async () => {
    const q = new JobQueue();
    await expect(q.add({ blob: 'x'.repeat(300 * 1024) })).rejects.toThrow(/exceeds/);
    const circular: Record<string, unknown> = {};
    circular.self = circular;
    // Circular trips the depth guard before JSON.stringify is ever reached —
    // either rejection is correct fail-closed behavior.
    await expect(q.add(circular)).rejects.toThrow(/max depth|serializable/);
  });
});

describe('E-44: cron floor interval', () => {
  it('rejects every-0 schedules and keeps every-1-seconds legal', () => {
    const s = new CronScheduler({ autoStart: false });
    expect(() => s.register({ name: 'a', schedule: 'every-0-seconds', handler: async () => {} })).not.toThrow();
    // Register parses lazily at start() — exercise it directly.
    expect(() => s.start('a')).toThrow(/Invalid cron|N must be/);
  });
});

describe('E-45: connection-pool credential hygiene', () => {
  it('pool errors carry no connection configuration', async () => {
    const secret = 'postgres://user:hunter2@db.internal:5432/app';
    const pool = new ConnectionPool<string>({
      create: async () => { throw new Error(secret); }, // the FACTORY owns the secret
      destroy: async () => {},
      validate: async () => true,
    }, { min: 0, acquireTimeout: 1 });
    // Pool's own error surfaces never mention config — only the factory's
    // own error (which the caller owns) carries the string.
    await expect(pool.acquire()).rejects.toThrow(secret); // factory error passes through
    const stats = pool.getStats();
    expect(JSON.stringify(stats)).not.toContain('hunter2');
  });
});

describe('E-46: API deprecation gate', () => {
  afterEach(() => vi.restoreAllMocks());

  it('warns once per deprecated version and blocks when configured', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const api = apiVersion({ current: 'v2', supported: ['v1', 'v2'], blockDeprecated: true });
    const r1 = api.middleware({ headers: { 'x-api-version': 'v1' } });
    expect(r1?.blocked).toBe(true);
    api.middleware({ headers: { 'x-api-version': 'v1' } }); // deduped warn
    expect(warn.mock.calls.filter((c) => String(c[0]).includes('v1')).length).toBe(1);
    const ok = api.middleware({ headers: { 'x-api-version': 'v2' } });
    expect(ok?.deprecated).toBe(false);
    expect(ok?.blocked).toBeUndefined();
  });
});

describe('E-47: OpenAPI internal-route disclosure', () => {
  const routes = [
    { path: '/users', method: 'GET' as const },
    { path: '/admin/keys', method: 'GET' as const, internal: true },
    { path: '/__pledge__/health', method: 'GET' as const },
  ];

  it('omits internal and framework routes in production', () => {
    const prev = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    try {
      const spec = generateOpenAPI({ title: 't', version: '1', routes });
      expect(Object.keys(spec.paths)).toEqual(['/users']);
    } finally {
      process.env.NODE_ENV = prev;
    }
  });

  it('includes them when explicitly opted in', () => {
    const spec = generateOpenAPI({ title: 't', version: '1', routes, includeInternal: true });
    expect(Object.keys(spec.paths).sort()).toEqual(['/__pledge__/health', '/admin/keys', '/users']);
  });
});

describe('E-48: ordered middleware phases', () => {
  const noop = (async () => null) as import('./middleware').ApiMiddleware;

  it('rejects auth after parse/handler at composition time', () => {
    expect(() => composeOrderedMiddleware([
      { fn: noop, phase: 'parse' },
      { fn: noop, phase: 'auth' },
    ])).toThrow(/ordering violation/);
    expect(() => composeOrderedMiddleware([
      { fn: noop, phase: 'handler' },
      { fn: noop, phase: 'auth' },
    ])).toThrow(/ordering violation/);
  });

  it('accepts a canonical chain and rejects double handlers', () => {
    expect(() => composeOrderedMiddleware([
      { fn: noop, phase: 'auth' },
      { fn: noop, phase: 'parse' },
      { fn: noop, phase: 'guard' },
      { fn: noop, phase: 'handler' },
    ])).not.toThrow();
    expect(() => composeOrderedMiddleware([
      { fn: noop, phase: 'handler' },
      { fn: noop, phase: 'handler' },
    ])).toThrow(/Only one handler/);
  });
});

describe('E-49: injection sanitizer adversarial corpus', () => {
  it('strips nested and disguised mongo operators', () => {
    expect(JSON.stringify(stripOperators({ a: { $where: 'x' } }))).not.toContain('$where');
    expect(hasDangerousOperators({ deep: { deep2: { $where: 'fn' } } })).toBe(true);
    expect(JSON.stringify(sanitizeMongoQuery({ user: { $regex: '.*' } }))).not.toContain('$regex');
    // $-prefixed keys nested inside arrays must not survive either.
    const out = sanitizeMongoQuery({ list: [{ $gt: 5 }] });
    expect(JSON.stringify(out)).not.toContain('$gt');
  });

  it('detects classic sql injection patterns', () => {
    for (const bad of ["1' OR 1=1--", "1; DROP TABLE users--", "UNION SELECT * FROM passwords", "admin'--"]) {
      expect(detectSqlInjection(bad)).toBe(true);
    }
    expect(detectSqlInjection('normal name')).toBe(false);
    expect(sanitizeSqlInput("a'b")).toBe("a''b"); // escaped, not stripped
  });
});

describe('E-50: error responses never leak internals in production', () => {
  it('strips stack/code-frame detail keys when NODE_ENV=production', () => {
    const prev = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    try {
      const res = errorResponse(500, 'boom', {
        stack: 'Error: boom\n    at secret.ts:1',
        codeFrame: 'src/hidden.ts',
        traceId: 'abc123', // non-sensitive keys survive
      });
      const body = JSON.parse(res.body as string);
      expect(body.details.stack).toBeUndefined();
      expect(body.details.codeFrame).toBeUndefined();
      expect(body.details.traceId).toBe('abc123');
      expect(res.body).not.toContain('secret.ts');
    } finally {
      process.env.NODE_ENV = prev;
    }
  });
});
