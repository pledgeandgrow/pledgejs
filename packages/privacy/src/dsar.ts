/**
 * Data subject access requests (ROADMAP-2 goal 161).
 *
 * Tracks GDPR access (Art. 15) and deletion (Art. 17) requests from the
 * moment they are made to their completion:
 *
 *   awaiting_verification → verified → processing → completed
 *                         ↘ expired (code not used in time)   ↘ failed
 *
 * Identity is verified before anything happens: the one-time code goes to
 * the contact address **on file** for the subject (never to an address the
 * requester typed), only its HMAC is stored, and it expires after a day or
 * five wrong guesses. An unknown identifier gets the same answer as a known
 * one, so the endpoint cannot be used to find out who has an account.
 *
 * The work itself is done by a `GDPRManager` (gdpr.ts) — register a
 * collector per data source (`schemaDataCollector` in `@pledgestack/kit`).
 * Access exports are not stored: the requester gets a single-use download
 * token and the export is built when it is fetched.
 *
 * ```ts
 * const dsar = createDsarWorkflow({
 *   data: gdpr, secret: env.DSAR_SECRET,
 *   findSubject: async (email) => (await users.byEmail(email)) && { subject: user.id, contact: user.email },
 *   sendCode: (to, code) => mailer.email('dsar-code', to, { code }),
 * });
 * export const POST = dsarHandler(dsar, { basePath: '/privacy/requests' });
 * export const GET = POST;
 * ```
 */

import { createHmac, randomBytes, randomInt, randomUUID, timingSafeEqual } from 'node:crypto';
import type { DataExportResult, RightToBeForgottenResult } from './gdpr';

export type DsarType = 'access' | 'deletion';
export type DsarStatus = 'awaiting_verification' | 'verified' | 'processing' | 'completed' | 'expired' | 'failed';

export interface DsarEvent {
  at: string;
  status: DsarStatus;
  note?: string;
}

export interface DsarRecord {
  id: string;
  type: DsarType;
  /** The data subject (null when the identifier matched nobody). */
  subject: string | null;
  status: DsarStatus;
  createdAt: string;
  /** Statutory deadline (one month by default). */
  dueAt: string;
  completedAt?: string;
  events: DsarEvent[];
  /** Deletion outcome, or the size of the access export. */
  result?: { purgedSources: string[]; retainedSources: string[]; retentionReason?: string } | { sources: string[]; records: number; failedSources?: string[] };
  verification: { codeHash: string | null; expiresAt: string; attempts: number };
  download?: { tokenHash: string; expiresAt: string; used: boolean };
}

/** What a requester (or an admin screen) may see. */
export type DsarView = Omit<DsarRecord, 'verification' | 'download' | 'subject' | 'events'> & {
  events: Array<{ at: string; status: DsarStatus }>;
};

export interface DsarStore {
  put(record: DsarRecord): Promise<void>;
  get(id: string): Promise<DsarRecord | undefined>;
  list(): Promise<DsarRecord[]>;
}

export function memoryDsarStore(): DsarStore {
  const rows = new Map<string, DsarRecord>();
  return {
    async put(r) { rows.set(r.id, structuredClone(r)); },
    async get(id) { const r = rows.get(id); return r ? structuredClone(r) : undefined; },
    async list() { return [...rows.values()].map((r) => structuredClone(r)); },
  };
}

/** `GDPRManager` fits. */
export interface DsarDataManager {
  exportData(subject: string): Promise<DataExportResult>;
  deleteData(subject: string): Promise<RightToBeForgottenResult>;
}

export interface DsarWorkflowOptions {
  data: DsarDataManager;
  /** HMAC key for codes and download tokens (at least 32 characters). */
  secret: string;
  /** Resolves what the requester typed (e.g. an email) to a subject and the contact address on file. */
  findSubject(identifier: string): Promise<{ subject: string; contact: string } | null>;
  /** Delivers the verification code to the contact address on file. */
  sendCode(contact: string, code: string, request: { id: string; type: DsarType }): Promise<void>;
  store?: DsarStore;
  now?: () => number;
  /** Deadline for completing a request (default 30 days). */
  dueDays?: number;
  /** Code lifetime (default 24 h). */
  codeTtlMs?: number;
  /** Wrong codes before the request expires (default 5). */
  maxAttempts?: number;
  /** Download link lifetime (default 7 days). */
  downloadTtlMs?: number;
}

export class DsarError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
    this.name = 'DsarError';
  }
}

const DAY = 86_400_000;

export type DsarWorkflow = ReturnType<typeof createDsarWorkflow>;

