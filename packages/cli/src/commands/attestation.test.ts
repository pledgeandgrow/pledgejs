import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { resolveConfig, type PledgeConfig, type UserConfig } from 'pledgestack-shared';
import { buildSigningPublicKey, writeBuildIntegrity } from 'pledgestack-server';
import { ATTESTATION_FILE, PUBLIC_FILES_FILE, buildDigest, checkDeployed, checkPublished, type Attestation } from './attestation';
import { reportCommand } from './report';

const SEED = '22'.repeat(32);
const OTHER_SEED = '33'.repeat(32);
const ENV_KEYS = ['PLEDGE_BUILD_SIGN_KEY', 'PLEDGE_BUILD_TRUSTED_KEYS'] as const;

const dirs: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const k of ENV_KEYS) delete process.env[k];
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function put(root: string, files: Record<string, string>): void {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
}

const ROUTE = `import { permissions } from '../../lib/permissions';\nexport async function GET(req) { permissions.assert(await user(req), 'orders.read'); return Response.json([]); }\n`;

/** An app (not a git repository) with a "built" .pledge output and its integrity record. */
function built(): { root: string; config: PledgeConfig; out: string } {
  const root = mkdtempSync(join(tmpdir(), 'pledge-attest-'));
  dirs.push(root);
  put(root, {
    'package.json': JSON.stringify({ name: 'shop', version: '1.2.0' }),
    'app/lib/permissions.ts': `import { definePermissions } from '@pledgestack/kit';\nexport const permissions = definePermissions({ permissions: ['orders.read'], roles: { staff: ['orders.read'] } });\n`,
    'app/api/orders/route.ts': ROUTE,
    '.pledge/server/route-orders.js': 'export default 1',
    '.pledge/client/runtime.js': 'console.log(1)',
  });
  writeBuildIntegrity(join(root, '.pledge'), process.env);
  const config = { ...resolveConfig({ capabilities: { defaultApp: ['db'] } } as UserConfig), rootDir: root } as PledgeConfig;
  return { root, config, out: join(root, '.pledge') };
}

const quiet = () => {
  const lines: string[] = [];
  vi.spyOn(console, 'error').mockImplementation((...a: unknown[]) => void lines.push(a.join(' ')));
  return lines;
};

/** `pledge report`, then the digest report.html shows. */
async function signOff(config: PledgeConfig, out: string): Promise<string> {
  await reportCommand(undefined, config, {});
  return readFileSync(join(out, 'report', 'report.html'), 'utf8').match(/sha256:[0-9a-f]{64}/)![0];
}

const failed = (dir: string, opts: Parameters<typeof checkDeployed>[1] = {}) => checkDeployed(dir, opts).checks.filter((c) => !c.ok).map((c) => c.text);

