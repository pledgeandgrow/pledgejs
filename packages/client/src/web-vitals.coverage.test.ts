// @vitest-environment jsdom
/**
 * ROADMAP goal 95: WebVitalsMonitor observers, batching, route scrubbing and
 * consent-gated sending (sendBeacon and fetch fallbacks).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { WebVitalsMonitor, collectMetric, type WebVitalMetric } from './web-vitals';

type ObsCb = (list: { getEntries: () => unknown[] }) => void;
let observers: Record<string, ObsCb>;

beforeEach(() => {
  observers = {};
  vi.stubGlobal('PerformanceObserver', class {
    constructor(private cb: ObsCb) {}
    observe(opts: { type: string }) { observers[opts.type] = this.cb; }
  });
  vi.spyOn(performance, 'getEntriesByType').mockReturnValue([
    { requestStart: 100, responseStart: 400 } as unknown as PerformanceEntry,
  ]);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

const fire = (type: string, entries: unknown[]) => observers[type]({ getEntries: () => entries });

describe('WebVitalsMonitor', () => {
  it('reports every vital with a scrubbed route', () => {
    const seen: WebVitalMetric[] = [];
    const m = new WebVitalsMonitor({ onMetric: (x) => seen.push(x), getRoute: () => '/p?secret=1#h' });
    m.start();
    m.start(); // idempotent
    expect(Object.keys(observers).sort()).toEqual(['interaction', 'largest-contentful-paint', 'layout-shift', 'paint']);
    expect(seen[0]).toMatchObject({ name: 'TTFB', value: 300, rating: 'good', route: '/p' });

    fire('layout-shift', [{ value: 0.05 }, { value: 0.5, hadRecentInput: true }, { value: 0.1 }]);
    fire('largest-contentful-paint', [{ startTime: 1000 }, { startTime: 4500 }]);
    fire('paint', [{ startTime: 2000 }]);
    fire('paint', []);
    fire('interaction', [{ duration: 150 }, { duration: 600 }, {}]);
    const byName = Object.fromEntries(seen.map((x) => [x.name, x]));
    expect(byName.CLS.value).toBeCloseTo(0.15);
    expect(byName.CLS.rating).toBe('needs-improvement');
    expect(byName.LCP).toMatchObject({ value: 4500, rating: 'poor' });
    expect(byName.FCP).toMatchObject({ value: 2000, rating: 'needs-improvement' });
    expect(byName.INP).toMatchObject({ value: 600, rating: 'poor' });
    expect(seen).toHaveLength(5);
    m.stop();
  });

  it('sends immediately via sendBeacon only with an endpoint and consent', () => {
    const beacon = vi.fn(() => true);
    Object.defineProperty(navigator, 'sendBeacon', { configurable: true, value: beacon });
    let consent = false;
    const m = new WebVitalsMonitor({ endpoint: '/vitals', consent: () => consent });
    m.report(collectMetric('LCP', 100));
    expect(beacon).not.toHaveBeenCalled();
    consent = true;
    m.report(collectMetric('LCP', 100));
    expect(beacon).toHaveBeenCalledWith('/vitals', expect.stringContaining('"name":"LCP"'));

    expect(new WebVitalsMonitor({ endpoint: '/v' }).canSend()).toBe(false);
    expect(new WebVitalsMonitor({ endpoint: '/v', consent: () => { throw new Error('x'); } }).canSend()).toBe(false);
    Object.defineProperty(navigator, 'sendBeacon', { configurable: true, value: undefined });
  });

  it('batches on an interval and flushes with fetch when sendBeacon is missing', () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout'] });
    Object.defineProperty(navigator, 'sendBeacon', { configurable: true, value: undefined });
    const fetchMock = vi.fn(async () => ({ ok: true }));
    vi.stubGlobal('fetch', fetchMock);
    const m = new WebVitalsMonitor({ endpoint: '/vitals', consent: () => true, reportImmediate: false, batchInterval: 1 });
    m.start();
    expect(fetchMock).toHaveBeenCalledTimes(0);
    m.report(collectMetric('CLS', 0.01));
    vi.advanceTimersByTime(1000);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const body = JSON.parse((fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1].body as string);
    expect(body.metrics.map((x: WebVitalMetric) => x.name)).toEqual(['TTFB', 'CLS']);
    vi.advanceTimersByTime(1000);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    m.report(collectMetric('FCP', 1));
    window.dispatchEvent(new Event('pagehide'));
    expect(fetchMock).toHaveBeenCalledTimes(2);
    m.stop();

    const imm = new WebVitalsMonitor({ endpoint: '/now', consent: () => true });
    imm.report(collectMetric('INP', 10));
    expect(fetchMock).toHaveBeenLastCalledWith('/now', expect.objectContaining({ method: 'POST', keepalive: true }));
  });

  it('without consent a batch is dropped', () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const m = new WebVitalsMonitor({ endpoint: '/v', reportImmediate: false });
    m.report(collectMetric('TTFB', 1));
    m.flush();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
