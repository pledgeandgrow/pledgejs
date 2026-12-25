import { writeFileSync, existsSync, cpSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { createHash, randomBytes } from 'node:crypto';
import { basename, dirname, join, resolve, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync, spawn } from 'node:child_process';
import type { ExecFileSyncOptions } from 'node:child_process';
import prompts from 'prompts';
import { generateAgentsMd, readmeGuide } from './guides.js';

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

/** File-system failures a user can act on, in plain words (anything else keeps its stack trace). */
const FS_ERRORS: Record<string, string> = {
  EACCES: 'you do not have permission to write there',
  EPERM: 'you do not have permission to write there',
  EROFS: 'that disk is read-only',
  ENOSPC: 'the disk is full',
  EDQUOT: 'your disk quota is used up',
  ENAMETOOLONG: 'the path is too long',
};

/** One line for a failed write, or null when the error is not about the file system. */
export function fsErrorMessage(err: unknown): string | null {
  const e = err as NodeJS.ErrnoException | null;
  const why = e?.code ? FS_ERRORS[e.code] : undefined;
  if (!why) return null;
  return `Could not create the app: ${why}${e?.path ? ` (${sanitizeTerminal(e.path)})` : ''}. Nothing was left behind.`;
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
  saas: { title: 'SaaS Landing',   description: 'Marketing page with pricing, features, questions and sessions' },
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
    return `The "pledge" template (React + Rust backend via .psx) was removed in PledgeJS 0.3. ` +
      'Pick another template; move Rust code behind an HTTP service or WASM.';
  }
  return `--framework ${value} is no longer supported: PledgeJS 0.3 scaffolds React apps only. ` +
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
  /** Print the starters and exit. */
  list?: boolean;
  /** Print what would be created and exit. */
  dryRun?: boolean;
}

export const HELP_TEXT = `Usage: create-pledge-app [project-directory] [options]

Creates a PledgeJS app. Use "." to scaffold into the current (empty) directory.

Options:
  -t, --template <name>   Starter to use (see below)
      --use-pnpm          Install with pnpm (default when it runs create, or is installed next to npm)
      --use-npm           Install with npm
      --use-yarn          Install with yarn
      --use-bun           Install with bun
      --install           Install dependencies without asking
      --no-install        Skip installing dependencies
      --no-git            Don't initialise a git repository
      --list              List the starters, one name and description per line
      --dry-run           Print the files that would be created, and create nothing
  -y, --yes               Use the defaults for every option not given
  -f, --framework react   Accepted for compatibility; React is the only framework
  -v, --version           Print the create-pledge-app version
  -h, --help              Show this help

Templates:
${TEMPLATES.map((t) => `  ${t.padEnd(10)} ${TEMPLATE_INFO[t].description}`).join('\n')}

Examples:
  npm create pledge-app@latest my-app
  pnpm create pledge-app my-blog --template blog --no-install
  npx create-pledge-app . --template api --yes

npm keeps options for itself unless they follow "--":
  npm create pledge-app@latest my-app -- --template blog`;

function optionValue(arg: string, args: string[], i: number): [string | undefined, number] {
  const eq = arg.indexOf('=');
  if (eq !== -1) return [arg.slice(eq + 1), i];
  return [args[i + 1], i + 1];
}

/** Letters to change to turn `a` into `b` (Levenshtein), for "did you mean". */
function editDistance(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) {
      next[j] = Math.min(next[j - 1] + 1, row[j] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    row = next;
  }
  return row[b.length];
}

/** Names people type for a starter that is called something else here. */
const TEMPLATE_ALIASES: Record<string, Template> = {
  shop: 'ecommerce', store: 'ecommerce', 'e-commerce': 'ecommerce', rest: 'api', landing: 'saas', marketing: 'saas',
  'client-portal': 'portal', starter: 'default', basic: 'default',
};

