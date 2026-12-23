/** `pledge routes`: every address the app answers. */
import { existsSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { detectRouteConflicts, resolveRoutes, scanAppDir } from 'pledgestack-core';
import type { PledgeConfig } from 'pledgestack-shared';

export interface RouteRow {
  kind: 'page' | 'api' | 'layout';
  /** `/blog/[slug]`, as the folders are named. */
  path: string;
  /** API routes: the methods the file exports. */
  methods?: string[];
  params: string[];
  file: string;
}

const METHODS = ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'];

export async function listRoutes(config: PledgeConfig): Promise<{ routes: RouteRow[]; conflicts: string[] }> {
  const appDir = join(config.rootDir, config.appDir);
  if (!existsSync(appDir)) throw new Error(`There is no ${config.appDir}/ folder here. Run this in the root of a PledgeStack project.`);
  const resolved = resolveRoutes(await scanAppDir(appDir), config).filter((r) => !r.isNotFound);
  const routes = resolved.map((r): RouteRow => {
    const kind = r.isLayout ? 'layout' : r.mode === 'api' ? 'api' : 'page';
    const params = r.pattern.split('/').filter((s) => /^[:*]/.test(s)).map((s) => s.slice(1));
    const source = kind === 'api' ? readFileSync(r.filePath, 'utf8') : '';
    const exported = new Set([
      ...[...source.matchAll(/export\s+(?:async\s+)?(?:function\*?|const|let|var)\s+([A-Z]+)\b/g)].map((m) => m[1]),
      ...[...source.matchAll(/export\s*(?:const\s*)?\{([^}]*)\}/g)].flatMap((m) => m[1].split(',').map((s) => s.trim().split(/\s+as\s+|\s*:\s*/).pop() ?? '')),
    ]);
    return {
      kind,
      path: r.pattern.split('/').map((s) => (s[0] === ':' ? `[${s.slice(1)}]` : s[0] === '*' ? `[...${s.slice(1)}]` : s)).join('/') || '/',
      ...(kind === 'api' ? { methods: METHODS.filter((m) => exported.has(m)) } : {}),
      params,
      file: relative(config.rootDir, r.filePath).replaceAll('\\', '/'),
    };
  });
  const order = { page: 0, api: 1, layout: 2 };
  routes.sort((a, b) => order[a.kind] - order[b.kind] || a.path.localeCompare(b.path));
  return { routes, conflicts: detectRouteConflicts(resolved).map((c) => c.message) };
}

export function formatRoutes(routes: RouteRow[]): string[] {
  const width = Math.max(4, ...routes.map((r) => r.path.length)) + 2;
  const out: string[] = [];
  for (const [kind, title] of [['page', 'Pages'], ['api', 'API routes'], ['layout', 'Layouts']] as const) {
    const rows = routes.filter((r) => r.kind === kind);
    if (rows.length === 0) continue;
    out.push('', `  ${title} (${rows.length})`);
    for (const r of rows) out.push(`    ${r.path.padEnd(width)}${r.methods ? `${r.methods.join(' ') || '(no method exported)'}  ` : ''}${r.file}`);
  }
  return out.length ? [...out, ''] : ['', '  No pages yet: create app/page.tsx.', ''];
}

export async function routesCommand(config: PledgeConfig, options: { json?: boolean } = {}): Promise<number> {
  const { routes, conflicts } = await listRoutes(config);
  if (options.json) process.stdout.write(`${JSON.stringify({ routes, conflicts }, null, 2)}\n`);
  else {
    for (const line of formatRoutes(routes)) console.log(line);
    for (const conflict of conflicts) console.error(`  ⚠ ${conflict}`);
  }
  return 0;
}
