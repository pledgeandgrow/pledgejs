/**
 * CSP and Trusted Types violation reports (ROADMAP-2 goal 144).
 *
 * The built-in `/__pledge__/csp-report` endpoint (rate-limited per client in
 * handler.ts) feeds `recordCspReport`, which normalizes both report formats
 * (legacy `report-uri` `{ "csp-report": {…} }` and Reporting API
 * `application/reports+json` arrays) and aggregates them by directive,
 * blocked resource and source file. The summary is bounded, never stores
 * query strings, and is persisted best-effort to `<outDir>/csp-reports.json`
 * for `pledge doctor` (a sandboxed `pledge start` without an `fs:write`
 * grant keeps it in memory only).
 */

import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

export interface CspViolation {
  /** `script-src-elem`, `require-trusted-types-for`, … */
  directive: string;
  /** Blocked resource origin+path, `inline`, `eval`, `trusted-types-sink`, … (no query string). */
  blocked: string;
  /** Page path the violation happened on (no query string). */
  page: string;
  sourceFile?: string;
  line?: number;
  /** True for Trusted Types violations. */
  trustedTypes: boolean;
  disposition: 'enforce' | 'report';
}

export interface CspReportGroup extends CspViolation {
  count: number;
  firstSeen: string;
  lastSeen: string;
}

export interface CspReportSummary {
  version: 1;
  total: number;
  dropped: number;
  groups: CspReportGroup[];
}

const MAX_GROUPS = 200;
const MAX_FIELD = 300;

function str(v: unknown): string | undefined {
  return typeof v === 'string' && v ? v.slice(0, MAX_FIELD) : undefined;
}

/** Origin + path only: query strings and fragments can carry tokens. */
function stripUrl(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  if (!/^[a-z][a-z0-9+.-]*:/i.test(raw)) return raw.split(/[?#]/)[0];
  try {
    const u = new URL(raw);
    if (u.protocol === 'http:' || u.protocol === 'https:' || u.protocol === 'ws:' || u.protocol === 'wss:') return `${u.origin}${u.pathname}`;
    return `${u.protocol}`;
  } catch {
    return raw.split(/[?#]/)[0];
  }
}

function pagePath(raw: string | undefined): string {
  if (!raw) return '/';
  try {
    return new URL(raw).pathname.slice(0, MAX_FIELD);
  } catch {
    return raw.split(/[?#]/)[0].slice(0, MAX_FIELD) || '/';
  }
}

function normalizeOne(body: Record<string, unknown>): CspViolation | null {
  // Legacy report-uri: hyphenated keys. Reporting API: camelCase.
  const directive = str(body['effective-directive']) ?? str(body.effectiveDirective) ?? str(body['violated-directive']) ?? str(body.violatedDirective);
  if (!directive) return null;
  const blockedRaw = str(body['blocked-uri']) ?? str(body.blockedURL) ?? str(body.blockedURI);
  const trustedTypes = /trusted-types/.test(directive) || blockedRaw === 'trusted-types-sink' || blockedRaw === 'trusted-types-policy';
  const sourceFile = stripUrl(str(body['source-file']) ?? str(body.sourceFile));
  const lineRaw = body['line-number'] ?? body.lineNumber;
  return {
    directive: directive.split(' ')[0],
    blocked: stripUrl(blockedRaw) ?? 'inline',
    page: pagePath(str(body['document-uri']) ?? str(body.documentURL) ?? str(body.documentURI)),
    ...(sourceFile ? { sourceFile } : {}),
    ...(typeof lineRaw === 'number' && Number.isFinite(lineRaw) ? { line: lineRaw } : {}),
    trustedTypes,
    disposition: (str(body.disposition) ?? 'enforce') === 'report' ? 'report' : 'enforce',
  };
}

/** Parses a report request body (either format) into violations. Garbage → []. */
export function parseCspReports(raw: string): CspViolation[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw || 'null');
  } catch {
    return [];
  }
  const items = Array.isArray(parsed) ? parsed.slice(0, 50) : [parsed];
  const out: CspViolation[] = [];
  for (const item of items) {
    if (!item || typeof item !== 'object') continue;
    const o = item as Record<string, unknown>;
    // Reporting API: { type: 'csp-violation', body: {…} }
    const body = (o.type === 'csp-violation' && o.body && typeof o.body === 'object' ? o.body : o['csp-report'] ?? o) as Record<string, unknown>;
    if (!body || typeof body !== 'object') continue;
    const v = normalizeOne(body);
    if (v) out.push(v);
  }
  return out;
}

export class CspReportCollector {
  private readonly groups = new Map<string, CspReportGroup>();
  private total = 0;
  private dropped = 0;

  constructor(private readonly opts: { file?: string; now?: () => Date } = {}) {
    if (opts.file) {
      try {
        const prev = JSON.parse(readFileSync(opts.file, 'utf-8')) as CspReportSummary;
        if (prev?.version === 1 && Array.isArray(prev.groups)) {
          for (const g of prev.groups.slice(0, MAX_GROUPS)) this.groups.set(this.key(g), g);
          this.total = prev.total ?? 0;
          this.dropped = prev.dropped ?? 0;
        }
      } catch {
        /* no previous summary */
      }
    }
  }

  private key(v: CspViolation): string {
    return [v.directive, v.blocked, v.page, v.sourceFile ?? '', v.disposition].join('\u0000');
  }

  record(violations: readonly CspViolation[]): void {
    const at = (this.opts.now?.() ?? new Date()).toISOString();
    for (const v of violations) {
      this.total++;
      const k = this.key(v);
      const g = this.groups.get(k);
      if (g) {
        g.count++;
        g.lastSeen = at;
      } else if (this.groups.size < MAX_GROUPS) {
        this.groups.set(k, { ...v, count: 1, firstSeen: at, lastSeen: at });
      } else {
        this.dropped++;
      }
    }
    this.persist();
  }

  summary(): CspReportSummary {
    return { version: 1, total: this.total, dropped: this.dropped, groups: [...this.groups.values()].sort((a, b) => b.count - a.count) };
  }

  private persist(): void {
    if (!this.opts.file) return;
    try {
      mkdirSync(dirname(this.opts.file), { recursive: true });
      const tmp = `${this.opts.file}.tmp`;
      writeFileSync(tmp, JSON.stringify(this.summary(), null, 2));
      renameSync(tmp, this.opts.file);
    } catch {
      /* read-only / sandboxed filesystem: keep the in-memory summary */
    }
  }
}

/** Where the summary is persisted for an app. */
export function cspReportFile(rootDir: string, outDir: string): string {
  return join(rootDir, outDir, 'csp-reports.json');
}

/** Reads a persisted summary (null when none). */
export function readCspReportSummary(file: string): CspReportSummary | null {
  try {
    const s = JSON.parse(readFileSync(file, 'utf-8')) as CspReportSummary;
    return s?.version === 1 && Array.isArray(s.groups) ? s : null;
  } catch {
    return null;
  }
}

/** One-line-per-group text for `pledge doctor`. */
export function formatCspReportSummary(s: CspReportSummary, max = 10): string[] {
  return s.groups.slice(0, max).map((g) =>
    `${g.trustedTypes ? 'Trusted Types' : 'CSP'} ${g.directive} blocked ${g.blocked} on ${g.page}${g.sourceFile ? ` (${g.sourceFile}${g.line ? `:${g.line}` : ''})` : ''} ×${g.count}${g.disposition === 'report' ? ' [report-only]' : ''}`,
  );
}
