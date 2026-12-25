/**
 * `pledge probe`: dynamic checks against a running copy of the app, aimed at
 * every entry the access inventory found (docs/security.md, "Probing a
 * running app"). It knows the routes, so it does not crawl.
 *
 *   pledge probe [--url http://127.0.0.1:3000] [--only csrf,auth,…] [--json] [--sarif <file>]
 *   pledge qualify --no-js [--url …]   every page works with JavaScript off (Tor Browser "Safest")
 *
 * Checks: missing sign-in on entries that require one, cross-site writes
 * (CSRF), open redirects, path traversal and exposed files, header
 * injection, reflected markup, SSRF (a canary listener on this machine),
 * error details, and security headers and cookie flags.
 *
 * Only probe deployments you own: the target must be on this machine unless
 * `--remote` is given. Writes are sent only as cross-site or signed-out
 * requests, which a correct app refuses; against an app that does not
 * refuse them they run, so point it at a test deployment.
 */
import { randomBytes } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { PledgeConfig } from 'pledgestack-shared';
import { samplePath, type AccessEntry } from './access-inventory';

export const PROBE_CHECKS = ['auth', 'csrf', 'redirect', 'traversal', 'header-injection', 'reflection', 'ssrf', 'errors', 'headers'] as const;
export type ProbeCheck = (typeof PROBE_CHECKS)[number];

export interface ProbeFinding {
  check: ProbeCheck | 'no-js';
  level: 'error' | 'warning';
  method: string;
  path: string;
  message: string;
  /** Source of the entry, when the finding is about one. */
  file?: string;
  line?: number;
}

export interface ProbeResult {
  schema: 'pledge-probe/v1';
  target: string;
  requests: number;
  /** Requests answered 429: those checks are inconclusive. */
  rateLimited: number;
  findings: ProbeFinding[];
}

interface Target {
  method: string;
  path: string;
  entry?: AccessEntry;
}

