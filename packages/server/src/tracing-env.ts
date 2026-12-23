/**
 * Tracing switched on by the standard OpenTelemetry variables, so a server
 * needs no code for it:
 *
 *   OTEL_EXPORTER_OTLP_ENDPOINT=http://collector:4318   (`/v1/traces` is added)
 *   OTEL_EXPORTER_OTLP_TRACES_ENDPOINT                  (used as it is)
 *   OTEL_EXPORTER_OTLP_HEADERS=authorization=Bearer%20… OTEL_SERVICE_NAME
 *   OTEL_TRACES_SAMPLER_ARG=0.1                         OTEL_SDK_DISABLED=true
 */
import { flushTraces, initTracing, type OtlpExportRequest } from './tracing';
import { onShutdown } from './graceful-shutdown';

const FLUSH_EVERY_MS = 5000;

function pairs(text: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of (text ?? '').split(',')) {
    const eq = part.indexOf('=');
    if (eq < 1) continue;
    const raw = part.slice(eq + 1).trim();
    try {
      out[part.slice(0, eq).trim()] = decodeURIComponent(raw);
    } catch {
      out[part.slice(0, eq).trim()] = raw;
    }
  }
  return out;
}

/**
 * Starts tracing when an endpoint is set, and returns a function that stops
 * it. Call it before the network guards are installed: the collector is
 * named by whoever runs the server, and is usually on a private address that
 * the app's own requests may not reach.
 */
export function startTracingFromEnv(env: NodeJS.ProcessEnv = process.env, doFetch: typeof fetch = globalThis.fetch): (() => Promise<void>) | undefined {
  const base = env.OTEL_EXPORTER_OTLP_ENDPOINT;
  const endpoint = env.OTEL_EXPORTER_OTLP_TRACES_ENDPOINT || (base && `${base.replace(/\/+$/, '')}/v1/traces`);
  if (!endpoint || env.OTEL_SDK_DISABLED?.toLowerCase() === 'true' || env.OTEL_TRACES_EXPORTER === 'none') return undefined;
  if (!URL.canParse(endpoint) || !/^https?:$/.test(new URL(endpoint).protocol)) {
    console.error(`[pledgestack] tracing is off: "${endpoint}" is not an http(s) address`);
    return undefined;
  }
  const headers = { ...pairs(env.OTEL_EXPORTER_OTLP_HEADERS), ...pairs(env.OTEL_EXPORTER_OTLP_TRACES_HEADERS), 'content-type': 'application/json' };
  const { 'service.name': named, ...attributes } = pairs(env.OTEL_RESOURCE_ATTRIBUTES);
  const rate = Number(env.OTEL_TRACES_SAMPLER_ARG || 1);
  let failing = false;
  const report = (reason: string) => {
    if (!failing) console.error(`[pledgestack] traces do not reach ${new URL(endpoint).origin}: ${reason}`);
    failing = true;
  };
  initTracing({
    enabled: true,
    serviceName: env.OTEL_SERVICE_NAME || named,
    attributes,
    sampleRate: rate >= 0 && rate <= 1 ? rate : 1,
    exporter: async (request: OtlpExportRequest) => {
      try {
        const res = await doFetch(endpoint, { method: 'POST', headers, body: JSON.stringify(request), signal: AbortSignal.timeout(5000) });
        await res.body?.cancel();
        if (res.ok) failing = false;
        else report(`HTTP ${res.status}`);
      } catch (err) {
        report((err as Error).message);
      }
    },
  });
  const timer = setInterval(() => { void flushTraces(); }, FLUSH_EVERY_MS);
  timer.unref();
  const unregister = onShutdown(flushTraces);
  return async () => {
    clearInterval(timer);
    unregister();
    await flushTraces();
    initTracing({ enabled: false });
  };
}
