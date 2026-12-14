/**
 * Browser side of resumable uploads (ROADMAP-2 goal 134): chunked PATCHes
 * with progress, resuming from the server's offset after a failure or a
 * reload. Isomorphic (fetch + Blob); no Node APIs.
 */

export interface UploadProgress {
  sent: number;
  total: number;
}

export interface UploadFileOptions {
  /** Same-origin endpoint served by `createResumableUploads` (default `/uploads`). */
  endpoint?: string;
  /** Chunk size in bytes (default: the server's suggestion). */
  chunkSize?: number;
  onProgress?: (p: UploadProgress) => void;
  signal?: AbortSignal;
  /** Remembers the upload id so a later call (even after a reload) resumes. */
  storage?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null;
  /** Extra headers on every request (e.g. the CSRF header). */
  headers?: Record<string, string>;
  fetch?: typeof fetch;
}

export class UploadFailedError extends Error {
  constructor(readonly status: number, message: string, readonly code?: string) {
    super(message);
    this.name = 'UploadFailedError';
  }
}

function resumeKey(file: Blob & { name?: string; lastModified?: number }, endpoint: string): string {
  return `pledge-upload:${endpoint}:${file.name ?? ''}:${file.size}:${file.lastModified ?? 0}`;
}

/**
 * Uploads `file` in chunks. If an earlier attempt for the same file was
 * interrupted, continues from the byte the server has. Resolves with the
 * stored object once the server has checked and saved the whole file.
 */
export async function uploadFile<T = { key: string; contentType: string; size: number }>(
  file: Blob & { name?: string; type?: string; lastModified?: number },
  options: UploadFileOptions = {},
): Promise<T> {
  const endpoint = (options.endpoint ?? '/uploads').replace(/\/+$/, '');
  if (!endpoint.startsWith('/') || endpoint.startsWith('//')) throw new Error('upload endpoint must be a same-origin path');
  const doFetch = options.fetch ?? fetch;
  const storage = options.storage === undefined ? (typeof localStorage === 'undefined' ? null : localStorage) : options.storage;
  const key = resumeKey(file, endpoint);
  const base = { credentials: 'same-origin' as const, signal: options.signal };
  const headers = options.headers ?? {};

  let id = storage?.getItem(key) ?? null;
  let offset = 0;
  let chunkSize = options.chunkSize ?? 1024 * 1024;
  if (id && /^[a-f0-9]{32}$/.test(id)) {
    const head = await doFetch(`${endpoint}/${id}`, { ...base, method: 'HEAD', headers });
    if (head.ok) offset = Number(head.headers.get('upload-offset') ?? '0');
    else id = null;
  } else {
    id = null;
  }
  if (!id) {
    const res = await doFetch(endpoint, {
      ...base,
      method: 'POST',
      headers: { ...headers, 'content-type': 'application/json' },
      body: JSON.stringify({ size: file.size, name: file.name, type: file.type }),
    });
    const body = (await res.json().catch(() => ({}))) as { id?: string; chunkSize?: number; error?: string; code?: string };
    if (!res.ok || !body.id) throw new UploadFailedError(res.status, body.error ?? 'Could not start the upload', body.code);
    id = body.id;
    offset = 0;
    if (!options.chunkSize && body.chunkSize) chunkSize = body.chunkSize;
    storage?.setItem(key, id);
  }
  options.onProgress?.({ sent: offset, total: file.size });

  for (;;) {
    const end = Math.min(offset + chunkSize, file.size);
    const res = await doFetch(`${endpoint}/${id}`, {
      ...base,
      method: 'PATCH',
      headers: { ...headers, 'upload-offset': String(offset), 'content-type': 'application/offset+octet-stream' },
      body: file.slice(offset, end),
    });
    if (res.status === 409) {
      // The server has a different offset (a chunk landed but its reply was lost).
      offset = Number(res.headers.get('upload-offset') ?? offset);
      continue;
    }
    if (res.status === 204) {
      offset = Number(res.headers.get('upload-offset') ?? end);
      options.onProgress?.({ sent: offset, total: file.size });
      continue;
    }
    const body = (await res.json().catch(() => ({}))) as { done?: boolean; object?: T; error?: string; code?: string };
    if (res.ok && body.done) {
      storage?.removeItem(key);
      options.onProgress?.({ sent: file.size, total: file.size });
      return body.object as T;
    }
    // A rejected file (type, size) cannot be resumed.
    storage?.removeItem(key);
    throw new UploadFailedError(res.status, body.error ?? 'Upload failed', body.code);
  }
}