/** ` Did you mean "blog"?` for a near miss, else an empty string. */
export function didYouMean(value: string, known: readonly string[]): string {
  const v = value.toLowerCase();
  const alias = TEMPLATE_ALIASES[v];
  if (alias && known.includes(alias)) return ` Did you mean "${alias}"?`;
  const best = known.map((k) => ({ k, d: editDistance(v, k) })).sort((a, b) => a.d - b.d)[0];
  return best && best.d <= Math.max(1, Math.floor(best.k.length / 3)) ? ` Did you mean "${best.k}"?` : '';
}

const OPTIONS = [
  '--template', '--framework', '--install', '--no-install', '--git', '--no-git', '--yes', '--help', '--version', '--list', '--dry-run',
  '--use-pnpm', '--use-npm', '--use-yarn', '--use-bun',
] as const;

/**
 * `npm create pledge-app my-app --template blog` (without `--`): npm keeps
 * the options, hands over only the words ("my-app", "blog") and leaves the
 * options in `npm_config_*`. Unread, that made a default app, or one called
 * "blog". Returns the arguments the user meant.
 */
export function recoverNpmOptions(args: string[], env: NodeJS.ProcessEnv = process.env): string[] {
  if (!(env.npm_config_user_agent ?? '').startsWith('npm/')) return args;
  const out = [...args];
  const template = env.npm_config_template;
  if (template && !args.some((a) => /^(-t|--template)(=|$)/.test(a))) {
    if (template !== 'true') out.push(`--template=${template}`);
    else {
      // npm read `--template blog` as a switch, followed by the word "blog".
      const last = out[out.length - 1];
      if (last !== undefined && !last.startsWith('-')) out.splice(-1, 1, `--template=${last}`);
    }
  }
  const has = (flag: string) => args.includes(flag);
  if (env.npm_config_install === '' && !has('--no-install')) out.push('--no-install');
  if (env.npm_config_git === '' && !has('--no-git')) out.push('--no-git');
  if (env.npm_config_dry_run === 'true' && !has('--dry-run')) out.push('--dry-run');
  for (const pm of PACKAGE_MANAGERS) {
    if (env[`npm_config_use_${pm}`] === 'true' && !has(`--use-${pm}`)) out.push(`--use-${pm}`);
  }
  return out;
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
        const missing = !val || val.startsWith('-');
        throw new CreateAppError(
          (missing ? `Unknown template "": ${flag} needs a name, such as ${flag} blog.` : `Unknown template "${sanitizeTerminal(val)}".${didYouMean(val, TEMPLATES)}`) +
            ` Available templates: ${TEMPLATES.join(', ')}.`,
        );
      }
      opts.template = val as Template;
    } else if (flag === '--framework' || flag === '-f') {
      const [val, next] = optionValue(arg, args, i);
      i = next;
      if (val && REMOVED_FRAMEWORKS.has(val)) throw new CreateAppError(removedOptionMessage('framework', val));
      if (!val || !FRAMEWORKS.includes(val as Framework)) {
        throw new CreateAppError(`Unknown framework "${sanitizeTerminal(val ?? '')}". PledgeJS scaffolds React apps only.`);
      }
      opts.framework = val as Framework;
    } else if (arg === '--install' || arg === '--no-install') {
      opts.installDeps = arg === '--install';
    } else if (arg === '--git' || arg === '--no-git') {
      opts.initGit = arg === '--git';
    } else if (arg.startsWith('--use-') && PACKAGE_MANAGERS.includes(arg.slice(6) as PackageManager)) {
      opts.packageManager = arg.slice(6) as PackageManager;
    } else if (arg === '--list') {
      opts.list = true;
    } else if (arg === '--dry-run') {
      opts.dryRun = true;
    } else if (arg === '--yes' || arg === '-y') {
      opts.yes = true;
    } else if (arg === '--help' || arg === '-h') {
      opts.help = true;
    } else if (arg === '--version' || arg === '-v') {
      opts.version = true;
    } else if (arg.startsWith('-') && arg !== '-') {
      // A typo such as `--tempalte blog` used to be ignored, making "blog"
      // the project name; refuse it instead.
      throw new CreateAppError(`Unknown option "${sanitizeTerminal(arg)}".${didYouMean(flag, OPTIONS)} Run create-pledge-app --help for the options.`);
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
    const message = err instanceof CreateAppError ? err.message : fsErrorMessage(err) ?? (err as Error)?.stack ?? String(err);
    console.error(`\n  ${message}\n`);
    process.exit(1);
  }
}

