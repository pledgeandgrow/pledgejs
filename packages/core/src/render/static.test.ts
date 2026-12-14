import { describe, it, expect } from 'vitest';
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
