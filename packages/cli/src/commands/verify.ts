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
import { existsSync, renameSync, rmSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';

/** Where the existing build is parked while verify rebuilds in place. */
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
  /** The tree being checked (the existing build, moved aside, or --dist). */
  dist: string;
  /** Where the existing build is parked while the fresh build runs (no --dist). */
  parkedOutDir: string | null;
  /** The fresh build: the configured out dir, so every path is identical. */
  freshOutDir: string;
  rebuild: { command: string; args: string[]; env: Record<string, string> };
  compare: { binary: string; args: string[] };
}

/**
 * Pure planning step (unit-tested). The rebuild runs with the configured out
 * dir — same root, same paths — so the only differences verify-dist can see
 * are real ones. Without --dist the existing build is moved aside first and
 * put back afterwards.
 */
export function planVerify(opts: {
  rootDir: string;
  outDir: string;
  dist?: string;
  cliEntry: string;
  binary: string;
  sourceDateEpoch?: string;
}): VerifyPlan {
  const freshOutDir = join(opts.rootDir, opts.outDir);
  const parkedOutDir = opts.dist ? null : join(opts.rootDir, VERIFY_OUT_DIR);
  const dist = opts.dist ? (isAbsolute(opts.dist) ? opts.dist : resolve(opts.rootDir, opts.dist)) : (parkedOutDir as string);
  return {
    dist,
    parkedOutDir,
    freshOutDir,
    rebuild: {
      command: process.execPath,
      args: [opts.cliEntry, 'build'],
      env: {
        NODE_ENV: 'production',
        ...(opts.sourceDateEpoch ? { SOURCE_DATE_EPOCH: opts.sourceDateEpoch } : {}),
      },
    },
    compare: { binary: opts.binary, args: ['verify-dist', dist, '--against', freshOutDir] },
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
  const existing = plan.parkedOutDir ? plan.freshOutDir : plan.dist;
  if (!existsSync(existing)) {
    console.error(`  ✖ Nothing to verify: ${existing} does not exist. Run "pledge build" first.`);
    process.exit(2);
  }

  console.log(`\n  PledgeStack — verifying ${existing} against a fresh build\n`);
  let freshBackup: string | null = null;
  if (plan.parkedOutDir) {
    rmSync(plan.parkedOutDir, { recursive: true, force: true });
    renameSync(plan.freshOutDir, plan.parkedOutDir);
  } else if (existsSync(plan.freshOutDir)) {
    // --dist: keep the local build out of the way too, restore it afterwards.
    freshBackup = `${plan.freshOutDir}.verify-backup`;
    rmSync(freshBackup, { recursive: true, force: true });
    renameSync(plan.freshOutDir, freshBackup);
  }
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
    // Put the original build back where it was; --keep leaves the fresh one
    // next to it for inspection.
    const restoreFrom = plan.parkedOutDir ?? freshBackup;
    if (restoreFrom && existsSync(restoreFrom)) {
      if (opts.keep) {
        rmSync(`${plan.freshOutDir}.fresh`, { recursive: true, force: true });
        if (existsSync(plan.freshOutDir)) renameSync(plan.freshOutDir, `${plan.freshOutDir}.fresh`);
      } else {
        rmSync(plan.freshOutDir, { recursive: true, force: true });
      }
      renameSync(restoreFrom, plan.freshOutDir);
    }
  }
  process.exit(exitCode);
}
