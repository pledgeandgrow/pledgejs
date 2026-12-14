/**
 * Consent records kept as evidence (ROADMAP-2 goal 160).
 *
 * `ConsentManager` (consent.ts) keeps the visitor's current choice in a
 * signed cookie. A ledger keeps the proof: every time a subject gives,
 * changes or withdraws consent an event is appended with the exact policy
 * text version (and its sha256) they saw, when, and through which UI.
 * Events are hash-chained per subject (the audit-log chain from
 * pledgestack-shared), so an edited, removed or reordered record shows up in
 * `verify()`.
 *
 * ```ts
 * const ledger = createConsentLedger({
 *   policies: [{ version: '2026-01', text: policyV1 }, { version: '2026-06', text: policyV2 }],
 *   store: sqlConsentStore(db),
 * });
 * await ledger.give(user.id, { analytics: true }, { source: 'banner', ip: req.ip });
 * await ledger.has(user.id, 'analytics');     // true while the subject's version is current
 * await ledger.withdraw(user.id, ['analytics']);
 * await ledger.evidence(user.id);             // every event + the policy texts + chain check
 * ```
 */

import { GENESIS_HASH, auditEntryHash, sha256Hex, sql, truncateIp, verifyAuditChain, type SqlQuery } from 'pledgestack-shared';
import type { ConsentCategory, ConsentState } from './consent';

export interface ConsentPolicyText {
  /** Version label shown to the subject, e.g. `'2026-06'`. */
  version: string;
  /** The exact text the subject agreed to. */
  text: string;
}

export type ConsentChoices = Partial<Record<ConsentCategory, boolean>>;

export interface ConsentEvent {
  subject: string;
  action: 'given' | 'changed' | 'withdrawn';
  /** Every category's state after this event. */
  categories: Record<ConsentCategory, boolean>;
  policyVersion: string;
  /** sha256 of the policy text the subject saw. */
  policyHash: string;
  /** ISO-8601 time of the event. */
  at: string;
  /** Where the choice was made, e.g. `'banner'`, `'settings'`, `'api'`. */
  source?: string;
  /** The subject's address, truncated (IPv4 /24, IPv6 /48). */
  ip?: string;
  prevHash: string;
  hash: string;
}

/** Append-only storage for consent events. */
export interface ConsentEventStore {
  append(event: ConsentEvent): Promise<void>;
  /** The subject's events, oldest first. */
  list(subject: string): Promise<ConsentEvent[]>;
}

export function memoryConsentStore(): ConsentEventStore & { readonly events: ConsentEvent[] } {
  const events: ConsentEvent[] = [];
  return {
    events,
    async append(e) {
      events.push(structuredClone(e));
    },
    async list(subject) {
      return events.filter((e) => e.subject === subject).map((e) => structuredClone(e));
    },
  };
}

/** The part of a database adapter the SQL store needs (`@pledgestack/kit`'s `Database` fits). */
export interface ConsentDatabase {
  query<T = Record<string, unknown>>(q: SqlQuery): Promise<T[]>;
  execute(q: SqlQuery): Promise<{ rowsAffected: number }>;
}

/** DDL for the SQL store (portable across SQLite and Postgres). */
export function consentEventsTableSql(table = 'consent_events'): string {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(table)) throw new Error(`invalid table name ${JSON.stringify(table)}`);
  return `CREATE TABLE IF NOT EXISTS ${table} (
  seq INTEGER PRIMARY KEY,
  subject TEXT NOT NULL,
  at TEXT NOT NULL,
  event TEXT NOT NULL,
  hash TEXT NOT NULL UNIQUE
)`;
}

/**
 * Stores events as JSON rows in `table` (create it with
 * `consentEventsTableSql()` in a migration). The store only inserts and
 * reads; nothing updates or deletes a row.
 */
