/**
 * Filters pledgepack's HMR WebSocket (server → browser) in pledgejs's dev
 * proxy (ROADMAP-2 goal 114).
 *
 * pledgepack's handoff binary 3 rewrites `.pledge/build-diagnostics.json`
 * after every live-diagnostics run, its watcher sees that write and pushes
 * `pledge:update { kind: "reload", modules: [".pledge/build-diagnostics.json"] }`,
 * and the browser reloads, losing the state Fast Refresh just kept.
 * Build output under `.pledge/` (other than the generated entries in
 * `.pledge/gen/`) is never a browser module, so updates naming only such files
 * are dropped (CONTRACT-NOTES 2026-12-12, pledgejs — §6 dev server).
 *
 * The parser handles unfragmented frames; anything it does not understand is
 * passed through unchanged.
 */
import { Transform, type TransformCallback } from 'node:stream';

/** True for an HMR message that only names pledge build output. */
export function isBuildOutputUpdate(text: string): boolean {
  let msg: unknown;
  try {
    msg = JSON.parse(text);
  } catch {
    return false;
  }
  if (!msg || typeof msg !== 'object') return false;
  const m = msg as { type?: unknown; modules?: unknown; path?: unknown };
  const isOutput = (p: unknown) => {
    if (typeof p !== 'string') return false;
    const rel = p.replace(/^\/+/, '');
    return rel.startsWith('.pledge/') && !rel.startsWith('.pledge/gen/');
  };
  if (m.type === 'pledge:update') return Array.isArray(m.modules) && m.modules.length > 0 && m.modules.every(isOutput);
  if (m.type === 'update') return isOutput(m.path);
  return false;
}

/** A Transform over the raw server→client socket bytes that drops frames `drop` rejects. */
export function createHmrFrameFilter(drop: (text: string) => boolean = isBuildOutputUpdate): Transform {
  let buf: Buffer = Buffer.alloc(0);
  let passthrough = false;
  return new Transform({
    transform(chunk: Buffer, _enc, cb: TransformCallback) {
      if (passthrough) {
        cb(null, chunk);
        return;
      }
      buf = buf.length ? Buffer.concat([buf, chunk]) : chunk;
      for (;;) {
        if (buf.length < 2) break;
        const fin = (buf[0] & 0x80) !== 0;
        const opcode = buf[0] & 0x0f;
        const masked = (buf[1] & 0x80) !== 0;
        let len = buf[1] & 0x7f;
        let off = 2;
        if (len === 126) {
          if (buf.length < 4) break;
          len = buf.readUInt16BE(2);
          off = 4;
        } else if (len === 127) {
          if (buf.length < 10) break;
          const big = buf.readBigUInt64BE(2);
          if (big > BigInt(64 * 1024 * 1024)) {
            // Not a message this filter inspects: stop parsing, pass all through.
            this.push(buf);
            buf = Buffer.alloc(0);
            passthrough = true;
            break;
          }
          len = Number(big);
          off = 10;
        }
        const maskOff = off;
        if (masked) off += 4;
        if (buf.length < off + len) break;
        const frame = buf.subarray(0, off + len);
        buf = buf.subarray(off + len);
        if (fin && opcode === 1) {
          let payload = frame.subarray(off);
          if (masked) {
            const key = frame.subarray(maskOff, maskOff + 4);
            payload = Buffer.from(payload.map((b, i) => b ^ key[i % 4]));
          }
          if (drop(payload.toString('utf8'))) continue;
        }
        this.push(frame);
      }
      cb();
    },
    flush(cb: TransformCallback) {
      if (buf.length) this.push(buf);
      cb();
    },
  });
}
