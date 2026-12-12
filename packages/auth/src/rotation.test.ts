import { describe, expect, it, afterEach } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileSecretSource, rotatingSecret, type RotatingSecret } from '@pledgestack/secret';
import { SessionManager, InMemorySecurityStore } from './index';

/** ROADMAP-2 goal 148 — rotate the session key with live sessions, no restart. */
describe('session key rotation without restart', () => {
  let dir: string;
  let ring: RotatingSecret | null = null;
  afterEach(() => {
    ring?.stop();
    rmSync(dir, { recursive: true, force: true });
  });

  for (const encrypt of [false, true]) {
    it(`old sessions verify during the overlap and stop after it (encrypt: ${encrypt})`, async () => {
      dir = mkdtempSync(join(tmpdir(), 'pledge-rot-'));
      const file = join(dir, 'session-key');
      writeFileSync(file, `${'A'.repeat(40)}\n`);
      let now = 1_000_000;
      const rotations: number[] = [];
      ring = await rotatingSecret(fileSecretSource(file), { refreshMs: 0, overlapMs: 60_000, now: () => now, label: 'SESSION_KEY', onRotate: (i) => rotations.push(i.previous) });
      const sessions = new SessionManager({ keyring: ring.keyring(), encrypt, store: new InMemorySecurityStore() });

      const before = await sessions.issueSession({ userId: 'u1' });

      // Rotate: the mounted secret file changes; the process keeps running.
      writeFileSync(file, `${'B'.repeat(40)}\n`);
      expect(await ring.reload()).toBe(true);
      expect(await ring.reload()).toBe(false);
      expect(rotations).toEqual([1]);

      const after = await sessions.issueSession({ userId: 'u2' });
      expect((await sessions.verifySessionAsync(before))?.userId).toBe('u1');
      expect((await sessions.verifySessionAsync(after))?.userId).toBe('u2');

      // New tokens are signed with the new key only.
      const onlyOld = new SessionManager({ secret: 'A'.repeat(40), encrypt });
      expect(onlyOld.verifySession(after)).toBeNull();

      now += 60_001;
      expect(await sessions.verifySessionAsync(before)).toBeNull();
      expect((await sessions.verifySessionAsync(after))?.userId).toBe('u2');
    });
  }

  it('a failing source keeps the last good value', async () => {
    dir = mkdtempSync(join(tmpdir(), 'pledge-rot-'));
    const file = join(dir, 'k');
    writeFileSync(file, 'one');
    ring = await rotatingSecret(fileSecretSource(file), { refreshMs: 0 });
    rmSync(file);
    await expect(ring.reload()).rejects.toThrow();
    expect(ring.current().reveal()).toBe('one');
    expect(() => String(ring!.current())).toThrow();
  });

  it('refuses a manager with neither secret nor keyring', () => {
    dir = mkdtempSync(join(tmpdir(), 'pledge-rot-'));
    expect(() => new SessionManager({})).toThrow(/secret or a keyring/);
  });
});
