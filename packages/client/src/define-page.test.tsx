// @vitest-environment node
/**
 * Typed pages (definePage): the component gets validated search params,
 * typed params and the loader's data — never the raw query strings. The type
 * half is typetests/typed-routes.typetest.tsx.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { renderToString } from 'react-dom/server';
import type { ReactElement } from 'react';
import { defineSearchParams, sp } from '@pledgestack/kit';
import { withRawSearch } from 'pledgestack-shared';
import { definePage, typedPageInfo } from './define-page';

const search = defineSearchParams({
  page: sp.int({ min: 1 }).default(1),
  status: sp.array(sp.enum(['open', 'paid'] as const)),
  q: sp.string({ max: 20 }).optional(),
});

afterEach(() => vi.unstubAllGlobals());

describe('definePage()', () => {
  it('validates search params: invalid values become defaults, unknown keys are dropped', () => {
    const seen: unknown[] = [];
    const Page = definePage('/orders', { search, component: ({ search: s }) => { seen.push(s); return null; } });
    renderToString(Page({ params: {}, searchParams: { page: '0', status: 'refunded', q: 'x'.repeat(50), admin: 'true' } }) as ReactElement);
    renderToString(Page({ params: {}, searchParams: { page: '7', status: 'paid', q: 'ann' } }) as ReactElement);
    expect(seen).toEqual([
      { page: 1, status: [], q: undefined },
      { page: 7, status: ['paid'], q: 'ann' },
    ]);
  });

  it('decodes repeated keys from the raw query the server attaches', () => {
    let seen: unknown;
    const Page = definePage('/orders', { search, component: ({ search: s }) => { seen = s; return null; } });
    const record = withRawSearch({ status: 'paid' }, '?status=open&status=paid&page=2');
    renderToString(Page({ searchParams: record }) as ReactElement);
    expect(seen).toEqual({ page: 2, status: ['open', 'paid'], q: undefined });
    // The marker is invisible to the record's own keys.
    expect(Object.keys(record)).toEqual(['status']);
  });

  it('runs the loader with typed params and search, and passes its data to the component', async () => {
    const calls: unknown[] = [];
    const Page = definePage('/orders/:id', {
      search,
      async loader(args) {
        calls.push(args);
        return { id: args.params.id, page: args.search.page };
      },
      component: ({ data, params }) => `${params.id}/${data.id}/${data.page}`,
    });
    const element = await Page({ params: { id: 'o 1', other: 'x' }, searchParams: { page: '3' } });
    expect(renderToString(element as ReactElement)).toBe('o 1/o 1/3');
    expect(calls).toEqual([{ params: { id: 'o 1' }, search: { page: 3, status: [], q: undefined } }]);
  });

  it('hands catch-all params over as segments', () => {
    let seen: unknown;
    const Page = definePage('/files/*key', { component: ({ params }) => { seen = params; return null; } });
    renderToString(Page({ params: { key: 'a/b/c.txt' } }) as ReactElement);
    expect(seen).toEqual({ key: ['a', 'b', 'c.txt'] });
    renderToString(Page({ params: {} }) as ReactElement);
    expect(seen).toEqual({ key: [] });
  });

  it('a page without a schema gets empty search and no data', () => {
    let seen: unknown;
    const Page = definePage('/', { component: (props) => { seen = props; return null; } });
    renderToString(Page({ searchParams: { q: 'x' } }) as ReactElement);
    expect(seen).toEqual({ params: {}, search: {}, data: undefined });
  });

  it('marks the component for the renderer and the static generator', () => {
    const Static = definePage('/', { component: () => null });
    const Loaded = definePage('/x', { loader: () => 1, component: () => null });
    const Searched = definePage('/y', { search, component: () => null });
    expect(typedPageInfo(Static)).toEqual({ pattern: '/', search: undefined, hasLoader: false });
    expect(typedPageInfo(Loaded)?.hasLoader).toBe(true);
    expect(typedPageInfo(Searched)?.search).toBe(search);
    expect(typedPageInfo(() => null)).toBeUndefined();
    expect(typedPageInfo('nope')).toBeUndefined();
    // A loader page is async (rendered to completion on the server, never prerendered).
    expect(Loaded.constructor.name).toBe('AsyncFunction');
    expect(Static.constructor.name).toBe('Function');
  });

  it('in the browser, reads the URL when the route props carry no search params', () => {
    vi.stubGlobal('window', { location: { search: '?page=5&status=open&status=paid' } });
    let seen: unknown;
    const Page = definePage('/orders', { search, component: ({ search: s }) => { seen = s; return null; } });
    renderToString(Page({}) as ReactElement);
    expect(seen).toEqual({ page: 5, status: ['open', 'paid'], q: undefined });
  });

  it('refuses to run a loader in the browser', async () => {
    const Page = definePage('/orders', { loader: () => 1, component: () => null });
    vi.stubGlobal('window', { location: { search: '' } });
    vi.stubGlobal('process', undefined);
    const pending = Page({});
    vi.unstubAllGlobals();
    await expect(pending).rejects.toThrow(/loaders run on the server/);
  });
});