export function createDsarWorkflow(options: DsarWorkflowOptions) {
  if (typeof options.secret !== 'string' || options.secret.length < 32) throw new Error('dsar: secret must be at least 32 characters');
  const store = options.store ?? memoryDsarStore();
  const now = options.now ?? Date.now;
  const codeTtl = options.codeTtlMs ?? DAY;
  const maxAttempts = options.maxAttempts ?? 5;
  const downloadTtl = options.downloadTtlMs ?? 7 * DAY;
  const mac = (kind: string, id: string, value: string) => createHmac('sha256', options.secret).update(`${kind}\0${id}\0${value}`).digest('hex');
  const iso = (t = now()) => new Date(t).toISOString();
  const sameHash = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

  function transition(r: DsarRecord, status: DsarStatus, note?: string): void {
    r.status = status;
    r.events.push({ at: iso(), status, ...(note ? { note } : {}) });
  }

  async function load(id: string): Promise<DsarRecord> {
    const r = typeof id === 'string' && /^[0-9a-f-]{36}$/.test(id) ? await store.get(id) : undefined;
    if (!r) throw new DsarError('request not found', 404);
    if (r.status === 'awaiting_verification' && Date.parse(r.verification.expiresAt) < now()) {
      transition(r, 'expired', 'verification code not used in time');
      await store.put(r);
    }
    return r;
  }

  function view(r: DsarRecord): DsarView {
    const { verification: _v, download: _d, subject: _s, events, ...rest } = r;
    return { ...rest, events: events.map(({ at, status }) => ({ at, status })) };
  }

  // Serializes the read-check-write of one request, so two concurrent
  // `verify` calls can't both process it (running deleteData twice) and two
  // `download` calls can't both see `used: false`. In-process only: across
  // instances, back `store` with something that serializes writes per id.
  const locks = new Map<string, Promise<unknown>>();
  function withLock<T>(id: string, fn: () => Promise<T>): Promise<T> {
    const prev = locks.get(id) ?? Promise.resolve();
    const run = prev.then(fn, fn);
    const tail = run.catch(() => undefined);
    locks.set(id, tail);
    void tail.then(() => {
      if (locks.get(id) === tail) locks.delete(id);
    });
    return run;
  }

  async function processRequest(r: DsarRecord): Promise<{ downloadToken?: string }> {
    transition(r, 'processing');
    await store.put(r);
    try {
      if (r.type === 'deletion') {
        const out = await options.data.deleteData(r.subject!);
        r.result = { purgedSources: out.purgedSources, retainedSources: out.retainedSources, ...(out.retentionReason ? { retentionReason: out.retentionReason } : {}) };
        r.completedAt = iso();
        transition(r, 'completed', out.retainedSources.length ? `retained: ${out.retainedSources.join(', ')}` : undefined);
        await store.put(r);
        return {};
      }
      // Access: count what the export holds now; the data itself is built again at download time.
      const out = await options.data.exportData(r.subject!);
      r.result = { sources: [...new Set(out.records.map((x) => x.source))], records: out.records.length, ...(out.failedSources?.length ? { failedSources: out.failedSources } : {}) };
      const token = randomBytes(32).toString('base64url');
      r.download = { tokenHash: mac('download', r.id, token), expiresAt: iso(now() + downloadTtl), used: false };
      r.completedAt = iso();
      transition(r, 'completed');
      await store.put(r);
      return { downloadToken: token };
    } catch (e) {
      transition(r, 'failed', e instanceof Error ? e.message.slice(0, 200) : 'processing failed');
      await store.put(r);
      throw new DsarError('the request could not be processed', 500);
    }
  }

  return {
    store,
    /** Opens a request and sends a code to the subject's address on file. Unknown identifiers look the same to the caller. */
    async submit(input: { type: DsarType; identifier: string }): Promise<DsarView> {
      if (input.type !== 'access' && input.type !== 'deletion') throw new DsarError('type must be "access" or "deletion"', 400);
      if (typeof input.identifier !== 'string' || !input.identifier.trim() || input.identifier.length > 320) throw new DsarError('identifier is required', 400);
      const found = await options.findSubject(input.identifier.trim());
      const id = randomUUID();
      const code = String(randomInt(0, 100_000_000)).padStart(8, '0');
      const r: DsarRecord = {
        id,
        type: input.type,
        subject: found?.subject ?? null,
        status: 'awaiting_verification',
        createdAt: iso(),
        dueAt: iso(now() + (options.dueDays ?? 30) * DAY),
        events: [{ at: iso(), status: 'awaiting_verification', ...(found ? {} : { note: 'identifier matched no subject; no code sent' }) }],
        verification: { codeHash: found ? mac('code', id, code) : null, expiresAt: iso(now() + codeTtl), attempts: 0 },
      };
      await store.put(r);
      // Not awaited: waiting on the mail send only for known identifiers made
      // the response time reveal which identifiers have an account.
      if (found) {
        void Promise.resolve()
          .then(() => options.sendCode(found.contact, code, { id, type: input.type }))
          .catch((e: unknown) => console.error('[pledgestack/privacy] DSAR code delivery failed:', e instanceof Error ? e.message : e));
      }
      return view(r);
    },
    /** Checks the code; on success the request is processed at once. */
    verify(id: string, code: string): Promise<{ request: DsarView; downloadToken?: string }> {
      return withLock(id, () => verifyLocked(id, code));
    },
    async status(id: string): Promise<DsarView> {
      return view(await load(id));
    },
    /** Builds the access export for a valid, unused download token (single use). */
    download(id: string, token: string): Promise<DataExportResult> {
      return withLock(id, () => downloadLocked(id, token));
    },
    /** Open requests past their deadline (for an admin screen or an alert). */
    async overdue(): Promise<DsarView[]> {
      const t = now();
      return (await store.list()).filter((r) => r.status !== 'completed' && r.status !== 'expired' && r.subject !== null && Date.parse(r.dueAt) < t).map(view);
    },
  };

  async function verifyLocked(id: string, code: string): Promise<{ request: DsarView; downloadToken?: string }> {
    const r = await load(id);
    if (r.status !== 'awaiting_verification') throw new DsarError(`request is ${r.status}`, 409);
    const ok = r.verification.codeHash !== null && typeof code === 'string' && sameHash(mac('code', id, code.trim()), r.verification.codeHash);
    if (!ok) {
      r.verification.attempts += 1;
      if (r.verification.attempts >= maxAttempts) transition(r, 'expired', 'too many wrong codes');
      await store.put(r);
      throw new DsarError('wrong or expired code', 400);
    }
    r.verification.codeHash = null;
    transition(r, 'verified');
    const out = await processRequest(r);
    return { request: view(r), ...out };
  }

  async function downloadLocked(id: string, token: string): Promise<DataExportResult> {
    const r = await load(id);
    const d = r.download;
    if (r.type !== 'access' || r.status !== 'completed' || !d || typeof token !== 'string') throw new DsarError('no download for this request', 404);
    if (d.used || Date.parse(d.expiresAt) < now()) throw new DsarError('download link expired or already used', 410);
    if (!sameHash(mac('download', id, token), d.tokenHash)) throw new DsarError('invalid download token', 403);
    d.used = true;
    r.events.push({ at: iso(), status: 'completed', note: 'export downloaded' });
    await store.put(r);
    return options.data.exportData(r.subject!);
  }
}

