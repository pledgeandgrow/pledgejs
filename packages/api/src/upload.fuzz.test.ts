/**
 * ROADMAP goal 94: fuzz multipart parsing in `handleUpload`.
 *
 * Random (often malformed) multipart bodies — hostile filenames, broken
 * boundaries, truncated framing, lying Content-Length — must either resolve
 * or reject with an `Error`, never hang, and never write outside
 * `uploadDir`.
 *
 * Iterations: FUZZ_RUNS / 20 (min 25) since each run touches the disk.
 * Replay: FUZZ_SEED.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import { handleUpload } from './upload';
import { FUZZ_RUNS, forAllAsync, nastyString, type Rng } from '../../../test/fuzz';

const enc = new TextEncoder();

function genBody(rng: Rng): { body: Uint8Array; contentType: string; contentLength?: string } {
  const boundary = rng.bool(0.9) ? `----pledge${rng.string('abcdef0123456789', 4, 24)}` : nastyString(rng, 0, 10);
  const chunks: Uint8Array[] = [];
  for (let i = rng.int(0, 4); i > 0; i--) {
    const filename = rng.pick([
      () => nastyString(rng, 0, 12),
      () => `../../${rng.string('abc', 1, 4)}.txt`,
      () => `..\\..\\${rng.string('abc', 1, 4)}.png`,
      () => `/etc/${rng.string('abc', 1, 4)}`,
      () => `C:\\${rng.string('abc', 1, 4)}`,
      () => `a.b/../../${rng.string('abc', 1, 4)}.${nastyString(rng, 0, 4)}`,
      () => rng.unicode(1, 10),
    ])();
    const field = rng.bool(0.85) ? 'file' : nastyString(rng, 0, 5);
    const type = rng.pick(['text/plain', 'application/octet-stream', 'image/png', nastyString(rng, 0, 8)]);
    const content = new Uint8Array(rng.int(0, 512)).map(() => rng.int(0, 255));
    if (rng.bool(0.3)) content.set(enc.encode(`\r\n--${boundary}`).slice(0, content.length));
    chunks.push(enc.encode(`--${boundary}\r\nContent-Disposition: form-data; name="${field}"; filename="${filename}"\r\nContent-Type: ${type}\r\n\r\n`));
    chunks.push(content);
    chunks.push(enc.encode('\r\n'));
  }
  if (rng.bool(0.85)) chunks.push(enc.encode(`--${boundary}--\r\n`));
  let body = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0));
  let off = 0;
  for (const c of chunks) {
    body.set(c, off);
    off += c.length;
  }
  if (rng.bool(0.15)) body = body.slice(0, rng.int(0, body.length));
  if (rng.bool(0.05)) body = new Uint8Array(rng.int(0, 256)).map(() => rng.int(0, 255));
  const contentType = rng.bool(0.9) ? `multipart/form-data; boundary=${boundary}` : rng.pick(['text/plain', '', nastyString(rng, 0, 12)]);
  const contentLength = rng.bool(0.1) ? String(rng.int(0, 10_000_000)) : undefined;
  return { body, contentType, contentLength };
}

describe('multipart upload fuzz (ROADMAP goal 94)', () => {
  let root: string;
  beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), 'pledge-upload-fuzz-'));
  });
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  it('resolves or rejects with an Error, never hangs, never writes outside uploadDir', async () => {
    const uploadDir = join(root, 'uploads');
    const base = resolve(uploadDir);
    let accepted = 0;
    let rejected = 0;
    await forAllAsync(
      (rng) => ({ ...genBody(rng), uniqueNames: rng.bool(0.5), maxSize: rng.pick([64, 1024, 1024 * 1024]) }),
      async ({ body, contentType, contentLength, uniqueNames, maxSize }) => {
        const headers: Record<string, string> = {};
        if (contentType) headers['content-type'] = contentType;
        if (contentLength) headers['content-length'] = contentLength;
        let request: Request;
        try {
          request = new Request('http://localhost/upload', { method: 'POST', headers, body });
        } catch {
          return; // the Request constructor itself refused the input (e.g. a bad header value)
        }
        try {
          const results = await handleUpload(request, { uploadDir, uniqueNames, maxSize, maxFiles: 5 });
          accepted++;
          for (const r of results) {
            const p = resolve(r.path);
            expect(p.startsWith(base + sep), `${r.path} escapes ${uploadDir}`).toBe(true);
          }
        } catch (err) {
          rejected++;
          expect(err).toBeInstanceOf(Error);
        }
        // Nothing may appear beside uploadDir.
        expect(readdirSync(root).filter((f) => f !== 'uploads')).toEqual([]);
      },
      { runs: Math.max(25, Math.ceil(FUZZ_RUNS / 20)), budgetMs: 5000 },
    );
    // The generator must exercise the rejecting path; a random run may not
    // produce a valid body, so the accepting path is pinned with a known one
    // (otherwise this flakes for some seeds).
    const b = '----fuzzpin';
    const valid = new Request('http://localhost/upload', {
      method: 'POST',
      headers: { 'content-type': `multipart/form-data; boundary=${b}` },
      body: `--${b}\r\nContent-Disposition: form-data; name="file"; filename="a.txt"\r\nContent-Type: text/plain\r\n\r\nhello\r\n--${b}--\r\n`,
    });
    const pinned = await handleUpload(valid, { uploadDir, uniqueNames: true, maxSize: 1024, maxFiles: 5, allowedTypes: ['text/plain'] });
    expect(pinned.length).toBe(1);
    expect(resolve(pinned[0].path).startsWith(base + sep)).toBe(true);
    accepted += pinned.length;
    expect(accepted).toBeGreaterThan(0);
    expect(rejected).toBeGreaterThan(0);
  });
});