async function runCli(argv: string[]): Promise<void> {
  const given = argv.slice(2);
  const args = recoverNpmOptions(given);
  const cliOpts = parseArgs([...argv.slice(0, 2), ...args]);
  if (args.join(' ') !== given.join(' ')) {
    console.log(`npm kept some options for itself; using: ${sanitizeTerminal(args.join(' '))}\n(npm needs "--" before options: npm create pledge-app@latest my-app -- --template blog)\n`);
  }

  if (cliOpts.help) {
    console.log(HELP_TEXT);
    return;
  }
  if (cliOpts.version) {
    console.log(ownPackageJson().version ?? 'unknown');
    return;
  }
  if (cliOpts.list) {
    console.log(TEMPLATES.map((t) => `${t.padEnd(10)} ${TEMPLATE_INFO[t].description}`).join('\n'));
    return;
  }
  // A name that cannot be used is refused before any question is asked.
  if (cliOpts.name !== undefined) assertUsableTarget(cliOpts.name);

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
      validate: (val: string) => targetProblem(val) ?? true,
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

  if (cliOpts.dryRun) {
    assertUsableTarget(options.name);
    const files = plannedFiles(options);
    console.log(`Would create ${files.length} files in ${sanitizeTerminal(resolve(process.cwd(), options.name))}:\n`);
    console.log(files.map((f) => `  ${f}`).join('\n'));
    console.log('\nNothing was created (--dry-run).');
    return;
  }

  const result = await scaffold(options);
  // The app exists, but a script that asked for an installed one must notice.
  if (result.install === 'interrupted') process.exitCode = 130;
  else if (result.install === 'failed') process.exitCode = 1;
}

/** Why `name` cannot be scaffolded into, or null. */
export function targetProblem(name: string): string | null {
  const invalid = validateProjectName(name);
  if (invalid) return `Invalid project name: ${invalid}`;
  const targetDir = resolve(process.cwd(), name);
  if (!existsSync(targetDir)) return null;
  if (!statSync(targetDir).isDirectory()) return `"${sanitizeTerminal(name)}" already exists and is not a directory.`;
  const conflicts = conflictingEntries(targetDir);
  if (conflicts.length === 0) return null;
  const shown = conflicts.slice(0, 8).map((c) => `    ${sanitizeTerminal(c)}`).join('\n');
  const more = conflicts.length > 8 ? `\n    …and ${conflicts.length - 8} more` : '';
  return `Directory "${sanitizeTerminal(name)}" already exists and is not empty:\n${shown}${more}\n` +
    '  Choose another name, or empty the directory first.';
}

function assertUsableTarget(name: string): void {
  const problem = targetProblem(name);
  if (problem) throw new CreateAppError(problem);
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
  // With an extension too: `con.app` is the console on Windows.
  if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i.test(name)) {
    return `"${name}" is a reserved Windows device name`;
  }
  // Node.js looks for packages in every folder of this name above a file.
  if (/^node_modules$/i.test(name)) return '"node_modules" is reserved for installed packages';
  return null;
}

/**
 * Entries an otherwise empty target directory may already hold. README.md
 * and .gitignore are what a repository made on GitHub starts with: the
 * README is kept as it is, and missing lines are added to the .gitignore.
 */
const HARMLESS_ENTRIES = new Set(['README.md', '.gitignore', '.git', '.gitattributes', '.DS_Store', 'Thumbs.db', '.idea', '.vscode', 'LICENSE', 'LICENSE.md']);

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
  /** A setting the starter needs as it is, in development and on the server. */
  value?: string;
}

