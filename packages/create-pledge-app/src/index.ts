import { writeFileSync, existsSync, cpSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join, resolve, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import prompts from 'prompts';

interface NpmRegistryResponse {
  version: string;
}

/**
 * The npm dist-tag matching this scaffolder's own release channel.
 * When create-pledge-app itself is a prerelease (e.g. 0.3.0-beta.0 → tag "beta"),
 * scaffolded apps must install the matching prerelease framework packages —
 * pinning `latest` would give them an older, incompatible stable release.
 */
function ownChannel(): string {
  try {
    const pkgPath = fileURLToPath(new URL('../package.json', import.meta.url));
    const pkg = JSON.parse(readFileSync(pkgPath, 'utf-8')) as { version?: string };
    const m = pkg.version?.match(/^\d+\.\d+\.\d+-([a-zA-Z]+)/);
    return m?.[1] ?? 'latest';
  } catch {
    return 'latest';
  }
}

/**
 * SECURITY-100 G-69: strip ANSI/terminal control sequences from strings we
 * don't control (project names, paths) before echoing them — a hostile name
 * could otherwise inject cursor tricks or forged output lines.
 */
export function sanitizeTerminal(value: string): string {
  // eslint-disable-next-line no-control-regex -- intentional: terminal-hygiene strip
  return value.replace(/[\x00-\x1f\x7f-\x9f]/g, '');
}

async function fetchLatestVersion(pkgName: string, tag = 'latest'): Promise<string | null> {
  try {
    // Origin pinned by the URL base; name and tag (`--channel`, user input)
    // are encoded path segments, so neither can redirect the request.
    const res = await fetch(new URL(`${encodeURIComponent(pkgName)}/${encodeURIComponent(tag)}`, 'https://registry.npmjs.org/'));
    if (!res.ok) return null;
    const data = (await res.json()) as NpmRegistryResponse;
    return data.version ?? null;
  } catch {
    return null;
  }
}

async function resolveLatestVersions(): Promise<{ pledgestack: string; pledgepack: string }> {
  const channel = ownChannel();
  // Try the scaffolder's own channel first (e.g. "rc"); if that tag doesn't
  // exist on the registry yet, fall back to "latest" so scaffolding still
  // works before the first prerelease is published.
  const [pledgestackVer, pledgepackVer] = await Promise.all([
    fetchLatestVersion('pledgestack', channel).then((v) => v ?? (channel === 'latest' ? null : fetchLatestVersion('pledgestack'))),
    fetchLatestVersion('pledgepack', channel).then((v) => v ?? (channel === 'latest' ? null : fetchLatestVersion('pledgepack'))),
  ]);

  return {
    pledgestack: pledgestackVer ? `^${pledgestackVer}` : 'latest',
    pledgepack: pledgepackVer ? `^${pledgepackVer}` : 'latest',
  };
}

export const TEMPLATES = ['default', 'blog', 'api', 'saas', 'portfolio', 'dashboard', 'ecommerce', 'portal', 'admin'] as const;
export type Template = (typeof TEMPLATES)[number];

/** PledgeStack renders with React only; `--framework react` is still accepted. */
export const FRAMEWORKS = ['react'] as const;
export type Framework = (typeof FRAMEWORKS)[number];

/** Frameworks/templates removed in 0.3 — rejected with a migration hint instead of silently ignored. */
const REMOVED_FRAMEWORKS = new Set(['vue', 'solid', 'svelte']);

export function removedOptionMessage(kind: 'framework' | 'template', value: string): string {
  if (kind === 'template') {
    return `The "pledge" template (React + Rust backend via .psx) was removed in PledgeStack 0.3. ` +
      'Pick another template; move Rust code behind an HTTP service or WASM.';
  }
  return `--framework ${value} is no longer supported: PledgeStack 0.3 scaffolds React apps only. ` +
    'Use create-pledge-app@0.1 (pledgestack 0.2.x) for a ' + value + ' starter, or port the app to React.';
}

export interface CreateOptions {
  name: string;
  template: Template;
  /** Optional; React is the only framework. */
  framework?: Framework;
  installDeps: boolean;
}

export function parseArgs(argv: string[]): Partial<CreateOptions> {
  const opts: Partial<CreateOptions> = {};
  const args = argv.slice(2);

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];

    if (arg === '--template' || arg === '-t' || arg.startsWith('--template=')) {
      const val = arg.startsWith('--template=') ? arg.split('=')[1] : args[++i];
      if (val === 'pledge') throw new Error(removedOptionMessage('template', val));
      if (val && TEMPLATES.includes(val as Template)) {
        opts.template = val as Template;
      }
    } else if (arg === '--framework' || arg === '-f' || arg.startsWith('--framework=')) {
      const val = arg.startsWith('--framework=') ? arg.split('=')[1] : args[++i];
      if (val && REMOVED_FRAMEWORKS.has(val)) throw new Error(removedOptionMessage('framework', val));
      if (val && FRAMEWORKS.includes(val as Framework)) {
        opts.framework = val as Framework;
      }
    } else if (arg === '--install' || arg === '--no-install') {
      opts.installDeps = arg === '--install';
    } else if (!arg.startsWith('-')) {
      opts.name = arg;
    }
  }

  return opts;
}

