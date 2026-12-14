---
---

Removed the private `pledgestack-vscode` editor extension (ROADMAP goal 92).
It was never published to npm or the Marketplace, had no tests, pointed its
`contributes.snippets` at a file that did not exist, referenced an icon font
that was never committed, and its "Create Server Action" command wrote the
typed name unescaped into `actions.ts` (overwriting the file). PledgeStack is a
React-only secure framework; an editor extension is out of scope until it can
ship with tests.

**Migration:** nothing to do for apps — no published package depended on it.
If you installed a locally built `.vsix`, uninstall it; the snippets it
provided are plain React components (`export default function Page()`), which
TypeScript/React tooling already completes.