const SQLITE_PATH: EnvVar = { name: 'SQLITE_PATH', description: 'SQLite file to keep the data in, such as data/app.db (in memory when unset)' };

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
    // 10 MB files plus the rest of the form. The server's own limit is 1 MiB.
    { name: 'PLEDGE_MAX_BODY_SIZE', description: 'Largest request the server accepts, in bytes: room for a 10 MB file. Without it uploads over 1 MB are refused', value: '11534336' },
    { name: 'UPLOAD_DIR', description: 'Folder for uploaded files (default data/uploads; in memory in development)' },
    SQLITE_PATH,
  ],
  admin: [SQLITE_PATH],
};

/**
 * `.env.example`: every variable the template reads, documented. One without
 * a value is a comment: `NAME=` in a copy of this file would count as set, and
 * hide the value from a less specific file.
 */
export function generateEnvExample(template: Template): string | null {
  const vars = TEMPLATE_ENV[template];
  if (vars.length === 0) return null;
  return [
    '# Environment variables this app reads. Copy to .env.local (or set them in',
    '# your host): remove the # and fill in the value. .env*.local files are git-ignored.',
    ...vars.flatMap((v) => ['', `# ${v.description}`, v.value ? `${v.name}=${v.value}` : `# ${v.name}=`]),
  ].join('\n') + '\n';
}

/**
 * `.env.development.local`: random secrets, and settings the starter needs, so
 * that it runs on the first `pledge dev`. Only `pledge dev` loads this file (`build`/`start` load
 * `.env.production*`), so these throwaway values can never reach production.
 */
export function generateDevEnv(template: Template, random: () => string = () => randomBytes(32).toString('hex')): string | null {
  const vars = TEMPLATE_ENV[template].filter((v) => v.devSecret || v.value);
  if (vars.length === 0) return null;
  return [
    '# Generated by create-pledge-app for local development only. `pledge dev`',
    '# loads this file; `pledge build` and `pledge start` do not.',
    ...vars.map((v) => `${v.name}=${v.value ?? random()}`),
  ].join('\n') + '\n';
}

/** Starters that open SQLite through `pledgestack/kit` need `node:sqlite`, unflagged since Node 22.13. */
const SQLITE_NODE_RANGE = '>=22.13.0';

export function nodeSupportsSqlite(version = process.versions.node): boolean {
  const [major, minor] = version.split('.').map(Number);
  return major > 22 || (major === 22 && minor >= 13);
}

/** The folder of the pnpm workspace `dir` would become part of, or null. */
export function enclosingPnpmWorkspace(dir: string): string | null {
  for (let at = dirname(dir); ; at = dirname(at)) {
    if (existsSync(join(at, 'pnpm-workspace.yaml'))) return at;
    if (dirname(at) === at) return null;
  }
}

/** Every file of a template, relative to it, with forward slashes. */
function templateFiles(dir: string, base = dir): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const p = join(dir, entry);
    return statSync(p).isDirectory() ? templateFiles(p, base) : [relative(base, p).replaceAll('\\', '/')];
  });
}

/** The files generated next to the template's own, by name. */
function generatedFiles(
  projectName: string,
  versions: { pledgestack: string; pledgepack: string },
  template: Template,
  pm: PackageManager,
  targetDir: string,
): Map<string, string> {
  const files = new Map<string, string>();
  const json = (value: unknown) => JSON.stringify(value, null, 2) + '\n';
  files.set('package.json', json(generatePackageJson(projectName, versions, template, pm)));
  files.set('tsconfig.json', json(generateTsConfig(template)));
  files.set('eslint.config.mjs', ESLINT_CONFIG);
  files.set('.gitignore', generateGitignore() + '\n');
  const envExample = generateEnvExample(template);
  if (envExample) files.set('.env.example', envExample);
  const devEnv = generateDevEnv(template);
  if (devEnv) files.set('.env.development.local', devEnv);
  files.set('README.md', generateReadme(projectName, template, pm));
  files.set('AGENTS.md', generateAgentsMd(template, (script) => runScript(pm, script)));
  // Only pnpm reads this file, and one inside an existing workspace would
  // cut the app off from it.
  if (pm === 'pnpm' && !enclosingPnpmWorkspace(targetDir)) files.set('pnpm-workspace.yaml', PNPM_WORKSPACE);
  return files;
}

