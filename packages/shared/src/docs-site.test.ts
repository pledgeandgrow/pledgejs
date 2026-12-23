import { describe, it, expect } from 'vitest';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

/**
 * ROADMAP goal 90: the docs site (site/), its tutorial and its benchmark
 * page. The site build and the tutorial run in CI's docs-site job; these
 * checks keep that job, the page sources and the published numbers honest
 * without building anything.
 */

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const read = (...p: string[]) => readFileSync(join(repoRoot, ...p), 'utf-8').replace(/\r\n/g, '\n');
const load = async <T>(file: string) => (await import(pathToFileURL(join(repoRoot, file)).href)) as T;

/** A workflow job's body: from `  <job>:` to the next job at the same indent. */
function jobBlock(src: string, job: string): string {
  const start = src.search(new RegExp(`^  ${job}:\\s*$`, 'm'));
  if (start === -1) return '';
  const rest = src.slice(start + 1);
  const next = rest.search(/^ {2}[\w-]+:\s*$/m);
  return next === -1 ? rest : rest.slice(0, next);
}

type Inline = { type: string; value?: string; href?: string; children?: Inline[] };
type Block = { type: string; [k: string]: unknown };
interface SitePage { route: string; source: string; title: string; blocks: Block[]; toc: unknown[] }

describe('goal 90: CI builds the docs site and runs the tutorial', () => {
  const ci = read('.github', 'workflows', 'ci.yml');
  const job = jobBlock(ci, 'docs-site');

  it('the docs-site job builds the site, loads it in Chromium and runs the tutorial end to end', () => {
    expect(job, 'ci.yml has no docs-site job').not.toBe('');
    expect(job).toMatch(/run:\s*pnpm site:build\s*$/m);
    expect(job).toMatch(/run:\s*node site\/scripts\/browser-check\.mjs\s*$/m);
    expect(job).toMatch(/run:\s*node scripts\/tutorial-e2e\.mjs\s*$/m);
    expect(job).toMatch(/run:\s*npx playwright install --with-deps chromium\s*$/m);
    expect(job).toMatch(/run:\s*cargo build --release --bin pledge\s*$/m);
    expect(job).toMatch(/PLEDGEPACK_BINARY:.*pledgepack\/target\/release\/pledge/);
    expect(job).not.toMatch(/continue-on-error:\s*true/);
  });

  it('pnpm site:build builds the workspace app in site/', () => {
    expect(read('package.json')).toMatch(/"site:build":\s*"pnpm --filter pledgestack-docs-site run build"/);
    expect(read('pnpm-workspace.yaml')).toMatch(/^\s*-\s*"site"\s*$/m);
    const site = JSON.parse(read('site', 'package.json')) as { name: string; private: boolean; scripts: Record<string, string> };
    expect(site.name).toBe('pledgestack-docs-site');
    expect(site.private).toBe(true);
    expect(site.scripts.build).toBe('node scripts/build.mjs');
  });
});

