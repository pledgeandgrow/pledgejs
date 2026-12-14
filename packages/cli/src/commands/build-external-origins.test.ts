/** ROADMAP goal 56: `pledge build` warns for any external origin in the output. */
import { describe, it, expect, afterEach } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { scanBuildForExternalOrigins, formatExternalOriginWarnings } from './build';

let dir = '';
afterEach(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = '';
});

describe('goal 56: build output external-origin scan', () => {
  it('finds third-party origins in client HTML/CSS/JS and skips server bundles', async () => {
    dir = mkdtempSync(join(tmpdir(), 'pledge-ext-'));
    mkdirSync(join(dir, 'client', 'assets'), { recursive: true });
    mkdirSync(join(dir, 'server'), { recursive: true });
    writeFileSync(join(dir, 'index.html'), '<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Inter"><script src="/client/app.js"></script>');
    writeFileSync(join(dir, 'client', 'assets', 'app.css'), '.x{background:url(https://img.example/a.png)}');
    writeFileSync(join(dir, 'client', 'app.js'), 'fetch("https://api.example/x")');
    writeFileSync(join(dir, 'server', 'route.js'), 'fetch("https://server-only.example/x")');

    const findings = await scanBuildForExternalOrigins(dir);
    expect(findings.map((f) => [f.origin, f.file])).toEqual([
      ['https://api.example', 'client/app.js'],
      ['https://fonts.googleapis.com', 'index.html'],
      ['https://img.example', 'client/assets/app.css'],
    ]);
    const warning = formatExternalOriginWarnings(findings).join('\n');
    expect(warning).toContain('3 external origin(s)');
    expect(warning).toContain('https://fonts.googleapis.com — <link rel=stylesheet> in index.html');
  });

  it('a self-contained build produces no warning', async () => {
    dir = mkdtempSync(join(tmpdir(), 'pledge-ext-'));
    writeFileSync(join(dir, 'index.html'), '<script src="/_pledge/a.js"></script><a href="https://example.org">x</a>');
    const findings = await scanBuildForExternalOrigins(dir);
    expect(findings).toEqual([]);
    expect(formatExternalOriginWarnings(findings)).toEqual([]);
  });

  it('respects allowed origins', async () => {
    dir = mkdtempSync(join(tmpdir(), 'pledge-ext-'));
    writeFileSync(join(dir, 'index.html'), '<img src="https://cdn.mine.example/a.png">');
    expect(await scanBuildForExternalOrigins(dir, { allow: ['https://cdn.mine.example'] })).toEqual([]);
  });
});
