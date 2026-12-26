/**
 * Resumable uploads (ROADMAP-2 goal 134), on top of `createUploader()`'s
 * checks: the file arrives in chunks at known offsets, an interrupted upload
 * continues from the last byte the server has, and only the assembled file
 * is sniffed, size-checked and stored.
 *
 * Protocol (same-origin JSON + raw chunks):
 *   POST   <base>          {size, name?, type?}  → 201 {id, offset: 0, chunkSize}
 *   HEAD   <base>/<id>                           → 204, `upload-offset: n`
 *   PATCH  <base>/<id>     `upload-offset: n` + bytes
 *                          → 204 `upload-offset: n'` (more to come)
 *                          → 201 {done: true, object} (last chunk; stored)
 *                          → 409 `upload-offset: current` (wrong offset)
 *   DELETE <base>/<id>                           → 204 (abandon)
 *
 * Sessions belong to an owner (the caller passes the user/session id) and
 * expire; another owner gets 404.
 */

import { randomBytes } from 'node:crypto';
import type { TenantScope } from './tenancy';
import { UploadError, type createUploader, type StoredObject } from './uploads';

export interface UploadSession {
  id: string;
  owner: string;
  size: number;
  name?: string;
  type?: string;
  offset: number;
  expiresAt: number;
}

/** Where partial uploads are kept until complete. */
export interface ChunkStore {
  create(session: UploadSession): Promise<void>;
  get(id: string): Promise<UploadSession | null>;
  /** Appends bytes at `session.offset` and saves the new offset. */
  append(id: string, bytes: Uint8Array): Promise<UploadSession>;
  read(id: string): Promise<Uint8Array>;
  delete(id: string): Promise<void>;
}

export function memoryChunkStore(): ChunkStore & { readonly sessions: Map<string, { session: UploadSession; parts: Uint8Array[] }> } {
  const sessions = new Map<string, { session: UploadSession; parts: Uint8Array[] }>();
  return {
    sessions,
    async create(session) {
      sessions.set(session.id, { session: { ...session }, parts: [] });
    },
    async get(id) {
      const s = sessions.get(id);
      return s ? { ...s.session } : null;
    },
    async append(id, bytes) {
      const s = sessions.get(id);
      if (!s) throw new Error('unknown upload');
      s.parts.push(bytes);
      s.session.offset += bytes.byteLength;
      return { ...s.session };
    },
    async read(id) {
      const s = sessions.get(id);
      if (!s) throw new Error('unknown upload');
      const out = new Uint8Array(s.session.offset);
      let at = 0;
      for (const p of s.parts) {
        out.set(p, at);
        at += p.byteLength;
      }
      return out;
    },
    async delete(id) {
      sessions.delete(id);
    },
  };
}

export interface ResumableOptions {
  uploader: ReturnType<typeof createUploader>;
  store?: ChunkStore;
  /** Largest file accepted (default 50 MiB; the uploader's own limit still applies). */
  maxBytes?: number;
  /** Largest chunk accepted per PATCH (default 8 MiB). */
  maxChunkBytes?: number;
  /** Suggested chunk size sent to clients (default 1 MiB). */
  chunkSize?: number;
  /** Session lifetime (default 24 h). */
  ttlMs?: number;
  /** Path prefix the handler serves (default `/uploads`). */
  basePath?: string;
  now?: () => number;
}

const ID_RE = /^[a-f0-9]{32}$/;

function json(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers },
  });
}

function empty(status: number, headers: Record<string, string> = {}): Response {
  return new Response(null, { status, headers: { 'cache-control': 'no-store', ...headers } });
}

/**
 * Returns a request handler for the protocol above. `owner` identifies the
 * signed-in user or session (required: uploads are never anonymous-shared).
 * With `tenant` the file goes to the tenant's folder, and the same person in
 * another tenant does not find the upload.
 */
