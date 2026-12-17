import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join, relative, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * SECURITY-100 #2 / ROADMAP goal 39 — the innerHTML sink audit, as a test.
 *
 * Every DOM HTML sink (`innerHTML`, `outerHTML`, `insertAdjacentHTML`,
 * `document.write`, `dangerouslySetInnerHTML`) in framework source must
 * either go through the Trusted Types policy (`trustedHtml(...)` on the same
 * line) or be on the allowlist below with a reason. A new sink fails this
 * test until it is routed through `trustedHtml`/`SafeHtml` or justified here.
 */

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const SINK = /\b(innerHTML|outerHTML|insertAdjacentHTML|dangerouslySetInnerHTML)\b|\bdocument\.write(ln)?\s*\(/;

interface Allowed {
  file: string;
  line: RegExp;
  reason: string;
}

/** Sinks that are not routed through trustedHtml, each with why that is safe. */
const SINK_ALLOWLIST: readonly Allowed[] = [
  {
    file: 'packages/html/src/jsx-runtime.ts',
    line: /dangerouslySetInnerHTML\?: \{ __html: SafeHtml \};/,
    reason: 'pledgestack-html prop type: __html is typed SafeHtml, the same rule trustedHtml() enforces',
  },
  {
    file: 'packages/html/src/render.ts',
    line: /dangerouslySetInnerHTML/,
    reason: 'pledgestack-html renderer: the only write is assertSafeHtml(__html), which throws on anything but SafeHtml (html`` or unsafeHtml with a justification); tested in render.test.tsx rule 6',
  },
  {
    file: 'packages/client/src/vanilla.ts',
    line: /attrs\.dangerouslySetInnerHTML = \{ __html: reactPageMarkup\(/,
    reason: 'vanilla sprout inside a React-rendered page (server render only): reactPageMarkup accepts only SafeHtml (html`` / unsafeHtml) or text it escapes with escapeHtml, and throws on anything else; tested in vanilla.test.ts and sprout.test.ts',
  },
  {
    file: 'packages/client/src/navigation.ts',
    line: /return root\.innerHTML;/,
    reason: 'read of already-sanitized markup (sanitizeNavigationMarkup), not a write sink',
  },
  {
    file: 'packages/client/src/advanced-hooks.ts',
    line: /dangerouslySetInnerHTML: \{/,
    reason: 'DehydrateState: body is scriptSafeStringLiteral(JSON) — `<` escaped, cannot close the script tag',
  },
  {
    file: 'packages/shared/src/mdx.ts',
    line: /dangerouslySetInnerHTML: \{ __html: \$\{JSON\.stringify\(jsxContent\)\} \}/,
    reason: 'build-time MDX compile output from the app author\'s own .mdx files (trusted by construction)',
  },
  {
    file: 'packages/cli/src/commands/audit.ts',
    line: /dangerouslySetInnerHTML|innerHTML|outerHTML/,
    reason: '`pledge audit` escape-hatch patterns (regex/description strings, not a sink)',
  },
  {
    file: 'packages/eslint-plugin-pledge/src/escape-hatches.ts',
    line: /dangerouslySetInnerHTML|innerHTML|outerHTML/,
    reason: 'require-safety-comment escape-hatch patterns (regex/description strings, not a sink)',
  },
  {
    file: 'packages/eslint-plugin-pledge/src/index.ts',
    line: /dangerouslySetInnerHTML/,
    reason: 'lint rule that detects the sink (string literals, not a sink)',
  },
];

function* sourceFiles(dir: string): Generator<string> {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name !== 'node_modules' && entry.name !== 'dist' && !entry.name.startsWith('.')) yield* sourceFiles(p);
    } else if (/\.(ts|tsx|js|mjs)$/.test(entry.name) && !/\.(test|spec)\.tsx?$/.test(entry.name) && !entry.name.endsWith('.d.ts')) {
      yield p;
    }
  }
}

function isComment(line: string): boolean {
  const t = line.trim();
  return t.startsWith('//') || t.startsWith('*') || t.startsWith('/*');
}

interface Hit {
  file: string;
  lineNo: number;
  text: string;
}

function scan(): Hit[] {
  const hits: Hit[] = [];
  for (const pkg of readdirSync(join(repoRoot, 'packages'), { withFileTypes: true })) {
    if (!pkg.isDirectory()) continue;
    const src = join(repoRoot, 'packages', pkg.name, 'src');
    let files: string[];
    try {
      files = [...sourceFiles(src)];
    } catch {
      continue;
    }
    for (const f of files) {
      const rel = relative(repoRoot, f).split('\\').join('/');
      readFileSync(f, 'utf8').split(/\r?\n/).forEach((text, i) => {
        if (SINK.test(text) && !isComment(text)) hits.push({ file: rel, lineNo: i + 1, text: text.trim() });
      });
    }
  }
  return hits;
}

describe('HTML sink audit (SECURITY-100 #2, ROADMAP goal 39)', () => {
  const hits = scan();

  it('finds the known sinks (the scanner works)', () => {
    expect(hits.some((h) => h.file === 'packages/client/src/navigation.ts' && /trustedHtml\(/.test(h.text))).toBe(true);
  });

  it('every sink goes through trustedHtml() or is allow-listed with a reason', () => {
    const unjustified = hits.filter(
      (h) => !/\btrustedHtml\(/.test(h.text) && !SINK_ALLOWLIST.some((a) => a.file === h.file && a.line.test(h.text)),
    );
    expect(unjustified.map((h) => `${h.file}:${h.lineNo}: ${h.text}`)).toEqual([]);
  });

  it('every allowlist entry still matches a sink and has a reason (no stale entries)', () => {
    for (const a of SINK_ALLOWLIST) {
      expect(a.reason.length, a.file).toBeGreaterThan(10);
      expect(hits.some((h) => h.file === a.file && a.line.test(h.text)), `${a.file} ${a.line}`).toBe(true);
    }
  });

  it('the typed-sink compile-fail tests are part of pnpm typecheck', () => {
    const script = readFileSync(join(repoRoot, 'scripts', 'typecheck-workspace.mjs'), 'utf8');
    expect(script).toContain("'typetests/tsconfig.json'");
  });
});
