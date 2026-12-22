/**
 * `pledge start --profile`: records where the server spends its time and
 * writes a flame graph (HTML) and the raw V8 profile when the server stops.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { Session } from 'node:inspector';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { escapeHtml } from 'pledgestack-shared';

interface ProfileNode {
  id: number;
  callFrame: { functionName: string; url: string; lineNumber: number };
  children?: number[];
}
export interface CpuProfile {
  nodes: ProfileNode[];
  samples?: number[];
  timeDeltas?: number[];
}

/** One box of the graph: a function, and the functions it called. */
export interface Frame {
  name: string;
  where: string;
  /** Microseconds in this function and everything it called. */
  total: number;
  children: Frame[];
}

export interface ProfileSummary {
  root: Frame;
  /** Busy microseconds: waiting for requests is left out. */
  busy: number;
  /** Time per framework or app function, with the Node and library code it called. */
  steps: Array<{ name: string; where: string; share: number }>;
}

/** Under this share of the time a box is too narrow to see. */
const MIN_SHARE = 0.001;

function place(url: string, line: number, rootDir: string): string {
  if (!url) return '';
  let path = url;
  if (url.startsWith('file:')) {
    try {
      path = relative(rootDir, fileURLToPath(url)).replace(/\\/g, '/');
    } catch {
      // Not a path on this system: keep the URL.
    }
  }
  return `${path}:${line + 1}`;
}

export function summarizeProfile(profile: CpuProfile, rootDir: string): ProfileSummary {
  const nodes = new Map(profile.nodes.map((n) => [n.id, n]));
  const parents = new Map<number, number>();
  for (const n of profile.nodes) for (const c of n.children ?? []) parents.set(c, n.id);

  const self = new Map<number, number>();
  let busy = 0;
  (profile.samples ?? []).forEach((id, i) => {
    if (nodes.get(id)?.callFrame.functionName === '(idle)') return;
    const took = Math.max(0, profile.timeDeltas?.[i] ?? 0);
    self.set(id, (self.get(id) ?? 0) + took);
    busy += took;
  });

  const nameOf = (n: ProfileNode) => n.callFrame.functionName || '(anonymous)';
  const steps = new Map<string, { name: string; where: string; time: number }>();
  for (const [id, time] of self) {
    let n: ProfileNode | undefined = nodes.get(id);
    while (n && (!n.callFrame.url || n.callFrame.url.startsWith('node:'))) n = nodes.get(parents.get(n.id) ?? -1);
    const name = n ? nameOf(n) : '(Node.js itself)';
    const where = n ? place(n.callFrame.url, n.callFrame.lineNumber, rootDir) : '';
    const step = steps.get(`${name}\0${where}`) ?? { name, where, time: 0 };
    step.time += time;
    steps.set(`${name}\0${where}`, step);
  }

  // Children before parents, without recursion: a deep render must not overflow.
  const order: number[] = [];
  const stack = profile.nodes.filter((n) => !parents.has(n.id)).map((n) => n.id);
  while (stack.length) {
    const id = stack.pop()!;
    order.push(id);
    stack.push(...(nodes.get(id)?.children ?? []));
  }
  const frames = new Map<number, Frame>();
  for (const id of order.reverse()) {
    const n = nodes.get(id);
    if (!n) continue;
    const children = (n.children ?? []).map((c) => frames.get(c)).filter((f): f is Frame => !!f);
    const total = (self.get(id) ?? 0) + children.reduce((sum, c) => sum + c.total, 0);
    frames.set(id, {
      name: nameOf(n),
      where: place(n.callFrame.url, n.callFrame.lineNumber, rootDir),
      total,
      children: children.filter((c) => c.total >= busy * MIN_SHARE).sort((a, b) => b.total - a.total),
    });
  }
  const top = profile.nodes.filter((n) => !parents.has(n.id)).map((n) => frames.get(n.id)!);
  return {
    root: { name: 'all', where: '', total: busy, children: top.flatMap((f) => (f.name === '(root)' ? f.children : [f])) },
    busy,
    steps: [...steps.values()]
      .sort((a, b) => b.time - a.time)
      .map(({ name, where, time }) => ({ name, where, share: busy ? time / busy : 0 })),
  };
}

