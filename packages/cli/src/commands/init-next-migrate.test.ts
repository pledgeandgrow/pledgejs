import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { migrateNextJsRoutes } from './init';

let dir = '';
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function project(parentName: string): string {
  // The parent folder name contains "api" on purpose (capital-site).
  dir = mkdtempSync(join(tmpdir(), 'pledge-init-'));
  const root = join(dir, parentName);
  const w = (rel: string, body: string) => {
    mkdirSync(join(root, rel, '..'), { recursive: true });
    writeFileSync(join(root, rel), body);
  };
  w('pages/index.tsx', 'export default function Home() { return null }');
  w('pages/about.tsx', 'export default function About() { return null }');
  w('pages/api/users.ts', 'export default function users() {} // USERS');
  w('pages/api/posts.ts', 'export default function posts() {} // POSTS');
  w('pages/api/index.ts', 'export default function root() {} // ROOT');
  w('pages/api/admin/stats.ts', 'export default function stats() {} // STATS');
  return root;
}

/** 2026-12-17 audit: API routes overwrote each other; "api" in the project path broke pages. */
describe('migrateNextJsRoutes', () => {
  it('gives every API file its own route.ts and leaves pages alone', async () => {
    const root = project('capital-site');
    await migrateNextJsRoutes(root);
    const read = (rel: string) => readFileSync(join(root, rel), 'utf-8');
    expect(read('app/api/users/route.ts')).toContain('USERS');
    expect(read('app/api/posts/route.ts')).toContain('POSTS');
    expect(read('app/api/route.ts')).toContain('ROOT');
    expect(read('app/api/admin/stats/route.ts')).toContain('STATS');
    expect(existsSync(join(root, 'app/page.tsx'))).toBe(true);
    expect(existsSync(join(root, 'app/about/page.tsx'))).toBe(true);
    expect(existsSync(join(root, 'app/route.ts'))).toBe(false);
  });
});
