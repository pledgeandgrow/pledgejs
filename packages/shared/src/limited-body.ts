/**
 * Byte-limited request bodies. `request.formData()` / `.text()` / `.json()`
 * buffer the whole body; a Content-Length check alone misses chunked or
 * lying bodies. `limitRequestBody` returns a Request whose body stream errors
 * with `BodyTooLargeError` once more than `limit` bytes have arrived, so the
 * oversized body is never fully buffered.
 */
export class BodyTooLargeError extends Error {
  readonly status = 413;
  constructor(readonly limit: number) {
    super(`Body too large: exceeds ${limit} bytes`);
    this.name = 'BodyTooLargeError';
  }
}

/**
 * Wrap `request` so reading its body fails past `limit` bytes. A declared
 * Content-Length over the limit throws `BodyTooLargeError` immediately.
 */
export function limitRequestBody(request: Request, limit: number): Request {
  return limitWithFlag(request, limit, () => undefined);
}

function limitWithFlag(request: Request, limit: number, onExceed: () => void): Request {
  const declared = Number(request.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > limit) throw new BodyTooLargeError(limit);
  if (!request.body) return request;

  let received = 0;
  const reader = request.body.getReader();
  const limited = new ReadableStream<Uint8Array>({
    async pull(controller) {
      const { done, value } = await reader.read();
      if (done) {
        controller.close();
        return;
      }
      received += value.byteLength;
      if (received > limit) {
        onExceed();
        await reader.cancel().catch(() => undefined);
        controller.error(new BodyTooLargeError(limit));
        return;
      }
      controller.enqueue(value);
    },
    cancel(reason) {
      return reader.cancel(reason);
    },
  });

  return new Request(request.url, {
    method: request.method,
    headers: request.headers,
    body: limited,
    // Required by undici for stream request bodies.
    duplex: 'half',
  } as RequestInit & { duplex: 'half' });
}

/**
 * Run `read` against a byte-limited copy of `request`, rethrowing any failure
 * caused by the limit as `BodyTooLargeError` (undici wraps stream errors).
 */
export async function readLimitedBody<T>(
  request: Request,
  limit: number,
  read: (bounded: Request) => Promise<T>,
): Promise<T> {
  let exceeded = false;
  const bounded = limitWithFlag(request, limit, () => {
    exceeded = true;
  });
  try {
    return await read(bounded);
  } catch (err) {
    if (exceeded || err instanceof BodyTooLargeError) throw new BodyTooLargeError(limit);
    throw err;
  }
}
