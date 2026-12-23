import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { issueCsrfToken } from './action';
import { MemoryAuditSink, createAuditLog } from './audit';
import { openSqlite } from './db';
import { JobsDashboard } from './jobs-table';
import { jobRetryAction, loadJobsDashboard } from './jobs-dashboard';
import { createQueue, memoryJobBackend, type JobBackend } from './jobs';
import { definePermissions } from './permissions';
import { sqlJobBackend } from './sql-jobs';

const permissions = definePermissions({ permissions: ['jobs.read', 'jobs.retry'], roles: { admin: ['jobs.*'], viewer: ['jobs.read'] } });

async function scenario(backend: JobBackend) {
  let clock = 1_000_000;
  let healthy = false;
  const queue = createQueue({ backend, now: () => clock });
  const flaky = queue.job<{ to: string }>('email.send', () => { if (!healthy) throw new Error('SMTP 421 try later'); }, { attempts: 2, baseDelayMs: 1000 });
  const ok = queue.job('cleanup', () => undefined);
  const dead = await flaky.enqueue({ to: 'secret@example.com' });
  await ok.enqueue({});
  await queue.drain();
  clock += 1000;
  await queue.drain();
  const retrying = await flaky.enqueue({ to: 'x@example.com' });
  await queue.drain();
  return { queue, dead, retrying, heal: () => { healthy = true; }, advance: (ms: number) => { clock += ms; } };
}

for (const [label, make] of [['memory', async () => memoryJobBackend()], ['sql', async () => sqlJobBackend(await openSqlite(':memory:'))]] as const) {
  describe(`jobs dashboard (ROADMAP-2 goal 171) — ${label} backend`, () => {
    it('shows dead letters and retries without payloads; the retry action requeues a failed job', async () => {
      const s = await scenario(await make());
      const data = await loadJobsDashboard(s.queue);
      expect(data.counts).toEqual({ pending: 1, running: 0, retrying: 1, failed: 1, done: 1 });
      expect(data.deadLetters).toEqual([expect.objectContaining({ id: s.dead, name: 'email.send', attempts: 2, maxAttempts: 2, lastError: 'SMTP 421 try later', status: 'failed' })]);
      expect(data.retrying.map((j) => j.id)).toEqual([s.retrying]);
      expect(JSON.stringify(data)).not.toContain('secret@example.com');

      const sink = new MemoryAuditSink();
      const retry = jobRetryAction({ queue: s.queue, permissions, permission: 'jobs.retry', audit: createAuditLog({ sinks: [sink] }) });
      expect(await retry.run({ id: s.dead }, { user: { id: 'v', role: 'viewer' } })).toMatchObject({ ok: false, status: 403 });
      expect(await retry.run({ id: s.retrying }, { user: { id: 'a', role: 'admin' } })).toMatchObject({ ok: false, status: 409 });
      // Over HTTP the CSRF token is required.
      const { token } = issueCsrfToken();
      const form = new FormData();
      form.set('id', s.dead);
      form.set('_csrf', token);
      const req = new Request('http://localhost/api/jobs/retry', { method: 'POST', body: form, headers: { cookie: `__pledge_csrf=${token}` } });
      expect(await retry.handleRequest(req, { user: { id: 'a', role: 'admin' } })).toMatchObject({ ok: true, data: { id: s.dead, retried: true } });
      expect(await retry.run({ id: s.dead }, { user: { id: 'a', role: 'admin' } })).toMatchObject({ ok: false, status: 409 });
      expect(sink.events.find((e) => e.action === 'jobs.retry' && e.outcome === 'success')).toMatchObject({ actor: 'a', target: `jobs/${s.dead}` });

      s.heal();
      await s.queue.drain();
      const after = await loadJobsDashboard(s.queue);
      expect(after.counts.failed).toBe(0);
      expect((await s.queue.backend.get(s.dead))).toMatchObject({ status: 'done', attempts: 1 });
    });
  });
}

describe('jobs dashboard view', () => {
  it('renders counts, dead letters with a no-JS retry form per job, and escapes errors', () => {
    const markup = renderToString(
      <JobsDashboard
        csrfToken="tok"
        retryAction="/api/jobs/retry"
        data={{
          counts: { pending: 0, running: 0, retrying: 0, failed: 1, done: 3 },
          deadLetters: [{ id: 'j1', name: 'email.send', status: 'failed', attempts: 5, maxAttempts: 5, lastError: '<b>boom</b>', runAt: 0, updatedAt: 0 }],
          retrying: [], running: [], recent: [],
        }}
      />,
    );
    expect(markup).toContain('<dt>Dead letters</dt><dd>1</dd>');
    expect(markup).toContain('action="/api/jobs/retry"');
    expect(markup).toContain('name="id" value="j1"');
    expect(markup).toContain('aria-label="Retry job email.send j1"');
    expect(markup).toContain('&lt;b&gt;boom&lt;/b&gt;');
    expect(markup).toContain('Nothing is waiting for a retry.');
  });

  it('backends without list/retry say so', async () => {
    const bare: JobBackend = { ...memoryJobBackend(), list: undefined, retry: undefined };
    const q = createQueue({ backend: bare });
    await expect(q.list()).rejects.toThrow(/cannot list/);
    await expect(q.retry('x')).rejects.toThrow(/cannot retry/);
    expect(q.names()).toEqual([]);
  });
});

it('no Retry button where it cannot work: a backend without retry, or a viewer who may not', async () => {
  const s = await scenario({ ...memoryJobBackend(), retry: undefined });
  const data = await loadJobsDashboard(s.queue);
  expect(data).toMatchObject({ canRetry: false, deadLetters: [{ id: s.dead }] });
  const without = [
    renderToString(<JobsDashboard csrfToken="tok" retryAction="/api/jobs/retry" data={data} />),
    renderToString(<JobsDashboard data={{ ...data, canRetry: true }} />),
  ];
  for (const html of without) {
    expect(html).toContain('SMTP 421 try later');
    expect(html).not.toMatch(/<form|<button|Actions/);
  }
  const able = await loadJobsDashboard((await scenario(memoryJobBackend())).queue);
  expect(renderToString(<JobsDashboard csrfToken="tok" retryAction="/api/jobs/retry" data={able} />)).toContain('>Retry</button>');
});
