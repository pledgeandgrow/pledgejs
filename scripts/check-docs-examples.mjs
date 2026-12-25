#!/usr/bin/env node
/**
 * Docs examples are tested (ROADMAP-2 goal 198). Every code block in the
 * guides compiles and runs:
 *
 * - ts/tsx/js blocks are type-checked against the workspace sources (the
 *   root tsconfig's paths), then bundled and executed in a child process.
 *   Fragments may omit imports of framework exports: the checker adds them
 *   (AUTO_IMPORTS). Anything else a fragment needs goes in a hidden setup
 *   comment right before the block:
 *
 *       <!-- docs-example-setup
 *       const auditLog = createAuditLog({ sinks: [] });
 *       -->
 *
 *   A block that cannot run here (needs Redis, a browser, a network) is
 *   marked `<!-- docs-example: compile-only — <reason> -->`; it is still
 *   type-checked. `<!-- docs-example: skip — <reason> -->` skips it (shown
 *   in the output, so skips stay visible).
 * - The tutorial (docs/tutorial/): every code and shell block carries a
 *   `<!-- tutorial: run | serve | write <path> | replace <path> | excerpt <path> -->`
 *   directive, and scripts/tutorial-e2e.mjs applies them to a fresh app,
 *   builds it and drives it (ROADMAP goal 90). Here its shell blocks get
 *   the same command checks as every other doc; its code blocks are
 *   type-checked as part of that app, not as standalone fragments.
 * - sh/bash blocks: every `pledge <command>` exists, every
 *   `--template <name>` is a real starter, every `pnpm <script>` and
 *   `node scripts/<file>` exists.
 *
 *   node scripts/check-docs-examples.mjs           # all docs
 *   node scripts/check-docs-examples.mjs --list    # list the blocks found
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const requireCjs = createRequire(join(ROOT, 'packages/cli/package.json'));

/** The documents whose examples are tested. */
export function docFiles() {
  const dirs = ['docs/guides', 'docs/deploy', 'docs/tutorial'];
  const files = ['README.md', 'docs/security.md', 'docs/ops-hardening.md'];
  for (const d of dirs) for (const f of readdirSync(join(ROOT, d))) if (f.endsWith('.md')) files.push(`${d}/${f}`);
  return files;
}

/** Framework exports a fragment may use without importing them. */
const AUTO_IMPORTS = {
  pledgestack: ['defineConfig'],
  'pledgestack/kit': ['defineSchema', 'f', 'definePermissions', 'action', 'createAuditLog', 'openSqlite', 'createQueue', 'runMigrations', 'tableParams', 'loadTable', 'Money', 'createRepository', 'tenantScope'],
  'pledgestack/secret': ['secret', 'secretFromEnv', 'rotatingSecret'],
  'pledgestack-auth': ['SessionManager', 'createSessionManager', 'createSecurityStore', 'INCREMENT_LUA', 'InMemorySecurityStore', 'revokeAllSessions'],
  'pledgestack-server': ['startNodeServer', 'initTracing', 'onShutdown'],
};

const CODE = new Set(['ts', 'tsx', 'typescript', 'js', 'mjs', 'javascript']);
const SHELL = new Set(['sh', 'bash', 'shell', 'console']);

