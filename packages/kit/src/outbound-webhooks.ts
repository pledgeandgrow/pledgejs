/**
 * Outbound webhooks (ROADMAP-2 goal 173): signed, retried, with a delivery
 * log per endpoint.
 *
 * - Each endpoint gets its own signing secret (`whsec_…`, shown once).
 *   Requests carry the generic scheme's headers (`x-webhook-id`,
 *   `x-webhook-timestamp`, `x-webhook-signature: sha256=<HMAC of
 *   "<id>.<timestamp>.<body>">`), so a PledgeStack receiver verifies them
 *   with `webhook('generic', …)`.
 * - Deliveries run on the job queue: a non-2xx answer, a timeout or a
 *   network error is retried with exponential backoff, then dead-lettered
 *   (visible on the jobs dashboard, retryable from there).
 * - Every attempt is logged per endpoint (status, duration, error); bodies
 *   and secrets are not.
 * - The default transport is pledgestack-auth's `createSafeFetch()`: no
 *   private, loopback or link-local targets (checked after DNS), and
 *   redirects are not followed.
 */

import { randomBytes, randomUUID } from 'node:crypto';
import { createSafeFetch } from 'pledgestack-auth';
import { currentTenants } from 'pledgestack-shared/tenant';
import type { Queue, RetryPolicy } from './jobs';
import { TENANT_ID_RE, TenantScopeError, tenantScope } from './tenancy';
import { genericSignatureHeaders } from './webhooks';

export interface WebhookEndpoint {
  id: string;
  tenantId: string;
  url: string;
  /** Event types this endpoint receives; `*` for all. */
  events: string[];
  secret: string;
  enabled: boolean;
  createdAt: number;
}

export interface DeliveryAttempt {
  deliveryId: string;
  endpointId: string;
  eventType: string;
  attempt: number;
  at: number;
  ok: boolean;
  status?: number;
  durationMs: number;
  error?: string;
}

export interface WebhookEndpointStore {
  add(endpoint: WebhookEndpoint): Promise<void>;
  get(id: string): Promise<WebhookEndpoint | undefined>;
  list(tenantId: string): Promise<WebhookEndpoint[]>;
  update(id: string, patch: Partial<Pick<WebhookEndpoint, 'enabled' | 'events' | 'secret'>>): Promise<void>;
  remove(id: string): Promise<void>;
}

export interface DeliveryLogStore {
  append(attempt: DeliveryAttempt): Promise<void>;
  /** Newest first. */
  list(endpointId: string, limit?: number): Promise<DeliveryAttempt[]>;
}

export function memoryWebhookEndpointStore(): WebhookEndpointStore {
  const rows = new Map<string, WebhookEndpoint>();
  return {
    async add(e) { rows.set(e.id, { ...e, events: [...e.events] }); },
    async get(id) { const e = rows.get(id); return e ? { ...e, events: [...e.events] } : undefined; },
    async list(tenantId) { return [...rows.values()].filter((e) => e.tenantId === tenantId).map((e) => ({ ...e, events: [...e.events] })); },
    async update(id, patch) { const e = rows.get(id); if (e) rows.set(id, { ...e, ...patch }); },
    async remove(id) { rows.delete(id); },
  };
}

/** Keeps the newest `perEndpoint` attempts of each endpoint (default 200). */
export function memoryDeliveryLog(perEndpoint = 200): DeliveryLogStore {
  const logs = new Map<string, DeliveryAttempt[]>();
  return {
    async append(a) {
      const list = logs.get(a.endpointId) ?? [];
      list.unshift({ ...a });
      if (list.length > perEndpoint) list.length = perEndpoint;
      logs.set(a.endpointId, list);
    },
    async list(endpointId, limit = 50) {
      return (logs.get(endpointId) ?? []).slice(0, limit).map((a) => ({ ...a }));
    },
  };
}

const EVENT_RE = /^(\*|[a-z][a-z0-9_]*(\.[a-z0-9_]+)*)$/;

/** Validates an endpoint URL: https only (http only to localhost when allowed), no credentials, no fragment. */
export function validateEndpointUrl(raw: string, opts: { allowInsecureLocalhost?: boolean } = {}): string {
  let url: URL;
  try { url = new URL(raw); } catch { throw new Error('webhook endpoint must be an absolute URL'); }
  const local = url.hostname === 'localhost' || url.hostname === '127.0.0.1' || url.hostname === '[::1]';
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && local && opts.allowInsecureLocalhost)) {
    throw new Error('webhook endpoint must use https');
  }
  if (url.username || url.password) throw new Error('webhook endpoint must not contain credentials (each endpoint is signed instead)');
  if (url.hash) throw new Error('webhook endpoint must not contain a fragment');
  if (raw.length > 2048) throw new Error('webhook endpoint URL is too long');
  return url.href;
}

export interface WebhookSenderOptions {
  queue: Queue;
  endpoints?: WebhookEndpointStore;
  log?: DeliveryLogStore;
  /** Transport; default `createSafeFetch()` (no private/loopback targets). */
  fetch?: typeof fetch;
  retry?: RetryPolicy;
  /** Per-attempt timeout in ms (default 10 s). */
  timeoutMs?: number;
  now?: () => number;
  /** Allow `http://localhost` endpoints (development and tests only). */
  allowInsecureLocalhost?: boolean;
  userAgent?: string;
}

