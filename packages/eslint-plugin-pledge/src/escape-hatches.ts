/**
 * Escape-hatch patterns for `pledge/require-safety-comment` (ROADMAP goal 49).
 *
 * Mirrors `ESCAPE_HATCH_PATTERNS` in packages/cli/src/commands/audit.ts
 * (`pledge audit`); packages/cli/src/commands/audit.test.ts asserts the two
 * lists are identical. Kept as a copy because this plugin is standalone
 * (it depends only on eslint).
 */

export interface EscapeHatchPattern {
  kind: string;
  re: RegExp;
  description: string;
}

export const ESCAPE_HATCH_PATTERNS: readonly EscapeHatchPattern[] = [
  { kind: 'dangerously-set-inner-html', re: /\bdangerouslySetInnerHTML\b/, description: 'dangerouslySetInnerHTML' },
  { kind: 'unsafe-html', re: /\bunsafeHtml\s*\(/, description: 'unsafeHtml() trusts raw markup' },
  { kind: 'unsafe-sql', re: /\bunsafeSql\s*\(/, description: 'unsafeSql() trusts raw SQL text' },
  { kind: 'across-tenants', re: /\bacrossTenants\s*\(/, description: 'acrossTenants() reads or writes the rows of every tenant' },
  {
    kind: 'raw-sql',
    re: /\$(?:queryRawUnsafe|executeRawUnsafe)\s*\(|\bsql\.raw\s*\(|\.(?:query|execute|exec|prepare|unsafe)\s*\(\s*['"`]\s*(?:select|insert|update|delete|with|create|drop|alter|truncate|replace|merge|pragma)\b/i,
    description: 'raw SQL string query (use sql`...`)',
  },
  { kind: 'unsafe-typed-value', re: /\bunsafe(?:Url|Path|Unwrap)\s*\(/, description: 'unsafeUrl()/unsafePath()/unsafeUnwrap() bypasses a typed sink' },
  {
    kind: 'dom-html-sink',
    re: /\.(?:innerHTML|outerHTML)\s*\+?=(?!=)|\binsertAdjacentHTML\s*\(|\bdocument\.write(?:ln)?\s*\(/,
    description: 'DOM HTML sink (innerHTML/outerHTML/insertAdjacentHTML/document.write)',
  },
  { kind: 'relaxed-csp', re: /['"`]unsafe-(?:inline|eval|hashes)['"`]/, description: "relaxed CSP source ('unsafe-inline'/'unsafe-eval')" },
  { kind: 'capabilities', re: /\bexport\s+const\s+capabilities\b/, description: 'granted capabilities' },
  { kind: 'csrf-off', re: /\bexport\s+(?:(?:const|let|var)\s+csrf\s*(?::[^=]+)?=\s*false\b|\{[^}]*\bcsrf\b)/, description: 'csrf = false: the route accepts writes from other sites' },
];

const SAFETY = /(?:\/\/|\/\*)\s*SAFETY:\s*([^*\n]*[^*\s])/;

function isCommentOnly(line: string): boolean {
  const t = line.trim();
  return t.startsWith('//') || t.startsWith('*') || t.startsWith('/*') || t.startsWith('{/*');
}

export interface UnjustifiedHatch {
  kind: string;
  description: string;
  line: number;
  column: number;
}

/** Escape hatches in `source` without a `// SAFETY: <reason>` on the same or previous line. */
export function findUnjustifiedEscapeHatches(source: string): UnjustifiedHatch[] {
  const lines = source.split(/\r?\n/);
  const out: UnjustifiedHatch[] = [];
  lines.forEach((text, idx) => {
    if (isCommentOnly(text)) return;
    const justified = SAFETY.test(text) || (idx > 0 && SAFETY.test(lines[idx - 1]));
    if (justified) return;
    for (const p of ESCAPE_HATCH_PATTERNS) {
      const m = p.re.exec(text);
      if (m) out.push({ kind: p.kind, description: p.description, line: idx + 1, column: m.index });
    }
  });
  return out;
}
