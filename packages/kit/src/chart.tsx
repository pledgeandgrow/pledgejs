/**
 * `@pledgestack/kit/chart` — accessible charts for dashboards (ROADMAP-2
 * goal 178).
 *
 * - Server-rendered SVG: the chart is complete HTML before any JS runs.
 *   The SVG is one `role="img"` with a title and a text summary (range,
 *   highest and lowest point); every value is also in a real `<table>`
 *   behind a disclosure, so screen-reader and keyboard users get the data,
 *   not a picture of it.
 * - Small client island: once hydrated it adds series toggles (buttons
 *   with `aria-pressed`) and a hover read-out in a polite live region.
 *   Import it from a `*.sprout.tsx` file: `sprout('RevenueChart', Chart)`.
 * - Fed by loaders: `chartSeries(rows, { x, y })` turns loader rows
 *   (numbers or `Money`) into serialisable series props.
 * - Text and lines take the page's text colour. Series colours meet 3:1
 *   contrast on white and on dark surfaces, and series differ by dash
 *   pattern and marker too, not by colour alone.
 */

import { useEffect, useState } from 'react';

export interface ChartPoint {
  x: string;
  y: number;
  /** Exact display value (e.g. a Money decimal); defaults to formatting `y`. */
  label?: string;
}

export interface ChartSeries {
  name: string;
  points: ChartPoint[];
}

export interface ChartProps {
  title: string;
  kind?: 'bar' | 'line';
  series: ChartSeries[];
  /** What the numbers are, for the summary and table header (e.g. "Revenue (EUR)"). */
  valueLabel?: string;
  /** Number formatting for axis ticks and labels (serialisable, so it crosses into the island). */
  format?: Intl.NumberFormatOptions;
  locale?: string;
  width?: number;
  height?: number;
  /**
   * Prefix for the element ids (title, summary). Defaults to one derived from
   * the title: `useId()` would differ between the page render and the island
   * hydrating on its own, and the ids must match. Set it when one page shows
   * two charts with the same title.
   */
  id?: string;
}

/** Mid-tones, so they need not know the theme. */
const COLORS = ['#2a78d6', '#d95926', '#1f9d6b', '#9a5fd0', '#a88000'];
const DASHES = ['', '6 3', '2 3', '8 3 2 3', '1 2'];

/** Turns loader rows into one series. `y` may be a number or a `Money`-like `{ toDecimal() }`. */
export function chartSeries<R extends Record<string, unknown>>(rows: readonly R[], opts: { name: string; x: keyof R & string; y: keyof R & string }): ChartSeries {
  return {
    name: opts.name,
    points: rows.map((r) => {
      const raw = r[opts.y] as unknown;
      const x = String(r[opts.x]);
      if (typeof raw === 'number') return { x, y: raw };
      if (raw && typeof (raw as { toDecimal?: unknown }).toDecimal === 'function') {
        const dec = (raw as { toDecimal(): string; currency?: string }).toDecimal();
        const cur = (raw as { currency?: string }).currency;
        return { x, y: Number(dec), label: cur ? `${dec} ${cur}` : dec };
      }
      throw new Error(`chartSeries: ${String(opts.y)} must be a number or Money`);
    }),
  };
}

function niceMax(max: number): number {
  if (max <= 0) return 1;
  const pow = 10 ** Math.floor(Math.log10(max));
  for (const step of [1, 2, 2.5, 5, 10]) if (step * pow >= max) return step * pow;
  return 10 * pow;
}

/** One-sentence text alternative: kind, range and extremes. */
export function chartSummary(props: ChartProps, fmt: (n: number) => string = (n) => String(n)): string {
  const parts: string[] = [];
  for (const s of props.series) {
    if (s.points.length === 0) { parts.push(`${s.name}: no data`); continue; }
    const hi = s.points.reduce((a, b) => (b.y > a.y ? b : a));
    const lo = s.points.reduce((a, b) => (b.y < a.y ? b : a));
    parts.push(`${s.name}: ${s.points.length} points from ${s.points[0].x} to ${s.points[s.points.length - 1].x}, highest ${hi.x} (${hi.label ?? fmt(hi.y)}), lowest ${lo.x} (${lo.label ?? fmt(lo.y)})`);
  }
  return `${props.kind === 'line' ? 'Line' : 'Bar'} chart${props.valueLabel ? ` of ${props.valueLabel}` : ''}. ${parts.join('. ')}.`;
}

