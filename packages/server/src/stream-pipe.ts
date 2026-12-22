import type { ServerResponse } from 'node:http';

/**
 * Pipes a Web ReadableStream into a Node response with backpressure. If the
 * client goes away while we wait for `drain` (which then never fires), the
 * wait ends on `close`/`error` and the source stream is cancelled, so neither
 * the promise nor the producer leaks. Returns false when the client vanished.
 *
 * `writeHead` is called before the first byte: with the length when the first
 * chunk turns out to be the whole body (`Response.json(...)`), so a short
 * answer leaves in one write instead of several, and without it when more may
 * follow. A slow stream's first chunk never waits for its second.
 */
export async function pipeWebStreamToResponse(
  body: ReadableStream<Uint8Array>,
  res: ServerResponse,
  writeHead?: (length?: number) => void,
): Promise<boolean> {
  const reader = body.getReader();
  const cancel = async (): Promise<void> => {
    try { await reader.cancel(); } catch { /* already closed */ }
  };
  let next: Promise<ReadableStreamReadResult<Uint8Array>> | undefined;
  let head = writeHead;
  try {
    while (true) {
      if (res.destroyed) { await cancel(); return false; }
      const { done, value } = await (next ?? reader.read());
      next = undefined;
      if (head) {
        const start = head;
        if (done) { head = undefined; start(0); return true; }
        next = reader.read();
        next.catch(() => {}); // reported when it is awaited above
        const soon = await Promise.race([next, new Promise<undefined>((r) => { setImmediate(r, undefined); })]);
        head = undefined;
        start(soon?.done ? value.byteLength : undefined);
      }
      if (done) return true;
      if (!res.write(value)) {
        const drained = await new Promise<boolean>((resolve) => {
          const finish = (ok: boolean) => () => {
            res.off('drain', onDrain);
            res.off('close', onGone);
            res.off('error', onGone);
            resolve(ok);
          };
          const onDrain = finish(true);
          const onGone = finish(false);
          res.once('drain', onDrain);
          res.once('close', onGone);
          res.once('error', onGone);
          if (res.destroyed) onGone();
        });
        if (!drained) { await cancel(); return false; }
      }
    }
  } catch (err) {
    head?.();
    await cancel();
    throw err;
  }
}
