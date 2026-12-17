import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { compileMdx, getCollectionCached, isCacheStale, loadCollection, renderMarkdown, type SchemaDefinition } from './index';

const tmpDir = join(process.cwd(), '.test-content-tmp-b');

describe('#42 compileMdx leaves code alone', () => {
  it('keeps imports and JSX inside a code fence and inline code', () => {
    const src = [
      "import Chart from './chart'",
      '',
      '```tsx',
      "import { Callout } from 'ui'",
      'export const x = 1',
      '<Callout type="info">hi</Callout>',
      '```',
      '',
      'Use `<Callout />` for notes.',
    ].join('\n');
    const html = compileMdx(src);
    expect(html).not.toContain('./chart');
    expect(html).toContain("import { Callout } from 'ui'");
    expect(html).toContain('export const x = 1');
    expect(html).toContain('&lt;Callout type=&quot;info&quot;&gt;hi&lt;/Callout&gt;');
    expect(html).toContain('<code>&lt;Callout /&gt;</code>');
    expect(html).not.toContain('data-component');
  });

  it('still renders JSX outside code', () => {
    expect(compileMdx('<Note>hi</Note>')).toContain('data-component="Note"');
  });
});

describe('#43 no emphasis inside inline code or URLs', () => {
  it('leaves `a*b*c` and link URLs intact', () => {
    expect(renderMarkdown('see `a*b*c` here')).toBe('<p>see <code>a*b*c</code> here</p>');
    expect(renderMarkdown('[x](https://e.com/a*b*c) and *em*')).toBe('<p><a href="https://e.com/a*b*c">x</a> and <em>em</em></p>');
    expect(renderMarkdown('![p](/i/**x**.png)')).toBe('<p><img src="/i/**x**.png" alt="p"/></p>');
    expect(renderMarkdown('[**bold** `c*d*`](/u)')).toBe('<p><a href="/u"><strong>bold</strong> <code>c*d*</code></a></p>');
  });
});

describe('#44 dev content cache notices new files', () => {
  afterEach(() => rmSync(tmpDir, { recursive: true, force: true }));
  const schema: SchemaDefinition = { title: 'string' };

  it('a file added after the load makes the cache stale and is returned', () => {
    const dir = join(tmpDir, 'content/news');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'a.md'), '---\ntitle: A\n---\nA');
    loadCollection('news-b', { directory: 'content/news', schema }, tmpDir);
    expect(isCacheStale('news-b', tmpDir)).toBe(false);
    writeFileSync(join(dir, 'b.md'), '---\ntitle: B\n---\nB');
    expect(isCacheStale('news-b', tmpDir)).toBe(true);
    expect(getCollectionCached('news-b', tmpDir).map((e) => e.id).sort()).toEqual(['a', 'b']);
  });

  it('fixing a file that was skipped as invalid is noticed', () => {
    const quiet = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const dir = join(tmpDir, 'content/news2');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'a.md'), '---\nnope: 1\n---\nA');
    loadCollection('news-c', { directory: 'content/news2', schema }, tmpDir);
    expect(isCacheStale('news-c', tmpDir)).toBe(false);
    writeFileSync(join(dir, 'a.md'), '---\ntitle: Fixed now\n---\nA');
    expect(isCacheStale('news-c', tmpDir)).toBe(true);
    quiet.mockRestore();
  });
});
