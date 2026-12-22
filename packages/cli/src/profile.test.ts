import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { flameGraphHtml, PROFILE_DIR, startProfile, summarizeProfile, type CpuProfile } from './profile';

const root = mkdtempSync(join(tmpdir(), 'pledge-profile-'));
afterEach(() => rmSync(join(root, PROFILE_DIR), { recursive: true, force: true }));

const frame = (functionName: string, url = '', lineNumber = 0) => ({ functionName, url, lineNumber });
const profile: CpuProfile = {
  nodes: [
    { id: 1, callFrame: frame('(root)'), children: [2, 3, 6] },
    { id: 2, callFrame: frame('(idle)') },
    { id: 3, callFrame: frame('render', pathToFileURL(join(root, 'app.js')).href, 9), children: [4, 5] },
    { id: 4, callFrame: frame('stat', 'node:fs', 1) },
    { id: 5, callFrame: frame('</button><script>alert(1)</script>', 'node:fs', 2) },
    { id: 6, callFrame: frame('(program)') },
  ],
  samples: [2, 3, 4, 5, 6],
  timeDeltas: [5000, 100, 200, 100, 100],
};

describe('pledge start --profile', () => {
  it('charges Node code to the function that called it, and leaves waiting out', () => {
    const { busy, steps, root: top } = summarizeProfile(profile, root);
    expect(busy).toBe(500);
    expect(steps).toEqual([
      { name: 'render', where: 'app.js:10', share: 0.8 },
      { name: '(Node.js itself)', where: '', share: 0.2 },
    ]);
    expect(top.children.map((c) => [c.name, c.total])).toEqual([['render', 400], ['(program)', 100]]);
  });

  it('writes function names as text in the page', () => {
    const html = flameGraphHtml(summarizeProfile(profile, root));
    expect(html).not.toContain('<script>alert(1)');
    expect(html).toContain('&lt;script&gt;alert(1)');
  });

  it('copes with a profile without samples', () => {
    const summary = summarizeProfile({ nodes: [{ id: 1, callFrame: frame('(root)') }] }, root);
    expect(summary.steps).toEqual([]);
    expect(flameGraphHtml(summary)).not.toMatch(/NaN|Infinity/);
  });

  it('records this process and writes both files once', () => {
    const recording = startProfile(root);
    const until = performance.now() + 60;
    while (performance.now() < until) Math.sqrt(Math.random());
    expect(recording.stop()?.busy).toBeGreaterThan(0);
    expect(recording.stop()).toBeNull();
    const dir = join(root, PROFILE_DIR);
    expect(JSON.parse(readFileSync(join(dir, 'start.cpuprofile'), 'utf8')).nodes.length).toBeGreaterThan(0);
    expect(readFileSync(join(dir, 'start.html'), 'utf8')).toContain('Where the server spent its time');
    expect(existsSync(join(dir, '.gitignore'))).toBe(true);
  });
});
