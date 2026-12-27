# Proposal: edge support (ROADMAP-2 goal 189)

> Status: **proposal, needs the maintainer's decision** (2026-12-12). This
> document recommends; it does not change VISION.md. Goal 189 is done when
> the decision is written into VISION.md and the code matches it.

## The question

Should PledgeJS 1.0 run on edge runtimes (Cloudflare Workers, Vercel Edge,
Deno Deploy, Netlify Edge) with the same security guarantees as the Node
server, or be documented as "Node only"?

## Today

- `createEdgeHandler` (`packages/server/src/edge.ts`) and adapters for
  Cloudflare, Vercel, Netlify, Deno and Lambda (`packages/adapters`) exist,
  with their own tests (`edge-security.test.ts`, `edge-secrets.test.ts`,
  `edge-timeout.test.ts`, …). `pledge deploy` targets Vercel (with
  the server, on Node.js), Cloudflare and Netlify (static sites) as optional
  managed platforms.
- VISION.md: "Self-hosting first. Node server, Docker image, on-prem
  friendly. Edge and managed hosting are optional targets, never
  requirements."

## What the edge cannot give today

Several guarantees in VISION.md's security model are enforced by the Node
process and have no edge equivalent:

| Guarantee | Node server | Edge runtimes |
|---|---|---|
| Node permission model (`--permission`, fs/child-process limits) | `pledge start` | no such model; the platform isolates instead |
| OS sandbox (Landlock / seccomp, `pledge start --sandbox`) | Linux | not applicable |
| Runtime egress allowlist from capabilities | global `fetch` guard | possible per handler, not process-wide |
| Revocable sessions, shared rate limits, job queue | Redis / SQL stores | rate limits have stores for Cloudflare, Deno KV and Upstash; sessions need a platform KV per vendor; no job runner |
| Graceful shutdown, `/ready`, maintenance mode (goals 182, 190) | yes | the platform owns the lifecycle |
| SQLite (`node:sqlite`), `pledgestack/kit` jobs and schedules | yes | no |
| `pledge verify` / build-integrity check at startup | yes | the platform's deploy owns the files |

Making each row hold on every edge vendor is a large, vendor-specific
effort, and VISION.md's honesty rule forbids implying guarantees we do not
enforce.

## Recommendation

**"Node only" for 1.0**, stated in VISION.md:

1. 1.0's security guarantees, `pledge qualify` evidence and support cover
   the Node server (`pledge start`, the Docker image, the deploy templates in
   [targets.md](targets.md)).
2. The edge adapters stay in the repository, marked **experimental and
   outside the security guarantees**: `pledge build` and `pledge deploy`
   print that when an edge target is used, and `security: 'strict'` refuses
   one. No new edge features before 1.0.
3. After 1.0, revisit with a parity suite: the guarantees in the table run
   against each candidate runtime, and a runtime becomes supported only when
   its column is all "yes" or each gap has a documented, enforced
   alternative.

This keeps the product honest, matches "self-hosting first" and the
sensitive-data audience (on-prem, data residency), and costs nothing for
users who deploy on Node.

## Alternatives considered

- **Full edge parity for 1.0.** Months of vendor-specific work on
  capabilities, egress, stores and jobs; delays 1.0 for an audience VISION.md
  does not lead with.
- **Remove the edge adapters now.** Breaks existing optional users for no
  security gain; "experimental, outside the guarantees" is enough.

## What the maintainer needs to decide

- Accept or change the recommendation, then write it into VISION.md
  (Architecture section) with the date.
- If accepted, the follow-up code change is small: the experimental warning
  in `pledge build`/`pledge deploy` for edge targets and a strict-mode refusal,
  each with a test. That work is not done yet, on purpose: it follows the
  decision.
