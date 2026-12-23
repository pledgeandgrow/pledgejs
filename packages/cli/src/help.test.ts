import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { COMMANDS, COMMAND_NAMES, commandHelpText, helpText, deployOptionalNotice } from './help';
import { COMMAND_OPTIONS, OPTIONS, closest } from './options';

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
  // The route list, the search-engine check and the bug-report file.
  'routes', 'seo', 'support',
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

describe('pledge <command> --help', () => {
  const bin = readFileSync(fileURLToPath(new URL('./bin.ts', import.meta.url)), 'utf8').replace(/\r\n/g, '\n');

  it('every command has a page, short enough to read in a terminal', () => {
    for (const [name, about] of COMMANDS) {
      expect(about.length, name).toBeLessThan(90);
      const text = commandHelpText(name) ?? '';
      expect(text).toContain(`Usage: pledge ${name}`);
      for (const option of COMMAND_OPTIONS[name]) expect(text, name).toContain(`--${option}`);
    }
    expect(helpText().split('\n').every((line) => line.length <= 120)).toBe(true);
    expect(commandHelpText('nope')).toBeNull();
  });

  it('lists exactly the options bin.ts reads for the command', () => {
    const body = bin.slice(bin.indexOf('switch (command) {'), bin.indexOf('    default:'));
    for (const part of body.split(/\n(?=    case ')/).slice(1)) {
      const names = [...part.matchAll(/^ {4}case '([a-z-]+)':/gm)].map((m) => m[1]);
      const read = new Set([...part.matchAll(/values(?:\.(\w+)|\['([\w-]+)'\])/g)].map((m) => m[1] ?? m[2]));
      if (part.includes('opts.port') || part.includes('...opts')) read.add('port');
      if (part.includes('...opts')) read.add('hostname');
      read.delete('verbose');
      const documented = new Set(names.flatMap((n) => (COMMAND_OPTIONS[n] ?? []) as string[]));
      // `case 'sessions':` falls through to the next one.
      if (read.size === 0) continue;
      if (names[0] === 'maintenance') for (const o of COMMAND_OPTIONS.sessions) documented.add(o);
      expect([names[0], [...documented].sort()]).toEqual([names[0], [...read].sort()]);
    }
  });

  it('knows what a typo was meant to be', () => {
    expect(closest('biuld', COMMAND_NAMES)).toBe('build');
    expect(closest('strat', COMMAND_NAMES)).toBe('start');
    expect(closest('doc', COMMAND_NAMES)).toBe('doctor');
    expect(closest('prot', Object.keys(OPTIONS))).toBeUndefined();
    expect(closest('hostnme', Object.keys(OPTIONS))).toBe('hostname');
    expect(closest('xyzzy', COMMAND_NAMES)).toBeUndefined();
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