export function createResumableUploads(options: ResumableOptions) {
  const store = options.store ?? memoryChunkStore();
  const maxBytes = options.maxBytes ?? 50 * 1024 * 1024;
  const maxChunk = options.maxChunkBytes ?? 8 * 1024 * 1024;
  const chunkSize = Math.min(options.chunkSize ?? 1024 * 1024, maxChunk);
  const ttl = options.ttlMs ?? 24 * 60 * 60 * 1000;
  const base = (options.basePath ?? '/uploads').replace(/\/+$/, '');
  const now = options.now ?? Date.now;

  async function session(id: string, owner: string): Promise<UploadSession | null> {
    if (!ID_RE.test(id)) return null;
    const s = await store.get(id);
    if (!s || s.owner !== owner) return null;
    if (s.expiresAt <= now()) {
      await store.delete(id);
      return null;
    }
    return s;
  }

  async function readBody(request: Request, limit: number): Promise<Uint8Array | null> {
    const declared = Number(request.headers.get('content-length') ?? 'NaN');
    if (Number.isFinite(declared) && declared > limit) return null;
    if (!request.body) return new Uint8Array(0);
    const reader = request.body.getReader();
    const parts: Uint8Array[] = [];
    let total = 0;
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > limit) {
        await reader.cancel();
        return null;
      }
      parts.push(value);
    }
    const out = new Uint8Array(total);
    let at = 0;
    for (const p of parts) {
      out.set(p, at);
      at += p.byteLength;
    }
    return out;
  }

  return {
    store,
    async handle(request: Request, ctx: { owner: string; tenant?: TenantScope }): Promise<Response> {
      if (!ctx.owner) return json(401, { error: 'Sign in to upload' });
      const owner = ctx.tenant ? `${ctx.tenant.tenantId}#${ctx.owner}` : ctx.owner;
      const url = new URL(request.url);
      if (url.pathname !== base && !url.pathname.startsWith(`${base}/`)) return json(404, { error: 'Not found' });
      const id = url.pathname.slice(base.length + 1);

      if (!id) {
        if (request.method !== 'POST') return empty(405, { allow: 'POST' });
        let body: { size?: unknown; name?: unknown; type?: unknown };
        try {
          body = (await request.json()) as typeof body;
        } catch {
          return json(400, { error: 'Expected JSON' });
        }
        const size = body.size;
        if (typeof size !== 'number' || !Number.isSafeInteger(size) || size <= 0) return json(400, { error: 'size must be a positive integer' });
        if (size > maxBytes) return json(413, { error: `file exceeds ${maxBytes} bytes` });
        const s: UploadSession = {
          id: randomBytes(16).toString('hex'),
          owner,
          size,
          name: typeof body.name === 'string' ? body.name.slice(0, 255) : undefined,
          type: typeof body.type === 'string' ? body.type.slice(0, 100) : undefined,
          offset: 0,
          expiresAt: now() + ttl,
        };
        await store.create(s);
        return json(201, { id: s.id, offset: 0, chunkSize }, { location: `${base}/${s.id}` });
      }

      const s = await session(id, owner);
      if (!s) return json(404, { error: 'Unknown or expired upload' });
      const offsetHeader = { 'upload-offset': String(s.offset), 'upload-length': String(s.size) };

      if (request.method === 'HEAD' || request.method === 'GET') return empty(204, offsetHeader);
      if (request.method === 'DELETE') {
        await store.delete(s.id);
        return empty(204);
      }
      if (request.method !== 'PATCH') return empty(405, { allow: 'HEAD, PATCH, DELETE' });

      const claimed = Number(request.headers.get('upload-offset'));
      if (!Number.isSafeInteger(claimed) || claimed !== s.offset) return json(409, { error: 'Offset mismatch', offset: s.offset }, offsetHeader);
      const chunk = await readBody(request, Math.min(maxChunk, s.size - s.offset));
      if (!chunk) return json(413, { error: 'Chunk too large', offset: s.offset }, offsetHeader);
      if (chunk.byteLength === 0) return json(400, { error: 'Empty chunk', offset: s.offset }, offsetHeader);
      const next = await store.append(s.id, chunk);
      if (next.offset < next.size) return empty(204, { 'upload-offset': String(next.offset), 'upload-length': String(next.size) });

      // Complete: the whole file goes through the normal upload checks.
      const bytes = await store.read(s.id);
      await store.delete(s.id);
      let object: StoredObject;
      try {
        object = await options.uploader.accept({ name: s.name, type: s.type, bytes }, ctx.tenant ? { tenant: ctx.tenant } : {});
      } catch (err) {
        if (err instanceof UploadError) return json(err.status, { error: err.message, code: err.code });
        throw err;
      }
      return json(201, { done: true, object });
    },
  };
}
