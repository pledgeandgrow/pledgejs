/** What every starter must keep: colours that can be read, links that lead somewhere, honest texts. */
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { readmeGuide } from './guides';
import { TEMPLATES } from './index';
import { applyQuery, ListParams, pageLinks } from '../templates/api/app/api/items/query';
import { neighbours, newestFirst } from '../templates/blog/app/posts';

const ROOT = fileURLToPath(new URL('../templates', import.meta.url));
const read = (template: string, file: string) => readFileSync(join(ROOT, template, file), 'utf8').replace(/\r\n/g, '\n');
const sources = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? sources(join(dir, e.name)) : /\.tsx?$/.test(e.name) ? [join(dir, e.name)] : []));

function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

/** The colours of the light and the dark theme. */
function themes(template: string): Record<'light' | 'dark', Record<string, string>> {
  const css = template === 'admin' ? read(template, 'app/layout.tsx') : read(template, 'app/globals.css');
  const colours = (block: string) => Object.fromEntries([...block.matchAll(/--([\w-]+):\s*(#[0-9a-f]{6})\b/gi)].map((m) => [m[1], m[2]]));
  const [light, dark] = css.split('@media (prefers-color-scheme: dark)');
  return { light: colours(light), dark: { ...colours(light), ...colours(dark?.split('\n}\n')[0] ?? '') } };
}

/** The pages and routes of a starter, as patterns for an address. */
function addresses(template: string): RegExp[] {
  const app = join(ROOT, template, 'app');
  return sources(app).filter((f) => /(^|[\\/])(page|route)\.tsx?$/.test(f)).map((f) => {
    const path = relative(app, f).replaceAll('\\', '/').replace(/\/?(page|route)\.tsx?$/, '');
    return new RegExp(`^/${path.replace(/\[\.\.\.\w+\]/g, '.+').replace(/\[\w+\]/g, '[^/]+')}$`);
  });
}

describe.each([...TEMPLATES])('%s', (template) => {
  it('can be read in the light and in the dark theme', () => {
    const { light, dark } = themes(template);
    expect(light.bg).not.toBe(dark.bg);
    for (const [name, c] of Object.entries({ light, dark })) {
      const pairs = [['text', 'bg'], ['text', 'surface'], ['muted', 'bg'], ['muted', 'surface'], ['accent', 'bg'], ['accent', 'surface'], ['on-accent', 'accent']];
      for (const tone of ['green', 'yellow', 'red', 'blue']) if (c[`${tone}-bg`]) pairs.push([tone, `${tone}-bg`]);
      for (const [fg, bg] of pairs) {
        expect(c[fg], `--${fg}`).toBeDefined();
        expect(contrast(c[fg], c[bg]), `${name}: --${fg} on --${bg}`).toBeGreaterThanOrEqual(4.5);
      }
      if (c.control) expect(contrast(c.control, c.surface), `${name}: input borders`).toBeGreaterThanOrEqual(3);
    }
  });

  it('shows where the keyboard is, and moves less when asked to', () => {
    const css = read(template, 'app/globals.css');
    expect(css).toContain(':focus-visible');
    expect(css).toContain('prefers-reduced-motion');
  });

  it('has styles for the sign-in form that its README adds', () => {
    if (!readmeGuide(template).includes('## Real sign-in')) return;
    const css = read(template, 'app/globals.css');
    // Tailwind's reset leaves fields without a border: they would be invisible.
    for (const rule of [/\binput,[^{]*\{[^}]*border: 1px solid var\(--control\)/, /\[data-field\]\s*\{/, /\bbutton\b[^{]*\{[^}]*border/]) expect(css).toMatch(rule);
  });

  it('has a page for errors, for wrong addresses and for waiting', () => {
    for (const file of ['error', 'not-found', 'loading']) expect(existsSync(join(ROOT, template, `app/${file}.tsx`)), file).toBe(true);
  });

  it('links only to addresses it has', () => {
    const known = addresses(template);
    const automatic = ['/rss.xml', '/atom.xml', '/feed.json', '/sitemap.xml', '/dev/emails', '/dev/errors'];
    for (const file of sources(join(ROOT, template, 'app'))) {
      const code = readFileSync(file, 'utf8');
      for (const [, raw] of code.matchAll(/(?:href|action)=(?:"|\{`)(\/[^"`]*)/g)) {
        if (raw.startsWith('/${')) continue; // the whole address is data
        const path = raw.replace(/\$\{[^}]*\}/g, 'x').split(/[?#]/)[0].replace(/(.)\/$/, '$1');
        expect(automatic.includes(path) || known.some((re) => re.test(path)), `${relative(ROOT, file)} links to ${raw}`).toBe(true);
      }
      expect(code, relative(ROOT, file)).not.toMatch(/href="#"/);
    }
  });

  it('gives its pages different titles', () => {
    const titles = sources(join(ROOT, template, 'app')).filter((f) => /[\\/](page|layout)\.tsx$/.test(f))
      .flatMap((f) => [...readFileSync(f, 'utf8').matchAll(/export const metadata[^=]*= \{\s*title: ('[^']+'|`[^`]+`)/g)].map((m) => m[1]));
    expect(new Set(titles).size).toBe(titles.length);
    expect(titles.length).toBeGreaterThan(0);
  });

  it("has a config that the app's own server code may import", () => {
    // The main entry brings the whole framework along; a production build refuses that.
    expect(read(template, 'pledge.config.ts')).toMatch(/^import \{ defineConfig \} from 'pledgestack\/config';$/m);
  });

  it('invents no praise and no numbers of customers', () => {
    const text = sources(join(ROOT, template, 'app')).map((f) => readFileSync(f, 'utf8')).join('\n');
    expect(text).not.toMatch(/testimonial|loved by|trusted by|join (thousands|hundreds)|lorem ipsum/i);
  });
});

describe('the item list of the api starter', () => {
  const at = (n: number) => `2026-01-0${n}T00:00:00.000Z`;
  const item = (id: string, name: string, done: boolean, n: number) => ({ id, name, description: '', done, created_at: at(n), updated_at: at(n) }) as Parameters<typeof applyQuery>[0][number];
  const all = [item('1', 'Beta', true, 1), item('2', 'alpha', false, 2), item('3', 'Alphabet', false, 3)];
  const query = (search: string) => {
    const parsed = ListParams.parse(new URLSearchParams(search));
    if (!parsed.ok) throw new Error(JSON.stringify(parsed.errors));
    return parsed.value;
  };

  it('filters, searches and sorts', () => {
    const ids = (search: string) => applyQuery(all, query(search)).map((i) => i.id).join('');
    expect(ids('')).toBe('123');
    expect(ids('sort=-created_at')).toBe('321');
    expect(ids('sort=name')).toBe('231');
    expect(ids('done=false&q=ALPHA&sort=-name')).toBe('32');
  });

  it('names every mistake in the query', () => {
    const parsed = ListParams.parse(new URLSearchParams('limit=0&offset=-1&done=yes&sort=price&page=2'));
    expect(parsed.ok ? [] : Object.keys(parsed.errors).sort()).toEqual(['done', 'limit', 'offset', 'page', 'sort']);
  });

  it('links to the next and the previous page with the same filters', () => {
    const url = new URL('http://x/api/items?limit=1&offset=1&q=a');
    expect(pageLinks(url, query(url.search), 3)).toBe('</api/items?limit=1&offset=0&q=a>; rel="prev", </api/items?limit=1&offset=2&q=a>; rel="next"');
    expect(pageLinks(url, query('limit=3'), 3)).toBe('');
  });
});

it('the blog leads from post to post in the order of their dates', () => {
  const order = newestFirst();
  expect(neighbours(order[0].slug)).toEqual({ newer: undefined, older: order[1] });
  expect(neighbours(order[1].slug)).toMatchObject({ newer: order[0], older: order[2] });
});
