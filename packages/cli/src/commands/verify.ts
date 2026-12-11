/**
 * `pledge verify` — ROADMAP goal 96, CONTRACT §7.
 *
 * Proves that a build output directory (by default the app's `.pledge/`,
 * or `--dist <dir>` for a deployed copy) is exactly what the current
 * sources produce: it rebuilds into a sibling out dir with the same
 * `SOURCE_DATE_EPOCH`, then asks pledgepack's `verify-dist --against` to
 * compare the two trees byte for byte. Exit 0 = identical, 1 = differences
 * (listed), 2 = could not verify.
 */
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, rmSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';

/** The rebuild's out dir, next to the real one. */
export const VERIFY_OUT_DIR = '.pledge-verify';

/**
 * Sets `SOURCE_DATE_EPOCH` from the last git commit when unset, so two
 * builds of one commit carry the same timestamps. Returns the value used
 * (or undefined outside a git checkout).
 */
export function ensureSourceDateEpoch(rootDir: string, env: NodeJS.ProcessEnv = process.env): string | undefined {
  if (env.SOURCE_DATE_EPOCH && /^\d+$/.test(env.SOURCE_DATE_EPOCH)) return env.SOURCE_DATE_EPOCH;
  try {
    const out = execFileSync('git', ['log', '-1', '--format=%ct'], {
      cwd: rootDir,
      stdio: ['ignore', 'pipe', 'ignore'],
      encoding: 'utf-8',
    }).trim();
    if (/^\d+$/.test(out)) {
      env.SOURCE_DATE_EPOCH = out;
      return out;
    }
  } catch {
    // Not a git checkout — timestamps fall back to "now".
  }
  return undefined;
}

export interface VerifyPlan {
  dist: string;
  rebuildOutDir: string;
  rebuild: { command: string; args: string[]; env: Record<string, string> };
  compare: { binary: string; args: string[] };
}

/** Pure planning step (unit-tested): what `pledge verify` will run. */
export function planVerify(opts: {
  rootDir: string;
  outDir: string;
  dist?: string;
  cliEntry: string;
  binary: string;
  sourceDateEpoch?: string;
}): VerifyPlan {
  const dist = opts.dist
    ? (isAbsolute(opts.dist) ? opts.dist : resolve(opts.rootDir, opts.dist))
    : join(opts.rootDir, opts.outDir);
  const rebuildOutDir = join(opts.rootDir, VERIFY_OUT_DIR);
  return {
    dist,
    rebuildOutDir,
    rebuild: {
      command: process.execPath,
      args: [opts.cliEntry, 'build'],
      env: {
        PLEDGE_OUT_DIR: VERIFY_OUT_DIR,
        NODE_ENV: 'production',
        ...(opts.sourceDateEpoch ? { SOURCE_DATE_EPOCH: opts.sourceDateEpoch } : {}),
      },
    },
    compare: { binary: opts.binary, args: ['verify-dist', dist, '--against', rebuildOutDir] },
  };
}

function run(command: string, args: string[], cwd: string, env: Record<string, string> = {}): Promise<number> {
  return new Promise((res, rej) => {
    const child = spawn(command, args, { cwd, stdio: 'inherit', env: { ...process.env, ...env } });
    child.on('error', rej);
    child.on('close', (code) => res(code ?? 1));
  });
}

export async function verifyCommand(opts: { dist?: string; keep?: boolean } = {}): Promise<void> {
  const { loadConfig } = await import('../config-loader');
  const config = await loadConfig();
  const { resolveBinary } = await import('pledgestack-bundler-pledgepack');
  const binary = resolveBinary();
  if (!binary) {
    console.error('  ✖ pledge verify needs the pledgepack binary (verify-dist). Install pledgepack >= 0.5.0 or set PLEDGEPACK_BINARY.');
    process.exit(2);
  }
  const plan = planVerify({
    rootDir: config.rootDir,
    outDir: config.outDir,
    dist: opts.dist,
    cliEntry: process.argv[1],
    binary,
    sourceDateEpoch: ensureSourceDateEpoch(config.rootDir),
  });
  if (!existsSync(plan.dist)) {
    console.error(`  ✖ Nothing to verify: ${plan.dist} does not exist. Run "pledge build" first.`);
    process.exit(2);
  }

  console.log(`\n  PledgeStack — verifying ${plan.dist} against a fresh build\n`);
  rmSync(plan.rebuildOutDir, { recursive: true, force: true });
  let exitCode: number;
  try {
    const built = await run(plan.rebuild.command, plan.rebuild.args, config.rootDir, plan.rebuild.env);
    if (built !== 0) {
      console.error(`  ✖ Rebuild failed (exit ${built}) — cannot verify.`);
      exitCode = 2;
    } else {
      const code = await run(plan.compare.binary, plan.compare.args, config.rootDir);
      if (code === 0) console.log('\n  ✓ Build output matches a reproducible build from source.\n');
      else console.error('\n  ✖ Build output differs from a build of the current sources (files listed above).\n');
      exitCode = code === 0 ? 0 : 1;
    }
  } finally {
    if (!opts.keep) rmSync(plan.rebuildOutDir, { recursive: true, force: true });
  }
  process.exit(exitCode);
}
