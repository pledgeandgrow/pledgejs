/**
 * ROADMAP goal 59: no analytics by default — web-vitals and error telemetry
 * send nothing until configured with an endpoint AND a passing consent check.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { pii } from 'pledgestack-shared';
import { WebVitalsMonitor, collectMetric } from './web-vitals';
import { configureErrorTelemetry, reportErrorTelemetry } from './error-boundary-telemetry';

afterEach(() => {
  vi.unstubAllGlobals();
  configureErrorTelemetry({ endpoint: undefined, consent: undefined });
});

function stubNetwork() {
  const fetchSpy = vi.fn(async () => new Response('ok'));
  const beacon = vi.fn(() => true);
  vi.stubGlobal('fetch', fetchSpy);
  vi.stubGlobal('navigator', { sendBeacon: beacon });
  return { fetchSpy, beacon };
}

describe('goal 59: web vitals', () => {
  it('sends nothing by default — not even with an endpoint but no consent', () => {
    const { fetchSpy, beacon } = stubNetwork();
    const onMetric = vi.fn();
    for (const cfg of [{}, { endpoint: '/api/vitals', onMetric }, { endpoint: '/api/vitals', consent: () => false }]) {
      const m = new WebVitalsMonitor(cfg);
      m.report(collectMetric('LCP', 1200));
      expect(m.canSend()).toBe(false);
    }
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(beacon).not.toHaveBeenCalled();
    // Local callbacks still work without sending anything.
    expect(onMetric).toHaveBeenCalledTimes(1);
  });

  it('a throwing consent check counts as no consent', () => {
    const { beacon } = stubNetwork();
    const m = new WebVitalsMonitor({ endpoint: '/v', consent: () => { throw new Error('no cmp'); } });
    m.report(collectMetric('CLS', 0.01));
    expect(beacon).not.toHaveBeenCalled();
  });

  it('sends once consent is given (checked at send time)', () => {
    const { beacon } = stubNetwork();
    let granted = false;
    const m = new WebVitalsMonitor({ endpoint: '/api/vitals', consent: () => granted });
    m.report(collectMetric('LCP', 1200));
    expect(beacon).not.toHaveBeenCalled();
    granted = true;
    m.report(collectMetric('LCP', 1300));
    expect(beacon).toHaveBeenCalledTimes(1);
    expect(beacon.mock.calls[0][0]).toBe('/api/vitals');
  });
});

describe('goal 59: error telemetry', () => {
  it('sends nothing by default, nor with an endpoint but no consent', async () => {
    const { fetchSpy } = stubNetwork();
    await reportErrorTelemetry(new Error('x'));
    configureErrorTelemetry({ endpoint: '/api/errors' });
    await reportErrorTelemetry(new Error('x'));
    configureErrorTelemetry({ endpoint: '/api/errors', consent: () => false });
    await reportErrorTelemetry(new Error('x'));
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('sends with consent, with pii() context values redacted (goal 60)', async () => {
    const { fetchSpy } = stubNetwork();
    configureErrorTelemetry({ endpoint: '/api/errors', consent: () => true });
    await reportErrorTelemetry(new Error('x'), { route: '/a', email: pii('ada@example.com') });
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const body = String((fetchSpy.mock.calls[0] as unknown as [string, RequestInit])[1].body);
    expect(body).toContain('"email":"[PII]"');
    expect(body).not.toContain('ada@example.com');
  });
});
