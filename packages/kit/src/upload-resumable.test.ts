import { describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { createResumableUploads } from './upload-resumable';
import { uploadFile, UploadFailedError } from './upload-client';
import { createUploader, memoryStorage } from './uploads';

/** ROADMAP-2 goal 134: resumable uploads (protocol and client in Node; the browser e2e is e2e/uploads). */
function png(size: number): Uint8Array {
  const b = new Uint8Array(size);
  b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);
  for (let i = 12; i < size; i++) b[i] = (i * 31) & 0xff;
  return b;
}

function app(opts: { failOnPatch?: number; maxBytes?: number } = {}) {
  const storage = memoryStorage();
  const uploads = createResumableUploads({ uploader: createUploader({ storage, maxBytes: 10_000_000 }), chunkSize: 64 * 1024, maxBytes: opts.maxBytes });
  let patches = 0;
  let bytesIn = 0;
  const fetchImpl = (async (input: string, init: RequestInit = {}) => {
    const req = new Request(`http://localhost${input}`, { ...init, duplex: 'half' } as RequestInit);
    if (req.method === 'PATCH') {
      patches++;
      if (patches === opts.failOnPatch) throw new TypeError('network connection lost');
      bytesIn += Number((init.body as Blob).size);
    }
    return uploads.handle(req, { owner: 'user-1' });
  }) as typeof fetch;
  return { storage, uploads, fetchImpl, stats: () => ({ patches, bytesIn }) };
}

const memStore = () => {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k), m };
};

describe('resumable uploads (goal 134)', () => {
  it('uploads in chunks with monotonic progress and stores the checked file', async () => {
    const { storage, fetchImpl } = app();
    const bytes = png(300_000);
    const seen: number[] = [];
    const obj = await uploadFile(new File([bytes], 'photo.png', { type: 'image/png' }), { fetch: fetchImpl, storage: memStore(), onProgress: (p) => seen.push(p.sent) });
    expect(obj.contentType).toBe('image/png');
    expect(obj.size).toBe(300_000);
    expect(createHash('sha256').update(storage.objects.get(obj.key)!).digest('hex')).toBe(createHash('sha256').update(bytes).digest('hex'));
    expect(seen[0]).toBe(0);
    expect(seen.at(-1)).toBe(300_000);
    expect(seen).toEqual([...seen].sort((a, b) => a - b));
  });

  it('resumes an interrupted upload from the server offset, without resending what arrived', async () => {
    const { storage, fetchImpl, stats } = app({ failOnPatch: 3 });
    const bytes = png(300_000);
    const file = new File([bytes], 'big.png', { type: 'image/png' });
    const store = memStore();
    await expect(uploadFile(file, { fetch: fetchImpl, storage: store })).rejects.toThrow('network connection lost');
    expect(stats().bytesIn).toBe(2 * 64 * 1024);
    expect(store.m.size).toBe(1);
    const progress: number[] = [];
    const obj = await uploadFile(file, { fetch: fetchImpl, storage: store, onProgress: (p) => progress.push(p.sent) });
    expect(progress[0]).toBe(2 * 64 * 1024);
    expect(stats().bytesIn).toBe(300_000);
    expect(storage.objects.get(obj.key)).toEqual(bytes);
    expect(store.m.size).toBe(0);
  });

  it('refuses wrong offsets, other owners, oversize files and bad content', async () => {
    const { uploads, fetchImpl } = app({ maxBytes: 200_000 });
    const start = await uploads.handle(new Request('http://localhost/uploads', { method: 'POST', body: JSON.stringify({ size: 100 }) }), { owner: 'user-1' });
    const { id } = (await start.json()) as { id: string };
    const patch = (offset: number, body: Uint8Array, owner = 'user-1') =>
      uploads.handle(new Request(`http://localhost/uploads/${id}`, { method: 'PATCH', headers: { 'upload-offset': String(offset) }, body }), { owner });
    const wrong = await patch(10, new Uint8Array(5));
    expect(wrong.status).toBe(409);
    expect(wrong.headers.get('upload-offset')).toBe('0');
    expect((await patch(0, new Uint8Array(5), 'user-2')).status).toBe(404);
    expect((await patch(0, new Uint8Array(101))).status).toBe(413);
    expect((await uploads.handle(new Request('http://localhost/uploads', { method: 'POST', body: JSON.stringify({ size: 200_001 }) }), { owner: 'user-1' })).status).toBe(413);
    expect((await uploads.handle(new Request('http://localhost/uploads', { method: 'POST', body: '{}' }), { owner: '' })).status).toBe(401);
    // Content is sniffed only once complete: HTML posing as a PNG is refused.
    const html = new TextEncoder().encode('<!doctype html><script>alert(1)</script>'.padEnd(5000, ' '));
    await expect(uploadFile(new File([html], 'x.png', { type: 'image/png' }), { fetch: fetchImpl, storage: null })).rejects.toBeInstanceOf(UploadFailedError);
  });

  it('expires abandoned sessions', async () => {
    let t = 0;
    const uploads = createResumableUploads({ uploader: createUploader({ storage: memoryStorage() }), ttlMs: 1000, now: () => t });
    const res = await uploads.handle(new Request('http://localhost/uploads', { method: 'POST', body: JSON.stringify({ size: 10 }) }), { owner: 'u' });
    const { id } = (await res.json()) as { id: string };
    expect((await uploads.handle(new Request(`http://localhost/uploads/${id}`, { method: 'HEAD' }), { owner: 'u' })).status).toBe(204);
    t = 1001;
    expect((await uploads.handle(new Request(`http://localhost/uploads/${id}`, { method: 'HEAD' }), { owner: 'u' })).status).toBe(404);
  });
});