const METHOD_RE = /^(GET|HEAD|POST|PUT|PATCH|DELETE|OPTIONS) (\/\S*)$/;
const EVIL = 'probe-redirect.invalid';
const REDIRECT_PARAMS = ['next', 'redirect', 'redirect_to', 'redirectTo', 'returnTo', 'return_to', 'url', 'continue', 'dest', 'destination', 'callbackUrl', 'redirect_uri'];
const SSRF_PARAMS = ['url', 'target', 'callback', 'webhook', 'image', 'src', 'feed', 'endpoint', 'uri'];
const STACK_RE = /\n\s+at [\w.<>$]+ \(|node_modules[\\/]|[A-Za-z]:\\[^\s"<]+\.[jt]sx?|\/(?:home|Users|srv|app)\/[^\s"<]+\.[jt]sx?|\bSyntaxError: |\bTypeError: /;

/** What to probe: every inventory entry with a URL (routes and pages), with sample values for parameters. */
export function probeTargets(entries: AccessEntry[]): Target[] {
  const out: Target[] = [];
  const seen = new Set<string>();
  for (const e of entries) {
    let method: string;
    let pattern: string;
    const m = METHOD_RE.exec(e.name);
    if (e.kind === 'route' && m) [method, pattern] = [m[1], m[2]];
    else if (e.kind === 'page') [method, pattern] = ['GET', e.name];
    else continue;
    const path = samplePath(pattern) || '/';
    const key = `${method} ${path}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ method, path, entry: e });
  }
  return out;
}

/** Only this machine, unless the operator says the remote target is theirs. */
export function assertProbeTarget(url: string, remote: boolean): URL {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    throw new Error(`--url must be an absolute http(s) URL, got ${JSON.stringify(url)}`);
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error('--url must be http(s)');
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname) || u.hostname.endsWith('.localhost');
  if (!local && !remote) throw new Error(`${u.host} is not on this machine: pass --remote to probe a deployment you own`);
  return u;
}

interface Answer {
  status: number;
  headers: Headers;
  body: string;
}

class Client {
  requests = 0;
  rateLimited = 0;
  constructor(private readonly base: URL) {}
  async send(method: string, path: string, init: { headers?: Record<string, string>; body?: string } = {}): Promise<Answer | null> {
    this.requests++;
    try {
      const res = await fetch(new URL(path, this.base), { method, redirect: 'manual', headers: { 'user-agent': 'pledge-probe/1', ...init.headers }, body: init.body, signal: AbortSignal.timeout(10_000) });
      const body = method === 'HEAD' ? '' : (await res.text()).slice(0, 512 * 1024);
      if (res.status === 429) this.rateLimited++;
      return { status: res.status, headers: res.headers, body };
    } catch {
      return null;
    }
  }
}

const withQuery = (path: string, params: Record<string, string>) => {
  const q = new URLSearchParams(params).toString();
  return `${path}${path.includes('?') ? '&' : '?'}${q}`;
};
const at = (t: Target) => (t.entry ? { file: t.entry.file, line: t.entry.line } : {});
const isWrite = (method: string) => !['GET', 'HEAD', 'OPTIONS'].includes(method);

/** Runs the probes; `only` limits the checks. */
export async function runProbe(target: URL, entries: AccessEntry[], options: { only?: ProbeCheck[] } = {}): Promise<ProbeResult> {
  const client = new Client(target);
  const findings: ProbeFinding[] = [];
  const add = (f: ProbeFinding) => findings.push(f);
  const enabled = (c: ProbeCheck) => !options.only?.length || options.only.includes(c);
  const targets = probeTargets(entries);
  const reads = targets.filter((t) => t.method === 'GET');
  const marker = randomBytes(6).toString('hex');

  // Signed out: an entry the inventory says requires sign-in must refuse.
  if (enabled('auth')) {
    for (const t of targets.filter((x) => x.entry && (x.entry.authenticated || x.entry.permissions.length) && !x.entry.publicReason)) {
      const r = await client.send(t.method, t.path, isWrite(t.method) ? { headers: { 'content-type': 'application/json', 'sec-fetch-site': 'same-origin', origin: target.origin }, body: '{}' } : {});
      if (r && r.status >= 200 && r.status < 300) {
        add({ check: 'auth', level: 'error', method: t.method, path: t.path, message: `answered ${r.status} without sign-in, but the code requires ${t.entry!.permissions.length ? `permission ${t.entry!.permissions.join(', ')}` : 'a signed-in user'}`, ...at(t) });
      }
    }
  }

  // Cross-site writes with a cookie must be refused, except by a route that
  // turned the check off (`csrf = false`; the audit asks for the reason).
  if (enabled('csrf')) {
    for (const t of targets.filter((x) => isWrite(x.method) && !x.entry?.crossSite)) {
      const r = await client.send(t.method, t.path, {
        headers: { origin: `https://${EVIL}`, 'sec-fetch-site': 'cross-site', cookie: 'pledge_probe=1', 'content-type': 'application/x-www-form-urlencoded' },
        body: 'probe=1',
      });
      if (r && r.status >= 200 && r.status < 400) {
        add({ check: 'csrf', level: 'error', method: t.method, path: t.path, message: `a cross-site ${t.method} with a cookie was accepted (${r.status}): a page on another site can make a signed-in visitor's browser do this`, ...at(t) });
      }
    }
  }

  if (enabled('redirect')) {
    for (const t of reads) {
      for (const value of [`https://${EVIL}/`, `//${EVIL}/`, `/\\${EVIL}/`]) {
        const r = await client.send('GET', withQuery(t.path, Object.fromEntries(REDIRECT_PARAMS.map((p) => [p, value]))));
        const loc = r?.headers.get('location') ?? '';
        const refresh = r && /<meta[^>]+refresh[^>]+probe-redirect\.invalid/i.test(r.body);
        if (loc.includes(EVIL) || refresh) {
          add({ check: 'redirect', level: 'error', method: 'GET', path: t.path, message: `redirects to another site chosen in the query (${value} → ${loc || 'meta refresh'})`, ...at(t) });
          break;
        }
      }
    }
  }

  if (enabled('traversal')) {
    const exposed: Array<[string, RegExp, string]> = [
      ['/.env', /^[A-Z][A-Z0-9_]*=/m, 'the .env file'],
      ['/.git/config', /\[core\]/, 'the git repository'],
      ['/package.json', /"(dependencies|devDependencies)"\s*:/, 'package.json'],
      ['/pledge.config.ts', /defineConfig|export default/, 'the config source'],
      ['/..%2f..%2f..%2f..%2fetc%2fpasswd', /root:.*:0:0:/, '/etc/passwd'],
      ['/%2e%2e/%2e%2e/%2e%2e/etc/passwd', /root:.*:0:0:/, '/etc/passwd'],
      ['/..%5c..%5c..%5cpackage.json', /"(dependencies|devDependencies)"\s*:/, 'package.json (backslash traversal)'],
      ['/.pledge/__pledge__/build-integrity.json', /"files"\s*:/, 'the build output folder'],
    ];
    for (const [path, re, what] of exposed) {
      const r = await client.send('GET', path);
      if (r && r.status === 200 && re.test(r.body)) add({ check: 'traversal', level: 'error', method: 'GET', path, message: `serves ${what}` });
    }
    for (const t of reads.filter((x) => x.entry && /\[|:/.test(x.entry.name))) {
      const pattern = METHOD_RE.exec(t.entry!.name)?.[2] ?? t.entry!.name;
      const path = pattern.replace(/\[\[?\.\.\.[^\]]+\]\]?|\[[^\]]+\]|:[A-Za-z_]\w*\*?/, '..%2f..%2f..%2fpackage.json').replace(/\[[^\]]+\]|:[A-Za-z_]\w*\*?/g, 'x');
      const r = await client.send('GET', path);
      if (r && r.status === 200 && /"(dependencies|devDependencies)"\s*:/.test(r.body)) add({ check: 'traversal', level: 'error', method: 'GET', path: t.path, message: 'a path parameter reaches files outside the app (served package.json)', ...at(t) });
    }
  }

  if (enabled('header-injection')) {
    for (const t of reads) {
      const r = await client.send('GET', `${t.path}${t.path.includes('?') ? '&' : '?'}next=%0d%0aX-Probe-Injected:%20${marker}&q=%0d%0aSet-Cookie:%20probe=${marker}`);
      if (r && (r.headers.get('x-probe-injected') === marker || (r.headers.get('set-cookie') ?? '').includes(`probe=${marker}`))) {
        add({ check: 'header-injection', level: 'error', method: 'GET', path: t.path, message: 'a line break in the query reached the response headers', ...at(t) });
      }
    }
  }

  if (enabled('reflection')) {
    const payload = `"><pledge-probe-${marker}>`;
    for (const t of reads) {
      const r = await client.send('GET', withQuery(t.path, { q: payload, search: payload, name: payload, error: payload, message: payload }));
      if (r && /text\/html/i.test(r.headers.get('content-type') ?? '') && r.body.includes(`<pledge-probe-${marker}>`)) {
        add({ check: 'reflection', level: 'error', method: 'GET', path: t.path, message: 'markup from the query is written into the page unescaped (reflected XSS)', ...at(t) });
      }
    }
  }

  if (enabled('ssrf')) {
    const canary = await startCanary();
    try {
      const url = `http://127.0.0.1:${canary.port}/ssrf-${marker}`;
      for (const t of targets) {
        const params = Object.fromEntries(SSRF_PARAMS.map((p) => [p, url]));
        if (isWrite(t.method)) await client.send(t.method, t.path, { headers: { 'content-type': 'application/json', origin: target.origin, 'sec-fetch-site': 'same-origin' }, body: JSON.stringify(params) });
        else await client.send('GET', withQuery(t.path, params));
        if (canary.hits.length) {
          add({ check: 'ssrf', level: 'error', method: t.method, path: t.path, message: 'the server fetched a URL taken from the request, on a loopback address (server-side request forgery)', ...at(t) });
          canary.hits.length = 0;
        }
      }
    } finally {
      await canary.close();
    }
  }

  if (enabled('errors')) {
    const probes: Array<[string, string, { headers?: Record<string, string>; body?: string }]> = [['GET', `/pledge-probe-missing-${marker}`, {}]];
    for (const t of targets.filter((x) => isWrite(x.method)).slice(0, 20)) probes.push([t.method, t.path, { headers: { 'content-type': 'application/json', origin: target.origin, 'sec-fetch-site': 'same-origin' }, body: '{"unterminated' }]);
    for (const [method, path, init] of probes) {
      const r = await client.send(method, path, init);
      if (r && STACK_RE.test(r.body)) add({ check: 'errors', level: 'error', method, path, message: 'the error response shows a stack trace or a server file path' });
    }
  }

  if (enabled('headers')) {
    const pages = reads.filter((t) => t.entry?.kind === 'page').slice(0, 50);
    for (const t of pages.length ? pages : [{ method: 'GET', path: '/' } as Target]) {
      const r = await client.send('GET', t.path);
      if (!r || !/text\/html/i.test(r.headers.get('content-type') ?? '')) continue;
      const csp = r.headers.get('content-security-policy') ?? '';
      const missing: string[] = [];
      if (!csp) missing.push('Content-Security-Policy');
      else if (/script-src[^;]*'unsafe-inline'/.test(csp) && !/'nonce-|'sha256-/.test(csp)) missing.push("a script-src without 'unsafe-inline'");
      if (r.headers.get('x-content-type-options') !== 'nosniff') missing.push('X-Content-Type-Options: nosniff');
      if (!/frame-ancestors/.test(csp) && !r.headers.get('x-frame-options')) missing.push('frame-ancestors or X-Frame-Options');
      if (!r.headers.get('referrer-policy')) missing.push('Referrer-Policy');
      if (target.protocol === 'https:' && !r.headers.get('strict-transport-security')) missing.push('Strict-Transport-Security');
      if (missing.length) add({ check: 'headers', level: 'warning', method: 'GET', path: t.path, message: `missing ${missing.join(', ')}`, ...at(t) });
      for (const c of r.headers.getSetCookie?.() ?? []) {
        const name = c.split('=')[0];
        const flags = c.toLowerCase();
        const problems = [
          !flags.includes('httponly') && /session|token|auth|sid/i.test(name) ? 'HttpOnly' : '',
          !flags.includes('secure') && (target.protocol === 'https:' || target.hostname.endsWith('.onion')) ? 'Secure' : '',
          !flags.includes('samesite') ? 'SameSite' : '',
        ].filter(Boolean);
        if (problems.length) add({ check: 'headers', level: 'warning', method: 'GET', path: t.path, message: `cookie ${name} is set without ${problems.join(', ')}`, ...at(t) });
      }
    }
  }

  return { schema: 'pledge-probe/v1', target: target.origin, requests: client.requests, rateLimited: client.rateLimited, findings };
}

