/** @jsxImportSource pledgestack-html */
import { describe, expect, it } from 'vitest';
import { createElement, useState } from 'react';
import { secret } from 'pledgestack/secret';
import { html } from 'pledgestack-shared';
import { sprout } from 'pledgestack-client';
import { renderToHtml } from './render';
import { registerSproutRuntime } from './sprout-runtime';

function CounterImpl({ start, label }: { start: number; label: string }) {
  const [n] = useState(start);
  return createElement('button', { type: 'button' }, `${label}: ${n}`);
}
const Counter = sprout('Counter', CounterImpl);

describe('sprouts in html pages', () => {
  it('writes the wrapper with checked props and the React server HTML', async () => {
    const out = await renderToHtml(<main><Counter start={2} label={'<Clicks>'} grow="idle" /></main>);
    expect(out).toBe(
      '<main><pledge-sprout data-sprout="Counter" data-grow="idle" data-props="{&quot;start&quot;:2,&quot;label&quot;:&quot;&lt;Clicks&gt;&quot;}">' +
        '<button type="button">&lt;Clicks&gt;: 2</button></pledge-sprout></main>',
    );
  });

  it('defaults to grow="visible" and reports each sprout', async () => {
    const seen: string[] = [];
    const out = await renderToHtml(<div><Counter start={1} label="a" /><Counter start={3} label="b" /></div>, { onSprout: (s) => seen.push(s.name) });
    expect(out).toContain('data-grow="visible"');
    expect(seen).toEqual(['Counter', 'Counter']);
  });

  it('skips server rendering for ssr: false', async () => {
    const ClientOnly = sprout('ClientOnly', CounterImpl, { ssr: false });
    expect(await renderToHtml(<ClientOnly start={0} label="x" />)).toBe(
      '<pledge-sprout data-sprout="ClientOnly" data-grow="visible" data-ssr="0" data-props="{&quot;start&quot;:0,&quot;label&quot;:&quot;x&quot;}"></pledge-sprout>',
    );
  });

  it('needs growMedia for grow="media" and rejects unknown strategies', async () => {
    await expect(renderToHtml(<Counter start={0} label="x" grow="media" />)).rejects.toThrow(/growMedia/);
    expect(await renderToHtml(<Counter start={0} label="x" grow="media" growMedia="(min-width: 40rem)" />)).toContain('data-grow-media="(min-width: 40rem)"');
    await expect(renderToHtml(<Counter start={0} label="x" grow={'hover' as never} />)).rejects.toThrow(/not one of/);
  });

  it('refuses props that are not JSON data, naming the path', async () => {
    const Rows = sprout('Rows', ({ rows }: { rows: unknown }) => createElement('div', null, String(Array.isArray(rows))));
    await expect(renderToHtml(<Rows rows={[{ total: 1, onPick: () => {} }]} />)).rejects.toThrow(/props\.rows\[0\]\.onPick is a function/);
    await expect(renderToHtml(<Rows rows={{ key: secret('sk_live_x') }} />)).rejects.toThrow(/props\.rows\.key is a Secret/);
    await expect(renderToHtml(<Rows rows={new Map()} />)).rejects.toThrow(/props\.rows is a Map/);
    await expect(renderToHtml(<Rows rows={10n} />)).rejects.toThrow(/bigint/);
    await expect(renderToHtml(<Rows rows={html`<b>x</b>`} />)).rejects.toThrow(/SafeHtml/);
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    await expect(renderToHtml(<Rows rows={cyclic} />)).rejects.toThrow(/cycle/);
    await expect(renderToHtml(<Rows rows={NaN} />)).rejects.toThrow(/NaN/);
  });

  it('refuses server markup as children', async () => {
    const Box = sprout('Box', () => createElement('div'));
    await expect(renderToHtml(jsxWithChildren(Box))).rejects.toThrow(/children/);
  });

  it('sends Dates as ISO strings and enforces the size limit', async () => {
    const When = sprout('When', ({ at }: { at: string }) => createElement('time', null, at));
    expect(await renderToHtml(<When at={new Date(Date.UTC(2026, 11, 14)) as unknown as string} />)).toContain('<time>2026-12-14T00:00:00.000Z</time>');
    const Small = sprout('Small', ({ s }: { s: string }) => createElement('p', null, s.length), { maxPropsBytes: 100 });
    await expect(renderToHtml(<Small s={'x'.repeat(200)} />)).rejects.toThrow(/over the 100-byte limit/);
  });

  it('renders island() components as React sprouts', async () => {
    const { island } = await import('pledgestack-client');
    const Legacy = island('Legacy', ({ n }: { n: number }) => createElement('em', null, n));
    expect(await renderToHtml(<Legacy n={4} />)).toBe('<pledge-sprout data-sprout="Legacy" data-grow="visible" data-props="{&quot;n&quot;:4}"><em>4</em></pledge-sprout>');
  });

  it('uses a registered runtime for other sprout kinds', async () => {
    registerSproutRuntime('plain', { renderToString: (c, p) => `<span>${(c as (p: unknown) => string)(p)}</span>` });
    const Plain = sprout('Plain', ((p: { n: number }) => `n=${p.n}`) as never, { runtime: 'plain' });
    expect(await renderToHtml(<Plain n={7} />)).toContain('<span>n=7</span>');
  });

  it('renders vanilla sprouts with the html renderer, escaping their data', async () => {
    const { vanillaSprout } = await import('pledgestack-client');
    const Greet = vanillaSprout('Greet', {
      render: ({ who }: { who: string }) => html`<button type="button">Hi ${who}</button>`,
      grow() {},
    });
    expect(await renderToHtml(<Greet who="<b>x</b>" grow="load" />)).toBe(
      '<pledge-sprout data-sprout="Greet" data-grow="load" data-props="{&quot;who&quot;:&quot;&lt;b&gt;x&lt;/b&gt;&quot;}"><button type="button">Hi &lt;b&gt;x&lt;/b&gt;</button></pledge-sprout>',
    );
    // JSX from pledgestack/html works too, with the same rules (javascript: URLs are blocked).
    const Link = vanillaSprout('Link', { render: ({ to }: { to: string }) => <a href={to}>go</a>, grow() {} });
    expect(await renderToHtml(<Link to="javascript:alert(1)" />)).toContain('<a href="about:blank#blocked">go</a>');
    // Without render, the browser builds it.
    const Bare = vanillaSprout('Bare', { grow() {} });
    expect(await renderToHtml(<Bare />)).toBe('<pledge-sprout data-sprout="Bare" data-grow="visible" data-ssr="0" data-props="{}"></pledge-sprout>');
    // Props are checked like any sprout's.
    await expect(renderToHtml(<Greet who={(() => 'x') as never} />)).rejects.toThrow(/is a function/);
  });

  it('validates sprout names', () => {
    expect(() => sprout('bad name', CounterImpl)).toThrow(/invalid name/);
  });
});

function jsxWithChildren(C: unknown) {
  return { $$html: Symbol.for('pledgestack.html.node'), type: C, props: { children: <b>x</b> } } as never;
}
