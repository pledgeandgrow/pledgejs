# Benchmarks: pledgepack, esbuild and Vite

PledgeJS builds with pledgepack, its own Rust build engine. This page
publishes how pledgepack compares with esbuild and Vite on build time and
output size. **On these numbers pledgepack loses**: it is much slower than
esbuild, and its output is two to three times larger than both. This page
says so first, then says what is being done about it.

The numbers come from one committed run of pledgepack's comparative
harness, [`bench/run.mjs`](https://github.com/pledgeandgrow/pledgepack/blob/a95da83/bench/run.mjs).
Nothing on this page was measured again for the docs: the tables are the
committed results, and `docs-site.test.ts` fails if they drift from the raw
file.

## Raw files

- Results as published by pledgepack (commit `a95da83`):
  [bench-2026-12-13-windows.md](https://github.com/pledgeandgrow/pledgepack/blob/a95da83/docs/benchmarks/bench-2026-12-13-windows.md)
  and [bench-2026-12-13-windows.json](https://github.com/pledgeandgrow/pledgepack/blob/a95da83/docs/benchmarks/bench-2026-12-13-windows.json)
  (every run, not only medians).
- A byte-identical copy of the JSON in this repository:
  [pledgepack-bench-2026-12-13-windows.json](benchmarks/pledgepack-bench-2026-12-13-windows.json).

## Machine and method

| | |
|---|---|
| Date | 2026-12-13, 22:26 UTC |
| CPU | AMD Ryzen 7 250 w/ Radeon 780M Graphics, 16 logical cores |
| Memory | 32 GB |
| OS | Windows 11 (Windows_NT 10.0.26300 x64) |
| Node.js | v24.10.0 |
| pledgepack | 0.6.0, release binary built 2026-12-13 20:16, shortly before commit `ae3050e` |
| esbuild | 0.28.1 |
| Vite | 7.3.6 |
| Runs | median of 5 per tool and size |

Caveats, from the run notes: other builds were running on the machine, so
treat differences under about 20% as noise. rolldown and rspack were not
installed and did not run. The fixture is a synthetic TypeScript project
(300 and 2,000 modules), not a PledgeJS app: it has no JSX, no CSS and
no dev server. "Warm" means each tool's persistent cache was kept; tools
without one show warm close to cold.

## Results

Lower is better. JS output is the total size of the emitted JavaScript;
gzip and brotli are its compressed transfer sizes. Every tool's output ran
in Node and gave the correct result.

### 300 modules

| Tool | Cold build | Warm build | JS output | gzip | brotli |
|---|---|---|---|---|---|
| pledgepack 0.6.0 | 1.09 s | 721 ms | 158.3 KB | 11.1 KB | 7.5 KB |
| esbuild 0.28.1 | 119 ms | 137 ms | 17.4 KB | 3.4 KB | 2.6 KB |
| Vite 7.3.6 | 1.65 s | 2.12 s | 19.3 KB | 4.1 KB | 3.2 KB |

### 2,000 modules

| Tool | Cold build | Warm build | JS output | gzip | brotli |
|---|---|---|---|---|---|
| pledgepack 0.6.0 | 5.49 s | 2.66 s | 975.6 KB | 51.6 KB | 30.6 KB |
| esbuild 0.28.1 | 389 ms | 335 ms | 113.4 KB | 18.7 KB | 13.7 KB |
| Vite 7.3.6 | 4.20 s | 4.18 s | 118.6 KB | 19.5 KB | 14.5 KB |

The output-quality probes (dead barrel and library exports removed,
unreachable files not emitted, development-only branches dropped, dynamic
imports split, source maps written) came out the same for all three tools.

## Where pledgepack loses

- **Build time against esbuild.** Cold, pledgepack is about 9 times slower
  at 300 modules and about 14 times slower at 2,000 (5.49 s against
  389 ms). Warm, it is about 8 times slower at 2,000 modules.
- **Build time against Vite.** Cold at 2,000 modules pledgepack is slower
  (5.49 s against 4.20 s, about 1.3 times, close to the noise band). It is
  faster than Vite cold at 300 modules and warm at both sizes; with other
  builds running on the machine, read those as "comparable", not as a win.
- **Output size against both.** Brotli output is about 2.2 times esbuild's
  at 2,000 modules (30.6 KB against 13.7 KB) and about 2.9 times at 300.
  Uncompressed, the gap is larger: 975.6 KB against 113.4 KB.

## Why, and what is being done

- **Output format.** In the run above, pledgepack's production output was a
  module registry: every module wrapped and registered with a small runtime,
  instead of being scope-hoisted into plain ESM the way esbuild and Rollup do
  it (pledgepack [STATUS](https://github.com/pledgeandgrow/pledgepack/blob/main/docs/STATUS.md#known-limitations),
  "Output format"). Since 2026-12-15 pledgepack scope-hoists by default
  (`build.scopeHoist`, pledgepack ROADMAP goal 61, **partial**): ES modules
  of a chunk fold into one record; the registry stays for CommonJS, entries,
  `import()` targets, cycles and links between chunks. pledgepack's own
  measurement on this fixture at 2,000 modules, taken the way the harness
  measures, is 15.4 KB brotli hoisted against 30.6 KB before (esbuild 13.7 KB); it is not a committed run of this
  harness, so the tables above still show the registry output. On the
  PledgeJS starters the gain is under 1%, because their client JS is React,
  which is CommonJS.
- **Parallelism.** On pledgepack's own 1,000-route, 10,000-module fixture,
  eight threads give a 1.64 times speedup, because the dependency scans and
  module resolution of the graph walk still run on one thread
  ([BENCHMARK.md](https://github.com/pledgeandgrow/pledgepack/blob/main/docs/BENCHMARK.md#large-app-memory-and-scaling-roadmap-2-goals-146-151-152),
  [scaling table](https://github.com/pledgeandgrow/pledgepack/blob/main/docs/benchmarks/scaling-windows.md)).
- **More and fairer benchmarks.** A weekly CI job is set up to run all five
  tools (pledgepack, esbuild, rolldown, rspack, Vite); it has not run yet.
  Still missing: rolldown and rspack results, PledgeJS's default
  template and two large npm apps as fixtures, and a regression threshold
  (pledgepack ROADMAP goal 66, ROADMAP-2 goal 125).

## What PledgeJS does about JavaScript size today

The bundler's output format is one part of what a user downloads; how
much code a page ships is the other. PledgeJS pages render on the server.
With `hydration: 'islands'`, as in the starters, or `render: 'html'`, a page ships
no JavaScript unless it has an island or a sprout (the default, `hydration:
'full'`, hydrates the whole page). Every route has
a brotli budget: over it, a strict build fails and a standard one warns (see
[JS budgets](guides/js-budgets.md)). In the admin starter, six of seven
screens ship 0 kB of JavaScript and the overview page, with its chart,
must stay under 100 kB brotli; `scripts/admin-e2e.mjs` checks both.
This documentation site ships no JavaScript at all.

PledgePack makes no speed claim, and neither does PledgeJS. Rerun the
harness on your own machine before you rely on any of these numbers.
