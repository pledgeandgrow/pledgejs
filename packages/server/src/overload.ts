/**
 * Overload protection: a server that accepts more work than it can finish
 * gets slower for everyone until nothing is answered in time. Above
 * `PLEDGE_MAX_INFLIGHT` requests being worked on (default 1000 per process),
 * the excess is answered at once with 503 and `Retry-After`. Health and
 * readiness checks and files are not counted, and a request stops counting
 * once its answer starts: an open event stream takes no slot.
 */
import { envLimit } from './env-limits';

export const DEFAULT_MAX_INFLIGHT = 1000;

export interface OverloadGate {
  /** A slot, or null when there is none. Call `release` once, whatever happens. */
  enter(): { release(): void } | null;
  /** Requests being worked on now. */
  readonly active: number;
  /** Requests refused since the start. */
  readonly refused: number;
  readonly limit: number;
}

export function createOverloadGate(limit = envLimit('PLEDGE_MAX_INFLIGHT', DEFAULT_MAX_INFLIGHT), warn: (msg: string) => void = console.warn): OverloadGate {
  let active = 0;
  let refused = 0;
  let warnedAt = -Infinity;
  return {
    enter() {
      if (active >= limit) {
        refused++;
        // One line a minute: logging every refusal would add to the load.
        if (Date.now() - warnedAt > 60_000) {
          warnedAt = Date.now();
          warn(`[pledgestack] overloaded: ${limit} requests are being worked on, so new ones get 503 (${refused} refused so far). Raise PLEDGE_MAX_INFLIGHT, add instances (pledge start --reload --workers <n>), or find the slow route with pledge start --profile.`);
        }
        return null;
      }
      active++;
      let open = true;
      return {
        release() {
          if (!open) return;
          open = false;
          active--;
        },
      };
    },
    get active() { return active; },
    get refused() { return refused; },
    get limit() { return limit; },
  };
}
