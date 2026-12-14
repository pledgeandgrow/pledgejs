---
"pledgestack": minor
"pledgestack-eslint-plugin": minor
---

`pledge audit` and `pledge qualify` (ROADMAP goals 49–50).

- `pledge audit [--json]` lists every security escape hatch in `app/`,
  `lib/`, `src/` and `components/` — `dangerouslySetInnerHTML`,
  `unsafeHtml`/`unsafeSql`/`unsafeUrl`/`unsafePath`/`unsafeUnwrap`, raw SQL
  string queries, DOM HTML sinks, relaxed CSP sources, granted capabilities —
  plus security opt-outs in `pledge.config.*`. Each needs a
  `// SAFETY: <reason>` comment on the same or the previous line; the command
  exits 1 if any is unjustified.
- `pledge qualify [--run]` emits JSON evidence
  (`{ framework, version, generatedAt, rules: [{ id, title, test, status }] }`)
  from the exploit-class table in `docs/security.md`, running the listed
  vitest files in the framework repo (or with `--run`).
- New ESLint rule `pledge/require-safety-comment` reports the same
  unjustified escape hatches as `pledge audit`.
