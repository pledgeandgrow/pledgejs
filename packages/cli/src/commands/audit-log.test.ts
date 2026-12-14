import { describe, it, expect, afterEach } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createAuditLog, jsonlAuditSink, readAuditLogFile, verifyAuditChain, GENESIS_HASH } from '@pledgestack/kit';
import { verifyLogCommand } from './audit';

/** ROADMAP-2 goal 143 — tamper-evident audit log + `pledge audit verify-log`. */
describe('pledge audit verify-log', () => {
  let dir: string;
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
    process.exitCode = 0;
  });

  async function writeLog(): Promise<string> {
    dir = mkdtempSync(join(tmpdir(), 'pledge-audit-'));
    const file = join(dir, 'audit.jsonl');
    const log = createAuditLog({ sinks: [jsonlAuditSink(file)] });
    // Overlapping record() calls still chain in call order.
    await Promise.all([
      log.record({ actor: 'u1', action: 'orders.refund', target: 'orders/1', outcome: 'success', diff: { status: { from: 'paid', to: 'refunded' } } }),
      log.record({ actor: 'u2', action: 'users.promote', target: 'users/7', outcome: 'success' }),
      log.record({ actor: null, action: 'login', outcome: 'denied' }),
    ]);
    return file;
  }

  it('chains every entry and verifies an intact log', async () => {
    const file = await writeLog();
    const events = readAuditLogFile(file);
    expect(events.map((e) => e.seq)).toEqual([1, 2, 3]);
    expect(events[0].prevHash).toBe(GENESIS_HASH);
    expect(events[1].prevHash).toBe(events[0].hash);
    expect(verifyAuditChain(events).ok).toBe(true);
    const result = await verifyLogCommand(file, { json: true });
    expect(result).toEqual({ ok: true, count: 3 });
    expect(process.exitCode ?? 0).toBe(0);
  });

  it('fails when one row is edited', async () => {
    const file = await writeLog();
    const lines = readFileSync(file, 'utf-8').trim().split('\n');
    lines[1] = lines[1].replace('users/7', 'users/8');
    writeFileSync(file, lines.join('\n') + '\n');
    const result = await verifyLogCommand(file, { json: true });
    expect(result.ok).toBe(false);
    expect(result.brokenAt).toBe(1);
    expect(result.reason).toMatch(/edited/);
    expect(process.exitCode).toBe(1);
  });

  it('fails when a row is deleted or rows are reordered', async () => {
    const file = await writeLog();
    const lines = readFileSync(file, 'utf-8').trim().split('\n');
    writeFileSync(file, [lines[0], lines[2]].join('\n'));
    expect((await verifyLogCommand(file, { json: true })).brokenAt).toBe(1);
    writeFileSync(file, [lines[1], lines[0], lines[2]].join('\n'));
    expect((await verifyLogCommand(file, { json: true })).brokenAt).toBe(0);
  });

  it('fails on a malformed line and on unchained logs', async () => {
    const file = await writeLog();
    writeFileSync(file, readFileSync(file, 'utf-8') + 'not json\n');
    expect((await verifyLogCommand(file, { json: true })).ok).toBe(false);
    const unchained = createAuditLog({ chain: false });
    const e = await unchained.record({ actor: null, action: 'x', outcome: 'success' });
    expect(e.hash).toBeUndefined();
    expect(verifyAuditChain([e]).reason).toMatch(/not chained/);
  });

  it('resumes a chain after a restart', async () => {
    const file = await writeLog();
    const last = readAuditLogFile(file).at(-1)!;
    const log = createAuditLog({ sinks: [jsonlAuditSink(file)], resume: { hash: last.hash!, seq: last.seq } });
    await log.record({ actor: 'u1', action: 'after-restart', outcome: 'success' });
    expect((await verifyLogCommand(file, { json: true })).ok).toBe(true);
  });
});
