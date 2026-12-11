import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { COMMAND_NAMES, helpText } from './help';

/** ROADMAP goal 30: `pledge --help` lists only the supported commands. */
const SUPPORTED = [
  'init', 'dev', 'build', 'start', 'add', 'verify', 'doctor', 'upgrade', 'deploy',
  'docker', 'auth', 'codemod', 'clean', 'typecheck',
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
    expect(text).not.toMatch(/\.psx|Rust|cargo|NAPI/i);
  });
});