/** A listener on 127.0.0.1 that records every request: proof that the app fetched a URL the probe chose. */
async function startCanary(): Promise<{ port: number; hits: string[]; close: () => Promise<void> }> {
  const hits: string[] = [];
  const server: Server = createServer((req, res) => {
    hits.push(req.url ?? '');
    res.end('ok');
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  return {
    port: (server.address() as AddressInfo).port,
    hits,
    close: () => new Promise<void>((r) => {
      server.closeAllConnections?.();
      server.close(() => r());
    }),
  };
}

/** The visible text of an HTML document (scripts, styles and tags removed). */
function visibleText(html: string): string {
  const body = /<body[^>]*>([\s\S]*)<\/body>/i.exec(html)?.[1] ?? html;
  return body.replace(/<(script|style|template|noscript)\b[\s\S]*?<\/\1>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/&\w+;/g, ' ').replace(/\s+/g, ' ').trim();
}

/** Problems a page has with JavaScript off. */
export function noJsProblems(html: string): string[] {
  const problems: string[] = [];
  if (!visibleText(html)) problems.push('the page is blank without JavaScript');
  for (const m of html.matchAll(/<form\b([^>]*)>/gi)) {
    const attrs = m[1];
    const method = /\bmethod\s*=\s*["']?(\w+)/i.exec(attrs)?.[1]?.toLowerCase() ?? 'get';
    const action = /\baction\s*=\s*["']([^"']*)["']/i.exec(attrs)?.[1];
    if (action?.trim().toLowerCase().startsWith('javascript:')) problems.push('a form submits to a javascript: URL');
    else if (method === 'post' && action === undefined) problems.push('a POST form has no action: without JavaScript it posts to the page itself');
  }
  for (const m of html.matchAll(/<a\b[^>]*\bhref\s*=\s*["'](#|javascript:[^"']*)["'][^>]*>/gi)) {
    if (!/\bid\s*=|\bname\s*=/.test(m[0]) || m[1].startsWith('javascript:')) problems.push(`a link to ${m[1] === '#' ? '"#"' : 'a javascript: URL'} does nothing without JavaScript`);
  }
  const outsideForms = html.replace(/<form\b[\s\S]*?<\/form>/gi, '');
  for (const m of outsideForms.matchAll(/<button\b([^>]*)>/gi)) {
    if (!/\bform\s*=|\btype\s*=\s*["']?(submit|reset)/i.test(m[1]) && !/\bdisabled\b/i.test(m[1])) {
      problems.push('a button outside any form does nothing without JavaScript');
      break;
    }
  }
  for (const m of html.matchAll(/<pledge-sprout\b[^>]*data-sprout="([^"]*)"[^>]*>([\s\S]*?)<\/pledge-sprout>/gi)) {
    if (!visibleText(`<body>${m[2]}</body>`) && !/<(img|svg|input|select|textarea|video|canvas)\b/i.test(m[2])) problems.push(`sprout ${m[1]} renders nothing on the server`);
  }
  return [...new Set(problems)];
}

/** `pledge qualify --no-js`: fetch every page as a browser with JavaScript off would. */
export async function runNoJsCheck(target: URL, entries: AccessEntry[]): Promise<ProbeResult> {
  const client = new Client(target);
  const findings: ProbeFinding[] = [];
  for (const t of probeTargets(entries).filter((x) => x.entry?.kind === 'page')) {
    const r = await client.send('GET', t.path, { headers: { accept: 'text/html' } });
    if (!r) {
      findings.push({ check: 'no-js', level: 'error', method: 'GET', path: t.path, message: 'no answer', ...at(t) });
      continue;
    }
    if (r.status >= 500) findings.push({ check: 'no-js', level: 'error', method: 'GET', path: t.path, message: `answered ${r.status}`, ...at(t) });
    if (r.status !== 200 || !/text\/html/i.test(r.headers.get('content-type') ?? '')) continue;
    for (const p of noJsProblems(r.body)) findings.push({ check: 'no-js', level: 'error', method: 'GET', path: t.path, message: p, ...at(t) });
  }
  return { schema: 'pledge-probe/v1', target: target.origin, requests: client.requests, rateLimited: client.rateLimited, findings };
}

export function formatProbe(result: ProbeResult, title: string): string[] {
  const out = [`  ${title}: ${result.target} (${result.requests} requests${result.rateLimited ? `, ${result.rateLimited} rate-limited: those checks are inconclusive` : ''})`];
  if (!result.findings.length) return [...out, '    ✓ Nothing found.'];
  for (const f of result.findings) out.push(`    ${f.level === 'error' ? '✖' : '⚠'} [${f.check}] ${f.method} ${f.path}: ${f.message}${f.file ? ` (${f.file}:${f.line})` : ''}`);
  return out;
}

export interface ProbeCommandOptions {
  url?: string;
  remote?: boolean;
  only?: string;
  json?: boolean;
  sarif?: string;
  noJs?: boolean;
}

export async function probeCommand(config: PledgeConfig, options: ProbeCommandOptions = {}): Promise<number> {
  let target: URL;
  try {
    target = assertProbeTarget(options.url ?? 'http://127.0.0.1:3000', options.remote === true);
  } catch (e) {
    console.error(`  ✖ ${(e as Error).message}`);
    return 2;
  }
  const only = (options.only ?? '').split(',').map((s) => s.trim()).filter(Boolean) as ProbeCheck[];
  const unknown = only.filter((c) => !PROBE_CHECKS.includes(c));
  if (unknown.length) {
    console.error(`  ✖ Unknown check ${unknown.join(', ')}. Checks: ${PROBE_CHECKS.join(', ')}.`);
    return 2;
  }
  const { accessInventoryFor } = await import('./report');
  const inv = await accessInventoryFor(config);
  // eslint-disable-next-line pledge/no-unsafe-fetch -- SAFETY: the operator's own --url, checked by assertProbeTarget (this machine unless --remote)
  const probe = await fetch(target, { redirect: 'manual', signal: AbortSignal.timeout(10_000) }).catch(() => null);
  if (!probe) {
    console.error(`  ✖ Nothing answers at ${target.origin}: start the app first (pledge start), or pass --url.`);
    return 2;
  }
  const result = options.noJs ? await runNoJsCheck(target, inv.entries) : await runProbe(target, inv.entries, { only });
  if (options.sarif) {
    const { writeFileSync } = await import('node:fs');
    const { probeSarif } = await import('./sarif');
    writeFileSync(options.sarif, `${JSON.stringify(probeSarif(result), null, 2)}\n`);
  }
  if (options.json) process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  else for (const l of formatProbe(result, options.noJs ? 'pledge qualify --no-js' : 'pledge probe')) console.error(l);
  return result.findings.some((f) => f.level === 'error') ? 1 : 0;
}