interface DeliveryJob {
  deliveryId: string;
  endpointId: string;
  eventType: string;
  body: string;
}

export function createWebhookSender(options: WebhookSenderOptions) {
  const endpoints = options.endpoints ?? memoryWebhookEndpointStore();
  const log = options.log ?? memoryDeliveryLog();
  const now = options.now ?? Date.now;
  const transport = options.fetch ?? createSafeFetch();
  const timeoutMs = options.timeoutMs ?? 10_000;
  const policy: RetryPolicy = { attempts: 6, baseDelayMs: 30_000, factor: 3, maxDelayMs: 6 * 3600_000, ...options.retry };

  const deliver = options.queue.job<DeliveryJob>('webhook.deliver', async (job, record) => {
    const endpoint = await endpoints.get(job.endpointId);
    if (!endpoint || !endpoint.enabled) return; // removed or disabled since: drop silently
    const ts = Math.floor(now() / 1000);
    const headers = {
      'content-type': 'application/json',
      'user-agent': options.userAgent ?? 'PledgeStack-Webhooks/1',
      ...genericSignatureHeaders(job.deliveryId, job.body, endpoint.secret, ts),
    };
    const started = now();
    let status: number | undefined;
    let error: string | undefined;
    try {
      // Endpoint URL validated at registration (https, no credentials); the default transport is
      // createSafeFetch (no private/loopback targets after DNS) and redirects are not followed.
      const res = await transport(endpoint.url, { method: 'POST', headers, body: job.body, redirect: 'manual', signal: AbortSignal.timeout(timeoutMs) });
      status = res.status;
      await res.body?.cancel().catch(() => undefined);
      if (status < 200 || status >= 300) error = `HTTP ${status}`;
    } catch (e) {
      error = e instanceof Error ? (e.name === 'TimeoutError' ? `timed out after ${timeoutMs} ms` : e.message) : String(e);
    }
    await log.append({
      deliveryId: job.deliveryId, endpointId: endpoint.id, eventType: job.eventType, attempt: record.attempts,
      at: started, ok: !error, status, durationMs: Math.max(0, now() - started), ...(error ? { error: error.slice(0, 500) } : {}),
    });
    if (error) throw new Error(error);
  }, policy);

  /** In a request that works for other tenants, an endpoint is as good as unknown. */
  const mayUse = async (endpointId: string): Promise<boolean> => {
    const here = currentTenants();
    const endpoint = here.length ? await endpoints.get(endpointId) : null;
    return !endpoint || here.includes(endpoint.tenantId);
  };

  return {
    endpoints,
    log,
    /** Registers an endpoint; the returned `secret` is shown to the customer once. */
    async addEndpoint(input: { tenantId: string; url: string; events: string[] }): Promise<WebhookEndpoint> {
      const url = validateEndpointUrl(input.url, options);
      if (!Array.isArray(input.events) || input.events.length === 0 || !input.events.every((e) => EVENT_RE.test(e))) {
        throw new Error('webhook endpoint needs event types such as "order.paid" (or "*")');
      }
      const endpoint: WebhookEndpoint = {
        id: `we_${randomUUID()}`, tenantId: input.tenantId, url, events: [...new Set(input.events)],
        secret: `whsec_${randomBytes(24).toString('base64url')}`, enabled: true, createdAt: now(),
      };
      await endpoints.add(endpoint);
      return endpoint;
    },
    /** Replaces an endpoint's secret (returned once). */
    async rotateSecret(endpointId: string): Promise<string> {
      if (!(await mayUse(endpointId))) throw new TenantScopeError('this webhook endpoint belongs to another tenant');
      const secret = `whsec_${randomBytes(24).toString('base64url')}`;
      await endpoints.update(endpointId, { secret });
      return secret;
    },
    /**
     * Queues one signed delivery per enabled endpoint of `tenantId` that
     * subscribes to `type`. Returns the delivery ids.
     */
    async send(tenantId: string, type: string, data: unknown): Promise<string[]> {
      if (!EVENT_RE.test(type) || type === '*') throw new Error(`invalid event type ${JSON.stringify(type)}`);
      const targets = (await endpoints.list(tenantId)).filter((e) => e.enabled && (e.events.includes('*') || e.events.includes(type)));
      const ids: string[] = [];
      for (const e of targets) {
        const deliveryId = `wd_${randomUUID()}`;
        const body = JSON.stringify({ id: deliveryId, type, created: Math.floor(now() / 1000), data });
        await deliver.enqueue({ deliveryId, endpointId: e.id, eventType: type, body }, { tenant: TENANT_ID_RE.test(tenantId) ? tenantScope(tenantId) : null });
        ids.push(deliveryId);
      }
      return ids;
    },
    /** The delivery log of one endpoint, newest first. */
    async deliveries(endpointId: string, limit?: number): Promise<DeliveryAttempt[]> {
      return (await mayUse(endpointId)) ? log.list(endpointId, limit) : [];
    },
  };
}

export type WebhookSender = ReturnType<typeof createWebhookSender>;
