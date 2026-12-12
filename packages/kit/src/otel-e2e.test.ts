/**
 * ROADMAP-2 goal 183: OpenTelemetry end to end. One trace runs from an
 * incoming request (W3C traceparent) through a kit action, its DB query,
 * a job it enqueues and the job's own query, and is exported over OTLP/HTTP
 * JSON to an in-memory collector. Personal data (an email in the input, the
 * client address, query-string values) never reaches the collector.
 */
import { createServer, type Server } from 'node:http';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  flushTraces,
  initTracing,
  remoteParentSpan,
  runInSpanContext,
  setSpanAttribute,
  startSpan,
  type OtlpExportRequest,
  type OtlpSpan,
} from 'pledgestack-server';
import { getTraceHooks } from 'pledgestack-shared';
import { action, createQueue, openSqlite, sql } from '@pledgestack/kit';

const INCOMING_TRACE = '4bf92f3577b34da6a3ce929d0e0e4736';
const INCOMING = `00-${INCOMING_TRACE}-00f067aa0ba902b7-01`;

/** An in-memory OTLP/HTTP collector: keeps every export request it receives. */
async function startCollector(): Promise<{ url: string; received: OtlpExportRequest[]; server: Server }> {
  const received: OtlpExportRequest[] = [];
  const server = createServer((req, res) => {
    let body = '';
    req.setEncoding('utf8');
    req.on('data', (c: string) => { body += c; });
    req.on('end', () => {
      if (req.method === 'POST' && req.url === '/v1/traces' && /json/.test(req.headers['content-type'] ?? '')) {
        received.push(JSON.parse(body) as OtlpExportRequest);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end('{}');
      } else {
        res.writeHead(400);
        res.end();
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as { port: number }).port;
  return { url: `http://127.0.0.1:${port}/v1/traces`, received, server };
}

function spansOf(received: OtlpExportRequest[]): OtlpSpan[] {
  return received.flatMap((r) => r.resourceSpans.flatMap((rs) => rs.scopeSpans.flatMap((ss) => ss.spans)));
}

function attr(span: OtlpSpan, key: string): unknown {
  const kv = span.attributes.find((a) => a.key === key);
  return kv ? Object.values(kv.value)[0] : undefined;
}

describe('OpenTelemetry end to end (ROADMAP-2 goal 183)', () => {
  let collector: Awaited<ReturnType<typeof startCollector>>;

  beforeEach(async () => {
    collector = await startCollector();
  });

  afterEach(async () => {
    initTracing({ enabled: false });
    await new Promise<void>((resolve) => collector.server.close(() => resolve()));
  });

  it('exports one trace across request, action, DB query and job to an in-memory collector, with PII scrubbed', async () => {
    initTracing({ enabled: true, serviceName: 'otel-e2e', exporter: 'otlp', endpoint: collector.url });
    expect(getTraceHooks()).not.toBeNull();

    const db = await openSqlite();
    await db.exec('CREATE TABLE customers (id TEXT PRIMARY KEY, email TEXT NOT NULL)');
    const queue = createQueue();
    const welcome = queue.job<{ id: string }>('welcome-email', async ({ id }) => {
      const rows = await db.query<{ email: string }>(sql`SELECT email FROM customers WHERE id = ${id}`);
      expect(rows).toHaveLength(1);
    });
    const createCustomer = action({ name: 'customers.create', audit: false }, async (input: unknown) => {
      const { email } = input as { email: string };
      await db.execute(sql`INSERT INTO customers (id, email) VALUES (${'c1'}, ${email})`);
      // An attribute an app might set carelessly: scrubbed before export.
      setSpanAttribute('enduser.email', email);
      await welcome.enqueue({ id: 'c1' });
      return { id: 'c1' };
    });

    // The request: same span the request handler opens (handler.ts), as a
    // child of the caller's traceparent header.
    await runInSpanContext(async () => {
      const { end } = startSpan('HTTP POST /customers', {
        'http.method': 'POST',
        'http.url': 'https://app.test/customers?email=alice@example.com&ref=newsletter',
        'http.client_ip': '203.0.113.77',
      }, remoteParentSpan(INCOMING));
      const result = await createCustomer.run({ email: 'alice@example.com' });
      expect(result.ok).toBe(true);
      end();
    });

    // Later, outside the request: the worker runs the job.
    await queue.drain();
    await flushTraces();

    expect(collector.received.length).toBeGreaterThan(0);
    const resource = collector.received[0].resourceSpans[0].resource.attributes;
    expect(resource).toContainEqual({ key: 'service.name', value: { stringValue: 'otel-e2e' } });

    const spans = spansOf(collector.received);
    const byName = (n: string): OtlpSpan => {
      const s = spans.find((x) => x.name === n);
      expect(s, `span "${n}" in ${spans.map((x) => x.name).join(', ')}`).toBeDefined();
      return s!;
    };
    const http = byName('HTTP POST /customers');
    const act = byName('action customers.create');
    const insert = byName('db INSERT');
    const job = byName('job welcome-email');
    const select = byName('db SELECT');

    // One trace, continued from the incoming traceparent.
    for (const s of [http, act, insert, job, select]) expect(s.traceId).toBe(INCOMING_TRACE);
    expect(http.parentSpanId).toBe('00f067aa0ba902b7');
    expect(act.parentSpanId).toBe(http.spanId);
    expect(insert.parentSpanId).toBe(act.spanId);
    // The job was enqueued inside the action: its run continues that span.
    expect(job.parentSpanId).toBe(act.spanId);
    expect(select.parentSpanId).toBe(job.spanId);

    // Kinds: SERVER, INTERNAL, CLIENT, CONSUMER.
    expect([http.kind, act.kind, insert.kind, job.kind]).toEqual([2, 1, 3, 5]);
    expect(attr(insert, 'db.system')).toBe('sqlite');
    expect(attr(insert, 'db.statement')).toBe('INSERT INTO customers (id, email) VALUES ($1, $2)');
    expect(attr(job, 'pledge.job')).toBe('welcome-email');
    for (const s of [http, act, insert, job, select]) expect(s.status.code).toBe(1);

    // PII scrubbed: no email, no full client address, no query values.
    const wire = JSON.stringify(collector.received);
    expect(wire).not.toContain('alice@example.com');
    expect(wire).not.toContain('203.0.113.77');
    expect(wire).not.toContain('newsletter');
    expect(attr(http, 'http.url')).toBe('https://app.test/customers?email=[filtered]&ref=[filtered]');
    expect(attr(http, 'http.client_ip')).toBe('203.0.113.0');
    expect(String(attr(act, 'enduser.email'))).not.toContain('@example.com');
    await db.close();
  });

  it('a failing job marks its span as an error; an in-process exporter function receives the same request', async () => {
    const exported: OtlpExportRequest[] = [];
    initTracing({ enabled: true, exporter: (req) => { exported.push(req); } });
    const queue = createQueue();
    const h = queue.job('explode', () => { throw new Error('boom for bob@example.com'); }, { attempts: 1 });
    await runInSpanContext(async () => {
      const { end } = startSpan('HTTP POST /explode', { 'http.method': 'POST' }, null);
      await h.enqueue({});
      end();
    });
    await queue.drain();
    await flushTraces();
    const spans = spansOf(exported);
    const job = spans.find((s) => s.name === 'job explode')!;
    expect(job.status.code).toBe(2);
    expect(job.status.message).not.toContain('bob@example.com');
    expect(job.traceId).toBe(spans.find((s) => s.name === 'HTTP POST /explode')!.traceId);
  });

  it('tracing off: no hooks are registered and kit work runs untraced', async () => {
    initTracing({ enabled: false });
    expect(getTraceHooks()).toBeNull();
    const db = await openSqlite();
    expect(await db.query(sql`SELECT ${1} AS one`)).toEqual([{ one: 1 }]);
    await db.close();
  });
});
