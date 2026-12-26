import { createElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { RouteMatch } from 'pledgestack-shared';
import { renderRSCStream } from './rsc-stream';
import { renderSSRStream } from './stream';

const match = {
  route: { filePath: '/app/page.tsx', pattern: '/late', loadingFilePath: '/app/loading.tsx', mode: 'ssr', runtime: 'node' },
  params: {},
  query: {},
} as unknown as RouteMatch;

const context = (page: () => unknown) => ({
  match,
  config: { rootDir: '/', appDir: 'app' },
  modules: new Map<string, unknown>([
    ['/app/page.tsx', { default: page }],
    ['/app/loading.tsx', { default: () => createElement('p', null, 'Loading') }],
  ]),
  routeTree: { routes: [], root: {} },
  searchParams: {},
}) as never;

afterEach(() => { vi.restoreAllMocks(); });

describe('an error after the first part of a streamed page', () => {
  it.each([['renderRSCStream', renderRSCStream], ['renderSSRStream', renderSSRStream]] as const)('%s says so in the log, with the route', async (_name, render) => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const late = async () => { await new Promise((r) => setTimeout(r, 20)); throw new Error('late failure'); };
    const html = await new Response(await render(context(late)) as string).text();
    expect(html).toContain('Loading');
    const lines = error.mock.calls.map((c) => c.map(String).join(' ')).filter((l) => l.includes('[pledgestack]'));
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/\/late failed after its first part was sent.*late failure/);
  });
});
