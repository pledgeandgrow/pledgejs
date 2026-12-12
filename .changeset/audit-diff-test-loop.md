---
"pledgestack": minor
---

`pledge audit --diff <git-ref>` reports only what a change adds against that ref — new unsafe sinks, capabilities (a widened capability list counts), relaxed CSP sources and security opt-outs — and exits 1 when an addition has no `// SAFETY:` reason. `--markdown` prints it as a pull-request comment, `--output <file>` writes it, and `pledge audit [dir]` now takes the app directory (ROADMAP-2 goal 151).
