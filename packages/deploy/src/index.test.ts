import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { existsSync, writeFileSync, mkdirSync, rmSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

// Mock child_process.execSync so deploy() doesn't actually run pledge build
vi.mock('node:child_process', () => ({
  execSync: vi.fn(() => ''),
}));

import {
  cloudflareAdapter,
  vercelAdapter,
  netlifyAdapter,
  detectTarget,
  deploy,
  deployEnv,
  type DeployTarget,
} from './index';
import type { PledgeConfig } from 'pledgestack-shared';

const tmpDir = join(process.cwd(), '.test-deploy-tmp');

function makeConfig(overrides: Partial<PledgeConfig> = {}): PledgeConfig {
  return {
    rootDir: tmpDir,
    appDir: 'app',
    publicDir: 'public',
    outDir: '.pledge',
    defaultRuntime: 'node',
    rsc: true,
    tailwind: true,
    output: 'standalone',
    ...overrides,
  };
}

describe('Deploy Adapters', () => {
  beforeEach(() => {
    mkdirSync(tmpDir, { recursive: true });
  });

  afterEach(() => {
    rmSync(tmpDir, { recursive: true, force: true });
  });

  describe('cloudflareAdapter', () => {
    it('detects wrangler.toml', () => {
      writeFileSync(join(tmpDir, 'wrangler.toml'), 'name = "test"');
      expect(cloudflareAdapter.detect(makeConfig())).toBe(true);
    });

    it('detects config.edge.target = cloudflare', () => {
      expect(cloudflareAdapter.detect(makeConfig({ pledgepack: { edge: { target: 'cloudflare' } } }))).toBe(true);
    });

    it('returns false when no cloudflare config', () => {
      expect(cloudflareAdapter.detect(makeConfig())).toBe(false);
    });

    it('generates wrangler.toml with correct structure', () => {
      const config = makeConfig();
      const toml = cloudflareAdapter.generateConfig(config);
      expect(toml).toContain('compatibility_date');
      expect(toml).toContain('pages_build_output_dir = ".pledge/static"');
      // Pages reads no [build] table (its list of keys, 2026-12-26).
      expect(toml).not.toContain('[build]');
    });

    it('dry run returns success without deploying', async () => {
      const result = await cloudflareAdapter.deploy(makeConfig(), { dryRun: true });
      expect(result.success).toBe(true);
      expect(result.target).toBe('cloudflare');
      expect(result.message).toContain('Dry run');
    });

    it('generates wrangler.toml if missing during deploy', async () => {
      const config = makeConfig();
      const result = await cloudflareAdapter.deploy(config, { dryRun: true });
      expect(result.success).toBe(true);
    });
  });

  describe('vercelAdapter', () => {
    it('detects vercel.json', () => {
      writeFileSync(join(tmpDir, 'vercel.json'), '{}');
      expect(vercelAdapter.detect(makeConfig())).toBe(true);
    });

    it('generates vercel.json', () => {
      const json = vercelAdapter.generateConfig(makeConfig());
      const parsed = JSON.parse(json);
      expect(parsed.buildCommand).toBe('pledge build');
      // The build writes .vercel/output; an output directory would hide its server.
      expect(parsed).not.toHaveProperty('outputDirectory');
      // A static site: no framework preset, no redirect to a function nothing creates.
      expect(parsed).toMatchObject({ framework: null });
      expect(json).not.toContain('/api/ssr');
    });

    it('uploads the static files that were built here, pages under their addresses', async () => {
      for (const [file, body] of Object.entries({ 'index.html': 'home', 'about.html': 'about', 'blog/a.html': 'a', 'docs/index.html': 'docs', '404.html': 'none', 'x.js': '1' })) {
        mkdirSync(join(tmpDir, '.pledge/static', file, '..'), { recursive: true });
        writeFileSync(join(tmpDir, '.pledge/static', file), body);
      }
      mkdirSync(join(tmpDir, '.vercel/output/static'), { recursive: true });
      writeFileSync(join(tmpDir, '.vercel/output/static/old.html'), 'old');
      const { execSync } = await import('node:child_process');
      vi.mocked(execSync).mockClear();
      expect((await vercelAdapter.deploy(makeConfig(), { project: 'shop' })).success).toBe(true);
      expect(vi.mocked(execSync).mock.calls[0][0]).toBe('npx vercel deploy --prebuilt --prod --yes --project="shop" --create-if-missing');
      expect(existsSync(join(tmpDir, '.vercel/output/static/old.html'))).toBe(false);
      expect(readFileSync(join(tmpDir, '.vercel/output/static/blog/a.html'), 'utf-8')).toBe('a');
      expect(JSON.parse(readFileSync(join(tmpDir, '.vercel/output/config.json'), 'utf-8'))).toEqual({
        version: 3,
        routes: [{ handle: 'filesystem' }, { src: '/.*', status: 404, dest: '/404.html' }],
        overrides: { 'about.html': { path: 'about' }, 'blog/a.html': { path: 'blog/a' } },
      });
      // A folder linked to a project stays with it.
      writeFileSync(join(tmpDir, '.vercel/project.json'), '{}');
      await vercelAdapter.deploy(makeConfig(), {});
      expect(vi.mocked(execSync).mock.calls[1][0]).toBe('npx vercel deploy --prebuilt --prod --yes');
    });

    it('dry run returns success', async () => {
      const result = await vercelAdapter.deploy(makeConfig(), { dryRun: true });
      expect(result.success).toBe(true);
      expect(result.target).toBe('vercel');
    });
  });

  describe('netlifyAdapter', () => {
    it('detects netlify.toml', () => {
      writeFileSync(join(tmpDir, 'netlify.toml'), '[build]');
      expect(netlifyAdapter.detect(makeConfig())).toBe(true);
    });

    it('generates netlify.toml', () => {
      const toml = netlifyAdapter.generateConfig(makeConfig());
      expect(toml).toContain('pledge build');
      expect(toml).toContain('.pledge/static');
      expect(toml).not.toContain('functions');
    });

    it('dry run returns success', async () => {
      const result = await netlifyAdapter.deploy(makeConfig(), { dryRun: true });
      expect(result.success).toBe(true);
      expect(result.target).toBe('netlify');
    });
  });

  describe('detectTarget', () => {
    it('detects cloudflare from wrangler.toml', () => {
      writeFileSync(join(tmpDir, 'wrangler.toml'), 'name = "test"');
      expect(detectTarget(makeConfig())).toBe('cloudflare');
    });

    it('detects vercel from vercel.json', () => {
      writeFileSync(join(tmpDir, 'vercel.json'), '{}');
      expect(detectTarget(makeConfig())).toBe('vercel');
    });

    it('detects netlify from netlify.toml', () => {
      writeFileSync(join(tmpDir, 'netlify.toml'), '[build]');
      expect(detectTarget(makeConfig())).toBe('netlify');
    });

    it('uses config.edge.target when set', () => {
      expect(detectTarget(makeConfig({ pledgepack: { edge: { target: 'vercel' } } }))).toBe('vercel');
    });

    it('defaults to cloudflare when nothing detected', () => {
      expect(detectTarget(makeConfig())).toBe('cloudflare');
    });
  });

  describe('deploy (integration)', () => {
    it('returns error for unknown target', async () => {
      const result = await deploy(makeConfig(), { target: 'unknown' as DeployTarget });
      expect(result.success).toBe(false);
      expect(result.message).toContain('Unknown deploy target');
    });

    it('dry run builds and reports target', async () => {
      const result = await deploy(makeConfig(), { target: 'cloudflare', dryRun: true });
      expect(result.success).toBe(true);
      expect(result.target).toBe('cloudflare');
    });

    it('passes project name to cloudflare adapter in dry run', async () => {
      const result = await deploy(makeConfig(), {
        target: 'cloudflare',
        dryRun: true,
        project: 'my-custom-app',
      });
      expect(result.success).toBe(true);
      expect(result.message).toContain('my-custom-app');
    });

    it('passes project name to vercel adapter in dry run', async () => {
      const result = await deploy(makeConfig(), {
        target: 'vercel',
        dryRun: true,
        project: 'vercel-app',
      });
      expect(result.success).toBe(true);
      expect(result.target).toBe('vercel');
    });

    it('runs afterBuild after the build and before upload; a throw aborts the deploy', async () => {
      const { execSync } = await import('node:child_process');
      const order: string[] = [];
      vi.mocked(execSync).mockImplementationOnce(() => { order.push('build'); return ''; });
      const upload = vi.spyOn(cloudflareAdapter, 'deploy');
      upload.mockClear();
      const result = await deploy(makeConfig(), {
        target: 'cloudflare',
        dryRun: true,
        afterBuild: () => { order.push('verify'); throw new Error('bad SBOM signature'); },
      });
      expect(order).toEqual(['build', 'verify']);
      expect(result.success).toBe(false);
      expect(result.message).toContain('bad SBOM signature');
      expect(upload).not.toHaveBeenCalled();
      upload.mockRestore();
    });

    it('passes project name to netlify adapter in dry run', async () => {
      const result = await deploy(makeConfig(), {
        target: 'netlify',
        dryRun: true,
        project: 'netlify-site',
      });
      expect(result.success).toBe(true);
      expect(result.target).toBe('netlify');
    });
  });
});

describe('G-65: deployEnv never leaks unrelated process env', () => {
  it('keeps base plumbing + adapter prefixes, drops secrets', () => {
    const SECRET_KEY = 'PLEDGE_TEST_SECRET_DEPLOYENV';
    process.env[SECRET_KEY] = 'hunter2';
    process.env.CLOUDFLARE_API_TOKEN = 'cf-token';
    try {
      const env = deployEnv(['CLOUDFLARE_']);
      expect(env.CLOUDFLARE_API_TOKEN).toBe('cf-token');
      expect(env[SECRET_KEY]).toBeUndefined();
      // Plumbing survives
      expect(env.PATH ?? env.Path ?? env.path).toBeDefined();
    } finally {
      delete process.env[SECRET_KEY];
      delete process.env.CLOUDFLARE_API_TOKEN;
    }
  });

  it('extra overrides land explicitly', () => {
    const env = deployEnv([], { CI: 'true', VERCEL_ORG_ID: 'org_1' });
    expect(env.CI).toBe('true');
    expect(env.VERCEL_ORG_ID).toBe('org_1');
    expect(Object.keys(env).every((k) => k === 'CI' || k === 'VERCEL_ORG_ID' || ['PATH','PATHEXT','SYSTEMROOT','SYSTEMDRIVE','WINDIR','HOME','USERPROFILE','TMP','TEMP','TMPDIR','SHELL','TERM','LANG','LC_ALL','NPM_CONFIG_USERCONFIG','NPM_CONFIG_CACHE'].includes(k.toUpperCase()))).toBe(true);
  });
});

describe('SECURITY-100 #88: Vercel/Netlify deploy children only see provider env', () => {
  it.each([['VERCEL', 'VERCEL_TOKEN'], ['NETLIFY', 'NETLIFY_AUTH_TOKEN']])(
    '%s prefix keeps %s and drops app secrets',
    (prefix, providerKey) => {
      const appSecrets = { DATABASE_URL: 'postgres://u:p@db/x', PLEDGE_SECRET: 's3cret', STRIPE_SECRET_KEY: 'sk_live_x' };
      Object.assign(process.env, appSecrets, { [providerKey]: 'provider-token' });
      try {
        const env = deployEnv([prefix]);
        expect(env[providerKey]).toBe('provider-token');
        for (const k of Object.keys(appSecrets)) expect(env[k]).toBeUndefined();
        expect(Object.values(env).join('\n')).not.toMatch(/postgres:|s3cret|sk_live_x/);
      } finally {
        for (const k of [...Object.keys(appSecrets), providerKey]) delete process.env[k];
      }
    },
  );

  it('the vercel and netlify adapters spawn with deployEnv, never process.env', () => {
    const src = readFileSync(new URL('./index.ts', import.meta.url), 'utf-8');
    expect(src).toContain("env: deployEnv(['VERCEL'])");
    expect(src).toContain("env: deployEnv(['NETLIFY'])");
    expect(src).not.toMatch(/env:\s*process\.env|\.\.\.process\.env/);
  });
});
