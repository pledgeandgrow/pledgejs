/**
 * The blog starter renders with pledgestack-html (render: 'html',
 * docs/design/html-renderer-and-sprouts.md): its files are compiled the way
 * a scaffolded app compiles them (jsxImportSource from the generated
 * tsconfig, the sprout's own `@jsxImportSource react` pragma) and every page
 * goes through the html adapter.
 */
import { mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { transform } from 'esbuild';
import type { AnyGenericModule, PledgeRequest, RenderContext, ResolvedRoute, RouteTree } from 'pledgestack-shared';
import { NotFoundError, runWithRequestContext, wasNotFoundCalled } from 'pledgestack-server';
import { resolveConfig, validateConfig } from 'pledgestack-shared';
import { createHtmlRenderer } from 'pledgestack-html/adapter';
import { generateTsConfig } from './index';
import { generateStaticPages } from 'pledgestack-core';

const here = dirname(fileURLToPath(import.meta.url));
const template = join(here, '..', 'templates', 'blog');
// Under packages/html, whose node_modules has react (pnpm hides it from create-pledge-app).
const out = join(here, '..', '..', 'html', `.blog-html-test-${process.pid}`);

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((f) => (statSync(join(dir, f)).isDirectory() ? files(join(dir, f)) : [join(dir, f)]));
}

const modules = new Map<string, AnyGenericModule>();

beforeAll(async () => {
  const { jsxImportSource } = generateTsConfig('blog').compilerOptions as { jsxImportSource?: string };
  expect(jsxImportSource).toBe('pledgestack/html');
  for (const file of files(join(template, 'app')).filter((f) => /\.tsx?$/.test(f))) {
    const rel = relative(template, file).split('\\').join('/');
    const src = readFileSync(file, 'utf8').replace("import './globals.css';", '');
    const { code } = await transform(src, { loader: 'tsx', format: 'esm', jsx: 'automatic', jsxImportSource, target: 'node20' });
    // pledgestack/html, /client and /server → the workspace sources (the test aliases map packages by name).
    const target = join(out, rel.replace(/\.tsx?$/, '.mjs'));
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, code.replaceAll('pledgestack/html/jsx-runtime', 'pledgestack-html/jsx-runtime').replaceAll('pledgestack/client', 'pledgestack-client').replaceAll('pledgestack/server', 'pledgestack-server').replaceAll('./ShareButton.sprout"', './ShareButton.sprout.mjs"'));
  }
  for (const rel of ['app/layout.tsx', 'app/page.tsx', 'app/blog/page.tsx', 'app/blog/[slug]/page.tsx', 'app/not-found.tsx']) {
    modules.set(rel, (await import(pathToFileURL(join(out, rel.replace(/\.tsx$/, '.mjs'))).href)) as AnyGenericModule);
  }
});

afterAll(() => rmSync(out, { recursive: true, force: true }));

function route(filePath: string, pattern: string, extra: Partial<ResolvedRoute> = {}): ResolvedRoute {
  return { filePath, pattern, mode: 'ssr', runtime: 'node', isLayout: false, isErrorBoundary: false, isLoading: false, isNotFound: false, ...extra } as ResolvedRoute;
}
const layout = route('app/layout.tsx', '/', { isLayout: true, notFoundFilePath: 'app/not-found.tsx' });
const home = route('app/page.tsx', '/');
const list = route('app/blog/page.tsx', '/blog');
const post = route('app/blog/[slug]/page.tsx', '/blog/[slug]');
const tree = {
  root: { pattern: '/', segment: '', layouts: [layout], route: home, children: [
    { pattern: '/blog', segment: 'blog', layouts: [], route: list, children: [
      { pattern: '/blog/[slug]', segment: '[slug]', layouts: [], route: post, children: [] },
    ] },
  ] },
} as unknown as RouteTree;
const ctx = (r: ResolvedRoute, params: Record<string, string> = {}): RenderContext => ({ match: { pathname: r.pattern, params, route: r }, tree, modules });

describe('blog starter on pledgestack-html', () => {
  const adapter = createHtmlRenderer();

  it("its config selects render: 'html' and validates", async () => {
    const config = readFileSync(join(template, 'pledge.config.ts'), 'utf8');
    expect(config).toContain("render: 'html'");
    expect(validateConfig(resolveConfig({ render: 'html', tailwind: true }))).toEqual([]);
  });

  it('home and list pages ship no JavaScript', async () => {
    for (const r of [home, list]) {
      const html = await adapter.renderToString(ctx(r));
      expect(html).not.toContain('<script');
      expect(html.match(/<html/g)).toHaveLength(1);
      expect(html).toContain('<nav class="nav" aria-label="Main">');
    }
    expect(await adapter.renderToString(ctx(list))).toContain('<a href="/blog/hello-pledgestack" class="post-card">');
  });

  it('a post renders its metadata and grows only the share sprout', async () => {
    const html = await adapter.renderToString(ctx(post, { slug: 'static-generation' }));
    expect(html).toContain('<title>Static generation — PledgeBlog</title>');
    expect(html).toContain('<h1>Static generation</h1>');
    expect(html).toContain('<pledge-sprout data-sprout="ShareButton" data-grow="interaction" data-props="{&quot;title&quot;:&quot;Static generation&quot;}"><button type="button" class="share">Share this post</button><p role="status" aria-live="polite" class="share-status"></p></pledge-sprout>');
    expect(html).toContain('<script type="module" src="/__pledge__/client.js"></script>');
  });

  it('renders the not-found page inside the layout', async () => {
    const html = await adapter.renderNotFound(ctx(route('app/missing/page.tsx', '/missing')));
    expect(html).toContain('This page could not be found.');
    expect(html).toContain('<nav class="nav" aria-label="Main">');
  });

  it('an unknown post calls notFound(), so the server answers 404 instead of a 200 error page', () => {
    const Post = (modules.get('app/blog/[slug]/page.tsx') as { default: (p: { params: { slug: string } }) => unknown }).default;
    const req = { method: 'GET', url: new URL('http://localhost/blog/no-such-post'), headers: {}, cookies: {}, query: {}, params: {} } as unknown as PledgeRequest;
    runWithRequestContext(req, () => {
      expect(() => Post({ params: { slug: 'no-such-post' } })).toThrow(NotFoundError);
      expect(wasNotFoundCalled()).toBe(true);
    });
  });
});

describe('pledge build prerenders the blog starter with pledgestack-html', () => {
  it('static pages render through the html adapter, not React', async () => {
    const pages = await generateStaticPages({
      config: resolveConfig({ render: 'html', tailwind: true }),
      routes: [layout, home, list],
      modules: modules as never,
    });
    expect([...pages.keys()].sort()).toEqual(['/', '/blog']);
    const homeHtml = pages.get('/')!;
    expect(homeHtml).toMatch(/^<!DOCTYPE html>/);
    expect(homeHtml).toContain('<div id="__pledge_root__">');
    // No React hydration script: these pages have no sprouts.
    expect(homeHtml).not.toContain('<script type="module"');
  });
});
