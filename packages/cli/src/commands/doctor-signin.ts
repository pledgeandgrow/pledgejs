/**
 * ROADMAP-5 goal 520: `pledge doctor` names the sign-ins the brute-force
 * guard does not reach. The guard covers known paths (`isAuthPath`) and
 * counts 401 answers there; a password checked in a server action, on another
 * path, or behind a redirect needs a lockout of its own.
 */
import { existsSync, readFileSync, statSync } from 'node:fs';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { resolveRoutes, scanAppDir } from 'pledgestack-core';
import { isAuthPath } from 'pledgestack-server';
import type { PledgeConfig } from 'pledgestack-shared';
import type { Diagnostic } from './doctor';
import { appSources, withoutComments } from './doctor-scaling';

/** Code that compares a password with its stored hash. */
const CHECKS_PASSWORD = /\bverifyPassword\s*\(|\bpassword\s*[!?]?\s*\.\s*verify\s*\(|\b(?:bcrypt(?:js)?|argon2|scrypt)\s*\.\s*(?:compare|verify)(?:Sync)?\s*\(/;
/** Code that counts failures itself: the account lockout, or a form with `protect`. */
const COUNTS_FAILURES = /\.\s*recordFailure\s*\(|\brecordFailedAttempt\s*\(|\bprotect\s*:\s*(?!false\b|['"]off['"])/;
/** What makes the guard count an answer. */
const REFUSES_WITH_401 = /\b401\b|unauthori[sz]ed/i;
const IS_ACTION = /^\s*['"]use server['"]|\bserverAction\s*\(|\bcreateServerFn\s*\(/m;

/** The app's own file an import names, or null for a package. */
function resolveImport(from: string, spec: string, config: Pick<PledgeConfig, 'rootDir' | 'appDir' | 'middlewarePath'>): string | null {
  const alias = /^[@~]\/(.*)$/.exec(spec);
  const bases = spec.startsWith('.')
    ? [resolve(dirname(from), spec)]
    : alias ? ['', config.appDir || 'app', 'src'].map((dir) => join(config.rootDir, dir, alias[1])) : [];
  for (const base of bases) {
    const stem = base.replace(/\.[mc]?jsx?$/, '');
    for (const file of [base, ...['.ts', '.tsx', '.js', '.jsx', '.mjs', '/index.ts', '/index.tsx', '/index.js'].map((end) => stem + end)]) {
      if (existsSync(file) && statSync(file).isFile()) return resolve(file);
    }
  }
  return null;
}

export async function checkSignInGuards(
  config: Pick<PledgeConfig, 'rootDir' | 'appDir' | 'middlewarePath' | 'authPaths' | 'i18n' | 'bruteForceProtection'>,
  diags: Diagnostic[],
): Promise<void> {
  const texts = new Map<string, string>();
  const read = (file: string): string => {
    let text = texts.get(file);
    if (text === undefined) texts.set(file, (text = withoutComments(readFileSync(file, 'utf8'))));
    return text;
  };
  const sources = appSources(config.rootDir, config.appDir || 'app', config.middlewarePath).map((file) => resolve(file));
  if (!sources.some((file) => CHECKS_PASSWORD.test(read(file)))) return;

  /** The code an entry runs: the file and all the app's files it imports. */
  const reach = (entry: string): string => {
    const seen = new Set([entry]);
    for (const file of seen) {
      for (const m of read(file).matchAll(/(?:\bfrom|\bimport|\bimport\s*\()\s*['"]([^'"]+)['"]/g)) {
        const next = resolveImport(file, m[1], config);
        if (next) seen.add(next);
      }
    }
    return [...seen].map(read).join('\n');
  };

  const appPath = join(config.rootDir, config.appDir || 'app');
  const patterns = new Map<string, string>();
  if (existsSync(appPath)) {
    for (const r of resolveRoutes(await scanAppDir(appPath), config as PledgeConfig)) {
      if (/^route\.[^.]+$/.test(basename(r.filePath))) patterns.set(resolve(r.filePath), r.pattern);
    }
  }

  let found = 0;
  let open = 0;
  const warn = (message: string, fix: string): void => { open++; diags.push({ level: 'warning', category: 'Auth', message, fix }); };
  const OWN = 'count failures with AccountLockoutManager (`lockout.isLocked` / `recordFailure` from pledgestack/auth) or use a kit action with `protect: \'strict\'`';
  for (const file of sources) {
    const pattern = patterns.get(file);
    const isAction = IS_ACTION.test(read(file));
    if (pattern === undefined && !isAction) continue;
    const code = reach(file);
    if (!CHECKS_PASSWORD.test(code)) continue;
    found++;
    if (COUNTS_FAILURES.test(code)) continue;
    const name = relative(config.rootDir, file).replaceAll('\\', '/');
    if (isAction) warn(`${name}: a server action checks a password, and nothing locks out who keeps guessing`, `In the action, ${OWN}`);
    else if (config.bruteForceProtection === false) warn(`${name} checks a password, and bruteForceProtection is off`, `Remove \`bruteForceProtection: false\`, or ${OWN}`);
    else if (!isAuthPath(pattern!, config)) warn(`${name} checks a password at ${pattern}, a path the brute-force guard does not cover`, `Add it in pledge.config.ts: authPaths: ['${pattern}'], or ${OWN}`);
    else if (!REFUSES_WITH_401.test(code)) warn(`${name} checks a password but never answers 401, so the brute-force guard counts no failure`, `Answer a wrong password with status 401, or ${OWN}`);
  }
  if (found > 0 && open === 0) diags.push({ level: 'ok', category: 'Auth', message: `Every sign-in found (${found}) locks out who keeps guessing` });
}
