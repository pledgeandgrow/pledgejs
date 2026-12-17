import { describe, expect, it } from 'vitest';
import { createDsarWorkflow } from './dsar';

/** 2026-12-17 audit: concurrent verify/download, and submit timing. */
function setup(sendCode: () => Promise<void> = async () => {}) {
  const calls = { export: 0, delete: 0 };
  const outbox: string[] = [];
  const workflow = createDsarWorkflow({
    secret: 'dsar-race-secret-0123456789abcdef0123',
    findSubject: async (id) => (id === 'ann@example.com' ? { subject: 'u-ann', contact: id } : null),
    sendCode: async (_to, code) => {
      outbox.push(code);
      await sendCode();
    },
    data: {
      exportData: async () => {
        calls.export += 1;
        return { records: [{ source: 'users', data: {} }] } as never;
      },
      deleteData: async () => {
        calls.delete += 1;
        await new Promise((r) => setTimeout(r, 10));
        return { purgedSources: ['users'], retainedSources: [] } as never;
      },
    } as never,
  });
  return { workflow, calls, outbox };
}

const tick = () => new Promise((r) => setTimeout(r, 0));

describe('DSAR concurrency', () => {
  it('a deletion verified twice at once runs deleteData once', async () => {
    const { workflow, calls, outbox } = setup();
    const req = await workflow.submit({ type: 'deletion', identifier: 'ann@example.com' });
    await tick();
    const results = await Promise.allSettled([workflow.verify(req.id, outbox[0]!), workflow.verify(req.id, outbox[0]!)]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(calls.delete).toBe(1);
  });

  it('a download token works once, even for two concurrent downloads', async () => {
    const { workflow, outbox } = setup();
    const req = await workflow.submit({ type: 'access', identifier: 'ann@example.com' });
    await tick();
    const { downloadToken } = await workflow.verify(req.id, outbox[0]!);
    const results = await Promise.allSettled([workflow.download(req.id, downloadToken!), workflow.download(req.id, downloadToken!)]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
  });

  it('submit does not wait for the code to be sent', async () => {
    let release!: () => void;
    const { workflow } = setup(() => new Promise<void>((r) => { release = r; }));
    const settled = await Promise.race([
      workflow.submit({ type: 'access', identifier: 'ann@example.com' }).then(() => 'returned'),
      new Promise((r) => setTimeout(() => r('blocked'), 200)),
    ]);
    expect(settled).toBe('returned');
    release?.();
  });
});
