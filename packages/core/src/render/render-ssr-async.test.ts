import { createElement, type ReactNode } from 'react';
import { expect, it } from 'vitest';
import type { PledgeConfig, ResolvedRoute } from 'pledgestack-shared';
import { createRouter } from '../router/router';
import { renderSSR } from './server';

it('the static export waits for async layouts and components', async () => {
  const route = (filePath: string, isLayout: boolean) => ({ filePath, pattern: '/', mode: 'ssr', runtime: 'node', isLayout, isNotFound: false }) as ResolvedRoute;
  const routes = [route('/app/layout.tsx', true), route('/app/page.tsx', false)];
  const config = { rootDir: '/' } as PledgeConfig;
  const router = createRouter(routes, config);
  const Late = async () => 'late';
  const html = await renderSSR({
    config,
    match: router.match('/')!,
    tree: router.tree,
    modules: new Map<string, never>([
      ['/app/layout.tsx', { default: async ({ children }: { children: ReactNode }) => createElement('main', null, children) } as never],
      ['/app/page.tsx', { default: () => createElement(Late as never) } as never],
    ]),
  });
  expect(html).toMatch(/<main>late/);
});