export async function createApp(): Promise<void> {
  let cliOpts: Partial<CreateOptions>;
  try {
    cliOpts = parseArgs(process.argv);
  } catch (err) {
    console.error(`\n  ${(err as Error).message}\n`);
    process.exit(1);
  }

  const questions: prompts.PromptObject[] = [];

  if (!cliOpts.name) {
    questions.push({
      type: 'text',
      name: 'name',
      message: 'What is your project named?',
      initial: 'my-pledge-app',
      validate: (val: string) => {
        const err = validateProjectName(val);
        return err === null ? true : err;
      },
    });
  }

  if (!cliOpts.template) {
    questions.push({
      type: 'select',
      name: 'template',
      message: 'Which template would you like to use?',
      choices: () => {
        return [
          { title: 'Default — Starter app with a single page', value: 'default' },
          { title: 'Blog — Blog with static generation and dynamic routes', value: 'blog' },
          { title: 'API — REST API with CRUD routes', value: 'api' },
          { title: 'SaaS Landing — Marketing page with pricing, features, and testimonials', value: 'saas' },
          { title: 'Portfolio — Personal portfolio with projects showcase and contact', value: 'portfolio' },
          { title: 'Dashboard — Admin app: orders table, forms, roles, refunds, audit log', value: 'dashboard' },
          { title: 'E-commerce — Catalog, cart, checkout, payment webhooks, admin', value: 'ecommerce' },
          { title: 'Client portal — Per-client projects, invites, uploads, signed downloads', value: 'portal' },
          { title: 'Admin — Users, roles, tenants, audit log, settings, jobs, notifications', value: 'admin' },
        ];
      },
      initial: 0,
    });
  }

  if (cliOpts.installDeps === undefined) {
    questions.push({
      type: 'confirm',
      name: 'installDeps',
      message: 'Install dependencies now?',
      initial: true,
    });
  }

  const response = await prompts(questions, {
    onCancel: () => {
      console.error('\nCancelled.');
      process.exit(1);
    },
  });

  const options: CreateOptions = {
    name: cliOpts.name || response.name,
    template: cliOpts.template || response.template,
    framework: 'react',
    installDeps: cliOpts.installDeps ?? response.installDeps,
  };

  await scaffold(options);
}

/**
 * Project names must be a single clean directory name — anything else is
 * rejected before it reaches `resolve(cwd, name)` (traversal) or `cd <name>`
 * (terminal/shell confusion). Mirrors the pledgepack `create` rule.
 */
export function validateProjectName(name: string): string | null {
  if (!name || name.length === 0) return 'Project name is required';
  if (name.length > 64) return 'Project name must be 64 characters or fewer';
  // Single segment only — separators (either OS), `..`, drive letters and
  // absolute paths all disappear when the charset is this tight.
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(name)) {
    return 'Project name may only contain letters, numbers, "-", "_" and "." (no spaces or path separators)';
  }
  // Windows silently strips trailing dots/spaces — `evil.` and `evil` are
  // the same directory; refuse the ambiguous form rather than collide.
  if (name.endsWith('.') || name.endsWith(' ')) {
    return 'Project name must not end with a dot or space';
  }
  if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(name)) {
    return `"${name}" is a reserved Windows device name`;
  }
  return null;
}