/**
 * Web-standard handler for the DSAR endpoints under `basePath`:
 *
 * - `POST {base}` `{ type, identifier }` → 202 + the request (no code in the response)
 * - `POST {base}/{id}/verify` `{ code }` → 200 + the request, and a `downloadToken` for access requests
 * - `GET {base}/{id}` → the request's status and history
 * - `POST {base}/{id}/download` `{ token }` → the export (JSON attachment), once. The
 *   token travels in the body, never in a URL that proxies and logs keep.
 */
export function dsarHandler(workflow: DsarWorkflow, options: { basePath?: string } = {}): (request: Request) => Promise<Response> {
  const base = (options.basePath ?? '/privacy/requests').replace(/\/$/, '');
  const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
    new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...headers } });
  const readJson = async (request: Request): Promise<Record<string, unknown>> => {
    if (!/^application\/json\b/i.test(request.headers.get('content-type') ?? '')) throw new DsarError('expected application/json', 415);
    const text = await request.text();
    if (text.length > 4096) throw new DsarError('body too large', 413);
    try {
      const v = JSON.parse(text) as unknown;
      if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error('not an object');
      return v as Record<string, unknown>;
    } catch {
      throw new DsarError('invalid JSON body', 400);
    }
  };
  return async (request) => {
    const url = new URL(request.url);
    if (url.pathname !== base && !url.pathname.startsWith(`${base}/`)) return json(404, { error: 'not found' });
    const parts = url.pathname.slice(base.length).split('/').filter(Boolean);
    try {
      if (request.method === 'POST' && parts.length === 0) {
        const body = await readJson(request);
        return json(202, await workflow.submit({ type: body.type as DsarType, identifier: String(body.identifier ?? '') }));
      }
      if (request.method === 'POST' && parts.length === 2 && parts[1] === 'verify') {
        const body = await readJson(request);
        const out = await workflow.verify(parts[0], String(body.code ?? ''));
        return json(200, { ...out.request, ...(out.downloadToken ? { downloadToken: out.downloadToken } : {}) });
      }
      if (request.method === 'GET' && parts.length === 1) return json(200, await workflow.status(parts[0]));
      if (request.method === 'POST' && parts.length === 2 && parts[1] === 'download') {
        const body = await readJson(request);
        const data = await workflow.download(parts[0], String(body.token ?? ''));
        return json(200, data, { 'Content-Disposition': `attachment; filename="data-export-${parts[0]}.json"` });
      }
      return json(405, { error: 'method not allowed' });
    } catch (e) {
      if (e instanceof DsarError) return json(e.status, { error: e.message });
      return json(500, { error: 'internal error' });
    }
  };
}
