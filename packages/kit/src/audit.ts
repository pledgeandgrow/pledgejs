/**
 * Audit log (ROADMAP goal 70): who changed what, recorded automatically by
 * every `action()` (see ./action.ts). Sinks are pluggable; the default keeps
 * entries in memory (bounded). PII fields are redacted before an entry
 * reaches any sink.
 */

import { appendFileSync, readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { GENESIS_HASH, auditEntryHash, isPii, parseAuditLogLines, revealPii, verifyAuditChain, type AuditChainResult } from 'pledgestack-shared';
import { ensureFolder, withWriteAccessSync } from './write-access';

export { GENESIS_HASH, auditEntryHash, verifyAuditChain, type AuditChainResult };

export interface AuditEvent {
  /** Monotonic per-process sequence number. */
  seq: number;
  at: string;
  /** Actor id, or `null` for anonymous/system actions. */
  actor: string | null;
  tenant?: string;
  /** Action name, e.g. `orders.refund`. */
  action: string;
  /** What was acted on, e.g. `orders/ord_123`. */
  target?: string;
  outcome: 'success' | 'denied' | 'invalid' | 'error';
  /** Field-level change set: `{ status: { from: 'paid', to: 'refunded' } }`. */
  diff?: Record<string, { from: unknown; to: unknown }>;
  /** Extra non-PII metadata. */
  meta?: Record<string, unknown>;
  /**
   * ROADMAP-2 goal 143: hash of the previous entry (`GENESIS_HASH` for the
   * first), so editing, deleting or reordering any entry breaks the chain.
   */
  prevHash?: string;
  /** sha256 over the canonical JSON of this entry without `hash`. */
  hash?: string;
}

/** Parses a JSON-lines audit log file (as written by `jsonlAuditSink`). */
export function readAuditLogFile(path: string): AuditEvent[] {
  const { entries, badLine } = parseAuditLogLines(readFileSync(path, 'utf-8'));
  if (badLine) throw new Error(`${path}:${badLine}: not a JSON audit entry`);
  return entries as unknown as AuditEvent[];
}

/**
 * Appends one JSON line per event — `pledge audit verify-log <file>` checks the
 * chain. In production the app needs the right to write there:
 * `fs:write:./data` for `data/audit.jsonl`.
 */
export function jsonlAuditSink(path: string): AuditSink {
  const folder = dirname(path);
  return {
    write: (event) => withWriteAccessSync(folder, () => {
      ensureFolder(folder);
      appendFileSync(path, `${JSON.stringify(event)}\n`, { mode: 0o600 });
    }),
  };
}

export interface AuditSink {
  write(event: AuditEvent): void | Promise<void>;
}

/** Thrown by a sink shared with other instances: the number is taken, read the end of the chain again. */
export class AuditConflictError extends Error {
  constructor(seq: number) {
    super(`audit entry ${seq} already exists`);
    this.name = 'AuditConflictError';
  }
}

export const REDACTED = '[REDACTED]';

export class MemoryAuditSink implements AuditSink {
  readonly events: AuditEvent[] = [];
  constructor(private readonly max = 10_000) {}
  write(event: AuditEvent): void {
    this.events.push(event);
    if (this.events.length > this.max) this.events.splice(0, this.events.length - this.max);
  }
  clear(): void {
    this.events.length = 0;
  }
}

function plain(v: unknown): unknown {
  if (v === undefined || v === null) return v ?? null;
  // ROADMAP goal 60: values marked pii() never reach an audit sink.
  if (isPii(v)) return REDACTED;
  if (typeof v === 'bigint') return v.toString();
  if (v instanceof Date) return v.toISOString();
  if (typeof v === 'object' && typeof (v as { toJSON?: unknown }).toJSON === 'function') return (v as { toJSON(): unknown }).toJSON();
  return v;
}

function equal(a: unknown, b: unknown): boolean {
  // Compare the underlying values: two pii() boxes both render as REDACTED.
  return JSON.stringify(plain(revealPii(a))) === JSON.stringify(plain(revealPii(b)));
}

/**
 * Field-level diff of two records. Keys in `pii` keep their presence in the
 * diff (so "email changed" is auditable) but both values are redacted.
 */
export function auditDiff(
  before: Record<string, unknown> | null | undefined,
  after: Record<string, unknown> | null | undefined,
  pii: readonly string[] = [],
): Record<string, { from: unknown; to: unknown }> {
  const out: Record<string, { from: unknown; to: unknown }> = {};
  const keys = new Set([...Object.keys(before ?? {}), ...Object.keys(after ?? {})]);
  const redact = new Set(pii);
  for (const k of [...keys].sort()) {
    const from = before?.[k];
    const to = after?.[k];
    if (equal(from, to)) continue;
    out[k] = redact.has(k) || isPii(from) || isPii(to)
      ? { from: from === undefined ? null : REDACTED, to: to === undefined ? null : REDACTED }
      : { from: plain(from) ?? null, to: plain(to) ?? null };
  }
  return out;
}

const PII_META_KEYS = /(email|phone|password|secret|token|address|name|ssn|iban|card)/i;
/**
 * Diff keys redacted by name, whether or not the schema marks them `.pii()`.
 * A change-password action has no PII flag on `newPassword`, and an entry in
 * the hash-chained log cannot be removed later without breaking the chain.
 * Narrower than the meta pattern: a bare `name` (a product's, a project's)
 * stays readable in the diff.
 */
const SENSITIVE_DIFF_KEYS = /(pass(word|wd|phrase)|secret|token|api[-_]?key|private[-_]?key|credential|otp|cvv|ssn|iban|card|email|phone|address|(first|last|full|legal|maiden)[-_]?name)/i;

export interface AuditLog {
  record(event: Omit<AuditEvent, 'seq' | 'at'> & { pii?: readonly string[] }): Promise<AuditEvent>;
  readonly sinks: readonly AuditSink[];
}

export interface AuditLogOptions {
  sinks?: AuditSink[];
  now?: () => Date;
  /** Hash-chain entries (goal 143). Default true. */
  chain?: boolean;
  /**
   * Resume a chain after a restart: the hash and seq of the last stored entry.
   * A function is asked before every entry, for storage that other instances
   * write to as well.
   */
  resume?: { hash: string; seq: number } | (() => Promise<{ hash: string; seq: number } | undefined>);
  /**
   * @internal The database transaction `record()` is called in. Its entries only
   * wait for each other: an earlier one from outside may wait for the transaction.
   */
  lane?: () => object | undefined;
}

export function createAuditLog(options: AuditLogOptions = {}): AuditLog {
  const sinks = options.sinks ?? [new MemoryAuditSink()];
  const now = options.now ?? (() => new Date());
  const chain = options.chain !== false;
  const { resume } = options;
  const stored = typeof resume === 'function' ? resume : undefined;
  let seq = typeof resume === 'object' ? resume.seq : 0;
  let prevHash = typeof resume === 'object' ? resume.hash : GENESIS_HASH;
  // Entries are chained and written in call order even when record() calls overlap.
  const outside = {};
  const tails = new WeakMap<object, Promise<unknown>>();
  return {
    sinks,
    async record(input) {
      const { pii = [], ...rest } = input;
      const base: Omit<AuditEvent, 'seq'> = { ...rest, at: now().toISOString() };
      if (rest.diff) {
        // A copy: the caller's diff object is never modified.
        const diff: Record<string, { from: unknown; to: unknown }> = {};
        for (const [k, d] of Object.entries(rest.diff)) {
          diff[k] = pii.includes(k) || SENSITIVE_DIFF_KEYS.test(k) || isPii(d.from) || isPii(d.to)
            ? { from: d.from === null ? null : REDACTED, to: d.to === null ? null : REDACTED }
            : { from: d.from, to: d.to };
        }
        base.diff = diff;
      }
      if (rest.meta) {
        const meta: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(rest.meta)) meta[k] = pii.includes(k) || PII_META_KEYS.test(k) ? REDACTED : plain(v);
        base.meta = meta;
      }
      const write = async (): Promise<AuditEvent> => {
        for (let attempt = 1; ; attempt++) {
          try {
            return await append();
          } catch (e) {
            if (!stored || !(e instanceof AuditConflictError) || attempt >= 20) throw e;
            await new Promise((resolve) => setTimeout(resolve, Math.random() * 10 * attempt));
          }
        }
      };
      const append = async (): Promise<AuditEvent> => {
        const last = stored ? (await stored()) ?? { seq: 0, hash: GENESIS_HASH } : { seq, hash: prevHash };
        const event: AuditEvent = { ...base, seq: last.seq + 1 };
        if (chain) {
          event.prevHash = last.hash;
          event.hash = auditEntryHash(event);
        }
        Object.freeze(event);
        for (const sink of sinks) await sink.write(event);
        // Advance the chain only once every sink has the entry: a failed
        // write must not leave a gap that later looks like tampering.
        seq = event.seq;
        if (chain && event.hash) prevHash = event.hash;
        return event;
      };
      const lane = options.lane?.() ?? outside;
      const p = (tails.get(lane) ?? Promise.resolve()).then(write);
      tails.set(lane, p.catch(() => undefined));
      return p;
    },
  };
}