export function Chart(props: ChartProps) {
  const { kind = 'bar', width = 640, height = 280 } = props;
  const id = props.id ?? `chart-${props.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48) || 'x'}`;
  const [hidden, setHidden] = useState<readonly string[]>([]);
  const [hover, setHover] = useState<string>('');
  const [interactive, setInteractive] = useState(false);
  useEffect(() => { setInteractive(true); }, []);

  const nf = new Intl.NumberFormat(props.locale ?? 'en-US', props.format);
  const fmt = (n: number) => nf.format(n);
  const visible = props.series.filter((s) => !hidden.includes(s.name));
  const xs = [...new Set(props.series.flatMap((s) => s.points.map((p) => p.x)))];
  const max = niceMax(Math.max(0, ...visible.flatMap((s) => s.points.map((p) => p.y))));
  const pad = { left: 64, right: 16, top: 16, bottom: 36 };
  const plotW = width - pad.left - pad.right;
  const plotH = height - pad.top - pad.bottom;
  const band = xs.length ? plotW / xs.length : plotW;
  const r = (n: number) => Math.round(n * 100) / 100;
  const yPos = (v: number) => r(pad.top + plotH - (Math.max(0, v) / max) * plotH);
  const xMid = (x: string) => r(pad.left + band * xs.indexOf(x) + band / 2);
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((t) => t * max);
  const titleId = `${id}-title`;
  const descId = `${id}-desc`;
  const read = (s: ChartSeries, p: ChartPoint) => `${s.name}, ${p.x}: ${p.label ?? fmt(p.y)}`;

  return (
    <figure className="pledge-chart">
      <figcaption id={titleId}>{props.title}</figcaption>
      <svg role="img" aria-labelledby={`${titleId} ${descId}`} viewBox={`0 0 ${width} ${height}`} width="100%" style={{ maxWidth: width }}>
        <desc id={descId}>{chartSummary(props, fmt)}</desc>
        {ticks.map((t) => (
          <g key={t}>
            <line x1={pad.left} x2={width - pad.right} y1={yPos(t)} y2={yPos(t)} stroke="currentColor" strokeOpacity={0.2} strokeWidth={1} />
            <text x={pad.left - 6} y={yPos(t) + 4} textAnchor="end" fontSize={11} fill="currentColor">{fmt(t)}</text>
          </g>
        ))}
        {xs.map((x) => <text key={x} x={xMid(x)} y={height - pad.bottom + 16} textAnchor="middle" fontSize={11} fill="currentColor">{x}</text>)}
        {kind === 'bar'
          ? visible.map((s, si) => {
            const bw = (band * 0.7) / Math.max(1, visible.length);
            const color = COLORS[props.series.indexOf(s) % COLORS.length];
            return s.points.map((p) => (
              <rect key={`${s.name}-${p.x}`} x={r(xMid(p.x) - (band * 0.35) + si * bw)} y={yPos(p.y)} width={r(Math.max(1, bw - 2))} height={r(Math.max(0, pad.top + plotH - yPos(p.y)))}
                fill={color} onMouseEnter={() => setHover(read(s, p))} />
            ));
          })
          : visible.map((s) => {
            const i = props.series.indexOf(s);
            const color = COLORS[i % COLORS.length];
            return (
              <g key={s.name}>
                <polyline fill="none" stroke={color} strokeWidth={2} strokeDasharray={DASHES[i % DASHES.length] || undefined} points={s.points.map((p) => `${xMid(p.x)},${yPos(p.y)}`).join(' ')} />
                {s.points.map((p) => <circle key={p.x} cx={xMid(p.x)} cy={yPos(p.y)} r={i % 2 ? 4 : 3.5} fill={i % 2 ? 'none' : color} stroke={color} strokeWidth={2} pointerEvents="all" onMouseEnter={() => setHover(read(s, p))} />)}
              </g>
            );
          })}
        <line x1={pad.left} x2={width - pad.right} y1={pad.top + plotH} y2={pad.top + plotH} stroke="currentColor" strokeWidth={1} />
      </svg>
      {props.series.length > 1 && (
        interactive ? (
          <div className="pledge-chart-legend" role="group" aria-label={`Series shown in ${props.title}`}>
            {props.series.map((s, i) => (
              <button key={s.name} type="button" aria-pressed={!hidden.includes(s.name)}
                onClick={() => setHidden((h) => (h.includes(s.name) ? h.filter((n) => n !== s.name) : [...h, s.name]))}>
                <span aria-hidden="true" style={{ color: COLORS[i % COLORS.length] }}>■ </span>{s.name}
              </button>
            ))}
          </div>
        ) : (
          <ul className="pledge-chart-legend">
            {props.series.map((s, i) => <li key={s.name}><span aria-hidden="true" style={{ color: COLORS[i % COLORS.length] }}>■ </span>{s.name}</li>)}
          </ul>
        )
      )}
      <p className="pledge-chart-readout" aria-live="polite">{hover}</p>
      <details>
        <summary>{`Data table: ${props.title}`}</summary>
        <table>
          <caption>{props.valueLabel ? `${props.title} (${props.valueLabel})` : props.title}</caption>
          <thead>
            <tr>
              <th scope="col">{props.series.length > 1 ? 'Point' : 'Label'}</th>
              {props.series.map((s) => <th key={s.name} scope="col">{s.name}</th>)}
            </tr>
          </thead>
          <tbody>
            {xs.map((x) => (
              <tr key={x}>
                <th scope="row">{x}</th>
                {props.series.map((s) => {
                  const p = s.points.find((q) => q.x === x);
                  return <td key={s.name}>{p ? p.label ?? fmt(p.y) : '–'}</td>;
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </details>
    </figure>
  );
}