/** A page with no outside files: open it from disk. Click a box to zoom in. */
export function flameGraphHtml({ root, busy, steps }: ProfileSummary): string {
  const boxes: string[] = [];
  let depthMax = 0;
  const queue: Array<{ frame: Frame; left: number; depth: number }> = [{ frame: root, left: 0, depth: 0 }];
  while (queue.length) {
    const { frame, left, depth } = queue.pop()!;
    const width = busy ? frame.total / busy : 0;
    depthMax = Math.max(depthMax, depth);
    const label = `${frame.name}${frame.where ? ` (${frame.where})` : ''}: ${(width * 100).toFixed(1)}%, ${(frame.total / 1000).toFixed(1)} ms`;
    const kind = !frame.where ? 'v' : frame.where.startsWith('node:') ? 'n' : /node_modules\/(?!pledgestack\/)/.test(frame.where) ? 'l' : 'a';
    boxes.push(`<button class="${kind}" data-x="${left.toFixed(6)}" data-w="${width.toFixed(6)}" data-d="${depth}" style="left:${(left * 100).toFixed(4)}%;width:${(width * 100).toFixed(4)}%;top:${depth * 20}px" title="${escapeHtml(label)}">${escapeHtml(frame.name)}</button>`);
    let x = left;
    for (const child of frame.children) {
      queue.push({ frame: child, left: x, depth: depth + 1 });
      x += busy ? child.total / busy : 0;
    }
  }
  const rows = steps.slice(0, 40)
    .map((s) => `<tr><td>${(s.share * 100).toFixed(1)}%</td><td>${escapeHtml(s.name)}</td><td>${escapeHtml(s.where)}</td></tr>`)
    .join('\n');
  return `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width">
<title>PledgeStack profile</title>
<style>
body { font: 14px/1.5 system-ui, sans-serif; margin: 24px; color: #1c1c1c; background: #fff }
#graph { position: relative; height: ${(depthMax + 1) * 20}px; overflow: hidden }
#graph button { position: absolute; height: 19px; padding: 0 3px; border: 0; border-right: 1px solid #fff; font: 11px/19px ui-monospace, monospace; text-align: left; overflow: hidden; white-space: nowrap; color: #1c1c1c; cursor: pointer }
#graph button:hover, #graph button:focus-visible { outline: 2px solid #1c1c1c; outline-offset: -2px }
.a { background: #7bd88f } .l { background: #ffd479 } .n { background: #9ecbff } .v { background: #ddd }
.key span { padding: 1px 8px; margin-right: 8px }
table { border-collapse: collapse; margin-top: 24px } td, th { padding: 2px 16px 2px 0; text-align: left } td:first-child { font-variant-numeric: tabular-nums }
</style>
<h1>Where the server spent its time</h1>
<p>${(busy / 1000).toFixed(0)} ms of work recorded; waiting is left out. Wider means more time, and each box sits under its caller. Click a box to zoom in, the top box to zoom out.</p>
<p class="key"><span class="a">PledgeStack and your app</span><span class="l">other packages</span><span class="n">Node.js</span><span class="v">V8</span></p>
<div id="graph">
${boxes.join('\n')}
</div>
<table>
<tr><th>Time</th><th>Step, with the Node.js code it called</th><th>Where</th></tr>
${rows}
</table>
<script>
const boxes = [...document.querySelectorAll('#graph button')];
for (const target of boxes) target.onclick = () => {
  const x = +target.dataset.x, w = +target.dataset.w || 1;
  for (const b of boxes) {
    const bx = +b.dataset.x, bw = +b.dataset.w;
    const left = Math.max(0, (bx - x) / w), right = Math.min(1, (bx + bw - x) / w);
    b.hidden = right - left < 1e-6;
    b.style.left = left * 100 + '%';
    b.style.width = (right - left) * 100 + '%';
  }
};
</script>
</html>
`;
}

/** Folder the results go to. It ignores itself in git. */
export const PROFILE_DIR = '.pledge-profile';

/** Starts recording. `stop` writes the files; calls after the first do nothing. */
export function startProfile(rootDir: string): { stop: () => ProfileSummary | null } {
  const session = new Session();
  session.connect();
  session.post('Profiler.enable');
  session.post('Profiler.setSamplingInterval', { interval: 500 });
  session.post('Profiler.start');
  let stopped = false;
  return {
    stop: () => {
      if (stopped) return null;
      stopped = true;
      let summary: ProfileSummary | null = null;
      // On the same thread the answer arrives before `post` returns, so this also works while exiting.
      session.post('Profiler.stop', (err, result) => {
        if (err) {
          console.error(`  ✖ The profile could not be read: ${err.message}`);
          return;
        }
        summary = summarizeProfile(result.profile, rootDir);
        const dir = join(rootDir, PROFILE_DIR);
        mkdirSync(dir, { recursive: true });
        writeFileSync(join(dir, '.gitignore'), '*\n');
        writeFileSync(join(dir, 'start.cpuprofile'), JSON.stringify(result.profile));
        writeFileSync(join(dir, 'start.html'), flameGraphHtml(summary));
      });
      session.disconnect();
      return summary;
    },
  };
}

/** Records until the server stops, or for `seconds` and then stops it. */
export function profileUntilExit(rootDir: string, seconds?: number): void {
  const recording = startProfile(rootDir);
  process.on('exit', () => {
    const summary = recording.stop();
    if (!summary) return;
    console.log(`\n  Flame graph: ${join(rootDir, PROFILE_DIR, 'start.html')}`);
    console.log('  Raw profile (Chrome DevTools, VS Code): start.cpuprofile next to it\n');
    for (const s of summary.steps.slice(0, 12)) console.log(`  ${(s.share * 100).toFixed(1).padStart(5)}%  ${s.name}  ${s.where}`);
    console.log('');
  });
  // The same path as Ctrl+C: requests in flight finish first.
  if (seconds !== undefined) setTimeout(() => { process.emit('SIGINT'); }, seconds * 1000).unref();
}