let defaultLog: AuditLog | null = null;

/** Process-wide default audit log (in-memory sink) used by `action()` when none is configured. */
export function getDefaultAuditLog(): AuditLog {
  defaultLog ??= createAuditLog();
  return defaultLog;
}

export function setDefaultAuditLog(log: AuditLog): void {
  defaultLog = log;
}

/** Shape of `PledgeConfig.actionAudit` events (pledgestack-shared `ActionAuditEvent`). */
export interface FrameworkActionAuditEvent {
  actionId: string;
  kind: 'server-fn' | 'action' | 'unknown';
  clientIdentifier: string;
  ok: boolean;
  status: number;
  durationMs: number;
}

/**
 * Bridges the framework's server-action endpoint hook into an audit log,
 * so plain `serverAction()`/server functions are audited too:
 * `defineConfig({ actionAudit: actionAuditHook(log) })`. The client
 * identifier (an IP) is deliberately not recorded (minimal logging).
 */
export function actionAuditHook(
  log: AuditLog = getDefaultAuditLog(),
  opts: { actor?: () => string | null } = {},
): (event: FrameworkActionAuditEvent) => void {
  return (event) => {
    const outcome: AuditEvent['outcome'] = event.ok
      ? 'success'
      : event.status === 401 || event.status === 403 || event.status === 404 || event.status === 429
        ? 'denied'
        : event.status >= 500
          ? 'error'
          : 'invalid';
    void log.record({
      actor: opts.actor?.() ?? null,
      action: `rpc:${event.actionId}`,
      outcome,
      meta: { kind: event.kind, status: event.status, durationMs: event.durationMs },
    }).catch(() => { /* an audit sink must never break the request it observes */ });
  };
}

/** What the framework hands `tripwires.onTrip` (pledgestack-shared `TripwireEvent`). */
export interface FrameworkTripwireEvent {
  kind: 'path' | 'form-field';
  method: string;
  path: string;
  clientIdentifier: string;
  at: string;
}

/**
 * Records tripwire hits (decoy paths, the decoy form field) in an audit log,
 * so they land in the same hash-chained record as everything else:
 * `defineConfig({ tripwires: { onTrip: tripwireAuditHook(log) } })`. The
 * client identifier is kept (truncated unless full IP logging is on): who
 * probed is the point of a tripwire.
 */
export function tripwireAuditHook(log: AuditLog = getDefaultAuditLog()): (event: FrameworkTripwireEvent) => void {
  return (event) => {
    void log.record({
      actor: null,
      action: `tripwire:${event.kind}`,
      target: event.path,
      outcome: 'denied',
      meta: { method: event.method, client: event.clientIdentifier },
    }).catch(() => { /* an audit sink must never break the request it observes */ });
  };
}
