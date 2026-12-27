import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { COMMAND_NAMES, helpText, deployOptionalNotice } from './help';

/** ROADMAP goal 30: `pledge --help` lists only the supported commands. */
const SUPPORTED = [
  'init', 'dev', 'build', 'start', 'add', 'verify', 'doctor', 'upgrade', 'deploy',
  'docker', 'auth', 'codemod', 'clean', 'typecheck', 'typegen', 'audit', 'qualify',
  // ROADMAP-2 goal 190: incident tooling.
  'sessions', 'maintenance',
  // Zero-downtime releases and egress learning.
  'release', 'egress',
  // The generated privacy manifest.
  'privacy',
  // The compliance report (docs/design/compliance-report.md).
  'report',
  // Onion services and dynamic probing (docs/onion.md, docs/security.md).
  'onion', 'probe',
];

/** Command names in the help's "Commands:" section. */
function helpCommands(text: string): string[] {
  const section = text.split('Commands:')[1].split('Options:')[0];
  return section
    .split('\n')
    .map((l) => l.trim().split(/\s+/)[0])
    .filter(Boolean);
}

describe('pledge --help', () => {
  it('lists exactly the supported command set', () => {
    expect(helpCommands(helpText()).sort()).toEqual([...SUPPORTED].sort());
    expect([...COMMAND_NAMES].sort()).toEqual([...SUPPORTED].sort());
  });

  it('bin.ts dispatches exactly the commands the help lists', () => {
    const bin = readFileSync(fileURLToPath(new URL('./bin.ts', import.meta.url)), 'utf8');
    const cases = [...bin.matchAll(/^\s+case '([a-z-]+)':/gm)].map((m) => m[1]);
    expect(cases.sort()).toEqual([...SUPPORTED].sort());
  });

  it('no longer mentions removed PSX/Rust or multi-framework commands', () => {
    const text = helpText();
    for (const gone of ['fmt', 'lint', 'bench', 'playground', 'analyze', 'storybook', 'remove', 'list', 'update', 'create', 'test']) {
      expect(helpCommands(text)).not.toContain(gone);
    }
    expect(text).not.toMatch(/\.psx|\bRust\b|\bcargo\b|\bNAPI\b/i);
  });
});

describe('deploy output (ROADMAP goal 31)', () => {
  it('labels managed platforms optional and names Node + Docker as first-class', () => {
    const text = deployOptionalNotice();
    expect(text).toMatch(/Cloudflare, Vercel and Netlify are optional deploy targets/);
    expect(text).toContain('pledge start');
    expect(text).toContain('pledge docker');
  });

  it('bin.ts prints the notice in the deploy command', () => {
    const bin = readFileSync(fileURLToPath(new URL('./bin.ts', import.meta.url)), 'utf8');
    const deployCase = bin.split("case 'deploy':")[1].split('case ')[0];
    expect(deployCase).toContain('deployOptionalNotice()');
  });
});