describe('goal 90: the site is a static, script-free PledgeStack build', () => {
  it('is a static export under the strict security profile', () => {
    const config = read('site', 'pledge.config.ts');
    expect(config).toMatch(/output:\s*'export'/);
    expect(config).toMatch(/security:\s*'strict'/);
  });

  it('every page ships no client JS, and the layout sets a no-script CSP', () => {
    const pages: string[] = [];
    const walk = (dir: string) => {
      for (const e of readdirSync(join(repoRoot, dir), { withFileTypes: true })) {
        if (e.isDirectory()) walk(`${dir}/${e.name}`);
        else if (e.name === 'page.tsx') pages.push(`${dir}/${e.name}`);
      }
    };
    walk('site/app');
    expect(pages.length).toBeGreaterThanOrEqual(9);
    for (const p of pages) expect(read(p), p).toMatch(/^export const hydration = 'none';$/m);
    const layout = read('site', 'app', 'layout.tsx');
    expect(layout).toContain(`"default-src 'none'"`);
    expect(layout).toContain(`"style-src 'self'"`);
    expect(layout).not.toMatch(/script-src/);
  });

  it('renders Markdown as React elements: no HTML strings, no inline styles', () => {
    for (const f of ['site/lib/markdown.tsx', 'site/lib/site.tsx', 'site/app/page.tsx', 'site/app/layout.tsx']) {
      const src = read(f);
      expect(src, f).not.toMatch(/dangerouslySetInnerHTML|innerHTML/);
      expect(src, f).not.toMatch(/\sstyle=\{/);
    }
  });
});

describe('goal 90: the pages come from the repository Markdown', () => {
  it('every page maps to a Markdown file, and the content builds with no broken links or anchors', async () => {
    const { PAGES, buildContent } = await load<{
      PAGES: Array<{ route: string; source: string }>;
      buildContent(): { pages: SitePage[]; problems: string[]; vision: Record<string, Block[]> };
    }>('site/scripts/gen-content.mjs');
    for (const p of PAGES) expect(existsSync(join(repoRoot, p.source)), p.source).toBe(true);
    expect(new Set(PAGES.map((p) => p.route)).size).toBe(PAGES.length);
    for (const route of ['/tutorial', '/security', '/benchmarks']) expect(PAGES.map((p) => p.route)).toContain(route);
    const { pages, problems, vision } = buildContent();
    expect(problems).toEqual([]);
    expect(pages.every((p) => p.blocks.length > 0 && p.title)).toBe(true);
    // The landing page's positioning is VISION.md's own text.
    for (const key of ['oneSentence', 'who', 'honesty']) expect(vision[key]?.length, key).toBeGreaterThan(0);
    // The security page pulls the reporting section out of SECURITY.md.
    const security = JSON.stringify(pages.find((p) => p.route === '/security')!.blocks);
    expect(security).toContain(/\*\*([^*\s]+@[^*\s]+)\*\*/.exec(read('SECURITY.md'))![1]);
  });

  it('the Markdown parser covers what the docs use', async () => {
    const { parseMarkdown, slugify } = await load<{ parseMarkdown(t: string): Block[]; slugify(t: string): string }>('site/scripts/markdown.mjs');
    expect(slugify('8. Exploit-class table')).toBe('8-exploit-class-table');
    const blocks = parseMarkdown([
      '# Title', '', '<!-- dropped -->', '', '| a | b |', '|:--|--:|', '| [x](y.md#z) | `c` |', '',
      '```ts', 'const a = 1;', '```', '', '- one', '- two', '', '> quote', '', '<script>alert(1)</script>', '',
    ].join('\n'));
    expect(blocks.map((b) => b.type)).toEqual(['heading', 'table', 'code', 'list', 'quote', 'paragraph']);
    expect(blocks[1]).toMatchObject({ align: ['left', 'right'] });
    expect((blocks[1].rows as Inline[][][])[0][0][0]).toMatchObject({ type: 'link', href: 'y.md#z' });
    expect(blocks[2]).toMatchObject({ lang: 'ts', value: 'const a = 1;' });
    // Raw HTML stays text: the renderer escapes it.
    expect(blocks[5]).toMatchObject({ children: [{ type: 'text', value: '<script>alert(1)</script>' }] });
  });
});

describe('goal 90: the tutorial is executable', () => {
  it('every code and shell block in docs/tutorial/ carries a tutorial directive', async () => {
    const { docFiles, extractBlocks } = await load<{
      docFiles(): string[];
      extractBlocks(file: string, text: string): Array<{ lang: string; tutorial?: { kind: string; path: string | null } }>;
    }>('scripts/check-docs-examples.mjs');
    const files = docFiles().filter((f) => f.replace(/\\/g, '/').includes('docs/tutorial/'));
    expect(files.length).toBeGreaterThan(0);
    for (const f of files) {
      const blocks = extractBlocks(f, readFileSync(join(repoRoot, f), 'utf-8'));
      expect(blocks.length).toBeGreaterThan(10);
      for (const b of blocks) expect(b.tutorial, `${f}: a \`\`\`${b.lang} block without <!-- tutorial: ... -->`).toBeTruthy();
    }
  });

  it('scaffolds the admin template, adds auth and a resource, builds, serves and ends with pledge audit', async () => {
    const { tutorialBlocks } = await load<{ tutorialBlocks(): Array<{ code: string; tutorial: { kind: string } }> }>('scripts/tutorial-e2e.mjs');
    const runs = tutorialBlocks().filter((b) => b.tutorial.kind === 'run').map((b) => b.code.trim());
    expect(runs[0]).toMatch(/^npx create-pledge-app \S+ --template admin$/m);
    expect(runs).toContain('npx pledge add auth admin editor viewer');
    expect(runs.some((r) => r.startsWith('npx pledge add resource orders'))).toBe(true);
    expect(runs).toContain('npx pledge build');
    expect(runs.at(-1)).toBe('npx pledge audit');
    const serves = tutorialBlocks().filter((b) => b.tutorial.kind === 'serve').map((b) => b.code.trim());
    expect(serves).toEqual(['npx pledge dev', 'npx pledge start']);
  });
});

describe('goal 90: the benchmark page matches the committed raw results', () => {
  type Tool = { version: string; coldMedian: number; warmMedian: number; output: { jsBytes: number; gzip: number; brotli: number } };
  const raw = JSON.parse(read('docs', 'benchmarks', 'pledgepack-bench-2026-12-13-windows.json')) as {
    meta: { date: string; node: string; cores: number; runs: number };
    sizes: Record<string, Record<string, Tool>>;
  };
  const page = read('docs', 'benchmarks.md');
  const time = (ms: number) => (ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(2)} s`);
  const kb = (bytes: number) => `${(bytes / 1024).toFixed(1)} KB`;
  const names: Record<string, string> = { pledgepack: 'pledgepack', esbuild: 'esbuild', vite: 'Vite' };

  it('every table row is the JSON median, formatted', () => {
    for (const [size, tools] of Object.entries(raw.sizes)) {
      const heading = `### ${Number(size).toLocaleString('en-US')} modules`;
      const at = page.indexOf(heading);
      expect(at, heading).toBeGreaterThan(-1);
      const table = page.slice(at, page.indexOf('\n\n', page.indexOf('|---', at)));
      for (const [tool, r] of Object.entries(tools)) {
        const version = r.version.replace(/ \(release\)$/, '');
        const row = `| ${names[tool]} ${version} | ${time(r.coldMedian)} | ${time(r.warmMedian)} | ${kb(r.output.jsBytes)} | ${kb(r.output.gzip)} | ${kb(r.output.brotli)} |`;
        expect(table, `${heading}: ${tool}`).toContain(row);
      }
    }
  });

  it('states the machine, the date and the method the JSON records', () => {
    expect(page).toContain(raw.meta.date.slice(0, 10));
    expect(page).toContain(raw.meta.node);
    expect(page).toContain(`${raw.meta.cores} logical cores`);
    expect(page).toMatch(new RegExp(`median of ${raw.meta.runs}`, 'i'));
    expect(page).toMatch(/## Where pledgepack loses/);
  });
});
