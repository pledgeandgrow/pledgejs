import { writeFileSync, existsSync, cpSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { createHash, randomBytes } from 'node:crypto';
import { basename, join, resolve, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import type { ExecFileSyncOptions } from 'node:child_process';
import prompts from 'prompts';

/** The subset of an npm registry version manifest we read. */
interface NpmManifest {
  version?: string;
  dependencies?: Record<string, string>;
}

/** An expected failure (bad input, existing directory): printed without a stack trace. */
export class CreateAppError extends Error {
  override name = 'CreateAppError';
}

function ownPackageJson(): { version?: string } {
  try {
    const pkgPath = fileURLToPath(new URL('../package.json', import.meta.url));
    return JSON.parse(readFileSync(pkgPath, 'utf-8')) as { version?: string };
  } catch {
    return {};
  }
}

/**
 * The npm dist-tag matching this scaffolder's own release channel.
 * When create-pledge-app itself is a prerelease (e.g. 0.3.0-beta.0 → tag "beta"),
 * scaffolded apps must install the matching prerelease framework packages —
 * pinning `latest` would give them an older, incompatible stable release.
 */
function ownChannel(): string {
  const m = ownPackageJson().version?.match(/^\d+\.\d+\.\d+-([a-zA-Z]+)/);
  return m?.[1] ?? 'latest';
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

/**
 * The registry the user's package manager is configured for (`npm create`,
 * `pnpm create` and `yarn create` export it as `npm_config_registry`), so a
 * corporate mirror is used for the version lookup as well as for the install.
 * Only http(s) URLs are accepted; anything else falls back to npmjs.org.
 */
export function registryBase(env: NodeJS.ProcessEnv = process.env): string {
  const configured = env.npm_config_registry;
  if (configured) {
    try {
      const url = new URL(configured);
      if (url.protocol === 'https:' || url.protocol === 'http:') {
        return url.href.endsWith('/') ? url.href : `${url.href}/`;
      }
    } catch {
      /* not a URL — use the default */
    }
  }
  return 'https://registry.npmjs.org/';
}

async function fetchManifest(pkgName: string, tag = 'latest'): Promise<NpmManifest | null> {
  try {
    // Origin pinned by the URL base; name and tag are encoded path segments,
    // so neither can redirect the request. A slow or captive network must
    // not hang the scaffolder: give up after 8 s and use the dist-tag.
    const res = await fetch(new URL(`${encodeURIComponent(pkgName)}/${encodeURIComponent(tag)}`, registryBase()), {
      signal: AbortSignal.timeout(8_000),
    });
    if (!res.ok) return null;
    return (await res.json()) as NpmManifest;
  } catch {
    return null;
  }
}

async function fetchOnChannel(pkgName: string, channel: string): Promise<NpmManifest | null> {
  // Try the scaffolder's own channel first (e.g. "rc"); if that tag doesn't
  // exist on the registry yet, fall back to "latest" so scaffolding still
  // works before the first prerelease is published.
  const onChannel = await fetchManifest(pkgName, channel);
  if (onChannel?.version || channel === 'latest') return onChannel;
  return fetchManifest(pkgName);
}

export async function resolveLatestVersions(): Promise<{ pledgestack: string; pledgepack: string }> {
  const channel = ownChannel();
  const pledgestack = await fetchOnChannel('pledgestack', channel);
  // pledgestack declares the pledgepack range it was built and tested
  // against; using that range keeps the app's own `pledgepack` devDependency
  // on the same binary as the framework, instead of whatever is newest.
  const declared = pledgestack?.dependencies?.pledgepack;
  const pledgepack = declared ? null : await fetchOnChannel('pledgepack', channel);

  return {
    pledgestack: pledgestack?.version ? `^${pledgestack.version}` : 'latest',
    pledgepack: declared ?? (pledgepack?.version ? `^${pledgepack.version}` : 'latest'),
  };
}

export const TEMPLATES = ['default', 'blog', 'api', 'saas', 'portfolio', 'dashboard', 'ecommerce', 'portal', 'admin'] as const;
export type Template = (typeof TEMPLATES)[number];

/** One line per template: the prompt, `--help` and the README all use it. */
export const TEMPLATE_INFO: Record<Template, { title: string; description: string }> = {
  default: { title: 'Default', description: 'Starter app with pages, a blog, an API route and a dark theme' },
  blog: { title: 'Blog', description: 'Blog with static generation and dynamic routes' },
  api: { title: 'API', description: 'REST API with CRUD routes' },
  saas: { title: 'SaaS Landing', description: 'Marketing page with pricing, features, testimonials and sessions' },
  portfolio: { title: 'Portfolio', description: 'Personal portfolio with projects showcase and contact' },
  dashboard: { title: 'Dashboard', description: 'Admin app: orders table, forms, roles, refunds, audit log' },
  ecommerce: { title: 'E-commerce', description: 'Catalog, cart, checkout, payment webhooks, admin' },
  portal: { title: 'Client portal', description: 'Per-client projects, invites, uploads, signed downloads' },
  admin: { title: 'Admin', description: 'Users, roles, tenants, audit log, settings, jobs, notifications' },
};

/** PledgeStack renders with React only; `--framework react` is still accepted. */
export const FRAMEWORKS = ['react'] as const;
export type Framework = (typeof FRAMEWORKS)[number];

export const PACKAGE_MANAGERS = ['pnpm', 'npm', 'yarn', 'bun'] as const;
export type PackageManager = (typeof PACKAGE_MANAGERS)[number];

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
  /** Package manager for the install and the printed next steps. Detected when omitted. */
  packageManager?: PackageManager;
  /** Initialise a git repository with a first commit. The CLI defaults to true; the API to false. */
  initGit?: boolean;
}

export interface CliOptions extends Partial<CreateOptions> {
  help?: boolean;
  version?: boolean;
  /** Accept the defaults for every option not given, without prompting. */
  yes?: boolean;
}

export const HELP_TEXT = `Usage: create-pledge-app [project-directory] [options]

Creates a PledgeStack app. Use "." to scaffold into the current (empty) directory.

Options:
  -t, --template <name>   Starter to use (see below)
      --use-pnpm          Install with pnpm (default when pnpm is available)
      --use-npm           Install with npm
      --use-yarn          Install with yarn
      --use-bun           Install with bun
      --install           Install dependencies without asking
      --no-install        Skip installing dependencies
      --no-git            Don't initialise a git repository
  -y, --yes               Use the defaults for every option not given
  -f, --framework react   Accepted for compatibility; React is the only framework
  -v, --version           Print the create-pledge-app version
  -h, --help              Show this help

Templates:
${TEMPLATES.map((t) => `  ${t.padEnd(10)} ${TEMPLATE_INFO[t].description}`).join('\n')}

Examples:
  npm create pledge-app@latest my-app
  pnpm create pledge-app my-blog --template blog --no-install
  npx create-pledge-app . --template api --yes`;

function optionValue(arg: string, args: string[], i: number): [string | undefined, number] {
  const eq = arg.indexOf('=');
  if (eq !== -1) return [arg.slice(eq + 1), i];
  return [args[i + 1], i + 1];
}

export function parseArgs(argv: string[]): CliOptions {
  const opts: CliOptions = {};
  const args = argv.slice(2);

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    const flag = arg.split('=')[0];

    if (flag === '--template' || flag === '-t') {
      const [val, next] = optionValue(arg, args, i);
      i = next;
      if (val === 'pledge') throw new CreateAppError(removedOptionMessage('template', val));
      if (!val || !TEMPLATES.includes(val as Template)) {
        throw new CreateAppError(
          `Unknown template "${sanitizeTerminal(val ?? '')}". Available templates: ${TEMPLATES.join(', ')}.`,
        );
      }
      opts.template = val as Template;
    } else if (flag === '--framework' || flag === '-f') {
      const [val, next] = optionValue(arg, args, i);
      i = next;
      if (val && REMOVED_FRAMEWORKS.has(val)) throw new CreateAppError(removedOptionMessage('framework', val));
      if (!val || !FRAMEWORKS.includes(val as Framework)) {
        throw new CreateAppError(`Unknown framework "${sanitizeTerminal(val ?? '')}". PledgeStack scaffolds React apps only.`);
      }
      opts.framework = val as Framework;
    } else if (arg === '--install' || arg === '--no-install') {
      opts.installDeps = arg === '--install';
    } else if (arg === '--git' || arg === '--no-git') {
      opts.initGit = arg === '--git';
    } else if (arg.startsWith('--use-') && PACKAGE_MANAGERS.includes(arg.slice(6) as PackageManager)) {
      opts.packageManager = arg.slice(6) as PackageManager;
    } else if (arg === '--yes' || arg === '-y') {
      opts.yes = true;
    } else if (arg === '--help' || arg === '-h') {
      opts.help = true;
    } else if (arg === '--version' || arg === '-v') {
      opts.version = true;
    } else if (arg.startsWith('-') && arg !== '-') {
      // A typo such as `--tempalte blog` used to be ignored, making "blog"
      // the project name; refuse it instead.
      throw new CreateAppError(`Unknown option "${sanitizeTerminal(arg)}". Run create-pledge-app --help for the options.`);
    } else if (opts.name !== undefined) {
      throw new CreateAppError(
        `Only one project directory may be given (got "${sanitizeTerminal(opts.name)}" and "${sanitizeTerminal(arg)}").`,
      );
    } else {
      opts.name = arg;
    }
  }

  return opts;
}

export async function createApp(argv: string[] = process.argv): Promise<void> {
  try {
    await runCli(argv);
  } catch (err) {
    const message = err instanceof CreateAppError ? err.message : (err as Error)?.stack ?? String(err);
    console.error(`\n  ${message}\n`);
    process.exit(1);
  }
}

async function runCli(argv: string[]): Promise<void> {
  const cliOpts = parseArgs(argv);

  if (cliOpts.help) {
    console.log(HELP_TEXT);
    return;
  }
  if (cliOpts.version) {
    console.log(ownPackageJson().version ?? 'unknown');
    return;
  }

  // Without a terminal (CI, a pipe) the prompts can't be answered: use the
  // defaults rather than wait forever, as `--yes` would.
  const interactive = !cliOpts.yes && Boolean(process.stdin.isTTY);
  if (!cliOpts.yes && !interactive) {
    console.log('No interactive terminal: using the defaults for options not given (pass --yes to silence this).');
  }

  const questions: prompts.PromptObject[] = [];

  if (!cliOpts.name && interactive) {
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

  if (!cliOpts.template && interactive) {
    questions.push({
      type: 'select',
      name: 'template',
      message: 'Which template would you like to use?',
      choices: TEMPLATES.map((t) => ({ title: `${TEMPLATE_INFO[t].title} — ${TEMPLATE_INFO[t].description}`, value: t })),
      initial: 0,
    });
  }

  if (cliOpts.installDeps === undefined && interactive) {
    questions.push({
      type: 'confirm',
      name: 'installDeps',
      message: 'Install dependencies now?',
      initial: true,
    });
  }

  const response = questions.length === 0 ? {} : await prompts(questions, {
    onCancel: () => {
      console.error('\nCancelled.');
      process.exit(1);
    },
  });

  const options: CreateOptions = {
    name: cliOpts.name || response.name || 'my-pledge-app',
    template: cliOpts.template || response.template || 'default',
    framework: 'react',
    installDeps: cliOpts.installDeps ?? response.installDeps ?? true,
    packageManager: cliOpts.packageManager,
    initGit: cliOpts.initGit ?? true,
  };

  await scaffold(options);
}

/**
 * Project names must be a single clean directory name — anything else is
 * rejected before it reaches `resolve(cwd, name)` (traversal) or `cd <name>`
 * (terminal/shell confusion). Mirrors the pledgepack `create` rule.
 * "." is the one exception: it means the current directory.
 */
export function validateProjectName(name: string): string | null {
  if (!name || name.length === 0) return 'Project name is required';
  if (name === '.') return null;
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

/** Entries an otherwise empty target directory may already hold. */
const HARMLESS_ENTRIES = new Set(['.git', '.gitattributes', '.DS_Store', 'Thumbs.db', '.idea', '.vscode', 'LICENSE', 'LICENSE.md']);

/** Files in `dir` that scaffolding would clash with (empty when it is safe to scaffold there). */
export function conflictingEntries(dir: string): string[] {
  return readdirSync(dir).filter((e) => !HARMLESS_ENTRIES.has(e) && !e.endsWith('.iml'));
}

/** Environment variables a template reads, for `.env.example` and the dev-only `.env.development.local`. */
interface EnvVar {
  name: string;
  description: string;
  /** Generate a random value into `.env.development.local` so the starter works on first `dev`. */
  devSecret?: boolean;
}

const SQLITE_PATH: EnvVar = { name: 'SQLITE_PATH', description: 'SQLite file to persist data in (in-memory when unset)' };

export const TEMPLATE_ENV: Record<Template, EnvVar[]> = {
  default: [],
  blog: [],
  api: [],
  portfolio: [],
  saas: [
    { name: 'PLEDGE_SESSION_SECRET', description: 'Session signing/encryption secret, 32+ characters', devSecret: true },
  ],
  dashboard: [
    SQLITE_PATH,
    { name: 'DATABASE_URL', description: 'Postgres connection string, if you switch app/lib/app.ts to openPostgres' },
  ],
  ecommerce: [
    { name: 'PAYMENTS_WEBHOOK_SECRET', description: 'Signs payment webhooks (any random string in test mode)', devSecret: true },
    SQLITE_PATH,
  ],
  portal: [
    { name: 'DOWNLOAD_URL_SECRET', description: 'Signs download URLs, 32+ characters (required in production)', devSecret: true },
    { name: 'PUBLIC_URL', description: 'Origin used in invite links (default http://localhost:3000)' },
    { name: 'UPLOAD_DIR', description: 'Directory for uploaded files (kept in memory when unset)' },
    SQLITE_PATH,
  ],
  admin: [SQLITE_PATH],
};

/** `.env.example`: every variable the template reads, documented, values left empty. */
export function generateEnvExample(template: Template): string | null {
  const vars = TEMPLATE_ENV[template];
  if (vars.length === 0) return null;
  return [
    '# Environment variables this app reads. Copy to .env.local (or set them in',
    '# your host) and fill in real values. .env*.local files are git-ignored.',
    ...vars.flatMap((v) => ['', `# ${v.description}`, `${v.name}=`]),
  ].join('\n') + '\n';
}

/**
 * `.env.development.local`: random secrets so the starter runs on the first
 * `pledge dev`. Only `pledge dev` loads this file (`build`/`start` load
 * `.env.production*`), so these throwaway values can never reach production.
 */
export function generateDevEnv(template: Template, random: () => string = () => randomBytes(32).toString('hex')): string | null {
  const vars = TEMPLATE_ENV[template].filter((v) => v.devSecret);
  if (vars.length === 0) return null;
  return [
    '# Generated by create-pledge-app for local development only. `pledge dev`',
    '# loads this file; `pledge build` and `pledge start` do not.',
    ...vars.map((v) => `${v.name}=${random()}`),
  ].join('\n') + '\n';
}

/** Starters that open SQLite through `@pledgestack/kit` need `node:sqlite`, unflagged since Node 22.13. */
const SQLITE_NODE_RANGE = '>=22.13.0';

export function nodeSupportsSqlite(version = process.versions.node): boolean {
  const [major, minor] = version.split('.').map(Number);
  return major > 22 || (major === 22 && minor >= 13);
}

export async function scaffold(options: CreateOptions): Promise<void> {
  const { name, template, installDeps } = options;
  const nameError = validateProjectName(name);
  if (nameError) throw new CreateAppError(`Invalid project name: ${nameError}`);
  if (!TEMPLATES.includes(template)) throw new CreateAppError(`Unknown template "${sanitizeTerminal(String(template))}".`);

  const targetDir = resolve(process.cwd(), name);
  const inPlace = name === '.';

  if (existsSync(targetDir)) {
    if (!statSync(targetDir).isDirectory()) {
      throw new CreateAppError(`"${sanitizeTerminal(name)}" already exists and is not a directory.`);
    }
    const conflicts = conflictingEntries(targetDir);
    if (conflicts.length > 0) {
      const shown = conflicts.slice(0, 8).map((c) => `    ${sanitizeTerminal(c)}`).join('\n');
      const more = conflicts.length > 8 ? `\n    …and ${conflicts.length - 8} more` : '';
      throw new CreateAppError(
        `Directory "${sanitizeTerminal(name)}" already exists and is not empty:\n${shown}${more}\n` +
          '  Choose another name, or empty the directory first.',
      );
    }
  }

  const pm = options.packageManager ?? detectPackageManager();
  const projectName = basename(targetDir);

  console.log(`\nCreating a new PledgeStack app in ${sanitizeTerminal(targetDir)}\n`);
  console.log(`  Template: ${template}\n`);

  if (TOOLKIT_STARTERS.has(template) && !nodeSupportsSqlite()) {
    console.warn(
      `  ⚠ The ${template} starter stores data with node:sqlite, built into Node ${SQLITE_NODE_RANGE.slice(2)}+.\n` +
        `    You are on Node ${process.versions.node}: upgrade Node, or add better-sqlite3 to the app.\n`,
    );
  }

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

  // RFC 9116 wants Expires at most a year out; a date fixed in the template
  // would go stale for every app scaffolded after it.
  const securityTxt = join(targetDir, 'public', '.well-known', 'security.txt');
  if (existsSync(securityTxt)) {
    writeFileSync(securityTxt, readFileSync(securityTxt, 'utf8').replace(/^Expires: .*$/m, `Expires: ${securityTxtExpiry()}`));
  }

  writeFileSync(
    join(targetDir, 'package.json'),
    JSON.stringify(generatePackageJson(projectName, versions, template, pm), null, 2) + '\n',
  );

  writeFileSync(
    join(targetDir, 'tsconfig.json'),
    JSON.stringify(generateTsConfig(template), null, 2) + '\n',
  );

  writeFileSync(
    join(targetDir, '.gitignore'),
    generateGitignore() + '\n',
  );

  const envExample = generateEnvExample(template);
  if (envExample) writeFileSync(join(targetDir, '.env.example'), envExample);
  const devEnv = generateDevEnv(template);
  if (devEnv) writeFileSync(join(targetDir, '.env.development.local'), devEnv);

  if (!existsSync(join(targetDir, 'README.md'))) {
    writeFileSync(join(targetDir, 'README.md'), generateReadme(projectName, template, pm));
  }

  writeFileSync(
    join(targetDir, 'pnpm-workspace.yaml'),
    // `allowBuilds` is the pnpm 11+ key; `onlyBuiltDependencies` is what pnpm
    // 10 reads (it ignores `allowBuilds`, and pnpm 11 ignores the legacy key —
    // emitting both makes the generated install work on either major without
    // a manual `approve-builds` step, which would otherwise leave pledgepack's
    // postinstall-downloaded native binary missing and `pledge build` broken).
    "allowBuilds:\n  pledgepack: true\n  esbuild: true\n" +
      "onlyBuiltDependencies:\n  - pledgepack\n  - esbuild\n" +
      // A release must be a day old before it is installed: most malicious
      // publishes are caught and removed within hours. PledgeStack's own
      // packages are exempt so a new app can install the release it was
      // scaffolded from. pnpm 10.16+; older pnpm ignores both keys.
      "# Wait 24 hours (in minutes) before installing a newly published version.\n" +
      "minimumReleaseAge: 1440\n" +
      "minimumReleaseAgeExclude:\n  - pledgestack\n  - pledgepack\n  - 'pledgestack-*'\n  - '@pledgestack/*'\n",
  );

  let installed = false;
  if (installDeps) {
    console.log(`Installing dependencies with ${pm}...\n`);
    try {
      runTool(pm, ['install'], { cwd: targetDir, stdio: 'inherit' });
      installed = true;
    } catch {
      console.warn(`\n  ⚠ Installing dependencies failed. Run \`${pm} install\` in the project to retry.\n`);
    }
  }

  if (options.initGit && tryGitInit(targetDir)) {
    console.log('Initialized a git repository.\n');
  }

  console.log(`Success! Created ${sanitizeTerminal(projectName)} at ${sanitizeTerminal(targetDir)}\n`);
  console.log('Next steps:\n');
  if (!inPlace) console.log(`  cd ${sanitizeTerminal(name)}`);
  if (!installed) console.log(`  ${pm} install`);
  console.log(`  ${runScript(pm, 'dev')}\n`);
  if (devEnv) console.log('  Development secrets were generated in .env.development.local; see .env.example for production.\n');
}

/** One year from now, in the `Expires:` format of RFC 9116. */
function securityTxtExpiry(now = new Date()): string {
  const d = new Date(now);
  d.setUTCFullYear(d.getUTCFullYear() + 1);
  return d.toISOString().replace(/\.\d{3}Z$/, 'Z');
}

/**
 * Runs a package manager. On Windows, npm/pnpm/yarn are `.cmd` shims,
 * which Node refuses to spawn directly since the CVE-2024-27980 fix (EINVAL),
 * so they go through `cmd.exe`. Arguments are constants from this file,
 * never user input — the guard below keeps it that way.
 */
function runTool(tool: string, args: string[], opts: ExecFileSyncOptions = {}): void {
  for (const a of [tool, ...args]) {
    if (!/^[\w.-]+$/.test(a)) throw new Error(`refusing to run a command with argument ${JSON.stringify(a)}`);
  }
  if (process.platform === 'win32') {
    // Node quotes the joined command: cmd.exe /d /s /c "pnpm install".
    execFileSync(process.env.ComSpec ?? 'cmd.exe', ['/d', '/s', '/c', [tool, ...args].join(' ')], opts);
  } else {
    execFileSync(tool, args, opts);
  }
}

/** How to run a package.json script with each package manager. */
export function runScript(pm: PackageManager, script: string): string {
  return pm === 'npm' || pm === 'bun' ? `${pm} run ${script}` : `${pm} ${script}`;
}

/**
 * `git init` plus a first commit, as create-next-app does. Skipped inside an
 * existing repository or without git. A missing git identity leaves the
 * repository initialised but uncommitted. Returns whether a repository was made.
 */
function tryGitInit(dir: string): boolean {
  // git is a real executable on every platform (no .cmd shim), so it is
  // spawned directly, never through a shell.
  const git = (...args: string[]) => execFileSync('git', args, { cwd: dir, stdio: 'ignore' });
  try {
    git('rev-parse', '--is-inside-work-tree');
    return false; // already in a repository
  } catch {
    /* not in a repository — continue */
  }
  try {
    git('init', '--quiet');
  } catch {
    return false; // git missing
  }
  try {
    git('checkout', '--quiet', '-b', 'main');
    git('add', '-A');
    git('commit', '--quiet', '--no-verify', '-m', 'Initial commit from create-pledge-app');
  } catch {
    /* no git identity configured: keep the initialised, uncommitted repository */
  }
  return true;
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
    throw new CreateAppError(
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

export function generatePackageJson(
  name: string,
  versions: { pledgestack: string; pledgepack: string },
  template?: string,
  packageManager?: PackageManager,
) {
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
    // Bun skips dependency install scripts unless trusted; pledgepack's
    // postinstall fetches its native binary.
    ...(packageManager === 'bun' ? { trustedDependencies: ['esbuild', 'pledgepack'] } : {}),
    engines: {
      node: template && TOOLKIT_STARTERS.has(template) ? SQLITE_NODE_RANGE : '>=20.0.0',
    },
  };
}

export function generateReadme(name: string, template: Template, pm: PackageManager): string {
  const env = TEMPLATE_ENV[template];
  const lines = [
    `# ${name}`,
    '',
    `A [PledgeStack](https://github.com/pledgeandgrow/pledgejs) app, created with \`create-pledge-app\` from the **${template}** template: ${TEMPLATE_INFO[template].description.toLowerCase()}.`,
    '',
    '## Getting started',
    '',
    '```bash',
    `${pm} install`,
    runScript(pm, 'dev'),
    '```',
    '',
    'Then open http://localhost:3000. Pages live in `app/`: edit `app/page.tsx` and the browser updates.',
    '',
    '## Scripts',
    '',
    '| Command | What it does |',
    '| --- | --- |',
    `| \`${runScript(pm, 'dev')}\` | Start the dev server with fast refresh |`,
    `| \`${runScript(pm, 'build')}\` | Build for production |`,
    `| \`${runScript(pm, 'start')}\` | Serve the production build |`,
  ];
  if (env.length > 0) {
    lines.push(
      '',
      '## Environment',
      '',
      'This app reads the variables below; `.env.example` documents them.',
      env.some((v) => v.devSecret)
        ? '`.env.development.local` holds throwaway secrets for `dev` only; set real values in production.'
        : 'All are optional in development.',
      '',
      ...env.map((v) => `- \`${v.name}\`: ${v.description}`),
    );
  }
  lines.push('');
  return lines.join('\n');
}

/**
 * The package manager to install with: the one that ran us (`pnpm create`,
 * `yarn create`, `bun create`), else pnpm when it is installed (faster
 * installs), else npm.
 */
export function detectPackageManager(userAgent = process.env.npm_config_user_agent ?? ''): PackageManager {
  for (const pm of ['pnpm', 'yarn', 'bun'] as const) {
    if (userAgent.startsWith(pm)) return pm;
  }
  pnpmAvailable ??= (() => {
    try {
      runTool('pnpm', ['--version'], { stdio: ['ignore', 'ignore', 'ignore'] });
      return true;
    } catch {
      return false;
    }
  })();
  return pnpmAvailable ? 'pnpm' : 'npm';
}
let pnpmAvailable: boolean | undefined;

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
    '# dependencies',
    'node_modules',
    '',
    '# build output',
    '.pledge',
    '.pledge-releases',
    '.pledge-release.json',
    'dist',
    '*.tsbuildinfo',
    'coverage',
    '',
    '# env files (.env.example is committed)',
    '.env',
    '.env*.local',
    '',
    '# logs and OS files',
    '*.log',
    '.DS_Store',
  ].join('\n');
}
