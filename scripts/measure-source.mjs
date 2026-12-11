#!/usr/bin/env node
/**
 * Measure the size of the framework source (ROADMAP goal 32).
 *
 * Prints JSON:
 *   packages       number of directories under packages/ with a package.json
 *   sourceFiles    non-test .ts/.tsx files under packages/<pkg>/src
 *   sourceLoc      lines in those files
 *   testFiles      *.test.ts / *.test.tsx / *.spec.ts(x) files under packages/<pkg>/src
 *   publicExports  `export` declarations reachable from each package's
 *                  src/index.ts, following `export * from './x'` within the package
 *   perPackage     the same numbers per package
 *
 * Usage: node scripts/measure-source.mjs [repoRoot]
 */
import { readdirSync, readFileSync, statSync, existsSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';

const root = resolve(process.argv[2] ?? join(dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..'));
const pkgsDir = join(root, 'packages');

const isTest = (f) => /\.(test|spec)\.tsx?$/.test(f);
const isTs = (f) => /\.tsx?$/.test(f) && !f.endsWith('.d.ts');

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === 'dist') continue;
    const p = join(dir, name);
    const st = statSync(p);
    if (st.isDirectory()) walk(p, out);
    else out.push(p);
  }
  return out;
}

function resolveModule(fromFile, spec) {
  const base = resolve(dirname(fromFile), spec.replace(/\.js$/, ''));
  for (const c of [base + '.ts', base + '.tsx', join(base, 'index.ts'), join(base, 'index.tsx')]) {
    if (existsSync(c)) return c;
  }
  return null;
}

/** Count export declarations of a module, following local `export * from`. */
function countExports(file, seen = new Set()) {
  if (!file || seen.has(file)) return 0;
  seen.add(file);
  const src = readFileSync(file, 'utf-8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '');
  let n = 0;
  for (const line of src.split('\n')) {
    const t = line.trim();
    if (!t.startsWith('export ')) continue;
    const star = t.match(/^export \* from ['"](\.[^'"]+)['"]/);
    if (star) {
      n += countExports(resolveModule(file, star[1]), seen);
      continue;
    }
    const braces = t.match(/^export (?:type )?\{([^}]*)\}/);
    if (braces) {
      n += braces[1].split(',').map((s) => s.trim()).filter(Boolean).length;
      continue;
    }
    if (/^export (?:type )?\{/.test(t)) {
      // multi-line export list: count until the closing brace
      const start = src.indexOf(line);
      const end = src.indexOf('}', start);
      n += src.slice(src.indexOf('{', start) + 1, end).split(',').map((s) => s.trim()).filter(Boolean).length;
      continue;
    }
    n += 1;
  }
  return n;
}

const totals = { packages: 0, sourceFiles: 0, sourceLoc: 0, testFiles: 0, publicExports: 0 };
const perPackage = {};
for (const name of readdirSync(pkgsDir).sort()) {
  const dir = join(pkgsDir, name);
  if (!existsSync(join(dir, 'package.json'))) continue;
  totals.packages++;
  const src = join(dir, 'src');
  const p = { sourceFiles: 0, sourceLoc: 0, testFiles: 0, publicExports: 0 };
  if (existsSync(src)) {
    for (const f of walk(src)) {
      if (!isTs(f)) continue;
      if (isTest(f)) { p.testFiles++; continue; }
      p.sourceFiles++;
      p.sourceLoc += readFileSync(f, 'utf-8').split('\n').length;
    }
    const idx = [join(src, 'index.ts'), join(src, 'index.tsx')].find(existsSync);
    if (idx) p.publicExports = countExports(idx);
  }
  perPackage[name] = p;
  for (const k of Object.keys(p)) totals[k] += p[k];
}

console.log(JSON.stringify({ ...totals, perPackage }, null, 2));
