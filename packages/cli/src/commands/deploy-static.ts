import { existsSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import { resolveRoutes, scanAppDir } from 'pledgestack-core';
import { findMiddlewareFile, type PledgeConfig } from 'pledgestack-shared';

/**
 * What of the app a static host leaves out: routes without a built page,
 * API routes and the middleware. One line each, relative to the project.
 */
export async function serverParts(config: PledgeConfig): Promise<string[]> {
  const site = join(config.rootDir, config.outDir, 'static');
  const pages = existsSync(site)
    ? (readdirSync(site, { recursive: true }) as string[]).map((f) => `/${f.replace(/\\/g, '/')}`).filter((f) => f.endsWith('.html')).map((f) => f.replace(/(\/index)?\.html$/, ''))
    : [];
  const name = (file: string) => relative(config.rootDir, file).replace(/\\/g, '/');
  const parts: string[] = [];
  const middleware = findMiddlewareFile(config, (file) => existsSync(join(config.rootDir, file)));
  if (middleware) parts.push(`${middleware}: middleware runs on the server, so what it protects would be open`);
  for (const route of resolveRoutes(await scanAppDir(join(config.rootDir, config.appDir)), config)) {
    if (route.isLayout || route.isNotFound) continue;
    if (route.mode === 'api') {
      parts.push(`${name(route.filePath)}: ${route.pattern} is an API route`);
      continue;
    }
    // `:id` is one part of the address, `*rest` any number of them.
    const address = new RegExp(`^${route.pattern.split('/').filter(Boolean).map((s) => (s.startsWith('*') ? '(?:/.+)?' : s.startsWith(':') ? '/[^/]+' : `/${s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`)).join('')}$`);
    if (!pages.some((page) => address.test(page))) parts.push(`${name(route.filePath)}: ${route.pattern} is rendered per request`);
  }
  return parts;
}

/** Throws when a static host would publish only part of the app. */
export async function refuseServerParts(config: PledgeConfig): Promise<void> {
  const parts = await serverParts(config);
  if (parts.length === 0) return;
  const shown = parts.slice(0, 10).map((p) => `    ${p}`).join('\n');
  throw new Error(
    `this app needs its server, and Cloudflare Pages and Netlify get only the static files:\n${shown}${parts.length > 10 ? `\n    … and ${parts.length - 10} more` : ''}\n` +
      '  Use `--target vercel`, or host it with `pledge deploy init --target docker` (or node, render, fly, helm), or add --force to publish the static pages alone.',
  );
}
