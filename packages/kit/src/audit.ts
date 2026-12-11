/**
 * Audit log (ROADMAP goal 70): who changed what, recorded automatically by
 * every `action()` (see ./action.ts). Sinks are pluggable; the default keeps
 * entries in memory (bounded). PII fields are redacted before an entry
 * reaches any sink.
 */

import { isPii, revealPii } from 'pledgestack-shared';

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
}

export interface AuditSink {
  write(event: AuditEvent): void | Promise<void>;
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

export interface AuditLog {
  record(event: Omit<AuditEvent, 'seq' | 'at'> & { pii?: readonly string[] }): Promise<AuditEvent>;
  readonly sinks: readonly AuditSink[];
}

export function createAuditLog(options: { sinks?: AuditSink[]; now?: () => Date } = {}): AuditLog {
  const sinks = options.sinks ?? [new MemoryAuditSink()];
  const now = options.now ?? (() => new Date());
  let seq = 0;
  return {
    sinks,
    async record(input) {
      const { pii = [], ...rest } = input;
      const event: AuditEvent = { ...rest, seq: ++seq, at: now().toISOString() };
      if (event.diff) {
        for (const k of Object.keys(event.diff)) {
          const d = event.diff[k];
          if (pii.includes(k) || isPii(d.from) || isPii(d.to)) {
            event.diff[k] = { from: d.from === null ? null : REDACTED, to: d.to === null ? null : REDACTED };
          }
        }
      }
      if (event.meta) {
        const meta: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(event.meta)) meta[k] = pii.includes(k) || PII_META_KEYS.test(k) ? REDACTED : plain(v);
        event.meta = meta;
      }
      Object.freeze(event);
      for (const sink of sinks) await sink.write(event);
      return event;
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
