/**
 * ROADMAP-2 goal 114: pledgepack's reload for its own diagnostics file is
 * dropped from the HMR socket, so Fast Refresh keeps state; every other
 * frame passes through byte for byte.
 */
import { describe, expect, it } from 'vitest';
import { createHmrFrameFilter, isBuildOutputUpdate } from './hmr-filter';

function frame(text: string, opts: { masked?: boolean; opcode?: number } = {}): Buffer {
  const payload = Buffer.from(text);
  const len = payload.length;
  const head = len < 126 ? Buffer.from([0x80 | (opts.opcode ?? 1), (opts.masked ? 0x80 : 0) | len]) : Buffer.from([0x80 | (opts.opcode ?? 1), (opts.masked ? 0x80 : 0) | 126, len >> 8, len & 0xff]);
  if (!opts.masked) return Buffer.concat([head, payload]);
  const key = Buffer.from([1, 2, 3, 4]);
  return Buffer.concat([head, key, Buffer.from(payload.map((b, i) => b ^ key[i % 4]))]);
}

async function run(chunks: Buffer[]): Promise<Buffer> {
  const f = createHmrFrameFilter();
  const out: Buffer[] = [];
  f.on('data', (d: Buffer) => out.push(d));
  const done = new Promise((r) => f.on('end', r));
  for (const c of chunks) f.write(c);
  f.end();
  await done;
  return Buffer.concat(out);
}

const reloadDiag = JSON.stringify({ type: 'pledge:update', kind: 'reload', modules: ['.pledge/build-diagnostics.json'] });
const refresh = JSON.stringify({ type: 'pledge:update', kind: 'refresh', modules: ['app/components/Counter.tsx'] });
const diagnostics = JSON.stringify({ type: 'pledge:diagnostics', schema_version: 2, diagnostics: [] });

describe('HMR frame filter', () => {
  it('classifies build-output updates', () => {
    expect(isBuildOutputUpdate(reloadDiag)).toBe(true);
    expect(isBuildOutputUpdate(JSON.stringify({ type: 'update', path: '/.pledge/build-diagnostics.json' }))).toBe(true);
    expect(isBuildOutputUpdate(refresh)).toBe(false);
    expect(isBuildOutputUpdate(JSON.stringify({ type: 'pledge:update', kind: 'refresh', modules: ['.pledge/gen/client/routes/index.tsx'] }))).toBe(false);
    expect(isBuildOutputUpdate(JSON.stringify({ type: 'pledge:update', kind: 'reload', modules: ['.pledge/x.json', 'app/page.tsx'] }))).toBe(false);
    expect(isBuildOutputUpdate(diagnostics)).toBe(false);
    expect(isBuildOutputUpdate('not json')).toBe(false);
  });

  it('drops only the build-output reload, keeping order and bytes', async () => {
    const keep1 = frame(diagnostics);
    const keep2 = frame(refresh);
    const out = await run([Buffer.concat([keep1, frame(reloadDiag), keep2])]);
    expect(out.equals(Buffer.concat([keep1, keep2]))).toBe(true);
  });

  it('reassembles frames split across chunks and handles 16-bit lengths and masks', async () => {
    const big = frame(JSON.stringify({ type: 'pledge:diagnostics', diagnostics: [{ message: 'x'.repeat(300) }] }));
    const masked = frame(reloadDiag, { masked: true });
    const all = Buffer.concat([big, masked, frame(refresh)]);
    const chunks = [all.subarray(0, 1), all.subarray(1, 5), all.subarray(5, 200), all.subarray(200)];
    const out = await run(chunks);
    expect(out.equals(Buffer.concat([big, frame(refresh)]))).toBe(true);
  });

  it('passes control and binary frames through', async () => {
    const ping = frame('', { opcode: 9 });
    const bin = frame(reloadDiag, { opcode: 2 });
    expect((await run([ping, bin])).equals(Buffer.concat([ping, bin]))).toBe(true);
  });
});