/** What `scaffold()` would create, sorted, for `--dry-run`. */
export function plannedFiles(options: Pick<CreateOptions, 'name' | 'template' | 'packageManager'>): string[] {
  const targetDir = resolve(process.cwd(), options.name);
  const own = (file: string) => (file === 'README.md' && existsSync(join(targetDir, file)) ? STARTER_README : file);
  const pm = options.packageManager ?? detectPackageManager();
  const versions = { pledgestack: 'latest', pledgepack: 'latest' };
  const generated = generatedFiles(basename(targetDir), versions, options.template, pm, targetDir);
  return [...new Set([...templateFiles(getTemplateDir(options.template)), ...[...generated.keys()].map(own)])].sort();
}

/** `lint` in every starter: above all, request input that no schema has checked. */
const ESLINT_CONFIG = `import parser from '@typescript-eslint/parser';
import pledge from 'pledgestack/eslint-plugin';

export default [
  { ignores: ['.pledge/**', 'out/**'] },
  { files: ['**/*.{ts,tsx}'], languageOptions: { parser } },
  // Request input without a schema, secrets in client code, eval, unchecked HTML.
  ...pledge.configs.recommended,
];
`;

const PNPM_WORKSPACE =
  // `allowBuilds` is the pnpm 11+ key; `onlyBuiltDependencies` is what pnpm
  // 10 reads (it ignores `allowBuilds`, and pnpm 11 ignores the legacy key —
  // emitting both makes the generated install work on either major without
  // a manual `approve-builds` step, which would otherwise leave pledgepack's
  // postinstall-downloaded native binary missing and `pledge build` broken).
  'allowBuilds:\n  pledgepack: true\n  esbuild: true\n' +
  'onlyBuiltDependencies:\n  - pledgepack\n  - esbuild\n';

/** Where the starter's README goes when the folder already has one. */
const STARTER_README = 'STARTER.md';

export interface ScaffoldResult {
  /** The app's folder. */
  dir: string;
  /** What became of the dependency install. */
  install: 'done' | 'skipped' | 'failed' | 'interrupted';
}

