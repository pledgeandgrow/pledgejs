import { readFile, writeFile, readdir, stat } from 'node:fs/promises';
import { join, extname } from 'node:path';

export interface CodemodOptions {
  /** Transform name */
  name: string;
  /** File or directory to transform */
  path: string;
  /** Dry run (default: false) */
  dryRun?: boolean;
}

export interface CodemodTransform {
  name: string;
  description: string;
  transform: (source: string, filePath: string) => { code: string; changes: number };
}

/**
 * Index just past a JS value starting at `start`: stops at a `,` or an
 * unmatched closer at depth 0, skipping over strings and nested brackets.
 */
function scanValueEnd(code: string, start: number): number {
  let depth = 0;
  let quote: string | null = null;
  let i = start;
  for (; i < code.length; i++) {
    const ch = code[i];
    if (quote) {
      if (ch === '\\') i++;
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') quote = ch;
    else if (ch === '{' || ch === '[' || ch === '(') depth++;
    else if (ch === '}' || ch === ']' || ch === ')') {
      if (depth === 0) break;
      depth--;
    } else if (ch === ',' && depth === 0) break;
  }
  return i;
}

export const REGISTERED_CODEMODS: CodemodTransform[] = [
  {
    name: 'pledgejs-to-pledgestack',
    description: 'Rename PledgeJS references to PledgeStack',
    transform: (source) => {
      let changes = 0;
      let code = source;
      code = code.replace(/PledgeJS/g, () => { changes++; return 'PledgeStack'; });
      code = code.replace(/pledgejs/g, () => { changes++; return 'pledgestack'; });
      return { code, changes };
    },
  },
  {
    name: 'next-to-pledge',
    description: 'Migrate Next.js imports to the matching PledgeStack entry points',
    transform: (source) => {
      let changes = 0;
      let code = source;
      // Default imports whose PledgeStack equivalent is a named export.
      code = code.replace(/import\s+(Link|Image)\s+from\s+(['"])next\/(link|image)\2/g, (_m, name: string, q: string, mod: string) => {
        changes++;
        return `import { ${name} } from ${q}pledgestack/${mod === 'link' ? 'client' : 'image'}${q}`;
      });
      const targets: Array<[RegExp, string]> = [
        [/from (['"])next\/(?:navigation|router|link)\1/g, 'pledgestack/client'],
        [/from (['"])next\/image\1/g, 'pledgestack/image'],
        [/from (['"])next\/font(?:\/google|\/local)?\1/g, 'pledgestack/font'],
        [/from (['"])next\/(?:server|headers|cookies)\1/g, 'pledgestack/server'],
      ];
      for (const [re, target] of targets) {
        code = code.replace(re, (_m, q: string) => { changes++; return `from ${q}${target}${q}`; });
      }
      return { code, changes };
    },
  },
  {
    name: 'api-routes-to-route-handlers',
    description: 'Convert Next.js API routes to PledgeStack route handlers',
    transform: (source) => {
      let changes = 0;
      let code = source;
      code = code.replace(/export default (async )?function handler\(/g, () => { changes++; return 'export async function GET('; });
      code = code.replace(/req\.query/g, () => { changes++; return 'req.searchParams'; });
      code = code.replace(/req\.body/g, () => { changes++; return 'await req.json()'; });
      return { code, changes };
    },
  },
  {
    name: 'get-server-side-props-to-server-component',
    description: 'Convert getServerSideProps to server component data fetching',
    transform: (source) => {
      let changes = 0;
      let code = source;

      // Remove getServerSideProps export and extract its body
      code = code.replace(
        /export\s+async\s+function\s+getServerSideProps\s*\(\s*(?:context|ctx)\s*(?::[^)]*)?\)\s*\{([\s\S]*?)\n\}/g,
        (_match, body) => {
          changes++;
          // Convert context.params to params prop
          const converted = body
            .replace(/context\.params/g, 'params')
            .replace(/ctx\.params/g, 'params')
            .replace(/context\.req\.headers/g, 'headers')
            .replace(/ctx\.req\.headers/g, 'headers')
            .replace(/context\.query/g, 'searchParams')
            .replace(/ctx\.query/g, 'searchParams');
          return `// TODO: Move data fetching into the component body (server component)
// Converted from getServerSideProps:
async function fetchData(params: Record<string, string>, searchParams: Record<string, string>) {
${converted}
}`;
        },
      );

      // No directive is added: pages are server components by default.

      return { code, changes };
    },
  },
  {
    name: 'get-static-props-to-generate-static-params',
    description: 'Convert getStaticProps to generateStaticParams + server component',
    transform: (source) => {
      let changes = 0;
      let code = source;

      // getStaticPaths → generateStaticParams: return the `paths` entries'
      // params (fallback has no equivalent; unmatched params render on demand).
      code = code.replace(
        /export\s+async\s+function\s+getStaticPaths\s*\(\s*\)\s*\{([\s\S]*?)\n\}/g,
        (match, body: string) => {
          const at = /paths\s*:\s*/.exec(body);
          if (!at) return match;
          const start = at.index + at[0].length;
          const end = scanValueEnd(body, start);
          changes++;
          return `export async function generateStaticParams() {
  return ${body.slice(start, end).trim()}.map((p) => p.params);
}`;
        },
      );

      // getStaticProps → a plain data function the page calls; the body is
      // kept (deleting user code is never an acceptable codemod outcome).
      code = code.replace(/export\s+async\s+function\s+getStaticProps\s*\(/g, () => {
        changes++;
        return '// TODO(pledge codemod): call this from the page (a server component) instead of getStaticProps.\nasync function getStaticData(';
      });

      return { code, changes };
    },
  },
  {
    name: 'next-image-to-img',
    description: 'Convert next/image Image component to native img',
    transform: (source) => {
      let changes = 0;
      let code = source;

      // Replace import
      code = code.replace(/import\s+Image\s+from\s+['"]next\/image['"];?/g, () => {
        changes++;
        return '';
      });
      code = code.replace(/import\s+\{\s*Image\s*\}\s+from\s+['"]next\/image['"];?/g, () => {
        changes++;
        return '';
      });

      // Replace <Image> with <img>
      code = code.replace(/<Image\s+/g, () => { changes++; return '<img '; });
      code = code.replace(/<\/Image>/g, () => { changes++; return '</img>'; });

      // Remove next/image specific props
      code = code.replace(/\s+priority(?=\s|>)/g, () => { changes++; return ''; });
      code = code.replace(/\s+placeholder="[^"]*"(?=\s|>)/g, () => { changes++; return ''; });
      code = code.replace(/\s+blurDataURL="[^"]*"(?=\s|>)/g, () => { changes++; return ''; });
      code = code.replace(/\s+fill(?=\s|>)/g, () => { changes++; return ''; });
      code = code.replace(/\s+sizes="[^"]*"(?=\s|>)/g, () => { changes++; return ''; });

      // Convert width/height to style
      code = code.replace(
        /<img\s+([^>]*?)width=\{(\d+)\}\s+height=\{(\d+)\}([^>]*?)>/g,
        (_m, before, w, h, after) => {
          changes++;
          return `<img ${before}style={{ width: ${w}, height: ${h} }}${after}>`;
        },
      );

      return { code, changes };
    },
  },
  {
    name: 'next-router-to-pledge-router',
    description: 'Convert next/router and next/navigation to pledgestack/client',
    transform: (source) => {
      let changes = 0;
      let code = source;

      // Import conversions
      code = code.replace(/from\s+['"]next\/router['"]/g, () => { changes++; return "from 'pledgestack/client'"; });
      code = code.replace(/from\s+['"]next\/navigation['"]/g, () => { changes++; return "from 'pledgestack/client'"; });

      // useRouter usage
      code = code.replace(/const\s+router\s*=\s*useRouter\(\)/g, () => { changes++; return 'const router = useRouter()'; });

      // router.push → router.navigate
      code = code.replace(/router\.push\(/g, () => { changes++; return 'router.navigate('; });

      // router.replace → router.replace (same in PledgeStack)
      // router.back → router.back (same)
      // router.reload → router.reload (same)

      // usePathname, useSearchParams, useParams
      code = code.replace(/usePathname\(\)/g, () => { changes++; return 'usePathname()'; });
      code = code.replace(/useSearchParams\(\)/g, () => { changes++; return 'useSearchParams()'; });
      code = code.replace(/useParams\(\)/g, () => { changes++; return 'useParams()'; });

      // Link import
      code = code.replace(/import\s+Link\s+from\s+['"]next\/link['"]/g, () => {
        changes++;
        return "import { Link } from 'pledgestack/client'";
      });

      // <Link href> stays the same but needs the import change
      // next/font → pledgestack/font
      code = code.replace(/from\s+['"]next\/font\/google['"]/g, () => { changes++; return "from 'pledgestack/font'"; });
      code = code.replace(/from\s+['"]next\/font\/local['"]/g, () => { changes++; return "from 'pledgestack/font'"; });

      // next/headers, next/cookies → pledgestack/server (headers(), cookies())
      code = code.replace(/from\s+['"]next\/(?:headers|cookies)['"]/g, () => { changes++; return "from 'pledgestack/server'"; });

      // next/server → pledgestack/server
      code = code.replace(/from\s+['"]next\/server['"]/g, () => { changes++; return "from 'pledgestack/server'"; });

      return { code, changes };
    },
  },
  {
    name: 'metadata-api-to-pledge',
    description: 'Convert Next.js metadata export to PledgeStack generateMetadata',
    transform: (source) => {
      let changes = 0;
      let code = source;

      // Convert static metadata export to generateMetadata function
      code = code.replace(
        /export\s+const\s+metadata\s*[:=]\s*\{([\s\S]*?)\};/g,
        (_match, metadataBody) => {
          changes++;
          return `export function generateMetadata() {
  return {${metadataBody}};
}`;
        },
      );

      // Convert viewport export
      code = code.replace(
        /export\s+const\s+viewport\s*[:=]\s*\{([\s\S]*?)\};/g,
        (_match, viewportBody) => {
          changes++;
          return `export function generateViewport() {
  return {${viewportBody}};
}`;
        },
      );

      return { code, changes };
    },
  },
  {
    name: 'next-dynamic-to-lazy',
    description: 'Convert next/dynamic to React.lazy with Suspense',
    transform: (source) => {
      let changes = 0;
      let code = source;

      code = code.replace(/import\s+dynamic\s+from\s+['"]next\/dynamic['"]/g, () => {
        changes++;
        return "import { lazy } from 'react'";
      });

      // dynamic(() => import('x')[, { ssr: false, ... }]) → lazy(() => import('x')).
      // Render it inside <Suspense>; `ssr: false` has no lazy() equivalent.
      code = code.replace(
        /dynamic\(\s*\(\)\s*=>\s*import\((['"])([^'"]+)\1\)\s*(?:,\s*\{[^}]*\}\s*)?\)/g,
        (_m, q: string, importPath: string) => {
          changes++;
          return `lazy(() => import(${q}${importPath}${q}))`;
        },
      );

      return { code, changes };
    },
  },
  {
    name: 'remove-next-specific',
    description: 'Remove Next.js-specific files and patterns (_document, _app, getInitialProps)',
    transform: (source) => {
      let changes = 0;
      let code = source;

      // Remove getInitialProps
      code = code.replace(
        /(?:Page|Component)\.getInitialProps\s*=\s*async\s+function\s*\([^)]*\)\s*\{[\s\S]*?\n\}/g,
        () => {
          changes++;
          return '// TODO: Convert getInitialProps to server component data fetching';
        },
      );

      // Remove next/head usage (replaced by head.tsx in PledgeStack)
      code = code.replace(/import\s+Head\s+from\s+['"]next\/head['"]/g, () => {
        changes++;
        return '// Head is handled by app/head.tsx in PledgeStack';
      });
      code = code.replace(/<Head>/g, () => { changes++; return '<>'; });
      code = code.replace(/<\/Head>/g, () => { changes++; return '</>'; });

      // Remove next/script
      code = code.replace(/import\s+Script\s+from\s+['"]next\/script['"]/g, () => {
        changes++;
        return '// Use native <script> tags in PledgeStack';
      });
      code = code.replace(/<Script\s+/g, () => { changes++; return '<script '; });
      code = code.replace(/<\/Script>/g, () => { changes++; return '</script>'; });

      return { code, changes };
    },
  },
];

/**
 * Removes an object property written on its own line(s): `<indent>key: value,`.
 * The value is scanned with bracket/string awareness so multi-line objects and
 * braces inside strings are handled. `keep(value)` can veto a removal.
 * Inline properties (`{ a: 1, key: 2 }`) are left alone.
 */
function removeConfigProperty(code: string, key: string, keep: (value: string) => boolean = () => false): { code: string; changes: number } {
  const re = new RegExp(`^[ \\t]*${key}\\s*:\\s*`, 'gm');
  let changes = 0;
  let out = '';
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(code)) !== null) {
    if (m.index < last) continue;
    const i = scanValueEnd(code, m.index + m[0].length);
    const value = code.slice(m.index + m[0].length, i).trim();
    if (keep(value)) continue;
    let end = i;
    if (code[end] === ',') end++;
    // Swallow the rest of the line (trailing spaces and the newline).
    while (end < code.length && (code[end] === ' ' || code[end] === '\t')) end++;
    if (code[end] === '\r') end++;
    if (code[end] === '\n') end++;
    out += code.slice(last, m.index);
    last = end;
    re.lastIndex = end;
    changes++;
  }
  return { code: out + code.slice(last), changes };
}

const REMOVED_BUNDLERS = ['rollup', 'turbopack', 'rsbuild', 'webpack'];
const UNPORTED_FRAMEWORKS = ['vue', 'solid', 'svelte'];
const stringLiteral = (value: string): string | null => {
  const m = /^(['"`])([^'"`]*)\1$/.exec(value);
  return m ? m[2] : null;
};

/**
 * Breaking-change codemods `pledge upgrade` applies automatically. Each one
 * is scoped to `pledge.config.*` (never user source — the Next.js migration
 * codemods above stay behind the explicit `pledge codemod`) and runs when the
 * upgrade crosses `introducedIn`.
 */
export const UPGRADE_CODEMODS: ReadonlyArray<{ name: string; introducedIn: string }> = [
  { name: 'react-only-config', introducedIn: '0.3.0' },
];

/** The config files upgrade codemods may touch (mirrors config-loader.ts). */
export const UPGRADE_CODEMOD_FILES = [
  'pledge.config.ts',
  'pledge.config.js',
  'pledge.config.mjs',
  'pledge.config.development.ts',
  'pledge.config.production.ts',
  'pledge.config.test.ts',
];

REGISTERED_CODEMODS.push({
  name: 'react-only-config',
  description: "Remove config keys dropped by the React-only shrink (cargo, framework: 'pledge', removed bundlers)",
  transform: (source) => {
    let changes = 0;
    let code = source;
    const eol = source.includes('\r\n') ? '\r\n' : '\n';
    const apply = (r: { code: string; changes: number }) => {
      code = r.code;
      changes += r.changes;
    };
    // PSX / Rust backend mode is gone — no replacement key.
    apply(removeConfigProperty(code, 'cargo'));
    // React is the default and only renderer; 'pledge' (PSX) can simply go.
    apply(removeConfigProperty(code, 'framework', (v) => stringLiteral(v) !== 'pledge'));
    // Removed bundler adapters: drop the key so the default (pledgepack) applies.
    apply(removeConfigProperty(code, 'bundler', (v) => !REMOVED_BUNDLERS.includes(stringLiteral(v) ?? '')));
    // Vue/Solid/Svelte apps need a port, not a rewrite: flag it, change nothing else.
    // (Lookbehind keeps it idempotent: an already-flagged line is skipped.)
    const unported = new RegExp(`(?<!TODO\\(pledge upgrade\\)[^\\n]*\\n)^([ \\t]*)(framework\\s*:\\s*(['"\`])(${UNPORTED_FRAMEWORKS.join('|')})\\3)`, 'gm');
    code = code.replace(unported, (_m, indent: string, prop: string, _q, fw: string) => {
      changes++;
      return `${indent}// TODO(pledge upgrade): '${fw}' is not supported since 0.3 (React only) — port to React or stay on 0.2.x.${eol}${indent}${prop}`;
    });
    return { code, changes };
  },
});

/** The npm names `bundler: 'vite'` resolved to (ROADMAP-2 goal 115). */
export const VITE_BUNDLER_PACKAGES = ['pledgestack-bundler-vite', '@pledgestack/bundler-vite'];

/**
 * ROADMAP-2 goal 115: `bundler: 'vite'` ends on 2027-06-30 (ROADMAP goal
 * 29). In `pledge.config.*` it drops `bundler: 'vite'` (PledgePack is the
 * default), and in any file it removes imports of the Vite adapter package.
 * `retireViteInPackageJson` does the same for package.json.
 */
REGISTERED_CODEMODS.push({
  name: 'retire-vite',
  description: "Remove bundler: 'vite' and the Vite adapter (supported until 2027-06-30); PledgePack becomes the bundler",
  transform: (source, file) => {
    let code = source;
    let changes = 0;
    if (/(^|[\\/])pledge\.config(\.[\w-]+)?\.[cm]?[jt]s$/.test(file)) {
      const r = removeConfigProperty(code, 'bundler', (v) => stringLiteral(v) !== 'vite');
      code = r.code;
      changes += r.changes;
    }
    const pkgs = VITE_BUNDLER_PACKAGES.map((p) => p.replace(/[/@-]/g, '\\$&')).join('|');
    const importLine = new RegExp(`^[ \\t]*import\\s+(?:[^'"\`;]*?\\s+from\\s+)?(['"\`])(?:${pkgs})\\1\\s*;?[ \\t]*\\r?\\n?`, 'gm');
    code = code.replace(importLine, () => {
      changes++;
      return '';
    });
    return { code, changes };
  },
});

/**
 * Removes the Vite adapter from a package.json text (any dependency
 * section). Returns the new text and how many entries went.
 */
export function retireViteInPackageJson(text: string): { code: string; changes: number } {
  const pkg = JSON.parse(text) as Record<string, unknown>;
  let changes = 0;
  for (const section of ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies']) {
    const deps = pkg[section] as Record<string, string> | undefined;
    if (!deps) continue;
    for (const name of VITE_BUNDLER_PACKAGES) {
      if (name in deps) {
        delete deps[name];
        changes++;
      }
    }
  }
  if (changes === 0) return { code: text, changes };
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const indent = /^\{\r?\n([ \t]+)/.exec(text)?.[1] ?? '  ';
  return { code: JSON.stringify(pkg, null, indent).replace(/\n/g, eol) + (/\r?\n$/.test(text) ? eol : ''), changes };
}

/**
 * Runs the {@link UPGRADE_CODEMODS} that apply to an upgrade from `from` to
 * `to` over the project's config files. `compare` is semver-ordering
 * (upgrade.ts passes its `compareVersions`).
 */
export async function applyUpgradeCodemods(
  rootDir: string,
  from: string,
  to: string,
  compare: (a: string, b: string) => number,
  opts: { dryRun?: boolean } = {},
): Promise<Array<{ codemod: string; file: string; changes: number }>> {
  const applied: Array<{ codemod: string; file: string; changes: number }> = [];
  for (const { name, introducedIn } of UPGRADE_CODEMODS) {
    if (!(compare(from, introducedIn) < 0 && compare(to, introducedIn) >= 0)) continue;
    const codemod = REGISTERED_CODEMODS.find((c) => c.name === name)!;
    for (const rel of UPGRADE_CODEMOD_FILES) {
      const file = join(rootDir, rel);
      let source: string;
      try {
        source = await readFile(file, 'utf-8');
      } catch {
        continue;
      }
      const result = codemod.transform(source, file);
      if (result.changes === 0) continue;
      if (!opts.dryRun) await writeFile(file, result.code, 'utf-8');
      applied.push({ codemod: name, file: rel, changes: result.changes });
    }
  }
  return applied;
}

export function listCodemods(): Array<{ name: string; description: string }> {
  return REGISTERED_CODEMODS.map((c) => ({ name: c.name, description: c.description }));
}

const CODEMOD_EXTENSIONS = new Set(['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.mts', '.cts']);
const SKIPPED_DIRS = new Set(['node_modules', '.git', '.pledge', '.pledge-cache', '.next', 'dist', 'build', 'coverage']);

/** Resolves a file-or-directory argument to the list of source files to transform. */
async function collectCodemodFiles(target: string): Promise<string[]> {
  const info = await stat(target);
  if (!info.isDirectory()) return [target];

  const files: string[] = [];
  async function walk(dir: string): Promise<void> {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!SKIPPED_DIRS.has(entry.name)) await walk(full);
      } else if (
        entry.isFile() &&
        CODEMOD_EXTENSIONS.has(extname(entry.name)) &&
        !entry.name.endsWith('.d.ts')
      ) {
        files.push(full);
      }
    }
  }
  await walk(target);
  return files.sort();
}

export async function runCodemod(options: CodemodOptions): Promise<{ filesChanged: number; totalChanges: number }> {
  const codemod = REGISTERED_CODEMODS.find((c) => c.name === options.name);
  if (!codemod) {
    throw new Error(`Unknown codemod: ${options.name}. Available: ${REGISTERED_CODEMODS.map((c) => c.name).join(', ')}`);
  }

  const { dryRun = false } = options;
  let filesChanged = 0;
  let totalChanges = 0;

  let files: string[];
  try {
    files = await collectCodemodFiles(options.path);
  } catch (err) {
    console.error(`  Error reading ${options.path}: ${err}`);
    process.exitCode = 1;
    files = [];
  }

  for (const file of files) {
    try {
      const source = await readFile(file, 'utf-8');
      const result = codemod.transform(source, file);

      if (result.changes > 0) {
        filesChanged++;
        totalChanges += result.changes;

        if (!dryRun) {
          await writeFile(file, result.code, 'utf-8');
          console.log(`  ${file}: ${result.changes} change(s)`);
        } else {
          console.log(`  [dry-run] ${file}: ${result.changes} change(s)`);
        }
      }
    } catch (err) {
      console.error(`  Error processing ${file}: ${err}`);
      process.exitCode = 1;
    }
  }

  // retire-vite also drops the adapter from the project's package.json.
  if (options.name === 'retire-vite') {
    const pkgFile = join(options.path, 'package.json');
    try {
      const result = retireViteInPackageJson(await readFile(pkgFile, 'utf-8'));
      if (result.changes > 0) {
        filesChanged++;
        totalChanges += result.changes;
        if (!dryRun) await writeFile(pkgFile, result.code, 'utf-8');
        console.log(`  ${dryRun ? '[dry-run] ' : ''}${pkgFile}: ${result.changes} change(s)`);
      }
    } catch {
      /* not a project directory, or no package.json */
    }
  }

  console.log(`\nCodemod "${options.name}" complete: ${filesChanged} file(s), ${totalChanges} change(s)`);
  return { filesChanged, totalChanges };
}
