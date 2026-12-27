/**
 * PledgeStack does not phone home.
 *
 * 1. Every host name in the framework's (non-test) source is listed in
 *    docs/network.md, with when a request goes there. A new host fails this
 *    test until it is documented.
 * 2. No row says `always`: nothing connects without a command or a setting.
 * 3. The documented rows are real: each names source files that exist and
 *    contain the host.
 * 4. Offline CLI work (help, the privacy manifest, the capability lock,
 *    the audit) opens no socket and resolves no name.
 */
import { describe, it, expect, afterEach, vi } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import net from 'node:net';
import dns from 'node:dns';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const HOST_RE = /https?:\/\/([A-Za-z0-9.-]+\.[a-z]{2,})/g;

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === 'dist' || name.startsWith('.') || name === '__snapshots__' || name === '__golden__') continue;
    const full = join(dir, name);
    if (statSync(full).isDirectory()) sourceFiles(full, out);
    else if (/\.tsx?$/.test(name) && !/\.(test|typetest|spec)\.tsx?$/.test(name) && !name.endsWith('.d.ts')) out.push(full);
  }
  return out;
}

function hostsInSource(): Map<string, Set<string>> {
  const hosts = new Map<string, Set<string>>();
  const packages = join(repoRoot, 'packages');
  for (const pkg of readdirSync(packages)) {
    const src = join(packages, pkg, 'src');
    if (!existsSync(src)) continue;
    for (const file of sourceFiles(src)) {
      for (const m of readFileSync(file, 'utf8').matchAll(HOST_RE)) {
        const host = m[1].toLowerCase();
        if (!hosts.has(host)) hosts.set(host, new Set());
        hosts.get(host)!.add(file.slice(repoRoot.length + 1).replace(/\\/g, '/'));
      }
    }
  }
  return hosts;
}

interface ContactRow { host: string; when: string; sources: string[] }

function parseDoc(): { contacted: ContactRow[]; named: string[] } {
  const doc = readFileSync(join(repoRoot, 'docs', 'network.md'), 'utf8');
  const section = (title: string) => doc.split(`## ${title}`)[1]?.split('\n## ')[0] ?? '';
  const rows = (text: string) => text.split('\n').filter((l) => /^\| `/.test(l)).map((l) => l.split('|').slice(1, -1).map((c) => c.trim()));
  const tick = (cell: string) => [...cell.matchAll(/`([^`]+)`/g)].map((m) => m[1]);
  return {
    contacted: rows(section('Hosts that can be contacted')).map((c) => ({ host: tick(c[0])[0], when: c[1], sources: tick(c[4]) })),
    named: rows(section('Hosts that are named but never contacted')).map((c) => tick(c[0])[0]),
  };
}

describe('no phone home: every host in the source is documented', () => {
  const found = hostsInSource();
  const doc = parseDoc();

  it('docs/network.md lists every host name the source contains', () => {
    const listed = new Set([...doc.contacted.map((r) => r.host), ...doc.named]);
    const missing = [...found.entries()].filter(([h]) => !listed.has(h)).map(([h, files]) => `${h} (${[...files].slice(0, 2).join(', ')})`);
    expect(missing, 'add these to docs/network.md, with when a request goes there').toEqual([]);
  });

  it('docs/network.md lists no host that is gone from the source', () => {
    const stale = [...doc.contacted.map((r) => r.host), ...doc.named].filter((h) => !found.has(h));
    expect(stale).toEqual([]);
  });

  it('nothing is contacted without a command or a setting', () => {
    expect(doc.contacted.length).toBeGreaterThan(5);
    for (const row of doc.contacted) expect(['opt-in', 'command', 'dev'], `${row.host}: ${row.when}`).toContain(row.when);
  });

  it('each documented request names the files that make it', () => {
    for (const row of doc.contacted) {
      expect(row.sources.length, row.host).toBeGreaterThan(0);
      for (const file of row.sources) {
        expect(existsSync(join(repoRoot, file)), `${row.host}: ${file}`).toBe(true);
        const text = readFileSync(join(repoRoot, file), 'utf8');
        // `pledge upgrade` reaches the registry through `npm view`, so it names npm, not the host.
        const viaNpm = row.host === 'registry.npmjs.org' && /['"`]npm['"`]/.test(text) && text.includes("'view'");
        expect(text.includes(row.host) || viaNpm, `${file} does not mention ${row.host}`).toBe(true);
      }
    }
  });

  it('the dev-only host is reachable only from dev code paths', () => {
    // esm.sh may appear in the dev import map and the dev CSP, nowhere else.
    const files = [...(found.get('esm.sh') ?? [])];
    expect(files.sort()).toEqual(['packages/server/src/node.ts', 'packages/shared/src/transforms.ts']);
    const nodeTs = readFileSync(join(repoRoot, 'packages/server/src/node.ts'), 'utf8');
    const at = nodeTs.indexOf("'https://esm.sh'");
    expect(nodeTs.slice(Math.max(0, at - 1500), at)).toMatch(/isDev|dev/);
  });

  it('the source has no telemetry or analytics endpoint of ours', () => {
    for (const host of found.keys()) {
      expect(host, 'a telemetry-looking host').not.toMatch(/telemetry|analytics|stats|metrics|sentry\.io|segment|posthog|mixpanel|amplitude/);
    }
  });
});

describe('no phone home: offline CLI work opens no connection', () => {
  let root: string | undefined;
  afterEach(() => {
    vi.restoreAllMocks();
    if (root) rmSync(root, { recursive: true, force: true });
    root = undefined;
    process.exitCode = undefined;
  });

  it('help, the privacy manifest, the capability lock and the audit make no network call', async () => {
    const calls: string[] = [];
    const trap = (what: string) => (...args: unknown[]) => { calls.push(`${what} ${String(args[0] && typeof args[0] === 'object' ? JSON.stringify(args[0]) : args[0])}`); throw new Error(`network call during an offline command: ${what}`); };
    vi.spyOn(net.Socket.prototype, 'connect').mockImplementation(trap('net.connect') as never);
    vi.spyOn(dns, 'lookup').mockImplementation(trap('dns.lookup') as never);
    vi.spyOn(dns.promises, 'lookup').mockImplementation(trap('dns.promises.lookup') as never);
    vi.stubGlobal('fetch', trap('fetch'));
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    vi.spyOn(process.stderr, 'write').mockImplementation(() => true);

    root = mkdtempSync(join(tmpdir(), 'pledge-offline-'));
    mkdirSync(join(root, 'app', 'lib'), { recursive: true });
    mkdirSync(join(root, '.pledge'));
    writeFileSync(join(root, 'app', 'lib', 'schema.ts'), `export const U = defineSchema('users', { id: f.id(), email: f.email().pii() });\n`);
    writeFileSync(join(root, '.pledge', '__pledge_ps_manifest.json'), JSON.stringify({ capabilities_report: { sharp: ['fs'] } }));

    const { helpText } = await import('../../cli/src/help');
    expect(helpText()).toContain('pledge');
    const { privacyCommand } = await import('../../cli/src/commands/privacy-manifest');
    await privacyCommand({ rootDir: root, outDir: '.pledge' }, {});
    const { capabilitiesCommand } = await import('../../cli/src/commands/capability-diff');
    expect(capabilitiesCommand(root)).toBe(0);
    expect(capabilitiesCommand(root, { check: true })).toBe(0);
    const { auditCommand } = await import('../../cli/src/commands/audit');
    await auditCommand({ dir: root, json: true });

    expect(calls).toEqual([]);
    vi.unstubAllGlobals();
  });
});