/** Fenced blocks with their language, 1-based line and the directives before them. */
export function extractBlocks(file, text) {
  const lines = text.split(/\r?\n/);
  const blocks = [];
  for (let i = 0; i < lines.length; i++) {
    const open = /^(\s*)```([\w-]*)\s*$/.exec(lines[i]);
    if (!open) continue;
    const lang = open[2].toLowerCase();
    let j = i + 1;
    while (j < lines.length && !/^\s*```\s*$/.test(lines[j])) j++;
    const code = lines.slice(i + 1, j).join('\n');
    // Directives: HTML comments directly above (blank lines allowed).
    let k = i - 1;
    while (k >= 0 && lines[k].trim() === '') k--;
    let setup = '';
    let mode = 'run';
    let reason = '';
    let tutorial = null;
    while (k >= 0 && lines[k].trim().endsWith('-->')) {
      let s = k;
      while (s >= 0 && !lines[s].includes('<!--')) s--;
      const comment = lines.slice(s, k + 1).join('\n');
      const m = /<!--\s*docs-example-setup\s*\n?([\s\S]*?)-->/.exec(comment);
      const d = /<!--\s*docs-example:\s*(compile-only|skip)\s*(?:[—-]\s*(.*?))?\s*-->/.exec(comment);
      const t = /<!--\s*tutorial:\s*(run|serve|write|replace|excerpt|expect-output)(?:\s+(\S+))?\s*-->/.exec(comment);
      if (m) setup = m[1];
      else if (d) { mode = d[1]; reason = d[2] ?? ''; }
      else if (t) tutorial = { kind: t[1], path: t[2] ?? null };
      else break;
      k = s - 1;
      while (k >= 0 && lines[k].trim() === '') k--;
    }
    blocks.push({ file, line: i + 1, lang, code, setup, mode, reason, tutorial });
    i = j;
  }
  return blocks;
}

/** Adds imports for framework exports the fragment uses but does not declare. */
export function withAutoImports(source) {
  const declared = new Set();
  for (const m of source.matchAll(/\bimport\s+(?:type\s+)?\{([^}]*)\}/g)) for (const n of m[1].split(',')) declared.add(n.trim().split(/\s+as\s+/).pop());
  for (const m of source.matchAll(/\b(?:const|let|var|function|class)\s+([A-Za-z_$][\w$]*)/g)) declared.add(m[1]);
  const body = source.replace(/\/\/.*$/gm, '').replace(/'(?:[^'\\\n]|\\.)*'|"(?:[^"\\\n]|\\.)*"/g, '""');
  const imports = [];
  for (const [mod, names] of Object.entries(AUTO_IMPORTS)) {
    const used = names.filter((n) => !declared.has(n) && new RegExp(`(?<![.\\w$])${n.replace('$', '\\$')}(?![\\w$])`).test(body));
    if (used.length) imports.push(`import { ${used.join(', ')} } from '${mod}';`);
  }
  return imports.length ? `${imports.join('\n')}\n${source}` : source;
}

function tsPaths() {
  const ts = requireCjs('typescript');
  const cfg = ts.readConfigFile(join(ROOT, 'tsconfig.json'), ts.sys.readFile).config;
  return { ts, options: cfg.compilerOptions };
}

/** Type-checks the example files; returns diagnostics as `file:line message`. */
function typecheck(entries, outDir) {
  const { ts, options: raw } = tsPaths();
  const { options } = ts.convertCompilerOptionsFromJson({
    ...raw,
    noEmit: true, declaration: false, declarationMap: false, sourceMap: false,
    noUnusedLocals: false, noUnusedParameters: false, baseUrl: ROOT,
  }, ROOT);
  const program = ts.createProgram(entries.map((e) => e.path), options);
  const out = [];
  const exampleFiles = new Set(entries.map((e) => resolve(e.path)));
  for (const d of ts.getPreEmitDiagnostics(program)) {
    if (!d.file || !exampleFiles.has(resolve(d.file.fileName))) continue;
    const e = entries.find((x) => resolve(x.path) === resolve(d.file.fileName));
    const { line } = d.file.getLineAndCharacterOfPosition(d.start ?? 0);
    const docLine = line >= e.offset ? e.block.line + 1 + (line - e.offset) : e.block.line;
    out.push(`${e.block.file}:${docLine} ${ts.flattenDiagnosticMessageText(d.messageText, '\n')}`);
  }
  void outDir;
  return out;
}

/**
 * Links every workspace package into `<work>/node_modules`, so a bundled
 * example imports the built packages (their `exports` → dist) exactly as an
 * app does. Needs `pnpm build:packages`.
 */
