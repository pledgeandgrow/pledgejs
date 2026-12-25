import { describe, it, expect } from 'vitest';
import { createElement } from 'react';
import { generateStaticPages } from './static';
import type { ResolvedRoute, PledgeConfig } from 'pledgestack-shared';
import type { PageModule } from '../router/types';

function route(pattern: string, extra: Partial<ResolvedRoute> = {}): ResolvedRoute {
  return {
    filePath: `/app${pattern}/page.tsx`,
    pattern,
    mode: 'ssr',
    runtime: 'node',
    isLayout: false,
    isErrorBoundary: false,
    isLoading: false,
    isNotFound: false,
    ...extra,
  } as ResolvedRoute;
}

const config = {} as PledgeConfig;

describe('generateStaticPages', () => {
  it('skips dynamic routes without generateStaticParams instead of crashing', async () => {
    // Regression: scaffolded apps ship /blog/[slug] pages that destructure
    // `params` — rendering them with `{}` threw "Cannot destructure property
    // 'slug' of 'params' as it is undefined" and failed the whole build.
    const dynamic = route('/blog/:slug', { filePath: '/app/blog/[slug]/page.tsx' });
    const modules = new Map<string, PageModule>([
      [
        dynamic.filePath,
        {
          default: ({ params }: { params: { slug: string } }) => {
            const { slug } = params;
            return slug;
          },
        } as unknown as PageModule,
      ],
    ]);

    const out = await generateStaticPages({ config, routes: [dynamic], modules });
    expect(out.size).toBe(0);
  });

  it('renders request-time pages per request: async server components and force-dynamic (ROADMAP-2 goal 167)', async () => {
    // Generated resource pages are async (session, database): renderToString
    // cannot await them, so prerendering them could only fail the build.
    const asyncPage = route('/orders', { filePath: '/app/orders/page.tsx' });
    const forced = route('/live', { filePath: '/app/live/page.tsx' });
    const plain = route('/about', { filePath: '/app/about/page.tsx' });
    const modules = new Map<string, PageModule>([
      [asyncPage.filePath, { default: async () => 'orders' } as unknown as PageModule],
      [forced.filePath, { default: () => 'live', dynamic: 'force-dynamic' } as unknown as PageModule],
      [plain.filePath, { default: () => 'about' } as unknown as PageModule],
    ]);
    const out = await generateStaticPages({ config, routes: [asyncPage, forced, plain], modules });
    expect([...out.keys()]).toEqual(['/about']);
  });

  it('checks generateStaticParams with the page input schema, and leaves pages that read search params to the server (ROADMAP-5 goal 527)', async () => {
    const post = route('/blog/:slug', { filePath: '/app/blog/[slug]/page.tsx' });
    const search = route('/search', { filePath: '/app/search/page.tsx' });
    const isKnown = (v: unknown): v is { slug: string } => (v as { slug?: unknown }).slug === 'known';
    const page = (slug: string) => new Map<string, PageModule>([
      [post.filePath, { default: () => 'post', input: { params: isKnown }, generateStaticParams: () => [{ slug }] } as unknown as PageModule],
      [search.filePath, { default: () => 'search', input: { searchParams: () => true } } as unknown as PageModule],
    ]);
    const out = await generateStaticPages({ config, routes: [post, search], modules: page('known') });
    expect([...out.keys()]).toEqual(['/blog/known']);
    await expect(generateStaticPages({ config, routes: [post], modules: page('other') })).rejects.toThrow(/\/blog\/other|generateStaticParams/);
  });

  it('a page that throws fails the build naming its URL and file', async () => {
    // Regression: the build stopped with only "Cannot read properties of
    // undefined (reading 'map')", without saying which page threw.
    const boom = route('/boom', { filePath: '/proj/app/boom/page.tsx' });
    const modules = new Map<string, PageModule>([
      [
        boom.filePath,
        {
          default: () => {
            const data: { items?: string[] } = {};
            return data.items!.map((i) => i).join('');
          },
        } as unknown as PageModule,
      ],
    ]);

    const err = await generateStaticPages({
      config: { rootDir: '/proj' } as PledgeConfig,
      routes: [boom],
      modules,
    }).catch((e: unknown) => e as Error);
    expect(err).toBeInstanceOf(Error);
    expect(err.message).toMatch(/^Prerendering "\/boom" failed in app\/boom\/page\.tsx: Cannot read properties of undefined \(reading 'map'\)/);
    expect((err.cause as Error).message).toContain("reading 'map'");
  });

  it('prerenders dynamic routes via generateStaticParams with { params } props', async () => {
    const dynamic = route('/blog/:slug', { filePath: '/app/blog/[slug]/page.tsx' });
    const modules = new Map<string, PageModule>([
      [
        dynamic.filePath,
        {
          default: ({ params }: { params: { slug: string } }) => `post:${params.slug}`,
          generateStaticParams: async () => [{ slug: 'hello' }, { slug: 'world' }],
        } as unknown as PageModule,
      ],
    ]);

    const out = await generateStaticPages({ config, routes: [dynamic], modules });
    expect([...out.keys()].sort()).toEqual(['/blog/hello', '/blog/world']);
    expect(out.get('/blog/hello')).toContain('post:hello');
  });

  it('renders static routes', async () => {
    const home = route('/', { filePath: '/app/page.tsx' });
    const modules = new Map<string, PageModule>([
      [home.filePath, { default: () => 'home' } as unknown as PageModule],
    ]);

    const out = await generateStaticPages({ config, routes: [home], modules });
    expect(out.get('/')).toContain('home');
  });

  it('does not prerender typed pages that read search params or load data (definePage)', async () => {
    const typed = (info: { search?: unknown; hasLoader: boolean }, body: string) => {
      const component = () => body;
      Object.defineProperty(component, Symbol.for('pledgestack.page'), { value: { pattern: '/', ...info } });
      return component;
    };
    const searched = route('/orders', { filePath: '/app/orders/page.tsx' });
    const loaded = route('/report', { filePath: '/app/report/page.tsx' });
    const plain = route('/about', { filePath: '/app/about/page.tsx' });
    const modules = new Map<string, PageModule>([
      [searched.filePath, { default: typed({ search: { parse: () => ({}) }, hasLoader: false }, 'orders') } as unknown as PageModule],
      [loaded.filePath, { default: typed({ hasLoader: true }, 'report') } as unknown as PageModule],
      [plain.filePath, { default: typed({ hasLoader: false }, 'about') } as unknown as PageModule],
    ]);
    const out = await generateStaticPages({ config, routes: [searched, loaded, plain], modules });
    expect([...out.keys()]).toEqual(['/about']);
  });
});

