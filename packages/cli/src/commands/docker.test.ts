import { describe, it, expect } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkComposeHardening, checkDockerfileHardening, generateDockerfile, renderDockerCompose, renderDockerfile, renderDockerIgnore, writableFolders } from './docker';

// Always write into a temp dir — the generator writes to disk, and the default
// (cwd) would overwrite the repository's own Dockerfile on every test run.
const out = join(mkdtempSync(join(tmpdir(), 'pledge-docker-')), 'Dockerfile');

describe('Dockerfile Generation (#49)', () => {
  it('generates a valid Dockerfile', async () => {
    const output = await generateDockerfile({ output: out });
    expect(output).toContain('FROM');
    expect(output).toContain('node');
  });

  it('includes build step', async () => {
    const output = await generateDockerfile({ output: out });
    expect(output.toLowerCase()).toContain('build');
  });

  it('includes CMD instruction', async () => {
    const output = await generateDockerfile({ output: out });
    expect(output).toContain('CMD');
  });

  it('includes EXPOSE instruction', async () => {
    const output = await generateDockerfile({ output: out });
    expect(output).toContain('EXPOSE');
  });

  it('supports custom port', async () => {
    const output = await generateDockerfile({ port: 8080, output: out });
    expect(output).toContain('8080');
  });

  it('includes healthcheck when enabled', async () => {
    const output = await generateDockerfile({ healthcheck: true, output: out });
    expect(output).toContain('HEALTHCHECK');
  });
});

describe('the folders an app keeps files in', () => {
  const writable = writableFolders({ defaultApp: ['db', 'env', 'fs:write:./data'], modules: { 'app/**': ['fs:write:./data/', 'fs:write:/var/lib/app', 'fs:write:./audit.jsonl', 'fs:write:.', 'fs:write:../x', 'fs:write', 'fs:read:./docs'] } });

  it('come from the config: folders only, and never the app itself', () => {
    expect(writable).toEqual(['/var/lib/app', 'data']);
    expect(writableFolders(undefined)).toEqual([]);
  });

  it('are empty and owned by the app user in the image, whose working folder is /app; the code stays read-only', () => {
    const file = renderDockerfile({ writable });
    expect(file).toContain('RUN mkdir -p /writable/var/lib/app /writable/app/data\n');
    expect(file).toContain('COPY --from=builder --chown=65532:65532 /writable/app/data /app/data\n');
    // After the app is copied, or the owner would be root again; before USER.
    expect(file.indexOf('/writable/app/data /app/data')).toBeGreaterThan(file.indexOf('COPY --from=builder /app ./'));
    expect(checkDockerfileHardening(file)).toEqual([]);
    expect(renderDockerfile({ writable, runtime: 'alpine' })).toContain('--chown=node:node /writable/app/data /app/data');
    // The check still finds code that the app could change.
    expect(checkDockerfileHardening(file.replace('COPY --from=builder /app ./', 'COPY --from=builder --chown=65532:65532 /app ./')).map((f) => f.rule)).toEqual(['immutable-code']);
  });

  it('are volumes, and the ones of this machine stay out of the image', () => {
    const compose = renderDockerCompose({ writable });
    expect(compose).toContain('    volumes:\n      - var-lib-app:/var/lib/app\n      - data:/app/data\n');
    expect(compose).toMatch(/\nvolumes:\n {2}var-lib-app:\n {2}data:\n$/);
    expect(checkComposeHardening(compose)).toEqual([]);
    expect(renderDockerIgnore(writable)).toMatch(/\ndata\n$/);
    for (const text of [renderDockerfile(), renderDockerCompose()]) expect(text).not.toMatch(/writable\/|volumes:/);
  });
});

describe('Dockerfile runtime command', () => {
  it('starts the server on the exposed port and on all interfaces', async () => {
    const output = await generateDockerfile({ port: 8080, output: out });
    expect(output).toContain('EXPOSE 8080');
    expect(output).toContain('"--port","8080"');
    expect(output).toContain('"--hostname","0.0.0.0"');
  });

  it('keeps a custom start command JSON-safe', async () => {
    const output = await generateDockerfile({ startCommand: 'node "server.js" --flag', output: out });
    expect(output).toContain('CMD ["sh", "-c", "node \\"server.js\\" --flag"]');
  });

  it('does not require a public/ directory in the build stage', async () => {
    const output = await generateDockerfile({ output: out });
    expect(output).not.toContain('/app/public');
  });
});
