import type { ServerResponse } from 'node:http';

/**
 * Pipes a Web ReadableStream into a Node response with backpressure. If the
 * client goes away while we wait for `drain` (which then never fires), the
 * wait ends on `close`/`error` and the source stream is cancelled, so neither
 * the promise nor the producer leaks. Returns false when the client vanished.
 */
export async function pipeWebStreamToResponse(
  body: ReadableStream<Uint8Array>,
  res: ServerResponse,
): Promise<boolean> {
  const reader = body.getReader();
  const cancel = async (): Promise<void> => {
    try { await reader.cancel(); } catch { /* already closed */ }
  };
  try {
    while (true) {
      if (res.destroyed) { await cancel(); return false; }
      const { done, value } = await reader.read();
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
    await cancel();
    throw err;
  }
}
