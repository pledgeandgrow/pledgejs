/**
 * ROADMAP-2 goal 191 (80% line coverage on `secret`): the parts of
 * `@pledgestack/secret` the goal-41 suite does not reach — map/equals,
 * primitive conversion, redaction of errors and cycles, the env/file sources
 * and `RotatingSecret` (goal 148) with its overlap window and key ring.
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  envSecretSource, fileSecretSource, isSecret, redactSecrets, RotatingSecret, rotatingSecret, Secret, secret, SecretLeakError,
} from './index';

afterEach(() => {
  vi.useRealTimers();
});

describe('Secret helpers', () => {
  it('map keeps the result secret and the label; equals compares in constant time against secrets and plain values', () => {
    const s = secret('abc', 'TOKEN');
    const upper = s.map((v) => v.toUpperCase());
    expect(isSecret(upper)).toBe(true);
    expect(upper.reveal()).toBe('ABC');
    expect(() => String(upper)).toThrow(/Secret TOKEN cannot be converted/);
    expect(() => upper.toString()).toThrow(/Secret TOKEN cannot be converted to a string/);
    expect(s.equals('abc')).toBe(true);
    expect(s.equals(secret('abc'))).toBe(true);
    expect(s.equals('abd')).toBe(false);
    expect(s.equals('abcd')).toBe(false);
    expect(s.equals('')).toBe(false);
  });

  it('refuses primitive conversion and reports its tag; reveal on a forged object fails', () => {
    const s = secret(42, 'PIN');
    expect(() => +(s as unknown as number)).toThrow(SecretLeakError);
    expect(() => s[Symbol.toPrimitive]()).toThrow(/converted to a primitive/);
    expect(Object.prototype.toString.call(s)).toBe('[object Secret]');
    const forged = Object.create(Secret.prototype) as Secret<string>;
    expect(() => forged.reveal()).toThrow(TypeError);
    expect(isSecret(forged)).toBe(false);
    expect(isSecret('x')).toBe(false);
  });

  it('redactSecrets replaces secrets deeply, flattens errors and marks cycles', () => {
    const cyclic: Record<string, unknown> = { key: secret('k') };
    cyclic.self = cyclic;
    const out = redactSecrets({ list: [secret('a'), 1, null], err: new TypeError('boom'), cyclic, n: 3 }) as Record<string, unknown>;
    expect(out).toEqual({
      list: ['[REDACTED]', 1, null],
      err: { name: 'TypeError', message: 'boom' },
      cyclic: { key: '[REDACTED]', self: '[Circular]' },
      n: 3,
    });
    expect(redactSecrets(secret('x'))).toBe('[REDACTED]');
    expect(redactSecrets('plain')).toBe('plain');
  });

  it('redactSecrets keeps dates/URLs/RegExps, walks Maps and Sets, and summarises binary (PJK-23)', () => {
    const at = new Date('2026-01-02T03:04:05Z');
    const out = redactSecrets({
      at,
      url: new URL('https://example.com/x?y=1'),
      re: /a+b/gi,
      map: new Map<unknown, unknown>([['k', secret('v')], [secret('key'), 1]]),
      set: new Set([secret('s'), 2]),
      buf: Buffer.from('abcd'),
      bytes: new Uint8Array(3),
      ab: new ArrayBuffer(5),
    }) as Record<string, unknown>;
    expect(out.at).toBeInstanceOf(Date);
    expect((out.at as Date).toISOString()).toBe(at.toISOString());
    expect(out.at).not.toBe(at);
    expect(String(out.url)).toBe('https://example.com/x?y=1');
    expect(String(out.re)).toBe('/a+b/gi');
    expect(out.map).toEqual([['k', '[REDACTED]'], ['[REDACTED]', 1]]);
    expect(out.set).toEqual(['[REDACTED]', 2]);
    expect(out.buf).toBe('[Binary 4 bytes]');
    expect(out.bytes).toBe('[Binary 3 bytes]');
    expect(out.ab).toBe('[Binary 5 bytes]');
  });
});

describe('secret sources', () => {
  it('envSecretSource reads on every call and fails when missing', () => {
    const env: Record<string, string | undefined> = { API: 'one' };
    const src = envSecretSource('API', env);
    expect(src()).toBe('one');
    env.API = 'two';
    expect(src()).toBe('two');
    env.API = '';
    expect(() => src()).toThrow(/Missing required secret environment variable API/);
  });

  it('fileSecretSource trims trailing newlines and refuses an empty file', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'pledge-secret-file-'));
    try {
      const f = join(dir, 'secret');
      writeFileSync(f, 'mounted-value\r\n');
      expect(await fileSecretSource(f)()).toBe('mounted-value');
      writeFileSync(f, '\n');
      await expect(fileSecretSource(f)()).rejects.toThrow(/is empty/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('RotatingSecret (goal 148)', () => {
  it('rotates without restart: old values verify through the overlap, then stop', async () => {
    let value = 'v1';
    let now = 1_000;
    const rotations: number[] = [];
    const r = await rotatingSecret(() => value, { label: 'SESSION', refreshMs: 0, overlapMs: 500, now: () => now, onRotate: (i) => rotations.push(i.previous) });
    expect(r.current().reveal()).toBe('v1');
    expect(await r.reload()).toBe(false);

    value = 'v2';
    expect(await r.reload()).toBe(true);
    expect(r.current().reveal()).toBe('v2');
    expect(r.accepted().map((s) => s.reveal())).toEqual(['v2', 'v1']);
    const ring = r.keyring();
    expect(ring.current()).toBe('v2');
    expect(ring.previous()).toEqual(['v1']);
    expect(rotations).toEqual([1]);

    now += 501;
    expect(r.accepted().map((s) => s.reveal())).toEqual(['v2']);
    expect(ring.previous()).toEqual([]);
    expect(() => String(r.current())).toThrow(/Secret SESSION/);
    r.stop();
    r.stop();
  });

  it('refreshes on a timer and keeps the last good value when the source fails', async () => {
    vi.useFakeTimers();
    let value: string | Error = 'a';
    const r = await RotatingSecret.create(() => {
      if (value instanceof Error) throw value;
      return value;
    }, { refreshMs: 1000 });
    value = 'b';
    await vi.advanceTimersByTimeAsync(1000);
    expect(r.current().reveal()).toBe('b');
    value = new Error('vault down');
    await vi.advanceTimersByTimeAsync(1000);
    expect(r.current().reveal()).toBe('b');
    r.stop();
  });

  it('reports refresh failures through onError, or a throttled console.warn (PJK-24)', async () => {
    vi.useFakeTimers();
    const errors: unknown[] = [];
    const boom = new Error('vault down');
    let failing = false;
    const r = await RotatingSecret.create(() => {
      if (failing) throw boom;
      return 'a';
    }, { refreshMs: 1000, label: 'S', onError: (e, info) => errors.push([e, info.label]) });
    failing = true;
    await vi.advanceTimersByTimeAsync(2000);
    expect(errors).toEqual([[boom, 'S'], [boom, 'S']]);
    r.stop();

    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const q = await RotatingSecret.create(() => { throw boom; }, { refreshMs: 1000, label: 'Q' }).catch(() => null);
      expect(q).toBeNull(); // boot failure still throws
      let fail = false;
      const w = await RotatingSecret.create(() => {
        if (fail) throw boom;
        return 'a';
      }, { refreshMs: 1000, label: 'W' });
      fail = true;
      await vi.advanceTimersByTimeAsync(10_000);
      expect(warn).toHaveBeenCalledTimes(1);
      expect(String(warn.mock.calls[0]![0])).toMatch(/RotatingSecret W: refresh failed.*vault down/);
      await vi.advanceTimersByTimeAsync(5 * 60_000);
      expect(warn).toHaveBeenCalledTimes(2);
      expect(w.current().reveal()).toBe('a');
      w.stop();
    } finally {
      warn.mockRestore();
    }
  });

  it('fails at boot when the source is unavailable', async () => {
    await expect(rotatingSecret(() => { throw new Error('no secret'); })).rejects.toThrow('no secret');
  });
});
