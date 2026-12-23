/**
 * Response compression: which encoding a client gets, and the work itself.
 *
 * Small bodies are compressed in place (tens of microseconds); from
 * `ASYNC_FROM_BYTES` on the work goes to Node's thread pool, so one large
 * page no longer holds up every other request.
 */
import { brotliCompress, brotliCompressSync, constants, createBrotliCompress, createDeflate, createGzip, deflate, deflateSync, gzip, gzipSync, type BrotliOptions } from 'node:zlib';

export type ContentEncoding = 'br' | 'gzip' | 'deflate';

/** Under this a compressed body is hardly smaller, or even larger. */
export const MIN_COMPRESS_BYTES = 1024;
const ASYNC_FROM_BYTES = 8 * 1024;

const ORDER: readonly ContentEncoding[] = ['br', 'gzip', 'deflate'];

/**
 * The best encoding the client accepts, or null for none. `q` values count:
 * `gzip;q=0` means "never gzip". Equal weights go to the smallest output.
 */
export function negotiateEncoding(accept: string | undefined, available: readonly ContentEncoding[] = ORDER): ContentEncoding | null {
  if (!accept) return null;
  const weights = new Map<string, number>();
  for (const part of accept.toLowerCase().split(',')) {
    const [name, ...params] = part.split(';').map((s) => s.trim());
    if (!name) continue;
    const q = params.find((p) => p.startsWith('q='));
    const weight = q === undefined ? 1 : Number(q.slice(2));
    weights.set(name, Number.isFinite(weight) ? weight : 0);
  }
  let best: ContentEncoding | null = null;
  let bestWeight = 0;
  for (const encoding of available) {
    const weight = weights.get(encoding) ?? weights.get('*') ?? 0;
    if (weight > bestWeight) {
      best = encoding;
      bestWeight = weight;
    }
  }
  return best;
}

const COMPRESSIBLE = /^(?:text\/(?!event-stream)|application\/(?:json|javascript|xml|manifest\+json|x-ndjson|wasm|vnd\.ms-fontobject|[\w.-]+\+(?:json|xml))|image\/svg\+xml|font\/(?:ttf|otf))/i;

/** Text and other formats that are not already compressed. Event streams never are: every byte must arrive at once. */
export function isCompressibleType(contentType: string | undefined): boolean {
  return contentType !== undefined && COMPRESSIBLE.test(contentType.trim());
}

function brotliOptions(quality: number, size?: number): BrotliOptions {
  return { params: { [constants.BROTLI_PARAM_MODE]: constants.BROTLI_MODE_TEXT, [constants.BROTLI_PARAM_QUALITY]: quality, ...(size ? { [constants.BROTLI_PARAM_SIZE_HINT]: size } : {}) } };
}

/** Compresses a complete body. `level: 'static'` spends more time, for results that are kept. */
export function compressBuffer(body: Buffer, encoding: ContentEncoding, level: 'dynamic' | 'static' = 'dynamic'): Buffer | Promise<Buffer> {
  const kept = level === 'static';
  if (!kept && body.length < ASYNC_FROM_BYTES) {
    if (encoding === 'br') return brotliCompressSync(body, brotliOptions(3, body.length));
    return encoding === 'gzip' ? gzipSync(body) : deflateSync(body);
  }
  return new Promise((resolve, reject) => {
    const done = (err: Error | null, out: Buffer) => (err ? reject(err) : resolve(out));
    if (encoding === 'br') brotliCompress(body, brotliOptions(kept ? 9 : 4, body.length), done);
    else if (encoding === 'gzip') gzip(body, { level: kept ? 9 : 6 }, done);
    else deflate(body, { level: kept ? 9 : 6 }, done);
  });
}

/**
 * Compresses a stream chunk by chunk. Each chunk is flushed, so what the page
 * sent early still arrives early.
 */
export function compressStream(body: ReadableStream<Uint8Array>, encoding: ContentEncoding): ReadableStream<Uint8Array> {
  const zip = encoding === 'br' ? createBrotliCompress(brotliOptions(4)) : encoding === 'gzip' ? createGzip() : createDeflate();
  const flush = encoding === 'br' ? constants.BROTLI_OPERATION_FLUSH : constants.Z_SYNC_FLUSH;
  const reader = body.getReader();
  let pushed = false;
  let failed: Error | undefined;
  return new ReadableStream<Uint8Array>({
    start(controller) {
      zip.on('data', (chunk: Buffer) => {
        pushed = true;
        controller.enqueue(new Uint8Array(chunk));
      });
      zip.on('error', (err: Error) => { failed = err; });
    },
    async pull(controller) {
      pushed = false;
      // A read that adds nothing (an empty chunk) must not end the pull:
      // nobody would ask again.
      while (!pushed) {
        const { done, value } = await reader.read();
        if (failed) throw failed;
        if (done) {
          await new Promise<void>((resolve) => { zip.once('end', resolve); zip.once('error', () => resolve()); zip.end(); });
          if (failed) throw failed;
          controller.close();
          return;
        }
        if (value.byteLength === 0) continue;
        zip.write(value);
        await new Promise<void>((resolve) => zip.flush(flush, () => resolve()));
        // `data` events of the flush are delivered before the next turn.
        if (!pushed) await new Promise((resolve) => setImmediate(resolve));
      }
    },
    async cancel(reason) {
      zip.destroy();
      await reader.cancel(reason);
    },
  });
}

/**
 * Tells a short complete body (`Response.json(...)`) from one that is still
 * being produced. The returned stream starts with whatever was read.
 */
export async function peekWholeBody(body: ReadableStream<Uint8Array>): Promise<{ whole: Buffer } | { stream: ReadableStream<Uint8Array> }> {
  const reader = body.getReader();
  const first = await reader.read();
  if (first.done) return { whole: Buffer.alloc(0) };
  const next = reader.read();
  next.catch(() => {}); // reported when it is read below
  const soon = await Promise.race([next, new Promise<undefined>((r) => { setImmediate(r, undefined); })]);
  const bytes = (v: Uint8Array | string) => (typeof v === 'string' ? Buffer.from(v) : v);
  if (soon?.done) return { whole: Buffer.from(bytes(first.value)) };
  const queue: Array<Promise<ReadableStreamReadResult<Uint8Array>>> = [Promise.resolve(first), next];
  return {
    stream: new ReadableStream<Uint8Array>({
      async pull(controller) {
        const { done, value } = await (queue.shift() ?? reader.read());
        if (done) controller.close();
        else controller.enqueue(bytes(value) as Uint8Array);
      },
      cancel: (reason) => reader.cancel(reason),
    }),
  };
}

/** Adds a name to a `Vary` header, once, whatever the header's spelling. */
export function addVary(headers: Record<string, string | string[]>, name: string): void {
  const key = Object.keys(headers).find((k) => k.toLowerCase() === 'vary') ?? 'Vary';
  const value = String(headers[key] ?? '');
  const names = value.toLowerCase().split(',').map((s) => s.trim());
  if (names.includes('*') || names.includes(name.toLowerCase())) return;
  headers[key] = value ? `${value}, ${name}` : name;
}
