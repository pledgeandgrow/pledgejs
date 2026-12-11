/**
 * PII marking (ROADMAP goal 60).
 *
 * Mark personal data with `pii(value)` (or a kit schema field with
 * `.pii()`). Marked values:
 * - render as `[PII]` when logged, stringified or serialised — the framework
 *   logger (pledgestack-server) and the kit audit log redact them;
 * - are refused by analytics / third-party senders built with
 *   `createThirdPartySender()` unless a consent check passes for the
 *   sender's category; with consent the values are revealed for that send.
 */

import {
  pii,
  isPii,
  revealPii,
  containsPii,
  redactPii,
  revealAllPii,
  markPiiFields,
  piiCategory,
  PII_REDACTED,
  type Pii,
  type PledgeRequest,
} from 'pledgestack-shared';
import type { ConsentCategory, ConsentManager } from './consent';

export { pii, isPii, revealPii, containsPii, redactPii, revealAllPii, markPiiFields, piiCategory, PII_REDACTED, type Pii };

/** Thrown when a payload with personal data would leave without consent. */
export class PiiConsentError extends Error {
  readonly status = 403;
  constructor(readonly destination: string, readonly category: ConsentCategory) {
    super(`Refusing to send personal data to "${destination}": no ${category} consent`);
    this.name = 'PiiConsentError';
  }
}

/** A consent check: a boolean, a function, or a ConsentManager + request. */
export type ConsentCheck =
  | boolean
  | (() => boolean | Promise<boolean>)
  | { manager: Pick<ConsentManager, 'hasConsent'>; req: PledgeRequest };

async function consented(check: ConsentCheck | undefined, category: ConsentCategory): Promise<boolean> {
  if (check === undefined) return false;
  if (typeof check === 'boolean') return check;
  if (typeof check === 'function') return (await check()) === true;
  return check.manager.hasConsent(check.req, category);
}

/**
 * Throws `PiiConsentError` when `payload` contains `pii()`-marked values and
 * the consent check does not pass. Returns the payload with the values
 * revealed (consented) or unchanged (no personal data).
 */
export async function assertPiiConsent<T>(
  payload: T,
  options: { destination: string; category?: ConsentCategory; consent?: ConsentCheck },
): Promise<T> {
  if (!containsPii(payload)) return payload;
  const category = options.category ?? 'analytics';
  if (!(await consented(options.consent, category))) throw new PiiConsentError(options.destination, category);
  return revealAllPii(payload);
}

export interface ThirdPartySenderOptions {
  /** Name for errors/logs, e.g. 'plausible' or 'crm'. */
  destination: string;
  /** Consent category the destination needs (default 'analytics'). */
  category?: ConsentCategory;
  /**
   * What to do with personal data when consent is missing: `'refuse'`
   * (default) throws `PiiConsentError`; `'redact'` sends the payload with
   * every marked value replaced by `[PII]`.
   */
  withoutConsent?: 'refuse' | 'redact';
}

/**
 * Wraps a function that sends data to an analytics service or another third
 * party. Each call takes the payload and the consent check for that send.
 *
 * ```ts
 * const track = createThirdPartySender(async (e) => { ... }, { destination: 'analytics' });
 * await track({ event: 'signup', email: pii(email) }, { manager: consent, req }); // throws without consent
 * ```
 */
export function createThirdPartySender<T, R>(
  send: (payload: T) => R | Promise<R>,
  options: ThirdPartySenderOptions,
): (payload: T, consent?: ConsentCheck) => Promise<R> {
  const category = options.category ?? 'analytics';
  return async (payload, consent) => {
    if (!containsPii(payload)) return send(payload);
    if (await consented(consent, category)) return send(revealAllPii(payload));
    if (options.withoutConsent === 'redact') return send(redactPii(payload));
    throw new PiiConsentError(options.destination, category);
  };
}
