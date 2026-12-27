/** @jsxImportSource pledgestack-html */
import { describe, expect, it } from 'vitest';
import { html, unsafeHtml } from 'pledgestack-shared';
import { createElement } from 'react';
import { jsx } from './jsx-runtime';
import { renderToHtml, HtmlRenderError } from './render';
import { BLOCKED_URL } from './escape';
import type { Child } from './node';

const r = (node: Child) => renderToHtml(node);

describe('renderToHtml: output', () => {
  it('renders elements, text, numbers and fragments', async () => {
    expect(await r(<div class="a" id="b">hi {1} {2n} <>x</></div>)).toBe('<div class="a" id="b">hi 1 2 x</div>');
  });

  it('skips null, undefined and booleans, flattens arrays', async () => {
    expect(await r(<ul>{null}{undefined}{false}{true}{[<li>a</li>, [<li>b</li>]]}</ul>)).toBe('<ul><li>a</li><li>b</li></ul>');
  });

  it('runs function and async components', async () => {
    const Name = ({ who }: { who: string }) => <b>{who}</b>;
    const Later = async () => {
      await new Promise((res) => setTimeout(res, 5));
      return <i>later</i>;
    };
    expect(await r(<p><Name who="Ada" /> <Later /></p>)).toBe('<p><b>Ada</b> <i>later</i></p>');
  });

  it('renders siblings concurrently', async () => {
    const order: string[] = [];
    const Slow = async ({ ms, id }: { ms: number; id: string }) => {
      await new Promise((res) => setTimeout(res, ms));
      order.push(id);
      return <span>{id}</span>;
    };
    const out = await r(<div><Slow ms={30} id="a" /><Slow ms={5} id="b" /></div>);
    expect(out).toBe('<div><span>a</span><span>b</span></div>');
    expect(order).toEqual(['b', 'a']);
  });

  it('maps className/htmlFor, writes boolean and style attributes', async () => {
    expect(await r(<label className="l" htmlFor="x">L</label>)).toBe('<label class="l" for="x">L</label>');
    expect(await r(<input type="checkbox" checked disabled={false} />)).toBe('<input type="checkbox" checked>');
    // aria-* and enumerated attributes keep the words true/false.
    expect(await r(<button aria-expanded={true} aria-pressed={false} />)).toBe('<button aria-expanded="true" aria-pressed="false"></button>');
    expect(await r(<img draggable={false} spellcheck={false} />)).toBe('<img draggable="false" spellcheck="false">');
    expect(await r(<div style={{ fontSize: 12, lineHeight: 1.5, '--gap': '1rem', margin: 0, color: undefined }} />)).toBe(
      '<div style="font-size:12px;line-height:1.5;--gap:1rem;margin:0"></div>',
    );
  });

  it('writes void elements without an end tag', async () => {
    expect(await r(<p>a<br />b<img src="/x.png" alt="" /></p>)).toBe('<p>a<br>b<img src="/x.png" alt=""></p>');
  });
});

