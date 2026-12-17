/**
 * `pledge upgrade --security`: security fixes skip the release wait.
 *
 * New apps install a release only once it is a day old (pnpm's
 * `minimumReleaseAge`): most malicious publishes are caught within hours.
 * That also holds back a security fix. This command asks OSV (api.osv.dev)
 * which installed packages have advisories, finds the release that fixes
 * each, and when that release is still inside the wait, adds just that
 * package to `minimumReleaseAgeExclude`, with a comment naming the advisory
 * and when the exception ends, then installs it. The next run removes
 * exceptions whose day has passed. Sent: package names and versions only.
 */

import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export interface InstalledPackage { name: string; version: string }

export interface SecurityFix {
  name: string;
  installed: string;
  fixed: string;
  advisories: string[];
  /** When the fixing release was published (npm registry). */
  publishedAt?: string;
  /** The fix is younger than the release wait: it needs an exception. */
  heldByWait: boolean;
}

type Fetch = typeof fetch;
const OSV = 'https://api.osv.dev/v1';
const REGISTRY = 'https://registry.npmjs.org';

/** Numeric semver compare (prerelease tags sort before the release). */
export function compareSemver(a: string, b: string): number {
  const parse = (v: string) => {
    const [core, pre] = v.replace(/^v/, '').split('-', 2);
    return { nums: core.split('.').map((n) => parseInt(n, 10) || 0), pre };
  };
  const x = parse(a);
  const y = parse(b);
  for (let i = 0; i < 3; i++) if ((x.nums[i] ?? 0) !== (y.nums[i] ?? 0)) return (x.nums[i] ?? 0) - (y.nums[i] ?? 0);
  if (x.pre && !y.pre) return -1;
  if (!x.pre && y.pre) return 1;
  return (x.pre ?? '').localeCompare(y.pre ?? '');
}

interface OsvVuln {
  id: string;
  aliases?: string[];
  affected?: Array<{ package?: { ecosystem?: string; name?: string }; ranges?: Array<{ type?: string; events?: Array<{ introduced?: string; fixed?: string }> }> }>;
}

/** The release that fixes `vuln` for `installed`: the first `fixed` after the range that contains it. */
export function fixedVersionFor(vuln: OsvVuln, name: string, installed: string): string | null {
  const candidates: string[] = [];
  for (const a of vuln.affected ?? []) {
    if (a.package?.ecosystem !== 'npm' || a.package.name !== name) continue;
    for (const r of a.ranges ?? []) {
      let introduced: string | undefined;
      for (const e of r.events ?? []) {
        if (e.introduced !== undefined) introduced = e.introduced;
        if (e.fixed !== undefined) {
          const inRange = (introduced === undefined || introduced === '0' || compareSemver(installed, introduced) >= 0) && compareSemver(installed, e.fixed) < 0;
          if (inRange) candidates.push(e.fixed);
          introduced = undefined;
        }
      }
    }
  }
  return candidates.sort(compareSemver)[0] ?? null;
}

/** Advisories for installed packages, and the release that fixes each (OSV + npm registry). */
export async function findSecurityFixes(pkgs: InstalledPackage[], opts: { fetchImpl?: Fetch; waitMinutes?: number; now?: Date } = {}): Promise<SecurityFix[]> {
  const f = opts.fetchImpl ?? fetch;
  const now = (opts.now ?? new Date()).getTime();
  const waitMs = (opts.waitMinutes ?? 1440) * 60_000;
  const unique = [...new Map(pkgs.map((p) => [`${p.name}@${p.version}`, p])).values()];
  const fixes = new Map<string, SecurityFix>();
  const vulnCache = new Map<string, OsvVuln>();
  for (let i = 0; i < unique.length; i += 500) {
    const batch = unique.slice(i, i + 500);
    const res = await f(`${OSV}/querybatch`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ queries: batch.map((p) => ({ package: { ecosystem: 'npm', name: p.name }, version: p.version })) }) });
    if (!res.ok) throw new Error(`OSV answered ${res.status}`);
    const { results } = (await res.json()) as { results: Array<{ vulns?: Array<{ id: string }> }> };
    for (const [j, r] of results.entries()) {
      const pkg = batch[j];
      for (const { id } of r.vulns ?? []) {
        if (!/^[A-Za-z0-9-]+$/.test(id)) continue;
        let vuln = vulnCache.get(id);
        if (!vuln) {
          const vr = await f(`${OSV}/vulns/${id}`);
          if (!vr.ok) continue;
          vuln = (await vr.json()) as OsvVuln;
          vulnCache.set(id, vuln);
        }
        const fixed = fixedVersionFor(vuln, pkg.name, pkg.version);
        if (!fixed) continue;
        const key = `${pkg.name}@${pkg.version}`;
        const cur = fixes.get(key);
        const ghsa = [vuln.id, ...(vuln.aliases ?? [])].find((x) => x.startsWith('GHSA-')) ?? vuln.id;
        if (cur) {
          if (compareSemver(fixed, cur.fixed) > 0) cur.fixed = fixed;
          if (!cur.advisories.includes(ghsa)) cur.advisories.push(ghsa);
        } else {
          fixes.set(key, { name: pkg.name, installed: pkg.version, fixed, advisories: [ghsa], heldByWait: false });
        }
      }
    }
  }
  // Only plain npm names and semver versions go on: they reach the registry
  // URL, pnpm-workspace.yaml and the pnpm command line.
  for (const [key, fix] of fixes) if (!NPM_NAME.test(fix.name) || !SEMVER.test(fix.fixed)) fixes.delete(key);
  for (const fix of fixes.values()) {
    const meta = await f(`${REGISTRY}/${fix.name.replace('/', '%2F')}`);
    if (!meta.ok) continue;
    const time = ((await meta.json()) as { time?: Record<string, string> }).time?.[fix.fixed];
    if (time) {
      fix.publishedAt = time;
      fix.heldByWait = now - Date.parse(time) < waitMs;
    }
  }
  return [...fixes.values()].sort((a, b) => a.name.localeCompare(b.name));
}