export async function scaffold(options: CreateOptions): Promise<void> {
  const { name, template, installDeps } = options;
  const nameError = validateProjectName(name);
  if (nameError) {
    console.error(`Invalid project name: ${nameError}`);
    process.exit(1);
  }
  const targetDir = resolve(process.cwd(), name);

  if (existsSync(targetDir)) {
    console.error(`Directory "${sanitizeTerminal(name)}" already exists.`);
    process.exit(1);
  }

  console.log(`\nCreating a new PledgeStack app in ${sanitizeTerminal(targetDir)}\n`);
  console.log(`  Template: ${template}\n`);

  console.log('Resolving latest package versions...\n');
  const versions = await resolveLatestVersions();

  const templateDir = getTemplateDir(template);
  verifyTemplateIntegrity(templateDir);
  cpSync(templateDir, targetDir, { recursive: true });

  // Stamp the health route with the resolved framework version. App code
  // can't `import { PLEDGE_VERSION } from 'pledgestack'` — the meta package's
  // index pulls server-only deps (node builtins, react-server-dom-webpack)
  // into the client bundle.
  const healthRoute = join(targetDir, 'app', 'api', 'health', 'route.ts');
  if (existsSync(healthRoute)) {
    const resolved = versions.pledgestack.replace(/^[\^~]/, '');
    writeFileSync(
      healthRoute,
      readFileSync(healthRoute, 'utf8').replaceAll('__PLEDGE_VERSION__', resolved),
    );
  }

  writeFileSync(
    join(targetDir, 'package.json'),
    JSON.stringify(generatePackageJson(name, versions, template), null, 2) + '\n',
  );

  writeFileSync(
    join(targetDir, 'tsconfig.json'),
    JSON.stringify(generateTsConfig(template), null, 2) + '\n',
  );

  writeFileSync(
    join(targetDir, '.gitignore'),
    generateGitignore() + '\n',
  );

  writeFileSync(
    join(targetDir, 'pnpm-workspace.yaml'),
    // `allowBuilds` is the pnpm 11+ key; `onlyBuiltDependencies` is what pnpm
    // 10 reads (it ignores `allowBuilds`, and pnpm 11 ignores the legacy key —
    // emitting both makes the generated install work on either major without
    // a manual `approve-builds` step, which would otherwise leave pledgepack's
    // postinstall-downloaded native binary missing and `pledge build` broken).
    "allowBuilds:\n  pledgepack: true\n  esbuild: true\n" +
      "onlyBuiltDependencies:\n  - pledgepack\n  - esbuild\n",
  );

  if (installDeps) {
    console.log('Installing dependencies...\n');
    const pm = detectPackageManager();
    try {
      // execFile — no shell between us and the package manager.
      execFileSync(pmCommand(pm), ['install'], { cwd: targetDir, stdio: 'inherit' });
    } catch {
      // Only fall back to npm if pnpm didn't partially create node_modules
      if (!existsSync(join(targetDir, 'node_modules'))) {
        try {
          execFileSync(pmCommand('npm'), ['install'], { cwd: targetDir, stdio: 'inherit' });
        } catch {
          console.warn(`Failed to install dependencies. Run \`${pm} install\` manually.`);
        }
      } else {
        console.warn(`\n  Dependencies installed but build scripts were ignored.`);
        console.warn(`  Run \`${pm} approve-builds\` to enable pledgepack's native binary.\n`);
      }
    }
  }

  console.log('\nNext steps:\n');
  console.log(`  cd ${sanitizeTerminal(name)}`);
  if (!installDeps) console.log('  pnpm install');
  console.log('  pnpm dev\n');
}

/**
 * SECURITY-100 G-63: verify template files against the sha256 manifest
 * produced by scripts/gen-integrity.mjs at build time. A modified template
 * in a packed/tampered install aborts scaffolding instead of silently
 * shipping. A missing manifest (unbuilt dev checkout) warns and proceeds.
 */
export function verifyTemplateIntegrity(templateDir: string): void {
  // Manifest lives at templates/.integrity.json with paths relative to the
  // templates root (e.g. "default/package.json") — one manifest for all
  // templates so the generator output stays single-file.
  const manifestPath = join(templateDir, '..', '.integrity.json');
  if (!existsSync(manifestPath)) {
    console.warn('  ⚠ template integrity manifest missing — skipping verification (dev checkout?)');
    return;
  }
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as { files: Record<string, string> };
  const templateName = templateDir.replaceAll('\\', '/').split('/').pop() ?? '';
  const failures: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir)) {
      const p = join(dir, entry);
      if (statSync(p).isDirectory()) {
        walk(p);
        continue;
      }
      const rel = relative(templateDir, p).replaceAll('\\', '/');
      const expected = manifest.files[`${templateName}/${rel}`];
      if (!expected) {
        failures.push(`${rel} (not in manifest)`);
        continue;
      }
      const actual = createHash('sha256').update(readFileSync(p)).digest('hex');
      if (actual !== expected) failures.push(`${rel} (hash mismatch)`);
    }
  };
  walk(templateDir);
  if (failures.length > 0) {
    throw new Error(
      `Template integrity check failed — ${failures.length} file(s) differ from the published ` +
        `manifest:\n  ${failures.slice(0, 10).join('\n  ')}\n` +
        'The templates may have been tampered with; reinstall create-pledge-app.',
    );
  }
}

