import { afterEach, describe, expect, it } from 'vitest';
import { EL, get, handlerFor, testApp, type TestApp } from '../../../test/app';
import { htmlToMarkdown } from './html-markdown';

const apps: TestApp[] = [];
afterEach(() => { for (const a of apps.splice(0)) a.remove(); });

describe('htmlToMarkdown', () => {
  it('keeps the content and leaves out what is not content', () => {
    expect(htmlToMarkdown(`<!DOCTYPE html><html><head><title>T</title><style>p{}</style></head><body><nav><a href="/">Home</a></nav><main>
      <h1>Hello <em>you</em></h1><p>One &amp; <strong>two</strong>, <a href="/a">a link</a>.<br/>Next *line*</p>
      <ul><li>x</li><li>y<ol><li>deep</li></ol></li></ul><pre><code>if (a &lt; b) {
  c();
}</code></pre><blockquote><p>q</p></blockquote>
      <table><thead><tr><th>A</th><th>B</th></tr></thead><tbody><tr><td>1</td><td>2|3</td></tr></tbody></table>
      <p hidden>secret</p><script>var x = "<p>no</p>";</script><img src="/i.png" alt="An image"/></main><footer>f</footer></body></html>`, 'https://acme.test')).toBe(`# Hello *you*

One & **two**, [a link](https://acme.test/a).
Next \\*line\\*

- x
- y
  1. deep

\`\`\`
if (a < b) {
  c();
}
\`\`\`

> q

| A | B |
| --- | --- |
| 1 | 2\\|3 |

![An image](https://acme.test/i.png)
`);
  });
  it('a page without a heading gets its title; broken markup does not throw', () => {
    expect(htmlToMarkdown('<title>T</title><body><p>a</p></body>')).toBe('# T\n\na\n');
    for (const html of ['<p>a<b>c</p>', '</div><p>a', '<script>', '<a href="x', '&#x110000;', '<', '']) expect(typeof htmlToMarkdown(html)).toBe('string');
  });
  it('a long hostile page takes linear time', () => {
    const t = performance.now();
    htmlToMarkdown('<div '.repeat(20_000));
    htmlToMarkdown('<b>'.repeat(3000) + 'x');
    expect(performance.now() - t).toBeLessThan(2000);
  });
});

describe('llms.txt and Markdown pages', () => {
  const files = {
    'app/layout.tsx': `${EL}export const metadata = { title: { template: '%s · Acme', default: 'Acme' }, description: 'Shoes' };\nexport default ({ children }) => el('main', { children });`,
    'app/page.tsx': `${EL}export default () => el('h1', { children: 'Home' });`,
    'app/about/page.tsx': `${EL}export const metadata = { title: 'About', description: 'Who we are' };\nexport default () => el('p', { children: 'We make shoes' });`,
    'app/hidden/page.tsx': `${EL}export const metadata = { robots: { index: false } };\nexport default () => el('p', { children: 'private' });`,
    'app/account/page.tsx': "export default () => { throw Object.assign(new Error('Sign in'), { name: 'UnauthorizedError', status: 401, code: 'UNAUTHORIZED' }); };",
  };
  it('lists the public pages, each readable as Markdown', async () => {
    const app = testApp(files, { siteUrl: 'https://acme.test', llms: true });
    apps.push(app);
    const handler = handlerFor(app);
    expect((await handler(get('/llms.txt'))).body).toBe('# Acme\n\n> Shoes\n\n## Pages\n\n- [Acme](https://acme.test/index.md): Shoes\n- [About · Acme](https://acme.test/about.md): Who we are\n');
    const about = await handler(get('/about.md'));
    expect(about.headers['Content-Type']).toBe('text/markdown; charset=utf-8');
    expect(about.body).toBe('# About · Acme\n\nWe make shoes\n');
    for (const path of ['/hidden.md', '/account.md', '/nope.md']) expect((await handler(get(path))).status, path).toBe(404);
  });
  it('is off unless asked for', async () => {
    const app = testApp(files, { siteUrl: 'https://acme.test' });
    apps.push(app);
    expect((await handlerFor(app)(get('/llms.txt'))).status).toBe(404);
  });
});
