/** `pledge seo`: reads a running copy of the site the way a search engine does, and says what holds it back. */
import { checkStructuredData } from 'pledgestack-seo';
import { assertProbeTarget } from './probe';

export interface SeoFinding {
  check: 'status' | 'title' | 'description' | 'heading' | 'language' | 'images' | 'links' | 'canonical' | 'orphan' | 'structured-data' | 'sitemap';
  level: 'error' | 'warning';
  path: string;
  message: string;
}

export interface SeoResult {
  schema: 'pledge-seo/v1';
  target: string;
  pages: number;
  /** True when the site has more pages than were read. */
  truncated: boolean;
  findings: SeoFinding[];
}

interface PageFacts {
  noindex: boolean;
  title?: string;
  description?: string;
  canonical?: string;
  lang?: string;
  h1: number;
  imagesWithoutAlt: string[];
  links: string[];
  data: unknown[];
}

const decode = (text: string) => text.replace(/&(amp|lt|gt|quot|#39|#x27);/g, (all, name: string) => ({ amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'", '#x27': "'" })[name] ?? all);
const attr = (tag: string, name: string): string | undefined => {
  const m = new RegExp(`\\s${name}(?:\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'>]+)))?(?=[\\s/>])`, 'i').exec(tag);
  return m ? decode(m[1] ?? m[2] ?? m[3] ?? '') : undefined;
};

/** What the checks need from a page's HTML. */
export function readPage(html: string): PageFacts {
  const scripts = [...html.matchAll(/<script\b[^>]*application\/ld\+json[^>]*>([\s\S]*?)<\/script>/gi)].map((m) => m[1]);
  const markup = html.replace(/<!--[\s\S]*?-->|<(script|style|template|noscript)\b[\s\S]*?<\/\1>/gi, '');
  const tags = (name: string) => markup.match(new RegExp(`<${name}\\b(?:"[^"]*"|'[^']*'|[^"'>])*>`, 'gi')) ?? [];
  const meta = (name: string) => tags('meta').find((t) => attr(t, 'name')?.toLowerCase() === name);
  return {
    noindex: ['robots', 'googlebot'].some((name) => /\b(?:noindex|none)\b/i.test(attr(meta(name) ?? '', 'content') ?? '')),
    title: decode(/<title[^>]*>([\s\S]*?)<\/title>/i.exec(markup)?.[1] ?? '').trim() || undefined,
    description: attr(meta('description') ?? '', 'content')?.trim() || undefined,
    canonical: attr(tags('link').find((t) => attr(t, 'rel')?.toLowerCase() === 'canonical') ?? '', 'href'),
    lang: attr(tags('html')[0] ?? '', 'lang'),
    h1: tags('h1').length,
    imagesWithoutAlt: tags('img').filter((t) => attr(t, 'alt') === undefined && attr(t, 'aria-hidden') !== 'true').map((t) => attr(t, 'src') ?? '(no src)'),
    links: tags('a').map((t) => attr(t, 'href')).filter((h): h is string => h !== undefined),
    data: scripts.map((text) => {
      try {
        return JSON.parse(text) as unknown;
      } catch {
        return undefined;
      }
    }),
  };
}

const AT_ONCE = 6;

export async function runSeoCheck(target: URL, maxPages = 500): Promise<SeoResult> {
  const findings: SeoFinding[] = [];
  const add = (level: SeoFinding['level'], check: SeoFinding['check'], path: string, message: string) => findings.push({ check, level, path, message });
  const pages = new Map<string, PageFacts>();
  const answers = new Map<string, { status: number; location?: string } | null>();
  /** path → pages that link to it. */
  const linkedFrom = new Map<string, Set<string>>();
  const known = new Set<string>(['/']);
  const queue = ['/'];
  const want = (path: string) => {
    if (known.has(path)) return;
    known.add(path);
    queue.push(path);
  };

  const get = (path: string) => fetch(new URL(path, target), { redirect: 'manual', headers: { accept: 'text/html,*/*;q=0.5', 'user-agent': 'pledge-seo/1' }, signal: AbortSignal.timeout(15_000) }).catch(() => null);

  // The sitemap names pages by the public address; here they are read from the target.
  const map = await get('/sitemap.xml');
  const listed = new Set<string>();
  if (map?.status === 200) {
    for (const m of (await map.text()).matchAll(/<loc>([^<]*)<\/loc>/g)) {
      const url = URL.canParse(decode(m[1])) ? new URL(decode(m[1])) : null;
      if (!url) add('error', 'sitemap', '/sitemap.xml', `"${m[1]}" is not an address`);
      else if (!/\/sitemap-\d+\.xml$/.test(url.pathname)) listed.add(url.pathname + url.search);
    }
  } else add('warning', 'sitemap', '/sitemap.xml', `there is no sitemap (${map ? `answered ${map.status}` : 'no answer'}): set siteUrl in pledge.config.ts`);
  for (const path of listed) want(path);

  const read = async (path: string): Promise<void> => {
    const res = await get(path);
    if (!res) {
      answers.set(path, null);
      return;
    }
    const location = res.headers.get('location') ?? undefined;
    answers.set(path, { status: res.status, location });
    if (location && res.status >= 300 && res.status < 400) {
      const to = URL.canParse(location, new URL(path, target).href) ? new URL(location, new URL(path, target)) : null;
      if (to?.origin === target.origin) want(to.pathname + to.search);
    }
    if (res.status !== 200 || !/text\/html/i.test(res.headers.get('content-type') ?? '')) {
      await res.body?.cancel();
      return;
    }
    const facts = readPage(await res.text());
    if (/\b(?:noindex|none)\b/i.test(res.headers.get('x-robots-tag') ?? '')) facts.noindex = true;
    pages.set(path, facts);
    for (const href of facts.links) {
      if (!URL.canParse(href, new URL(path, target).href)) continue;
      const to = new URL(href, new URL(path, target));
      if (to.origin !== target.origin || !/^https?:$/.test(to.protocol)) continue;
      const key = to.pathname + to.search;
      if (!linkedFrom.has(key)) linkedFrom.set(key, new Set());
      if (key !== path) linkedFrom.get(key)?.add(path);
      want(key);
    }
  };
  while (queue.length > 0 && answers.size < maxPages) await Promise.all(queue.splice(0, Math.min(AT_ONCE, maxPages - answers.size)).map(read));

  const from = (path: string) => {
    const sources = [...(linkedFrom.get(path) ?? [])];
    return sources.length ? `linked from ${sources.slice(0, 3).join(', ')}${sources.length > 3 ? ` and ${sources.length - 3} more` : ''}` : listed.has(path) ? 'listed in the sitemap' : '';
  };
  for (const [path, answer] of answers) {
    const source = from(path);
    if (!answer) add('error', 'status', path, `no answer${source ? ` (${source})` : ''}`);
    else if (answer.status >= 400 && answer.status !== 401 && answer.status !== 403) add('error', answer.status >= 500 ? 'status' : 'links', path, `answers ${answer.status}${source ? ` (${source})` : ''}`);
    else if (answer.status >= 300 && answer.status < 400 && linkedFrom.get(path)?.size) add('warning', 'links', path, `redirects to ${answer.location ?? '?'}: link there directly (${source})`);
    if (listed.has(path) && answer && (answer.status !== 200 || pages.get(path)?.noindex)) add('error', 'sitemap', path, `is in the sitemap, but ${answer.status === 200 ? 'asks not to be listed (noindex)' : `answers ${answer.status}`}`);
  }

  // Pages kept out of search engines have no title to compete with.
  const listedPages = [...pages].filter(([, p]) => !p.noindex);
  const seen = { title: new Map<string, string>(), description: new Map<string, string>() };
  for (const [path, page] of listedPages) {
    // Another address of a page that says so (`?sort=`) is not a page of its own.
    const canonical = page.canonical && URL.canParse(page.canonical, new URL(path, target).href) ? new URL(page.canonical, new URL(path, target)) : null;
    const isCopy = canonical !== null && canonical.pathname.replace(/\/$/, '') + canonical.search !== path.replace(/\/$/, '');
    if (canonical && isCopy && !path.includes('?')) add('warning', 'canonical', path, `names ${canonical.pathname}${canonical.search} as the original, so this page will not be listed`);
    for (const field of ['title', 'description'] as const) {
      const value = page[field];
      if (!value) add(field === 'title' ? 'error' : 'warning', field, path, `has no ${field}`);
      else if (!isCopy && !path.includes('?')) {
        const other = seen[field].get(value);
        if (other !== undefined) add('warning', field, path, `has the same ${field} as ${other}: "${value.slice(0, 60)}"`);
        else seen[field].set(value, path);
      }
    }
    if (page.title === 'PledgeStack App') add('error', 'title', path, 'still has the default title');
    if (page.h1 !== 1) add('warning', 'heading', path, page.h1 === 0 ? 'has no h1' : `has ${page.h1} h1 headings`);
    if (!page.lang) add('warning', 'language', path, 'does not say its language (<html lang>)');
    for (const src of new Set(page.imagesWithoutAlt)) add('error', 'images', path, `image ${src} has no alt text (alt="" for decoration)`);
    for (const item of page.data) for (const problem of item === undefined ? ['is not valid JSON'] : checkStructuredData(item)) add('warning', 'structured-data', path, problem);
    if (path !== '/' && listed.has(path) && !linkedFrom.get(path)?.size) add('warning', 'orphan', path, 'is in the sitemap, but no page links to it');
  }
  const order = { error: 0, warning: 1 };
  findings.sort((a, b) => order[a.level] - order[b.level] || a.path.localeCompare(b.path));
  return { schema: 'pledge-seo/v1', target: target.origin, pages: pages.size, truncated: queue.length > 0, findings };
}

export async function seoCommand(options: { url?: string; remote?: boolean; json?: boolean; strict?: boolean } = {}): Promise<number> {
  let target: URL;
  try {
    target = assertProbeTarget(options.url ?? 'http://127.0.0.1:3000', options.remote === true);
  } catch (e) {
    console.error(`  ✖ ${(e as Error).message}`);
    return 2;
  }
  const result = await runSeoCheck(target);
  if (result.pages === 0 && result.findings.some((f) => f.path === '/' && f.message.startsWith('no answer'))) {
    console.error(`  ✖ Nothing answers at ${target.origin}: start the app first (pledge start), or pass --url.`);
    return 2;
  }
  if (options.json) process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  else {
    console.log(`\n  pledge seo: ${result.target}, ${result.pages} pages${result.truncated ? ' (the site has more)' : ''}`);
    for (const f of result.findings) console.log(`    ${f.level === 'error' ? '✖' : '⚠'} [${f.check}] ${f.path} ${f.message}`);
    const errors = result.findings.filter((f) => f.level === 'error').length;
    console.log(result.findings.length ? `\n  ${errors} errors, ${result.findings.length - errors} warnings\n` : '    ✓ Nothing found.\n');
  }
  return result.findings.some((f) => f.level === 'error' || options.strict) ? 1 : 0;
}
