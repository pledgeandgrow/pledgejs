export interface MetricsCollector {
  increment(name: string, tags?: Record<string, string>): void;
  gauge(name: string, value: number, tags?: Record<string, string>): void;
  timing(name: string, valueMs: number, tags?: Record<string, string>): void;
  histogram(name: string, value: number, tags?: Record<string, string>): void;
  export(): string;
  json(): Record<string, unknown>;
}

export function createMetricsCollector(): MetricsCollector {
  const counters = new Map<string, number>();
  const gauges = new Map<string, number>();
  const timings = new Map<string, Distribution>();
  const histograms = new Map<string, Distribution>();

  // Prometheus exposition format: metric and label names must match
  // [a-zA-Z_:][a-zA-Z0-9_:]* and label values must be double-quoted with
  // backslash/quote/newline escaping. Unquoted `k=v` pairs or dotted names
  // make the whole scrape unparseable.
  const sanitizeName = (n: string): string => {
    const s = n.replace(/[^a-zA-Z0-9_:]/g, '_');
    return /^[0-9]/.test(s) ? `_${s}` : s;
  };
  const quoteLabelValue = (v: string): string =>
    `"${v.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n')}"`;

  // The same few series are counted on every request: build each key once.
  const keys = new Map<string, string>();
  function key(name: string, tags?: Record<string, string>): string {
    let id = name;
    if (tags) for (const k in tags) id += `\0${k}\0${tags[k]}`;
    let known = keys.get(id);
    if (known === undefined) {
      known = buildKey(name, tags);
      if (keys.size < 5000) keys.set(id, known);
    }
    return known;
  }

  function buildKey(name: string, tags?: Record<string, string>): string {
    const safeName = sanitizeName(name);
    if (!tags) return safeName;
    const tagStr = Object.entries(tags)
      .map(([k, v]) => `${sanitizeName(k)}=${quoteLabelValue(v)}`)
      .join(',');
    return `${safeName}{${tagStr}}`;
  }

  return {
    increment(name, tags) {
      const k = key(name, tags);
      counters.set(k, (counters.get(k) ?? 0) + 1);
    },

    gauge(name, value, tags) {
      gauges.set(key(name, tags), value);
    },

    timing(name, valueMs, tags) {
      observe(timings, key(name, tags), valueMs, false);
    },

    histogram(name, value, tags) {
      observe(histograms, key(name, tags), value, true);
    },

    export() {
      // A metric key is `name{labels}`. Prometheus requires the `_sum`/`_count`
      // suffix to attach to the metric NAME, before the label set — i.e.
      // `name_sum{labels}`, never `name{labels}_sum` (which the whole scrape
      // rejects). splitKey separates the two so suffixes are placed correctly.
      const splitKey = (k: string): { name: string; labels: string } => {
        const i = k.indexOf('{');
        return i === -1 ? { name: k, labels: '' } : { name: k.slice(0, i), labels: k.slice(i) };
      };
      // All series of a metric stand together under one TYPE line: a second
      // TYPE line for the same metric makes Prometheus reject the scrape.
      const families = new Map<string, string[]>();
      const add = (name: string, type: string, ...samples: string[]) => {
        const lines = families.get(name);
        if (lines) lines.push(...samples);
        else families.set(name, [`# TYPE ${name} ${type}`, ...samples]);
      };

      for (const [k, v] of counters) add(splitKey(k).name, 'counter', `${k} ${v}`);
      for (const [k, v] of gauges) add(splitKey(k).name, 'gauge', `${k} ${v}`);
      // A Prometheus summary exposes `_sum` and `_count`. `_avg` is not a
      // valid summary component, so it is not emitted (compute avg from
      // sum/count on the query side, or via the json() output).
      for (const [k, d] of timings) {
        const { name, labels } = splitKey(k);
        add(name, 'summary', `${name}_sum${labels} ${d.sum}`, `${name}_count${labels} ${d.count}`);
      }
      for (const [k, d] of histograms) {
        const { name, labels } = splitKey(k);
        const inner = labels.slice(1, -1);
        const bucket = (le: string, n: number) => `${name}_bucket{${inner ? `${inner},` : ''}le="${le}"} ${n}`;
        let below = 0;
        const buckets = HISTOGRAM_BUCKETS.map((le, i) => bucket(String(le), (below += d.buckets![i])));
        add(name, 'histogram', ...buckets, bucket('+Inf', d.count), `${name}_sum${labels} ${d.sum}`, `${name}_count${labels} ${d.count}`);
      }

      // The format ends every line, the last one too, with a newline.
      return [...families.values()].map((lines) => `${lines.join('\n')}\n`).join('');
    },

    json() {
      const stats = (from: Map<string, Distribution>) =>
        Object.fromEntries([...from].map(([k, d]) => [k, { count: d.count, sum: d.sum, avg: d.sum / d.count, min: d.min, max: d.max }]));
      return {
        counters: Object.fromEntries(counters),
        gauges: Object.fromEntries(gauges),
        timings: stats(timings),
        histograms: stats(histograms),
      };
    },
  };
}