function linkWorkspace(work) {
  const nm = join(work, 'node_modules');
  for (const p of readdirSync(join(ROOT, 'packages'))) {
    const pkgJson = join(ROOT, 'packages', p, 'package.json');
    if (!existsSync(pkgJson)) continue;
    const { name } = JSON.parse(readFileSync(pkgJson, 'utf8'));
    if (!name) continue;
    const at = join(nm, name);
    mkdirSync(dirname(at), { recursive: true });
    if (!existsSync(at)) symlinkSync(join(ROOT, 'packages', p), at, 'junction');
  }
  for (const dep of ['react', 'react-dom']) {
    const at = join(nm, dep);
    if (!existsSync(at)) symlinkSync(realpathSync(join(ROOT, 'packages/kit/node_modules', dep)), at, 'junction');
  }
}

async function bundleAndRun(entry) {
  const { build } = await import(pathToFileURL(requireCjs.resolve('esbuild')).href);
  const outfile = entry.path.replace(/\.tsx?$/, '.run.mjs');
  try {
    await build({
      entryPoints: [entry.path], outfile, bundle: true, packages: 'external', format: 'esm', platform: 'node', target: 'node22',
      logLevel: 'silent', jsx: 'automatic',
    });
  } catch (e) {
    return `bundle failed: ${(e.errors ?? []).map((x) => x.text).join('; ') || e.message}`;
  }
  const r = spawnSync(process.execPath, [outfile], {
    cwd: dirname(outfile), encoding: 'utf8', timeout: 30_000,
    env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, NODE_ENV: 'test', PLEDGE_SESSION_SECRET: 'docs-example-secret-docs-example-secret-0123', PLEDGE_SECRET: 'docs-example-secret-docs-example-secret-0123' },
  });
  if (r.status !== 0) return `exited ${r.status ?? r.signal}: ${(r.stderr || r.stdout || '').trim().split('\n').slice(-6).join('\n')}`;
  return null;
}

