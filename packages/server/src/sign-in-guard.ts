/** Which requests are sign-in attempts, and how many of a client's run at once (goals 518 and 520). */
import { extractLocale } from 'pledgestack-core';
import { guardedPath, type PledgeConfig } from 'pledgestack-shared';
import type { BruteForceCheckResult } from './safety-net';

/**
 * Auth-sensitive paths covered by default brute-force protection: exact
 * match or path prefix (base + '/'). Operators extend via config.authPaths.
 */
const DEFAULT_AUTH_PATHS = [
  '/login',
  '/log-in',
  '/signin',
  '/sign-in',
  '/auth',
  '/signup',
  '/sign-up',
  '/register',
  '/reset',
  '/reset-password',
  '/forgot-password',
  '/verify',
  '/otp',
  '/2fa',
  '/mfa',
];

/** Whether the brute-force guard covers `pathname`. */
export function isAuthPath(pathname: string, config: Pick<PledgeConfig, 'authPaths' | 'i18n'>): boolean {
  const path = guardedPath(pathname);
  // `/de/login` is the login page too.
  const inner = config.i18n ? extractLocale(path, config.i18n)?.pathWithoutLocale ?? path : path;
  const under = (p: string, bases: string[]) => bases.some((base) => p === base || p.startsWith(`${base}/`));
  if ([path, inner].some((p) => under(p, (config.authPaths ?? []).map(guardedPath)))) return true;
  // `/api/login` and `/api/v1/login` are the login too.
  return [path, inner].some((p) => under(p.replace(/^\/api(?:\/v\d+)?(?=\/)/, ''), DEFAULT_AUTH_PATHS));
}

/** Attempts of one client that may wait for a turn; more are refused. */
const MAX_WAITING = 100;

interface Client {
  running: number;
  /** Requests between `enter` and either a refusal or their turn. */
  entering: number;
  /** How often an attempt ended: a check that began before one is out of date. */
  ended: number;
  waiting: Array<() => void>;
}

/**
 * Lets a client run only as many sign-in attempts at once as it has failures
 * left before the lockout. The others wait, and are checked again: honest
 * sign-ins from one office get through one after the other, a burst of guesses
 * ends at the lockout. Per process; the failures themselves are in the store.
 */
export class SignInGate {
  readonly #clients = new Map<string, Client>();

  /** The lockout to answer with, or a turn to give back with `leave` once the answer is counted. */
  async enter(
    id: string,
    check: () => Promise<BruteForceCheckResult>,
    signal?: AbortSignal,
  ): Promise<BruteForceCheckResult & { leave?: () => void }> {
    let client = this.#clients.get(id);
    if (!client) this.#clients.set(id, (client = { running: 0, entering: 0, ended: 0, waiting: [] }));
    const c = client;
    if (c.waiting.length >= MAX_WAITING) {
      return { allowed: false, requiresCaptcha: false, lockedOut: true, remainingAttempts: 0, retryAfterMs: 1000, lockoutEndsAt: Date.now() + 1000 };
    }
    c.entering++;
    let turn = false;
    try {
      for (;;) {
        signal?.throwIfAborted();
        const ended = c.ended;
        const result = await check();
        signal?.throwIfAborted();
        if (result.lockedOut) return result;
        if (ended !== c.ended) continue;
        if (c.running < Math.max(1, result.remainingAttempts)) {
          c.running++;
          turn = true;
          let left = false;
          return {
            ...result,
            leave: () => {
              if (left) return;
              left = true;
              c.running--;
              c.ended++;
              this.#next(id, c);
            },
          };
        }
        await new Promise<void>((resolve) => {
          const go = () => {
            signal?.removeEventListener('abort', go);
            const at = c.waiting.indexOf(go);
            if (at !== -1) c.waiting.splice(at, 1);
            resolve();
          };
          c.waiting.push(go);
          signal?.addEventListener('abort', go, { once: true });
        });
      }
    } finally {
      c.entering--;
      // One that is refused, or whose visitor left, hands its turn on.
      if (!turn) this.#next(id, c);
    }
  }

  /** Clients with an attempt running or waiting (for tests). */
  get size(): number {
    return this.#clients.size;
  }

  #next(id: string, c: Client): void {
    c.waiting[0]?.();
    if (c.running === 0 && c.entering === 0) this.#clients.delete(id);
  }
}