/** Totals since the start: Prometheus reads rates from them, so they only ever grow. */
interface Distribution {
  count: number;
  sum: number;
  min: number;
  max: number;
  /** Per bucket, not cumulative (histograms only). */
  buckets?: number[];
}

/** Upper bounds in milliseconds: from a cached page to a request about to time out. */
export const HISTOGRAM_BUCKETS = [5, 10, 25, 50, 100, 250, 500, 1000, 2500, 5000, 10_000, 30_000] as const;

function observe(into: Map<string, Distribution>, key: string, value: number, bucketed: boolean): void {
  let d = into.get(key);
  if (!d) into.set(key, d = { count: 0, sum: 0, min: Infinity, max: -Infinity, ...(bucketed ? { buckets: HISTOGRAM_BUCKETS.map(() => 0) } : {}) });
  d.count++;
  d.sum += value;
  if (value < d.min) d.min = value;
  if (value > d.max) d.max = value;
  if (d.buckets) {
    const i = HISTOGRAM_BUCKETS.findIndex((le) => value <= le);
    if (i !== -1) d.buckets[i]++;
  }
}

export function createMetricsMiddleware(collector: MetricsCollector) {
  return {
    name: 'pledgestack-metrics',
    configureServer() {
      collector.increment('server.started');
    },
    requestStart(method: string, path: string) {
      collector.increment('http.requests_total', { method, path: normalizePath(path) });
      return Date.now();
    },
    requestEnd(method: string, path: string, status: number, startTime: number) {
      const normPath = normalizePath(path);
      const ms = Date.now() - startTime;
      collector.timing('http.request_duration_ms', ms, { method, path: normPath, status: String(status) });
      // Without the status: percentiles per route need few series.
      collector.histogram('http.request_latency_ms', ms, { method, path: normPath });
      collector.increment('http.responses_total', { method, path: normPath, status: String(status) });
    },
  };
}

/**
 * Normalize a request path for use as a metrics label. Replaces dynamic
 * segments (numeric IDs, UUIDs) with `:param` placeholders so that
 * `/users/123` and `/users/456` collapse into a single `/users/:id` label.
 * Without this, high-cardinality paths cause unbounded label growth (#39).
 */
export function normalizePath(path: string): string {
  return path
    // UUIDs: /users/550e8400-e29b-41d4-a716-446655440000 → /users/:id
    .replace(/\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, '/:id')
    // Long hex strings (24-char Mongo ObjectIds, etc.): /assets/507f1f77bcf86cd799439011 → /assets/:id
    .replace(/\/[0-9a-f]{16,}/gi, '/:id')
    // Numeric IDs: /posts/123 → /posts/:id
    .replace(/\/\d+/g, '/:id');
}