export async function scaffold(options: CreateOptions): Promise<ScaffoldResult> {
  const { name, template, installDeps } = options;
  assertUsableTarget(name);
  if (!TEMPLATES.includes(template)) throw new CreateAppError(`Unknown template "${sanitizeTerminal(String(template))}".`);
  const targetDir = resolve(process.cwd(), name);
  const inPlace = name === '.';

  const pm = options.packageManager ?? detectPackageManager();
  // Told before anything is created: an app without packages is no use to
  // someone who asked for them.
  if (installDeps && options.packageManager && !toolAvailable(pm)) {
    throw new CreateAppError(
      `${pm} is not installed, so the app was not created. Install ${pm}, choose another package manager (such as --use-npm), or add --no-install.`,
    );
  }
  const projectName = basename(targetDir);

  console.log(`\nCreating a new PledgeJS app in ${sanitizeTerminal(targetDir)}\n`);
  console.log(`  Template: ${template}\n`);

  if (TOOLKIT_STARTERS.has(template) && !nodeSupportsSqlite()) {
    console.warn(
      `  ⚠ The ${template} starter stores data with node:sqlite, built into Node ${SQLITE_NODE_RANGE.slice(2)}+.\n` +
        `    You are on Node ${process.versions.node}: upgrade Node, or add better-sqlite3 to the app.\n`,
    );
  }

  console.log('Resolving latest package versions...\n');
  const versions = await resolveLatestVersions();
  if (versions.pledgestack === 'latest') {
    console.warn(
      `  ⚠ Could not read the current versions from ${sanitizeTerminal(new URL(registryBase()).host)} (offline, or a proxy or private registry?).\n` +
        '    package.json asks for "latest"; once the packages are installed, replace it with the version you got.\n',
    );
  }

  const templateDir = getTemplateDir(template);
  verifyTemplateIntegrity(templateDir);

  // A half-copied app (disk full, no permission) is removed again: only what
  // was created here, never what the folder already held.
  const existed = existsSync(targetDir);
  const before = new Set(existed ? readdirSync(targetDir) : []);
  const gitignore = before.has('.gitignore') ? readFileSync(join(targetDir, '.gitignore')) : null;
  let devEnv = false;
  try {
    devEnv = writeApp(targetDir, templateDir, projectName, versions, template, pm);
  } catch (err) {
    const created = existed ? readdirSync(targetDir).filter((e) => !before.has(e)).map((e) => join(targetDir, e)) : [targetDir];
    for (const path of created) rmSync(path, { recursive: true, force: true });
    if (gitignore) writeFileSync(join(targetDir, '.gitignore'), gitignore);
    throw err;
  }

  const workspace = pm === 'pnpm' ? enclosingPnpmWorkspace(targetDir) : null;
  if (workspace) {
    console.log(
      `  This folder is inside the pnpm workspace at ${sanitizeTerminal(workspace)}.\n` +
        '  Add the app to its "packages", and "pledgepack: true" and "esbuild: true" to its "allowBuilds".\n',
    );
  }

  let install: ScaffoldResult['install'] = 'skipped';
  if (installDeps) {
    console.log(`Installing dependencies with ${pm}...\n`);
    install = await installDependencies(pm, targetDir);
    if (install === 'failed') console.warn(`\n  ⚠ Installing dependencies failed. The app itself is complete.\n`);
    if (install === 'interrupted') console.warn('\n  Installing was stopped. The app itself is complete.\n');
  }

  if (options.initGit && install !== 'interrupted') {
    const git = tryGitInit(targetDir);
    if (git === 'committed') console.log('Initialized a git repository with a first commit.\n');
    if (git === 'uncommitted') {
      console.log('Initialized a git repository. The first commit is yours to make: git could not commit (is user.name and user.email set?).\n');
    }
  }

  console.log(`${install === 'failed' || install === 'interrupted' ? 'Created' : 'Success! Created'} ${sanitizeTerminal(projectName)} at ${sanitizeTerminal(targetDir)}\n`);
  console.log('Next steps:\n');
  if (!inPlace) console.log(`  cd ${sanitizeTerminal(name)}`);
  if (install !== 'done') console.log(`  ${pm} install`);
  console.log(`  ${runScript(pm, 'dev')}\n`);
  console.log(`Then open http://localhost:3000. ${before.has('README.md') ? STARTER_README : 'README.md'} says what is in the app and what to do before it goes live.\n`);
  if (devEnv) console.log('  Development secrets were generated in .env.development.local; see .env.example for production.\n');
  return { dir: targetDir, install };
}

/** Copies the template and writes the generated files. Returns whether development secrets were generated. */
function writeApp(
  targetDir: string,
  templateDir: string,
  projectName: string,
  versions: { pledgestack: string; pledgepack: string },
  template: Template,
  pm: PackageManager,
): boolean {
  mkdirSync(targetDir, { recursive: true });
  cpSync(templateDir, targetDir, { recursive: true });

  // RFC 9116 wants Expires at most a year out; a date fixed in the template
  // would go stale for every app scaffolded after it.
  const securityTxt = join(targetDir, 'public', '.well-known', 'security.txt');
  if (existsSync(securityTxt)) {
    writeFileSync(securityTxt, readFileSync(securityTxt, 'utf8').replace(/^Expires: .*$/m, `Expires: ${securityTxtExpiry()}`));
  }

  const generated = generatedFiles(projectName, versions, template, pm, targetDir);
  for (const [file, text] of generated) {
    const path = join(targetDir, file);
    // A README the folder already had is the user's: ours goes next to it.
    if (file === 'README.md' && existsSync(path)) writeFileSync(join(targetDir, STARTER_README), text);
    else if (file === '.gitignore' && existsSync(path)) writeFileSync(path, mergeGitignore(readFileSync(path, 'utf8'), text));
    else writeFileSync(path, text);
  }
  return generated.has('.env.development.local');
}