describe('renderToHtml: security rules', () => {
  it('1. escapes text and attribute values', async () => {
    const evil = `<script>alert("x")</script>&'`;
    expect(await r(<p title={evil}>{evil}</p>)).toBe(
      '<p title="&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;&amp;&#39;">&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;&amp;&#39;</p>',
    );
  });

  it('2. rejects invalid element and attribute names (untrusted spreads cannot break out)', async () => {
    await expect(r(jsx('img onerror=alert(1)', {}))).rejects.toThrow(HtmlRenderError);
    const spread = { 'x" onload="alert(1)': 'y' } as Record<string, string>;
    await expect(r(<div {...spread} />)).rejects.toThrow(/invalid attribute name/);
    await expect(r(jsx('div', { 'a b': '1' }))).rejects.toThrow(/invalid attribute name/);
  });

  it('3. refuses inline event handlers, as functions or strings', async () => {
    await expect(r(jsx('button', { onClick: () => {} }))).rejects.toThrow(/onClick is not supported.*sprout/);
    await expect(r(jsx('img', { onerror: 'alert(1)' }))).rejects.toThrow(/onerror is not supported/);
    await expect(r(jsx('a', { ONMOUSEOVER: 'x' }))).rejects.toThrow(/not supported/);
  });

  it('4. neutralises script URLs in URL attributes, including obfuscated ones', async () => {
    for (const url of ['javascript:alert(1)', ' JavaScript:alert(1)', 'java\tscript:alert(1)', 'java\nscript:x', '\u0001javascript:x', 'vbscript:x', 'data:text/html,<script>x</script>', 'data:image/svg+xml,<svg onload=x>']) {
      expect(await r(<a href={url}>x</a>)).toBe(`<a href="${BLOCKED_URL}">x</a>`);
    }
    expect(await r(<form action="javascript:x" />)).toBe(`<form action="${BLOCKED_URL}"></form>`);
    expect(await r(<button formaction="javascript:x" />)).toBe(`<button formaction="${BLOCKED_URL}"></button>`);
    expect(await r(<img srcset="/a.png 1x, javascript:x 2x" />)).toBe(`<img srcset="/a.png 1x, ${BLOCKED_URL} 2x">`);
    expect(await r(<meta http-equiv="refresh" content="0;url=javascript:alert(1)" />)).toBe(`<meta http-equiv="refresh" content="0;url=${BLOCKED_URL}">`);
    // Browsers also take the target without url= and in quotes.
    expect(await r(<meta http-equiv="refresh" content="0;javascript:alert(1)" />)).toBe(`<meta http-equiv="refresh" content="0;${BLOCKED_URL}">`);
    expect(await r(<meta http-equiv="refresh" content="0; url='javascript:alert(1)'" />)).toBe(`<meta http-equiv="refresh" content="0; url=${BLOCKED_URL}">`);
    expect(await r(<meta http-equiv="refresh" content="5; url=/next" />)).toBe('<meta http-equiv="refresh" content="5; url=/next">');
  });

  it('4. srcdoc takes only SafeHtml: the frame decodes an escaped string back into markup', async () => {
    await expect(r(<iframe srcdoc={'<form action=//evil>'} />)).rejects.toThrow(/srcdoc accepts only SafeHtml/);
    expect(await r(<iframe srcdoc={html`<p>${'<b>'}</p>`} />)).toBe('<iframe srcdoc="&lt;p&gt;&amp;lt;b&amp;gt;&lt;/p&gt;"></iframe>');
  });

  it('4. keeps ordinary URLs and raster data URLs', async () => {
    expect(await r(<a href="/orders?id=1&x=2">x</a>)).toBe('<a href="/orders?id=1&amp;x=2">x</a>');
    expect(await r(<a href="https://example.com/javascript:">x</a>)).toBe('<a href="https://example.com/javascript:">x</a>');
    expect(await r(<img src="data:image/png;base64,AAAA" />)).toBe('<img src="data:image/png;base64,AAAA">');
  });

  it('5. refuses script/style text that could end the element early', async () => {
    expect(await r(<style>{'a{color:red}'}</style>)).toBe('<style>a{color:red}</style>');
    await expect(r(<style>{'</style><script>alert(1)</script>'}</style>)).rejects.toThrow(/must not contain/);
    await expect(r(<script>{'x = "</SCRIPT>"'}</script>)).rejects.toThrow(/must not contain/);
    await expect(r(<script>{'<!-- x'}</script>)).rejects.toThrow(/must not contain/);
    await expect(r(<script>{<b>x</b>}</script>)).rejects.toThrow(/must be text/);
  });

  it('6. writes unescaped markup only from SafeHtml', async () => {
    expect(await r(<div>{html`<b>${'<i>'}</b>`}</div>)).toBe('<div><b>&lt;i&gt;</b></div>');
    // SAFETY: test fixture, static markup.
    // eslint-disable-next-line pledge/no-dangerously-set-inner-html -- SafeHtml from unsafeHtml() on static test markup
    expect(await r(<div dangerouslySetInnerHTML={{ __html: unsafeHtml('<hr>', 'static test markup') }} />)).toBe('<div><hr></div>');
    await expect(r(jsx('div', { dangerouslySetInnerHTML: { __html: '<img src=x onerror=alert(1)>' } }))).rejects.toThrow(/accepts only SafeHtml/);
    // A JSON-forged node is not an element (the brand is a symbol).
    await expect(r(JSON.parse('{"$$html":"x","type":"script","props":{}}'))).rejects.toThrow(/cannot render/);
  });

  it('7. refuses children on void elements', async () => {
    await expect(r(jsx('br', { children: 'x' }))).rejects.toThrow(/void element/);
  });

  it('refuses refs, duplicate attributes and the reserved sprout tag', async () => {
    await expect(r(jsx('div', { ref: {} }))).rejects.toThrow(/ref is not supported/);
    await expect(r(jsx('div', { class: 'a', className: 'b' }))).rejects.toThrow(/given twice/);
    await expect(r(jsx('pledge-sprout', {}))).rejects.toThrow(/written by the renderer/);
  });

  it('explains a React element that reaches the renderer', async () => {
    await expect(r(createElement('div') as unknown as Child)).rejects.toThrow(/React element.*jsxImportSource/);
  });

  it('stops runaway recursion', async () => {
    const Loop = (): Child => <Loop />;
    await expect(r(<Loop />)).rejects.toThrow(/nested more than/);
  });
});

describe('CSRF fields', () => {
  it('masks a hand-written _csrf value on every render; other inputs are untouched', async () => {
    const { unmaskCsrfToken } = await import('pledgestack-shared');
    const token = 'c'.repeat(64);
    const page = async () => r(<form method="post"><input type="hidden" name="_csrf" value={token} /><input name="note" value={token} /></form>);
    const a = await page();
    const b = await page();
    const masked = (html: string) => /name="_csrf" value="([^"]+)"/.exec(html)![1];
    expect(masked(a)).toMatch(/^m1\./);
    expect(masked(a)).not.toBe(masked(b));
    expect(unmaskCsrfToken(masked(a))).toBe(token);
    expect(a).toContain(`name="note" value="${token}"`);
  });
});