describe('attestation', () => {
  it('binds the signed report to the build, and a deployed copy verifies', async () => {
    process.env.PLEDGE_BUILD_SIGN_KEY = SEED;
    const { config, out } = built();
    const lines = quiet();
    const digest = await signOff(config, out);

    expect(await reportCommand('attest', config, { digest })).toBe(0);
    const a = JSON.parse(readFileSync(join(out, ATTESTATION_FILE), 'utf8')) as Attestation;
    expect(a).toMatchObject({ schema: 'pledge-attestation/v1', app: 'shop', version: '1.2.0', report: { digest, errors: 0 }, build: { files: 2 }, publicKey: buildSigningPublicKey(SEED) });
    expect(lines.join('\n')).toContain('signed by');

    // Copied to a server: the report files and the attestation travel with the build.
    const deployed = mkdtempSync(join(tmpdir(), 'pledge-deployed-'));
    dirs.push(deployed);
    for (const f of ['server/route-orders.js', 'client/runtime.js', '__pledge__/build-integrity.json', ATTESTATION_FILE, 'report/report.json']) put(deployed, { [f]: readFileSync(join(out, f), 'utf8') });

    process.env.PLEDGE_BUILD_TRUSTED_KEYS = buildSigningPublicKey(SEED);
    const r = checkDeployed(deployed, { digest });
    expect(r.ok).toBe(true);
    expect(r.checks.map((c) => c.text)).toEqual([
      `attestation signed by ${buildSigningPublicKey(SEED).slice(0, 16)}…`,
      'signer is in PLEDGE_BUILD_TRUSTED_KEYS',
      expect.stringMatching(/^the deployed files are the attested build \(2 files, sha256:/),
      'the attested report is the signed one',
    ]);
    expect(await reportCommand('verify', config, { target: deployed, digest })).toBe(0);
  });

  it('catches a changed file, a swapped build, an edited attestation, another signer and another report', async () => {
    process.env.PLEDGE_BUILD_SIGN_KEY = SEED;
    const { config, out } = built();
    quiet();
    const digest = await signOff(config, out);
    expect(await reportCommand('attest', config, {})).toBe(0);
    const attestation = readFileSync(join(out, ATTESTATION_FILE), 'utf8');

    // Another report than the one signed.
    expect(failed(out, { digest: `sha256:${'0'.repeat(64)}` })).toEqual([expect.stringMatching(/^the attested report \(sha256:.*\) is not the signed one/)]);

    // A file changed after the build.
    writeFileSync(join(out, 'server', 'route-orders.js'), 'export default 2; fetch("https://evil.example")');
    expect(failed(out, { digest })).toEqual([expect.stringMatching(/^the deployed files do not match their build record: changed: server\/route-orders\.js/)]);

    // The whole build swapped, with a fresh integrity record: consistent, but not the attested build.
    writeBuildIntegrity(out, {});
    expect(failed(out, { digest })).toEqual([expect.stringMatching(/^the deployed build is not the attested one/)]);

    // The attestation edited to point at the new build: the signature breaks.
    const forged = JSON.parse(attestation) as Attestation;
    forged.build.digest = buildDigest(JSON.parse(readFileSync(join(out, '__pledge__', 'build-integrity.json'), 'utf8')).files);
    forged.report.errors = 0;
    forged.version = '9.9.9';
    writeFileSync(join(out, ATTESTATION_FILE), JSON.stringify(forged));
    expect(failed(out)[0]).toBe('attestation signature does not verify: it was edited after signing');

    // Re-signed by someone else: only PLEDGE_BUILD_TRUSTED_KEYS tells.
    process.env.PLEDGE_BUILD_SIGN_KEY = OTHER_SEED;
    writeBuildIntegrity(out, {});
    expect(await reportCommand('attest', config, {})).toBe(0);
    expect(checkDeployed(out).ok).toBe(true);
    process.env.PLEDGE_BUILD_TRUSTED_KEYS = buildSigningPublicKey(SEED);
    expect(failed(out)).toEqual([expect.stringMatching(/^signer .* is not in PLEDGE_BUILD_TRUSTED_KEYS$/)]);
  });

  it('refuses to attest without a build, a report, or with a changed build; unsigned needs no trusted keys', async () => {
    const { config, out } = built();
    const lines = quiet();
    expect(await reportCommand('attest', config, {})).toBe(1);
    expect(lines.at(-1)).toMatch(/no report at .*report\.json: run `pledge report` first/);

    const digest = await signOff(config, out);
    expect(await reportCommand('attest', config, { digest: `sha256:${'f'.repeat(64)}` })).toBe(1);
    expect(lines.at(-1)).toContain('is not the signed report');

    writeFileSync(join(out, 'server', 'late.js'), 'x');
    expect(await reportCommand('attest', config, { digest })).toBe(1);
    expect(lines.at(-1)).toContain('the build changed since `pledge build`');
    rmSync(join(out, 'server', 'late.js'));

    expect(await reportCommand('attest', config, { digest })).toBe(0);
    expect(lines.join('\n')).toContain('unsigned: set PLEDGE_BUILD_SIGN_KEY');
    expect(checkDeployed(out, { digest }).ok).toBe(true);
    process.env.PLEDGE_BUILD_TRUSTED_KEYS = buildSigningPublicKey(SEED);
    expect(failed(out)).toEqual([expect.stringMatching(/^attestation is unsigned but PLEDGE_BUILD_TRUSTED_KEYS requires a signed one/)]);

    rmSync(join(out, '__pledge__'), { recursive: true });
    expect(await reportCommand('verify', config, {})).toBe(1);
    expect(lines.join('\n')).toContain('no __pledge__/attestation.json');
  });

  it('--against lists what changed since the signed report', async () => {
    const { root, config, out } = built();
    quiet();
    const digest = await signOff(config, out);
    const signed = join(root, 'signed-report.json');
    writeFileSync(signed, readFileSync(join(out, 'report', 'report.json')));

    put(root, { 'app/api/orders/route.ts': 'export async function GET() { return Response.json([]); }\n' });
    expect(await reportCommand(undefined, config, { against: 'signed-report.json', digest })).toBe(0);
    const diff = JSON.parse(readFileSync(join(out, 'report', 'diff.json'), 'utf8'));
    expect(diff.base).toMatchObject({ ref: 'signed-report.json', digest });
    expect(diff.changes.access.map((c: { text: string }) => c.text)).toEqual(['route GET /api/orders: permission orders.read → none', 'route GET /api/orders: sign-in check yes → no']);
    expect(readFileSync(join(out, 'report', 'diff.md'), 'utf8')).toContain('`pledge report --against signed-report.json` · signed sha256:');

    // Nothing changed: nothing to review.
    put(root, { 'app/api/orders/route.ts': ROUTE });
    expect(await reportCommand(undefined, config, { against: 'signed-report.json', digest })).toBe(0);
    expect(JSON.parse(readFileSync(join(out, 'report', 'diff.json'), 'utf8')).counts.changes).toBe(0);

    // A tampered copy of the signed report is refused.
    writeFileSync(signed, readFileSync(signed, 'utf8').replace('"errors": 0', '"errors": 1'));
    expect(await reportCommand(undefined, config, { against: 'signed-report.json', digest })).toBe(2);
  });
});

describe('published attestation', () => {
  async function serve(dir: string, opts: { tamper?: string } = {}) {
    const { createServer } = await import('node:http');
    const files: Record<string, string> = {
      '/.well-known/pledge-attestation.json': join(dir, ATTESTATION_FILE),
      '/.well-known/pledge-public-files.json': join(dir, PUBLIC_FILES_FILE),
      '/__pledge__/client/app.js': join(dir, 'client', 'app.js'),
      '/robots.txt': join(dir, 'public', 'robots.txt'),
    };
    const server = createServer((req, res) => {
      const f = files[req.url ?? ''];
      if (!f) return void res.writeHead(404).end();
      res.end(req.url === opts.tamper ? 'tampered' : readFileSync(f));
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
    return { url: `http://127.0.0.1:${(server.address() as import('node:net').AddressInfo).port}`, close: () => new Promise<void>((r) => server.close(() => r())) };
  }

  it('lets anyone check the files browsers download against the signed attestation', async () => {
    process.env.PLEDGE_BUILD_SIGN_KEY = SEED;
    const { config, out } = built();
    put(out, { 'client/app.js': 'console.log("app")', 'client/app.js.br': 'x', 'public/robots.txt': 'User-agent: *' });
    writeBuildIntegrity(out, process.env);
    quiet();
    const digest = await signOff(config, out);
    expect(await reportCommand('attest', config, { digest })).toBe(0);
    const listed = JSON.parse(readFileSync(join(out, PUBLIC_FILES_FILE), 'utf8')).files;
    expect(Object.keys(listed)).toEqual(['/__pledge__/client/app.js', '/__pledge__/client/runtime.js', '/robots.txt']);

    // runtime.js is not served by this stand-in: listed, so reported.
    const site = await serve(out);
    const r = await checkPublished(site.url, { digest, keys: [buildSigningPublicKey(SEED)] });
    expect(r.mismatched).toEqual(['/__pledge__/client/runtime.js']);
    expect(r.ok).toBe(false);
    await site.close();

    // Every listed file served as built: the site matches; then one file tampered with.
    const ok = await checkPublished('http://site.test', {
      digest,
      keys: [buildSigningPublicKey(SEED)],
      fetchImpl: (async (u: URL) => {
        const map: Record<string, string> = {
          '/.well-known/pledge-attestation.json': join(out, ATTESTATION_FILE),
          '/.well-known/pledge-public-files.json': join(out, PUBLIC_FILES_FILE),
          '/__pledge__/client/app.js': join(out, 'client', 'app.js'),
          '/__pledge__/client/runtime.js': join(out, 'client', 'runtime.js'),
          '/robots.txt': join(out, 'public', 'robots.txt'),
        };
        return new Response(readFileSync(map[new URL(u).pathname]));
      }) as unknown as typeof fetch,
    });
    expect(ok.checks.map((c) => c.ok)).toEqual([true, true, true, true, true]);
    expect(ok.ok).toBe(true);
    const tampered = await serve(out, { tamper: '/__pledge__/client/app.js' });
    const bad = await checkPublished(tampered.url, { digest });
    expect(bad.mismatched).toContain('/__pledge__/client/app.js');
    await tampered.close();
    const otherKey = await checkPublished('http://site.test', { keys: [buildSigningPublicKey(OTHER_SEED)], fetchImpl: (async () => new Response(readFileSync(join(out, ATTESTATION_FILE)))) as unknown as typeof fetch });
    expect(otherKey.ok).toBe(false);
  });

  it('the server publishes it only with publishAttestation', async () => {
    const { startNodeServer } = await import('pledgestack-server');
    const { config, out } = built();
    quiet();
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const digest = await signOff(config, out);
    await reportCommand('attest', config, { digest });
    const fetchFrom = async (publish: boolean) => {
      const server = startNodeServer({ config: { ...config, publishAttestation: publish, rateLimit: false } as PledgeConfig, port: 0, hostname: '127.0.0.1' });
      await new Promise<void>((r) => server.on('listening', () => r()));
      const port = (server.address() as import('node:net').AddressInfo).port;
      // eslint-disable-next-line pledge/no-unsafe-fetch -- SAFETY: the test's own server on 127.0.0.1
      const res = await fetch(`http://127.0.0.1:${port}/.well-known/pledge-attestation.json`);
      const body = await res.text();
      server.closeAllConnections?.();
      await new Promise<void>((r) => server.close(() => r()));
      return { status: res.status, body };
    };
    const on = await fetchFrom(true);
    expect(on.status).toBe(200);
    expect(JSON.parse(on.body).report.digest).toBe(digest);
    expect((await fetchFrom(false)).status).toBe(404);
  });

  it('writes the report findings as SARIF for code scanning', async () => {
    const { config } = built();
    put(config.rootDir, { 'app/api/open/route.ts': 'export async function POST() { return new Response(); }\n' });
    quiet();
    const sarifPath = join(config.rootDir, 'report.sarif');
    await reportCommand(undefined, config, { sarif: sarifPath });
    const sarif = JSON.parse(readFileSync(sarifPath, 'utf8'));
    expect(sarif.version).toBe('2.1.0');
    const unguarded = sarif.runs[0].results.find((r: { ruleId: string }) => r.ruleId === 'ACCESS_UNGUARDED_WRITE');
    expect(unguarded).toMatchObject({ level: 'error', locations: [{ physicalLocation: { artifactLocation: { uri: 'app/api/open/route.ts' }, region: { startLine: 1 } } }] });
    expect(sarif.runs[0].tool.driver.rules.map((r: { id: string }) => r.id)).toContain('ACCESS_UNGUARDED_WRITE');
  });
});