/** Shell blocks: commands, starters, scripts and files exist. */
async function checkShell(block, commandNames, templates, scripts) {
  const problems = [];
  for (const raw of block.code.split('\n')) {
    const line = raw.replace(/\s#.*$/, '').trim();
    if (!line || line.startsWith('#')) continue;
    for (const m of line.matchAll(/(?:^|[\s;&|])(?:npx\s+)?pledge\s+([a-z][a-z-]*)/g)) {
      if (!commandNames.includes(m[1])) problems.push(`\`pledge ${m[1]}\` is not a pledge command`);
    }
    for (const m of line.matchAll(/--template\s+([\w-]+)/g)) if (!templates.includes(m[1])) problems.push(`starter "${m[1]}" does not exist`);
    for (const m of raw.matchAll(/#\s*or:\s*([\w, -]+)/g)) for (const t of m[1].split(',').map((s) => s.trim()).filter(Boolean)) if (!templates.includes(t)) problems.push(`starter "${t}" does not exist`);
    for (const m of line.matchAll(/(?:^|[\s;&|])pnpm\s+(?!install\b|add\b|exec\b|dlx\b|run\b|--filter\b|-r\b|i\b)([\w:-]+)/g)) {
      if (!scripts[m[1]]) problems.push(`\`pnpm ${m[1]}\` is not a root package.json script`);
    }
    for (const m of line.matchAll(/(?:^|[\s;&|])node\s+(scripts\/[\w./-]+)/g)) if (!existsSync(join(ROOT, m[1]))) problems.push(`${m[1]} does not exist`);
  }
  return problems.map((p) => `${block.file}:${block.line} ${p}`);
}

async function main() {
  const list = process.argv.includes('--list');
  const blocks = docFiles().flatMap((f) => extractBlocks(f, readFileSync(join(ROOT, f), 'utf8')));
  const code = blocks.filter((b) => CODE.has(b.lang));
  const shell = blocks.filter((b) => SHELL.has(b.lang));
  if (list) {
    for (const b of [...code, ...shell]) console.log(`${b.file}:${b.line} ${b.lang} ${b.tutorial ? `tutorial: ${b.tutorial.kind}${b.tutorial.path ? ` ${b.tutorial.path}` : ''}` : b.mode}${b.reason ? ` (${b.reason})` : ''}`);
    return 0;
  }

  const failures = [];
  // Tutorial blocks are applied to a real app by scripts/tutorial-e2e.mjs.
  for (const b of blocks.filter((x) => x.file.startsWith('docs/tutorial/') && (CODE.has(x.lang) || SHELL.has(x.lang)))) {
    if (!b.tutorial) failures.push(`${b.file}:${b.line} a tutorial block needs a <!-- tutorial: … --> directive (scripts/tutorial-e2e.mjs runs it)`);
    else if (['write', 'replace', 'excerpt'].includes(b.tutorial.kind) && !b.tutorial.path) failures.push(`${b.file}:${b.line} tutorial: ${b.tutorial.kind} needs a file path`);
    else if (CODE.has(b.lang)) console.log(`  ✓ ${b.file}:${b.line} ${b.tutorial.kind} ${b.tutorial.path}: checked by scripts/tutorial-e2e.mjs`);
  }
  const work = join(ROOT, 'node_modules/.cache/docs-examples');
  // (under node_modules: ignored by git, linters and the workspace typecheck)
  rmSync(work, { recursive: true, force: true });
  mkdirSync(work, { recursive: true });
  const entries = [];
  for (const b of code) {
    if (b.tutorial) continue;
    if (b.mode === 'skip') {
      console.log(`  - ${b.file}:${b.line} skipped: ${b.reason || 'no reason given'}`);
      if (!b.reason) failures.push(`${b.file}:${b.line} a skipped example must give a reason`);
      continue;
    }
    const name = `${b.file.replace(/[^\w]+/g, '_')}_${b.line}.${b.lang === 'tsx' ? 'tsx' : 'ts'}`;
    const head = withAutoImports(`${b.setup}\n${b.code}`).split('\n');
    const codeLines = b.code.split('\n').length;
    const offset = head.length - codeLines;
    const source = `${head.join('\n')}\nexport {};\n`;
    const path = join(work, name);
    writeFileSync(path, source);
    entries.push({ block: b, path, offset });
  }

  linkWorkspace(work);
  console.log(`Type-checking ${entries.length} example(s) from ${docFiles().length} documents…`);
  failures.push(...typecheck(entries, work));

  for (const e of entries) {
    if (e.block.mode !== 'run') {
      console.log(`  ✓ ${e.block.file}:${e.block.line} compiles (compile-only: ${e.block.reason || 'no reason given'})`);
      if (!e.block.reason) failures.push(`${e.block.file}:${e.block.line} a compile-only example must give a reason`);
      continue;
    }
    const err = await bundleAndRun(e);
    if (err) failures.push(`${e.block.file}:${e.block.line} ${err}`);
    else console.log(`  ✓ ${e.block.file}:${e.block.line} compiles and runs`);
  }

  const { build } = await import(pathToFileURL(requireCjs.resolve('esbuild')).href);
  const help = await build({ entryPoints: [join(ROOT, 'packages/cli/src/help.ts')], bundle: true, format: 'esm', platform: 'node', write: false, logLevel: 'silent' });
  const helpFile = join(work, 'help.mjs');
  writeFileSync(helpFile, help.outputFiles[0].text);
  const { COMMAND_NAMES } = await import(pathToFileURL(helpFile).href);
  const templates = readdirSync(join(ROOT, 'packages/create-pledge-app/templates'));
  const scripts = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).scripts ?? {};
  for (const b of shell) {
    const problems = await checkShell(b, COMMAND_NAMES, templates, scripts);
    failures.push(...problems);
    if (!problems.length) console.log(`  ✓ ${b.file}:${b.line} commands exist`);
  }
  rmSync(work, { recursive: true, force: true });

  if (failures.length) {
    console.error(`\n✗ ${failures.length} docs example problem(s):`);
    for (const f of failures) console.error(`  ${f}`);
    return 1;
  }
  console.log(`\n✓ ${entries.length} code example(s) and ${shell.length} shell block(s) in the docs check out`);
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().then((c) => process.exit(c), (e) => {
    console.error(`✗ ${e instanceof Error ? e.stack : e}`);
    process.exit(1);
  });
}
void relative;