/** `existing`, with the lines of `ours` it lacks at the end: secrets must not be committed. */
export function mergeGitignore(existing: string, ours: string): string {
  const has = new Set(existing.split(/\r?\n/).map((l) => l.trim()));
  const missing = ours.split('\n').filter((l) => l !== '' && !l.startsWith('#') && !has.has(l));
  if (missing.length === 0) return existing;
  return `${existing.trimEnd()}\n\n# PledgeJS\n${missing.join('\n')}\n`;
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
function toolCommand(tool: string, args: string[]): [string, string[]] {
  for (const a of [tool, ...args]) {
    if (!/^[\w.-]+$/.test(a)) throw new Error(`refusing to run a command with argument ${JSON.stringify(a)}`);
  }
  // Node quotes the joined command: cmd.exe /d /s /c "pnpm install".
  return process.platform === 'win32'
    ? [process.env.ComSpec ?? 'cmd.exe', ['/d', '/s', '/c', [tool, ...args].join(' ')]]
    : [tool, args];
}

function runTool(tool: string, args: string[], opts: ExecFileSyncOptions = {}): void {
  execFileSync(...toolCommand(tool, args), opts);
}

function toolAvailable(tool: string): boolean {
  try {
    runTool(tool, ['--version'], { stdio: ['ignore', 'ignore', 'ignore'] });
    return true;
  } catch {
    return false;
  }
}

/**
 * Runs the install. Ctrl+C reaches the package manager as well (same
 * terminal): it is left to stop by itself, so that this process can still
 * say that the app exists and how to go on.
 */
function installDependencies(pm: PackageManager, cwd: string): Promise<'done' | 'failed' | 'interrupted'> {
  return new Promise((done) => {
    let interrupted = false;
    const onInterrupt = () => { interrupted = true; };
    process.on('SIGINT', onInterrupt);
    const finish = (ok: boolean, signal?: NodeJS.Signals | null) => {
      process.off('SIGINT', onInterrupt);
      done(interrupted || signal === 'SIGINT' ? 'interrupted' : ok ? 'done' : 'failed');
    };
    const child = spawn(...toolCommand(pm, ['install']), { cwd, stdio: 'inherit' });
    child.once('error', () => finish(false));
    child.once('exit', (code, signal) => finish(code === 0, signal));
  });
}

/** How to run a package.json script with each package manager. */
export function runScript(pm: PackageManager, script: string): string {
  return pm === 'npm' || pm === 'bun' ? `${pm} run ${script}` : `${pm} ${script}`;
}

/**
 * `git init` plus a first commit, as create-next-app does. Skipped inside an
 * existing repository or without git. A missing git identity leaves the
 * repository initialised but uncommitted. Returns what was made, or null.
 */
function tryGitInit(dir: string): 'committed' | 'uncommitted' | null {
  // git is a real executable on every platform (no .cmd shim), so it is
  // spawned directly, never through a shell.
  const git = (...args: string[]) => execFileSync('git', args, { cwd: dir, stdio: 'ignore' });
  try {
    git('rev-parse', '--is-inside-work-tree');
    return null; // already in a repository
  } catch {
    /* not in a repository — continue */
  }
  try {
    git('init', '--quiet');
  } catch {
    return null; // git missing
  }
  try {
    git('checkout', '--quiet', '-b', 'main');
    git('add', '-A');
    git('commit', '--quiet', '--no-verify', '-m', 'Initial commit from create-pledge-app');
  } catch {
    return 'uncommitted'; // no git identity configured: keep the initialised repository
  }
  return 'committed';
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
  // A file missing from a damaged install would only show up as a broken app.
  const prefix = `${templateName}/`;
  for (const file of Object.keys(manifest.files)) {
    if (file.startsWith(prefix) && !existsSync(join(templateDir, file.slice(prefix.length)))) failures.push(`${file.slice(prefix.length)} (missing)`);
  }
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
  if (!cleaned) return 'my-pledge-app';
  // A package cannot depend on one of its own name: npm refuses to install
  // react into a project called "react".
  return APP_PACKAGES.has(cleaned) ? `${cleaned}-app` : cleaned;
}

/** Packages every generated app installs. */
const APP_PACKAGES: ReadonlySet<string> = new Set([
  'react', 'react-dom', 'react-refresh', 'pledgestack', 'pledgepack', 'typescript', 'esbuild', 'create-pledge-app',
]);

/** Starters built on the app toolkit (ROADMAP goals 83–85): they import `pledgestack/kit` and `pledgestack/secret`. */
const TOOLKIT_STARTERS: ReadonlySet<string> = new Set(['dashboard', 'ecommerce', 'portal', 'admin']);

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
      // Every starter ships tests/app.test.mjs, for Node's own test runner: nothing to install.
      ...(template ? { typecheck: 'pledge typecheck', lint: 'eslint .', test: 'node --test tests/app.test.mjs' } : {}),
    },
    dependencies: {
      react: '^19.2.0',
      'react-dom': '^19.2.0',
      // The React renderer is bundled inside `pledgestack` — no separate
      // `pledgestack-renderer-*` package is published.
      // So are the toolkit (`pledgestack/kit`), `pledgestack/secret` and
      // `pledgestack/ui`: only pledgestack and pledgepack are on npm.
      pledgestack: versions.pledgestack,
    },
    devDependencies: {
      pledgepack: versions.pledgepack,
      // pledgepack's dev server loads the React Refresh runtime from the app
      // (CONTRACT-V3 §6 `dev.fast_refresh`, ROADMAP-2 goal 114).
      'react-refresh': '^0.19.0',
      typescript: '^5.7.0',
      // `lint`: the rules of `pledgestack/eslint-plugin`, and the parser that lets ESLint read TypeScript.
      ...(template ? { eslint: '^9.0.0', '@typescript-eslint/parser': '^8.0.0' } : {}),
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
    `A [PledgeJS](https://github.com/pledgeandgrow/pledgejs) app, created with \`create-pledge-app\` from the **${template}** template: ${TEMPLATE_INFO[template].description.toLowerCase()}.`,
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
    `| \`${runScript(pm, 'typecheck')}\` | Check the types, routes and links included |`,
    `| \`${runScript(pm, 'lint')}\` | Find request input used without a schema, secrets in client code and \`eval\` |`,
    `| \`${runScript(pm, 'test')}\` | Start the app and check that it works (\`tests/\`) |`,
    '',
    ...readmeGuide(template),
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
      ...env.map((v) => `- \`${v.name}${v.value ? `=${v.value}` : ''}\`: ${v.description}`),
    );
  }
  lines.push('');
  return lines.join('\n');
}