const NPM_NAME = /^(@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/;
const SEMVER = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const MARK = '# pledge upgrade --security:';

/** The wait, in minutes, from pnpm-workspace.yaml (null when none is set). */
export function releaseWaitMinutes(yaml: string): number | null {
  const m = /^minimumReleaseAge:\s*(\d+)\s*$/m.exec(yaml);
  return m ? Number(m[1]) : null;
}

/**
 * Adds a dated exception per held fix to `minimumReleaseAgeExclude` and drops
 * the framework's own exceptions whose time has passed. Other entries are kept as they are.
 */
export function updateReleaseWaitExceptions(yaml: string, fixes: SecurityFix[], waitMinutes: number, now = new Date()): { yaml: string; added: string[]; expired: string[] } {
  const lines = yaml.split(/\r?\n/);
  const nl = yaml.includes('\r\n') ? '\r\n' : '\n';
  let start = lines.findIndex((l) => /^minimumReleaseAgeExclude:\s*$/.test(l));
  if (start === -1) {
    if (lines.length && lines[lines.length - 1] === '') lines.pop();
    lines.push('minimumReleaseAgeExclude:');
    start = lines.length - 1;
    lines.push('');
  }
  let end = start + 1;
  while (end < lines.length && /^\s+-\s/.test(lines[end])) end++;
  const expired: string[] = [];
  const kept = lines.slice(start + 1, end).filter((l) => {
    const m = new RegExp(`^\\s+-\\s+'?([^'\\s]+)'?\\s+${MARK.replace(/[.*+?^${}()|[\]\\-]/g, '\\$&')} .* until (\\S+)$`).exec(l);
    if (m && Date.parse(m[2]) <= now.getTime()) {
      expired.push(m[1]);
      return false;
    }
    return true;
  });
  const present = new Set(kept.map((l) => /^\s+-\s+'?([^'\s]+)'?/.exec(l)?.[1]));
  const until = new Date(now.getTime() + waitMinutes * 60_000).toISOString().replace(/\.\d+Z$/, 'Z');
  const added: string[] = [];
  for (const fix of fixes.filter((x) => x.heldByWait)) {
    if (present.has(fix.name)) continue;
    present.add(fix.name);
    added.push(fix.name);
    kept.push(`  - '${fix.name}' ${MARK} ${fix.advisories.join(', ')} fixed in ${fix.fixed}, until ${until}`);
  }
  lines.splice(start + 1, end - start - 1, ...kept);
  return { yaml: lines.join(nl), added, expired };
}

export async function securityUpgradeCommand(rootDir: string, opts: { check?: boolean; skipInstall?: boolean; fetchImpl?: Fetch; now?: Date; run?: (cmd: string, args: string[]) => void } = {}): Promise<number> {
  const { generateSBOM } = await import('pledgestack-server');
  const pkgs = (generateSBOM(rootDir).components ?? []) as InstalledPackage[];
  const wsPath = join(rootDir, 'pnpm-workspace.yaml');
  const yaml = existsSync(wsPath) ? readFileSync(wsPath, 'utf8') : '';
  const wait = releaseWaitMinutes(yaml);
  console.log(`\n  Checking ${pkgs.length} installed package(s) against OSV advisories...\n`);
  let fixes: SecurityFix[];
  try {
    fixes = await findSecurityFixes(pkgs, { fetchImpl: opts.fetchImpl, waitMinutes: wait ?? 0, now: opts.now });
  } catch (err) {
    console.error(`  ✖ Could not check advisories: ${err instanceof Error ? err.message : String(err)}. Nothing was changed.\n`);
    return 2;
  }
  const { yaml: next, added, expired } = wait === null ? { yaml, added: [], expired: [] } : updateReleaseWaitExceptions(yaml, fixes, wait, opts.now);
  for (const name of expired) console.log(`  - ${name}: the release-wait exception has ended (removed)`);
  if (!fixes.length) {
    if (next !== yaml && !opts.check) writeFileSync(wsPath, next);
    console.log('  ✓ No installed package has a known advisory with a fix.\n');
    return 0;
  }
  for (const f of fixes) {
    const held = f.heldByWait ? `  (released ${f.publishedAt?.slice(0, 16)}Z: inside the ${wait}-minute wait, exception added)` : '';
    console.log(`  ! ${f.name} ${f.installed} → ${f.fixed}  ${f.advisories.join(', ')}${held}`);
  }
  if (opts.check) {
    console.log('\n  --check: nothing was changed.\n');
    return 1;
  }
  if (next !== yaml) writeFileSync(wsPath, next);
  if (added.length) console.log(`\n  pnpm-workspace.yaml: ${added.length} dated exception(s) to the release wait; they lapse on their own.`);
  if (!opts.skipInstall) {
    const run = opts.run ?? ((cmd: string, args: string[]) => {
      // Package names and versions are validated above (OSV ids, npm names); pnpm resolves them.
      execFileSync(cmd, args, { cwd: rootDir, stdio: 'inherit', shell: process.platform === 'win32' });
    });
    for (const f of fixes) run('pnpm', ['update', '--depth', 'Infinity', `${f.name}@${f.fixed}`]);
  }
  console.log('');
  return 0;
}