describe('pages that must not be stored', () => {
  const layout = (dir: string) => route(dir, { filePath: `/proj/app${dir === '/' ? '' : dir}/layout.tsx`, isLayout: true });
  const wrap = ({ children }: { children?: unknown }) => children;
  const build = async (routes: ResolvedRoute[], mods: Record<string, Record<string, unknown>>, render?: 'html') => {
    const perRequest: Record<string, string> = {};
    const out = await generateStaticPages({
      config: { rootDir: '/proj', ...(render ? { render } : {}) } as PledgeConfig,
      routes,
      modules: new Map(Object.entries(mods)) as unknown as Map<string, PageModule>,
      onPerRequest: ({ path, reason }) => { perRequest[path] = reason; },
    });
    return { stored: [...out.keys()].sort(), perRequest, out };
  };
  const page = (pattern: string, dir = pattern) => route(pattern, { filePath: `/proj/app${dir}/page.tsx`, dir } as Partial<ResolvedRoute>);

  it('a plain page under an async root layout is rendered per request', async () => {
    // Regression: "A component suspended while responding to synchronous input" failed the build.
    const res = await build([layout('/'), page('/plain')], {
      '/proj/app/layout.tsx': { default: async (p: { children: unknown }) => wrap(p) },
      '/proj/app/plain/page.tsx': { default: () => 'plain' },
    });
    expect(res.stored).toEqual([]);
    expect(res.perRequest).toEqual({ '/plain': 'app/layout.tsx is async' });
  });

  it('uses the layouts of the route itself for generateStaticParams addresses', async () => {
    // The value "new" spells the address of a sibling with another layout.
    const mods = (shop: unknown, fresh: unknown) => ({
      '/proj/app/(a)/s/layout.tsx': { default: shop },
      '/proj/app/(b)/s/layout.tsx': { default: fresh },
      '/proj/app/(a)/s/[id]/page.tsx': { default: ({ params }: { params: { id: string } }) => `item:${params.id}`, generateStaticParams: async () => [{ id: 'new' }, { id: 'old' }] },
      '/proj/app/(b)/s/new/page.tsx': { default: () => 'form', dynamic: 'force-dynamic' },
    });
    const group = (g: string) => route('/s', { filePath: `/proj/app/(${g})/s/layout.tsx`, isLayout: true, dir: `/(${g})/s` } as Partial<ResolvedRoute>);
    const routes = [group('a'), group('b'), page('/s/:id', '/(a)/s/[id]'), page('/s/new', '/(b)/s/new')];
    const asyncLayout = async (p: { children: unknown }) => wrap(p);
    expect((await build(routes, mods(asyncLayout, wrap))).stored).toEqual([]);
    const sync = await build(routes, mods((p: { children: unknown }) => ['shop|', p.children], asyncLayout));
    expect(sync.stored).toEqual(['/s/new', '/s/old']);
    expect(sync.out.get('/s/new')).toMatch(/shop\|.*item:new/);
  });

  it('html pages follow the same rule, and an error page in place of the session is not stored', async () => {
    const readsRequest = () => {
      const scope = (globalThis as unknown as Record<symbol, { getStore(): { usedRequest: boolean } | undefined }>)[Symbol.for('pledgestack.prerender')];
      scope.getStore()!.usedRequest = true;
      throw new Error('Server utilities can only be called during request handling.');
    };
    const swallowed = () => { try { return readsRequest(); } catch { return 'signed out'; } };
    const res = await build([layout('/a'), page('/a'), page('/b'), page('/c'), page('/d')], {
      '/proj/app/a/layout.tsx': { default: async (p: { children: unknown }) => wrap(p) },
      '/proj/app/a/page.tsx': { default: () => 'a' },
      '/proj/app/b/page.tsx': { default: readsRequest },
      '/proj/app/c/page.tsx': { default: swallowed },
      '/proj/app/d/page.tsx': { default: () => 'd' },
    }, 'html');
    expect(res.stored).toEqual(['/d']);
    expect(res.perRequest['/a']).toBe('app/a/layout.tsx is async');
    expect(res.perRequest['/c']).toBe('it reads the request (cookies, headers or session)');
  });

  it('a component that waits, in a page and layouts that do not, is left to the server', async () => {
    const Menu = async () => 'menu';
    const res = await build([layout('/'), page('/x')], {
      '/proj/app/layout.tsx': { default: (p: { children: unknown }) => [createElement(Menu as never, { key: 1 }), p.children] },
      '/proj/app/x/page.tsx': { default: () => 'x' },
    });
    expect(res.perRequest).toEqual({ '/x': 'it renders an async component' });
  });

  it('fills in catch-all params, and leaves a catch-all without them to the server', async () => {
    const res = await build([page('/docs/*slug', '/docs/[...slug]'), page('/w/*path', '/w/[...path]')], {
      '/proj/app/docs/[...slug]/page.tsx': { default: () => 'doc', generateStaticParams: async () => [{ slug: 'a/b' }] },
      '/proj/app/w/[...path]/page.tsx': { default: () => 'w' },
    });
    expect(res.stored).toEqual(['/docs/a/b']);
    expect(Object.keys(res.perRequest)).toEqual(['/w/*path']);
    await expect(build([page('/docs/*slug', '/docs/[...slug]')], {
      '/proj/app/docs/[...slug]/page.tsx': { default: () => 'doc', generateStaticParams: async () => [{ slug: '../../x' }] },
    })).rejects.toThrow('Unsafe static param');
  });
});
