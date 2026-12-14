// @vitest-environment node
import { afterAll, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import type { PledgeConfig } from 'pledgestack-shared';
import { watchRouteTypes } from 'pledgestack-core';

/**
 * ROADMAP-2 goal 120: while `pledge dev` runs, adding `app/x/[id]/page.tsx`
 * regenerates the route types and a `<Link href="/x/42">` typechecks —
 * no restart. The project lives under packages/cli so `pledgestack-client`
 * (its built .d.ts) and React's types resolve like in an app.
 */
const cliDir = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const root = mkdtempSync(join(cliDir, '.route-types-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const page = 'export default function P() { return null; }\n';
mkdirSync(join(root, 'app'), { recursive: true });
writeFileSync(join(root, 'app', 'page.tsx'), page);
writeFileSync(join(root, 'links.tsx'), `import { Link } from 'pledgestack-client';\nexport const a = <Link href="/x/42">item</Link>;\n`);

const config = { rootDir: root, appDir: 'app', publicDir: 'public', outDir: '.pledge', defaultRuntime: 'node', rsc: false, tailwind: false, output: 'standalone' } as PledgeConfig;

function typecheck(): string[] {
  const program = ts.createProgram([join(root, 'links.tsx'), join(root, '.pledge', '__pledge_route_types.d.ts')], {
    strict: true, noEmit: true, skipLibCheck: true, jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler, target: ts.ScriptTarget.ES2022, types: [],
  });
  return ts.getPreEmitDiagnostics(program).map((d) => `${d.file ? d.file.fileName.split('/').pop() : ''}: ${ts.flattenDiagnosticMessageText(d.messageText, '\n')}`);
}

describe('typed routes in dev (goal 120)', () => {
  it('regenerates route types on add and rename, and <Link> typechecks against them', async () => {
    const writes: string[] = [];
    let wake: (() => void) | null = null;
    const nextWrite = () => new Promise<void>((ok, fail) => {
      const t = setTimeout(() => fail(new Error('route types were not regenerated')), 10_000);
      wake = () => { clearTimeout(t); ok(); };
    });
    const w = watchRouteTypes(config, { debounceMs: 50, onWrite: (p) => { writes.push(p); wake?.(); } });
    try {
      await w.ready;
      expect(writes).toHaveLength(1);
      const before = typecheck();
      // Before the page exists, the href is not a route: a type error at the <Link>.
      expect(before).toEqual(["links.tsx: Type 'string' is not assignable to type 'never'."]);

      let written = nextWrite();
      mkdirSync(join(root, 'app', 'x', '[id]'), { recursive: true });
      writeFileSync(join(root, 'app', 'x', '[id]', 'page.tsx'), page);
      await written;
      expect(typecheck()).toEqual([]);

      written = nextWrite();
      renameSync(join(root, 'app', 'x'), join(root, 'app', 'items'));
      await written;
      expect(typecheck()).toEqual(["links.tsx: Type 'string' is not assignable to type 'never'."]);
    } finally {
      w.close();
    }
  }, 60_000);
});