/**
 * The package manager to install with: pnpm, yarn or bun when that ran us
 * (`pnpm create`, …). After `npm create`: pnpm when it is installed (faster
 * installs), else npm.
 */
export function detectPackageManager(userAgent = process.env.npm_config_user_agent ?? ''): PackageManager {
  for (const pm of ['pnpm', 'yarn', 'bun'] as const) {
    if (userAgent.startsWith(pm)) return pm;
  }
  pnpmAvailable ??= toolAvailable('pnpm');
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
      // Without it, `npx tsc` writes a .js file next to every source file.
      noEmit: true,
      // Files that Node loads itself, such as app/feed.ts, name their imports with the extension.
      allowImportingTsExtensions: true,
      jsx: 'react-jsx',
      ...(html ? { jsxImportSource: 'pledgestack/html' } : {}),
      // The framework's default aliases, so editors and `pledge typecheck` know them.
      paths: Object.fromEntries(['app', 'components', 'lib', 'styles', 'utils'].map((dir) => [`@/${dir}/*`, [`./${dir}/*`]])),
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
    '# holds real secrets when you use it; better: set them in your host',
    '.env.production',
    '',
    '# local data: databases and uploads hold personal data',
    '*.db',
    '*.db-*',
    '*.sqlite',
    '*.sqlite-*',
    '/data/',
    '/uploads/',
    '',
    '# logs and OS files',
    '*.log',
    '.DS_Store',
  ].join('\n');
}