export function sqlConsentStore(db: ConsentDatabase, options: { table?: string } = {}): ConsentEventStore {
  const table = sql.identifier(options.table ?? 'consent_events');
  return {
    async append(e) {
      const [{ n }] = await db.query<{ n: number | string | null }>(sql`SELECT MAX(seq) AS n FROM ${table}`);
      await db.execute(sql`INSERT INTO ${table} (seq, subject, at, event, hash) VALUES (${Number(n ?? 0) + 1}, ${e.subject}, ${e.at}, ${JSON.stringify(e)}, ${e.hash})`);
    },
    async list(subject) {
      const rows = await db.query<{ event: string }>(sql`SELECT event FROM ${table} WHERE subject = ${subject} ORDER BY seq`);
      return rows.map((r) => JSON.parse(r.event) as ConsentEvent);
    },
  };
}

export interface ConsentStatus {
  subject: string;
  categories: Record<ConsentCategory, boolean>;
  /** Version the subject last answered, or null when they never did. */
  policyVersion: string | null;
  /** True when that version is the current policy. */
  current: boolean;
  /** True when the subject must be asked (never asked, or the policy changed). */
  needsConsent: boolean;
  updatedAt: string | null;
}

export interface ConsentEvidence {
  subject: string;
  events: ConsentEvent[];
  /** The text of every policy version the events refer to. */
  policies: Record<string, { text: string; hash: string } | { missing: true; hash: string }>;
  /** Chain check over the subject's events. */
  chainValid: boolean;
  brokenAt?: number;
  /** Events whose recorded policy hash differs from the configured text (the text was edited after the fact). */
  policyMismatches: number[];
}

export interface ConsentLedgerOptions {
  /** Every policy version, oldest first; the last one is current. */
  policies: readonly ConsentPolicyText[];
  store: ConsentEventStore;
  now?: () => number;
}

const CATEGORIES: ConsentCategory[] = ['necessary', 'analytics', 'marketing', 'functional'];

function stateFrom(choices: ConsentChoices, base?: Record<ConsentCategory, boolean>): Record<ConsentCategory, boolean> {
  const out = {} as Record<ConsentCategory, boolean>;
  for (const c of CATEGORIES) out[c] = c === 'necessary' ? true : (choices[c] ?? base?.[c] ?? false);
  return out;
}

export type ConsentLedger = ReturnType<typeof createConsentLedger>;

