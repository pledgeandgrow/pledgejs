// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToString } from 'react-dom/server';
import { afterEach, describe, expect, it } from 'vitest';
import { Chart, chartSeries, chartSummary, type ChartProps } from './chart';
import { Money } from './money';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const rows = [
  { month: 'Jul', revenue: Money.of('1200.00', 'EUR'), orders: 12 },
  { month: 'Aug', revenue: Money.of('900.50', 'EUR'), orders: 9 },
  { month: 'Sep', revenue: Money.of('4200.00', 'EUR'), orders: 31 },
];
const props: ChartProps = {
  title: 'Revenue by month',
  valueLabel: 'EUR',
  series: [chartSeries(rows, { name: 'Revenue', x: 'month', y: 'revenue' }), chartSeries(rows, { name: 'Orders', x: 'month', y: 'orders' })],
};

describe('<Chart> (ROADMAP-2 goal 178)', () => {
  let container: HTMLDivElement | undefined;
  afterEach(() => { container?.remove(); });

  it('turns loader rows (Money or numbers) into series with exact labels', () => {
    expect(props.series[0].points[1]).toEqual({ x: 'Aug', y: 900.5, label: '900.50 EUR' });
    expect(props.series[1].points[2]).toEqual({ x: 'Sep', y: 31 });
    expect(() => chartSeries([{ a: 'x', b: 'nope' }], { name: 'n', x: 'a', y: 'b' })).toThrow(/number or Money/);
  });

  it('server-renders a labelled SVG, a text summary and a data table; no buttons before hydration', () => {
    const html = renderToString(<Chart {...props} />);
    expect(html).toMatch(/<svg role="img" aria-labelledby="[^"]+-title [^"]+-desc"/);
    expect(html).toContain('<figcaption');
    expect(html).toContain('highest Sep (4200.00 EUR), lowest Aug (900.50 EUR)');
    expect(html).toContain('<caption>Revenue by month (EUR)</caption>');
    expect(html).toContain('<th scope="row">Aug</th><td>900.50 EUR</td><td>9</td>');
    expect(html.match(/<rect /g)).toHaveLength(6);
    expect(html).not.toContain('<button');
    expect(html).toContain('<ul class="pledge-chart-legend">');
    const line = renderToString(<Chart {...props} kind="line" series={[props.series[0]]} />);
    expect(line.match(/<polyline/g)).toHaveLength(1);
    expect(line).not.toContain('pledge-chart-legend');
    expect(chartSummary({ title: 't', series: [{ name: 'Empty', points: [] }] })).toBe('Bar chart. Empty: no data.');
  });

  it('hydrated: series toggles with aria-pressed, and a polite hover read-out', async () => {
    container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    await act(async () => { root.render(<Chart {...props} />); });
    const buttons = [...container.querySelectorAll('button')];
    expect(buttons.map((b) => [b.textContent, b.getAttribute('aria-pressed')])).toEqual([['■ Revenue', 'true'], ['■ Orders', 'true']]);
    await act(async () => { buttons[1].click(); });
    expect(buttons[1].getAttribute('aria-pressed')).toBe('false');
    expect(container.querySelectorAll('rect')).toHaveLength(3);
    const live = container.querySelector('[aria-live="polite"]')!;
    await act(async () => { container!.querySelector('rect')!.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })); });
    expect(live.textContent).toBe('Revenue, Jul: 1200.00 EUR');
    await act(async () => { buttons[1].click(); });
    expect(container.querySelectorAll('rect')).toHaveLength(6);
    await act(async () => { root.unmount(); });
  });
});

describe('Chart ids', () => {
  it('are the same wherever the chart renders, so a page render and an island hydration match', () => {
    const ids = (html: string) => [...html.matchAll(/ (?:id|aria-labelledby|aria-describedby)="([^"]+)"/g)].map((m) => m[1]);
    const inPage = renderToString(<main><h1>Page</h1><section><p>x</p><Chart {...props} /></section></main>);
    const alone = renderToString(<Chart {...props} />);
    expect(ids(inPage)).toEqual(ids(alone));
    expect(ids(alone).length).toBeGreaterThan(0);
    expect(renderToString(<Chart {...props} id="second" />)).toContain('id="second-title"');
  });
});

describe('Chart in any theme', () => {
  const luminance = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)).reduce((sum, c, i) => sum + c * [0.2126, 0.7152, 0.0722][i], 0);
  const contrast = (a: string, b: string) => {
    const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
    return (hi + 0.05) / (lo + 0.05);
  };
  it('text and lines take the text colour, and every series colour is visible on white and on dark', () => {
    const series = ['a', 'b', 'c', 'd', 'e'].map((name) => ({ name, points: [{ x: '1', y: 1 }, { x: '2', y: 2 }] }));
    const html = (['bar', 'line'] as const).map((kind) => renderToString(<Chart title="t" kind={kind} series={series} />)).join('');
    expect(html.match(/<text [^>]*>/g)!.every((e) => e.includes('fill="currentColor"'))).toBe(true);
    expect(html.match(/<line [^>]*>/g)!.every((e) => e.includes('stroke="currentColor"'))).toBe(true);
    const colors = [...new Set(html.match(/#[0-9a-f]{3,6}\b/gi))];
    expect(colors).toHaveLength(5);
    for (const color of colors) for (const surface of ['#ffffff', '#0a0a0a', '#1e293b']) expect(contrast(color, surface), `${color} on ${surface}`).toBeGreaterThanOrEqual(3);
  });
});