function getTemplateDir(template: Template): string {
  const __dirname = fileURLToPath(new URL('.', import.meta.url));
  return join(__dirname, '..', 'templates', template);
}

/** Derive a valid npm package name from a project directory argument (may be a path). */
function toPackageName(input: string): string {
  const last = input.split(/[\\/]/).filter((s) => s && s !== '.' && s !== '..').pop() ?? '';
  const cleaned = last
    .toLowerCase()
    .replace(/[^a-z0-9._~-]+/g, '-')
    .replace(/^[._-]+/, '')
    .replace(/-+$/, '');
  return cleaned || 'my-pledge-app';
}

/** Starters built on the app toolkit (ROADMAP goals 83–85) also depend on `@pledgestack/kit` and `@pledgestack/secret`. */
const TOOLKIT_STARTERS: ReadonlySet<string> = new Set(['dashboard', 'ecommerce', 'portal', 'admin']);

export function starterDependencies(template: string | undefined, versions: { pledgestack: string }): Record<string, string> {
  // @pledgestack/kit is versioned in lockstep with pledgestack (fixed changeset group).
  return template && TOOLKIT_STARTERS.has(template) ? { '@pledgestack/kit': versions.pledgestack, '@pledgestack/secret': versions.pledgestack } : {};
}

export function generatePackageJson(name: string, versions: { pledgestack: string; pledgepack: string }, template?: string) {
  return {
    name: toPackageName(name),
    version: '0.0.1',
    private: true,
    type: 'module',
    scripts: {
      dev: 'pledge dev',
      build: 'pledge build',
      start: 'pledge start',
    },
    dependencies: {
      react: '^19.2.0',
      'react-dom': '^19.2.0',
      // The React renderer is bundled inside `pledgestack` — no separate
      // `pledgestack-renderer-*` package is published.
      pledgestack: versions.pledgestack,
      ...starterDependencies(template, versions),
    },
    devDependencies: {
      pledgepack: versions.pledgepack,
      // pledgepack's dev server loads the React Refresh runtime from the app
      // (CONTRACT-V3 §6 `dev.fast_refresh`, ROADMAP-2 goal 114).
      'react-refresh': '^0.19.0',
      typescript: '^5.7.0',
      '@types/node': '^22.0.0',
      '@types/react': '^19.2.0',
      '@types/react-dom': '^19.2.0',
    },
    engines: {
      node: '>=20.0.0',
    },
  };
}

function detectPackageManager(): 'pnpm' | 'npm' | 'yarn' {
  const userAgent = process.env.npm_config_user_agent ?? '';
  if (userAgent.startsWith('pnpm')) return 'pnpm';
  if (userAgent.startsWith('yarn')) return 'yarn';
  // Prefer pnpm if installed, even when scaffolded via npx (faster installs)
  try {
    execFileSync(pmCommand('pnpm'), ['--version'], { stdio: ['ignore', 'ignore', 'ignore'] });
    return 'pnpm';
  } catch {
    return 'npm';
  }
}

/** npm/pnpm/yarn resolve via their .cmd shim on Windows — never via a shell. */
function pmCommand(pm: 'pnpm' | 'npm' | 'yarn'): string {
  return process.platform === 'win32' ? `${pm}.cmd` : pm;
}

/**
 * Starters that render pages with pledgestack-html (`render: 'html'`): their
 * JSX compiles for pledgestack/html, and React runs only in `*.sprout.tsx`
 * files (which carry a `@jsxImportSource react` pragma).
 */
export const HTML_RENDER_TEMPLATES: ReadonlySet<string> = new Set(['blog']);

export function generateTsConfig(template?: string) {
  const html = template !== undefined && HTML_RENDER_TEMPLATES.has(template);
  return {
    compilerOptions: {
      target: 'ES2022',
      module: 'ESNext',
      moduleResolution: 'bundler',
      lib: ['ES2022', 'DOM', 'DOM.Iterable'],
      strict: true,
      esModuleInterop: true,
      skipLibCheck: true,
      forceConsistentCasingInFileNames: true,
      resolveJsonModule: true,
      isolatedModules: true,
      jsx: 'react-jsx',
      ...(html ? { jsxImportSource: 'pledgestack/html' } : {}),
    },
    // The generated route registry makes <Link href> / redirect() typed (goal 125).
    include: ['app', 'pledge.config.ts', '.pledge/__pledge_route_types.d.ts'],
  };
}

export function generateGitignore(): string {
  return [
    'node_modules',
    '.pledge',
    'dist',
    '.env',
    '.env.local',
    '*.log',
    '.DS_Store',
  ].join('\n');
}