export function createConsentLedger(options: ConsentLedgerOptions) {
  if (options.policies.length === 0) throw new Error('consent ledger: at least one policy version is required');
  const policies = new Map<string, { text: string; hash: string }>();
  for (const p of options.policies) {
    if (!p.version || typeof p.text !== 'string' || !p.text.trim()) throw new Error('consent ledger: each policy needs a version and its text');
    if (policies.has(p.version)) throw new Error(`consent ledger: policy version "${p.version}" is listed twice`);
    policies.set(p.version, { text: p.text, hash: sha256Hex(p.text) });
  }
  const current = options.policies[options.policies.length - 1].version;
  const now = options.now ?? Date.now;
  const { store } = options;
  // Writes are serialised in-process so two concurrent answers from the same
  // subject cannot fork their hash chain.
  let queue: Promise<unknown> = Promise.resolve();
  const serial = <T>(fn: () => Promise<T>): Promise<T> => {
    const p = queue.then(fn, fn);
    queue = p.catch(() => undefined);
    return p;
  };

  function checkSubject(subject: string): void {
    if (typeof subject !== 'string' || subject.length === 0 || subject.length > 256) throw new Error('consent ledger: subject must be a non-empty string');
  }

  async function append(
    subject: string,
    action: ConsentEvent['action'],
    categories: Record<ConsentCategory, boolean>,
    meta: { source?: string; ip?: string; policyVersion?: string },
  ): Promise<ConsentEvent> {
    const version = meta.policyVersion ?? current;
    const policy = policies.get(version);
    if (!policy) throw new Error(`consent ledger: unknown policy version "${version}"`);
    const prev = (await store.list(subject)).at(-1);
    const body: Omit<ConsentEvent, 'hash'> = {
      subject,
      action,
      categories,
      policyVersion: version,
      policyHash: policy.hash,
      at: new Date(now()).toISOString(),
      ...(meta.source ? { source: String(meta.source).slice(0, 64) } : {}),
      ...(meta.ip ? { ip: truncateIp(meta.ip) } : {}),
      prevHash: prev?.hash ?? GENESIS_HASH,
    };
    const event = { ...body, hash: auditEntryHash(body) } as ConsentEvent;
    await store.append(event);
    return event;
  }

  async function status(subject: string): Promise<ConsentStatus> {
    checkSubject(subject);
    const last = (await store.list(subject)).at(-1);
    if (!last) {
      return { subject, categories: stateFrom({}), policyVersion: null, current: false, needsConsent: true, updatedAt: null };
    }
    const isCurrent = last.policyVersion === current;
    return { subject, categories: last.categories, policyVersion: last.policyVersion, current: isCurrent, needsConsent: !isCurrent, updatedAt: last.at };
  }

  return {
    /** The current policy version. */
    currentVersion: current,
    policyText(version: string = current) {
      return policies.get(version)?.text;
    },
    /** Records the subject's choices against the current policy (`'changed'` when they had answered before). */
    async give(subject: string, choices: ConsentChoices, meta: { source?: string; ip?: string; policyVersion?: string } = {}) {
      checkSubject(subject);
      return serial(async () => {
        const prev = (await store.list(subject)).at(-1);
        return append(subject, prev ? 'changed' : 'given', stateFrom(choices), meta);
      });
    },
    /** Changes some categories, keeping the others; the subject must have answered before. */
    async change(subject: string, choices: ConsentChoices, meta: { source?: string; ip?: string } = {}) {
      checkSubject(subject);
      return serial(async () => {
        const prev = (await store.list(subject)).at(-1);
        if (!prev) throw new Error('consent ledger: nothing to change — the subject has not given consent');
        return append(subject, 'changed', stateFrom(choices, prev.categories), meta);
      });
    },
    /** Withdraws the listed categories (default: every non-necessary one). */
    async withdraw(subject: string, categories?: readonly ConsentCategory[], meta: { source?: string; ip?: string } = {}) {
      checkSubject(subject);
      return serial(async () => {
        const prev = (await store.list(subject)).at(-1);
        const off: ConsentChoices = {};
        for (const c of categories ?? CATEGORIES) if (c !== 'necessary') off[c] = false;
        return append(subject, 'withdrawn', stateFrom(off, prev?.categories), { ...meta, policyVersion: prev?.policyVersion ?? current });
      });
    },
    status,
    /** True when the subject granted `category` under the current policy. */
    async has(subject: string, category: ConsentCategory): Promise<boolean> {
      if (category === 'necessary') return true;
      const s = await status(subject);
      return s.current && s.categories[category] === true;
    },
    /** The subject's current state in `ConsentManager`'s cookie shape (for `consentCookie`). */
    async cookieState(subject: string): Promise<ConsentState | null> {
      const s = await status(subject);
      if (!s.policyVersion || !s.updatedAt) return null;
      const t = Date.parse(s.updatedAt);
      return { version: s.policyVersion, updatedAt: t, records: CATEGORIES.map((c) => ({ category: c, granted: s.categories[c], timestamp: t, version: s.policyVersion! })) };
    },
    /** Everything needed to prove what the subject agreed to, and when. */
    async evidence(subject: string): Promise<ConsentEvidence> {
      checkSubject(subject);
      const events = await store.list(subject);
      const chain = verifyAuditChain(events);
      const used: ConsentEvidence['policies'] = {};
      const policyMismatches: number[] = [];
      events.forEach((e, i) => {
        const p = policies.get(e.policyVersion);
        used[e.policyVersion] = p ?? { missing: true, hash: e.policyHash };
        if (!p || p.hash !== e.policyHash) policyMismatches.push(i);
      });
      return { subject, events, policies: used, chainValid: chain.ok, ...(chain.ok ? {} : { brokenAt: chain.brokenAt }), policyMismatches };
    },
  };
}
