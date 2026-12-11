import { describe, it, expect, beforeEach } from 'vitest';
import { detectBot, checkBruteForce, recordFailedAttempt } from './safety-net';

describe('detectBot', () => {
  it('detects Googlebot', () => {
    const result = detectBot({ userAgent: 'Mozilla/5.0 (compatible; Googlebot/2.1)' });
    expect(result.isBot).toBe(true);
    expect(result.confidence).toBeGreaterThan(0);
    expect(result.signals.length).toBeGreaterThan(0);
  });

  it('detects curl', () => {
    const result = detectBot({ userAgent: 'curl/8.0.1' });
    expect(result.isBot).toBe(true);
  });

  it('detects headless Chrome', () => {
    const result = detectBot({ userAgent: 'Mozilla/5.0 (X11; Linux x86_64) HeadlessChrome' });
    expect(result.isBot).toBe(true);
  });

  it('does not flag regular browsers', () => {
    const result = detectBot({ userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36' });
    expect(result.isBot).toBe(false);
  });

  it('handles missing User-Agent (empty UA is suspicious)', () => {
    const result = detectBot({ userAgent: '' });
    // Empty UA is treated as a bot signal
    expect(result.isBot).toBe(true);
  });

  it('detects Python requests', () => {
    const result = detectBot({ userAgent: 'python-requests/2.31.0' });
    expect(result.isBot).toBe(true);
  });
});

describe('checkBruteForce', () => {
  const testId = 'test-user-' + Date.now();

  it('allows first attempt', async () => {
    const result = await checkBruteForce(testId);
    expect(result.allowed).toBe(true);
    expect(result.lockedOut).toBe(false);
    expect(result.requiresCaptcha).toBe(false);
  });

  it('blocks after max attempts', async () => {
    const id = 'brute-test-' + Date.now();
    // Record multiple failed attempts
    for (let i = 0; i < 10; i++) {
      await recordFailedAttempt(id);
    }
    const result = await checkBruteForce(id, { maxAttempts: 5 });
    expect(result.allowed).toBe(false);
    expect(result.lockedOut).toBe(true);
  });

  it('requires captcha after threshold', async () => {
    const id = 'captcha-test-' + Date.now();
    for (let i = 0; i < 3; i++) {
      await recordFailedAttempt(id);
    }
    const result = await checkBruteForce(id, { maxAttempts: 10, captchaThreshold: 3 });
    expect(result.requiresCaptcha).toBe(true);
  });

  it('respects custom config', async () => {
    const id = 'custom-test-' + Date.now() + '-' + Math.random();
    // Record 3 failed attempts with maxAttempts=2 — should be locked out
    await recordFailedAttempt(id, { maxAttempts: 2 });
    await recordFailedAttempt(id, { maxAttempts: 2 });
    const result = await checkBruteForce(id, { maxAttempts: 2 });
    expect(result.allowed).toBe(false);
    expect(result.lockedOut).toBe(true);
  });
});

import { vi, afterEach } from 'vitest';
import { captchaChallengePage } from './safety-net';

describe('brute-force lockout outlasting the counting window', () => {
  afterEach(() => vi.useRealTimers());

  it('stays locked until lockoutDurationMs even after windowMs elapses', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2030-01-01T00:00:00Z'));
    const cfg = { maxAttempts: 2, windowMs: 1000, lockoutDurationMs: 10_000 };
    await recordFailedAttempt('ip-lock', cfg);
    const locked = await recordFailedAttempt('ip-lock', cfg);
    expect(locked.lockedOut).toBe(true);
    vi.advanceTimersByTime(5000); // window passed, lockout not
    expect((await checkBruteForce('ip-lock', cfg)).lockedOut).toBe(true);
    // a further attempt must not silently reset the lock either
    expect((await recordFailedAttempt('ip-lock', cfg)).lockedOut).toBe(true);
  });
});

describe('captchaChallengePage', () => {
  it('escapes the form action', () => {
    expect(captchaChallengePage('/x"><script>1</script>')).not.toContain('<script>');
  });
});

describe('brute-force shared-store plumbing (C-29)', () => {
  it('persists counters through a caller-provided store so replicas share state', async () => {
    const { InMemorySecurityStore } = await import('pledgestack-auth');
    const { setBruteForceStore } = await import('./safety-net');
    const shared = new InMemorySecurityStore();
    setBruteForceStore(shared);
    try {
      const id = 'shared-store-' + Date.now();
      const cfg = { maxAttempts: 3 };
      // Simulated replica A records failures.
      await recordFailedAttempt(id, cfg);
      await recordFailedAttempt(id, cfg);
      // Simulated replica B (same store) observes the count — lockout
      // triggers cross-process because counters live in the store.
      const third = await recordFailedAttempt(id, cfg);
      expect(third.lockedOut).toBe(true);
      // State is genuinely in the store: a fresh read sees the record.
      const raw = await shared.get(`bf:${id}`);
      expect(JSON.parse(raw!).count).toBe(3);
    } finally {
      setBruteForceStore(new InMemorySecurityStore()); // restore a clean default
    }
  });
});
