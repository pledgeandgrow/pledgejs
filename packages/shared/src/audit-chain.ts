/**
 * Tamper-evident audit chain (ROADMAP-2 goal 143). Each audit entry carries
 * `prevHash` (the previous entry's `hash`, or `GENESIS_HASH`) and `hash`
 * (sha256 over its canonical JSON without `hash`), so editing, deleting,
 * inserting or reordering an entry breaks verification. Isomorphic: shared
 * by `@pledgestack/kit` (writes) and `pledge audit verify-log` (checks).
 */

import { sha256Hex } from './crypto';

/** `prevHash` of the first entry in a chain. */
export const GENESIS_HASH = '0'.repeat(64);

export interface ChainedEntry {
  prevHash?: string;
  hash?: string;
  [key: string]: unknown;
}

/** Canonical JSON: sorted keys, `undefined` members dropped. */
export function canonicalAuditJson(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonicalAuditJson).join(',')}]`;
  if (v && typeof v === 'object') {
    const o = v as Record<string, unknown>;
    return `{${Object.keys(o)
      .filter((k) => o[k] !== undefined)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonicalAuditJson(o[k])}`)
      .join(',')}}`;
  }
  return JSON.stringify(v ?? null);
}

/** The hash an entry must carry: sha256 of its canonical JSON without `hash`. */
export function auditEntryHash(entry: object): string {
  const { hash: _ignored, ...rest } = entry as ChainedEntry;
  return sha256Hex(canonicalAuditJson(rest));
}

export interface AuditChainResult {
  ok: boolean;
  /** Entries checked. */
  count: number;
  /** 0-based index of the first broken entry. */
  brokenAt?: number;
  reason?: string;
}

/**
 * Verifies a hash-chained audit log, oldest first. `from` is the expected
 * `prevHash` of the first entry (`GENESIS_HASH` unless the log was rotated).
 */
export function verifyAuditChain(entries: readonly object[], from: string = GENESIS_HASH): AuditChainResult {
  let prev = from;
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i] as ChainedEntry;
    if (typeof e.hash !== 'string' || typeof e.prevHash !== 'string') {
      return { ok: false, count: entries.length, brokenAt: i, reason: 'entry is not chained' };
    }
    if (e.prevHash !== prev) {
      return { ok: false, count: entries.length, brokenAt: i, reason: 'prevHash does not match the previous entry (entry removed, inserted or reordered)' };
    }
    if (auditEntryHash(e) !== e.hash) {
      return { ok: false, count: entries.length, brokenAt: i, reason: 'entry content does not match its hash (entry edited)' };
    }
    prev = e.hash;
  }
  return { ok: true, count: entries.length };
}

/** Parses JSON-lines audit log text; a malformed line is reported as broken. */
export function parseAuditLogLines(text: string): { entries: ChainedEntry[]; badLine?: number } {
  const entries: ChainedEntry[] = [];
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    if (!lines[i].trim()) continue;
    try {
      const v = JSON.parse(lines[i]) as unknown;
      if (!v || typeof v !== 'object' || Array.isArray(v)) return { entries, badLine: i + 1 };
      entries.push(v as ChainedEntry);
    } catch {
      return { entries, badLine: i + 1 };
    }
  }
  return { entries };
}
