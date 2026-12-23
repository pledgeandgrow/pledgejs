/** `pledge support`: what a maintainer needs to know about a project, without anything private in it. */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir, totalmem, userInfo } from 'node:os';
import { join, resolve } from 'node:path';
import type { PledgeConfig } from 'pledgestack-shared';
import { runDoctorChecks } from './doctor';
import { listRoutes } from './routes';

/** Packages whose version matters to a bug in PledgeStack. */
const OURS = ['pledgestack', 'pledgepack', 'create-pledge-app', 'react', 'react-dom', 'typescript', 'tailwindcss', 'vite', 'sharp'];

/** The shape of a setting: names, switches and numbers. Text is private until proven otherwise. */
function shape(value: unknown, depth = 0): unknown {
  if (typeof value === 'boolean' || typeof value === 'number' || value === null) return value;
  if (Array.isArray(value)) return `list of ${value.length}`;
  if (typeof value === 'object') return depth >= 3 ? 'object' : Object.fromEntries(Object.entries(value as object).filter(([, v]) => v !== undefined).map(([k, v]) => [k, shape(v, depth + 1)]));
  return typeof value;
}

/** Every text in the settings, longest first: a doctor message may quote one. */
function texts(value: unknown): string[] {
  if (typeof value === 'string') return value.length >= 6 ? [value] : [];
  return value && typeof value === 'object' ? Object.values(value).flatMap(texts) : [];
}

export async function supportInfo(config: PledgeConfig): Promise<Record<string, unknown>> {
  const installed = (name: string): string | undefined => {
    try {
      return (JSON.parse(readFileSync(join(config.rootDir, 'node_modules', name, 'package.json'), 'utf8')) as { version?: string }).version;
    } catch {
      return undefined;
    }
  };
  let user = '';
  try {
    user = userInfo().username;
  } catch {
    // Containers may run as a user without a name.
  }
  const hide = [[config.rootDir, '<project>'], [homedir(), '<home>'], ...(user.length > 2 ? [[user, '<user>']] : [])].flatMap(([from, to]) => [[from, to], [from.replaceAll('\\', '/'), to]]);
  for (const text of texts({ ...config, rootDir: undefined }).sort((a, b) => b.length - a.length)) hide.push([text, '<setting>']);
  const clean = (text: string) => hide.reduce((out, [from, to]) => (from ? out.split(from).join(to) : out), text);
  const { routes, conflicts } = await listRoutes(config).catch(() => ({ routes: [], conflicts: [] }));
  const count = (kind: string) => routes.filter((r) => r.kind === kind).length;
  const doctor = await runDoctorChecks(config, { production: true });
  return {
    schema: 'pledge-support/v1',
    versions: { node: process.versions.node, ...Object.fromEntries(OURS.map((name) => [name, installed(name)]).filter(([, v]) => v)) },
    system: { platform: process.platform, arch: process.arch, memoryGB: Math.round(totalmem() / 1024 ** 3), container: existsSync('/.dockerenv'), ci: Boolean(process.env.CI) },
    packageManager: [['pnpm-lock.yaml', 'pnpm'], ['package-lock.json', 'npm'], ['yarn.lock', 'yarn'], ['bun.lock', 'bun']].find(([file]) => existsSync(join(config.rootDir, file)))?.[1] ?? 'unknown',
    config: shape({ ...config, rootDir: undefined }),
    app: { pages: count('page'), apiRoutes: count('api'), layouts: count('layout'), conflicts: conflicts.length, built: existsSync(join(config.rootDir, config.outDir, 'server')) },
    doctor: doctor.filter((d) => d.level === 'error' || d.level === 'warning').map((d) => ({ level: d.level, category: d.category, message: clean(d.message) })),
  };
}

export async function supportCommand(config: PledgeConfig, options: { output?: string } = {}): Promise<number> {
  const file = resolve(options.output ?? 'pledge-support.json');
  writeFileSync(file, `${JSON.stringify(await supportInfo(config), null, 2)}\n`);
  console.log(`\n  ✓ Wrote ${file}\n    Versions, system, names of settings, number of routes and what doctor finds. Read it before you share it.\n`);
  return 0;
}
