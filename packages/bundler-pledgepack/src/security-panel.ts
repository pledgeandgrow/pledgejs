/**
 * Devtools security panel data (ROADMAP goal 86): per route, the
 * capabilities it uses and is granted, the permissions it checks, the
 * inputs it validates, and the JS it ships — from the v2 manifest, the
 * build policy and a static scan of the route source. The UI is a view over
 * this data; `pledge doctor`/CI can assert on it directly.
 */

import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { budgetFor } from './js-budget';
import type { ManifestRouteV2 } from './manifest';
import type { BuildPolicy } from './policy';

export interface RouteSecurityFacts {
  /** Permission names checked in the route (`assert`, `guard`, `can`, `permission:`). */
  permissions: string[];
  /** Validated inputs: search-param/table/schema parsers used by the route. */
  validatedInputs: string[];
}

export interface RouteSecurityPanel {
  path: string;
  file: string;
  capabilities: { used: string[]; granted: string[]; ungranted: string[] };
  permissions: string[];
  validatedInputs: string[];
  js: { bytes: number; budget: number; assets: string[]; overBudget: boolean };
  /** Human-readable findings for the panel's warning badge. */
  warnings: string[];
}

const PERMISSION_PATTERNS = [
  /\.(?:assert|can|guard)\(\s*(?:[^,()]+,\s*)?'([a-z][\w-]*(?:\.[\w*-]+)+)'/g,
  /\bpermission:\s*'([a-z][\w-]*(?:\.[\w*-]+)+)'/g,
];
const INPUT_PATTERNS: Array<[RegExp, (m: RegExpExecArray) => string]> = [
  [/\b(\w+)\.parse\(\s*(?:new URL\([^)]*\)\.)?searchParams\b/g, (m) => `searchParams:${m[1]}`],
  [/\b(\w+)\.parseForm\(/g, (m) => `form:${m[1]}`],
  [/\binput:\s*(\w+)/g, (m) => `action:${m[1]}`],
  [/\b(\w+)\.handleRequest\(/g, (m) => `request:${m[1]}`],
  [/\bwebhook(?:<[^>]*>)?\(\s*'(\w+)'/g, (m) => `webhook:${m[1]}`],
];

/** Static scan of one source text for permission checks and validated inputs. */
export function scanRouteSource(source: string): RouteSecurityFacts {
  const permissions = new Set<string>();
  for (const re of PERMISSION_PATTERNS) {
    for (const m of source.matchAll(re)) permissions.add(m[1]);
  }
  const inputs = new Set<string>();
  for (const [re, label] of INPUT_PATTERNS) {
    for (const m of source.matchAll(re)) inputs.add(label(m as RegExpExecArray));
  }
  return { permissions: [...permissions].sort(), validatedInputs: [...inputs].sort() };
}

/** Scans every page/route/actions file under the app dir; keys are `/`-separated paths relative to rootDir. */
export function collectRouteSecurityFacts(rootDir: string, appDir = 'app'): Record<string, RouteSecurityFacts> {
  const out: Record<string, RouteSecurityFacts> = {};
  const base = join(rootDir, appDir);
  if (!existsSync(base)) return out;
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      if (name === 'node_modules' || name.startsWith('.')) continue;
      const full = join(dir, name);
      if (statSync(full).isDirectory()) walk(full);
      else if (/^(page|route|layout|actions)\.(t|j)sx?$/.test(name)) {
        out[relative(rootDir, full).split(sep).join('/')] = scanRouteSource(readFileSync(full, 'utf8'));
      }
    }
  };
  walk(base);
  return out;
}

function globToRegExp(glob: string): RegExp {
  const re = glob
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*\*\//g, '@@DIRS@@')
    .replace(/\*\*/g, '@@ANY@@')
    .replace(/\*/g, '[^/]*')
    .replace(/@@DIRS@@/g, '(?:.*/)?')
    .replace(/@@ANY@@/g, '.*');
  return new RegExp(`^${re}$`);
}

/** Capabilities the policy grants to the module `file` (module globs, else the app default). */
export function grantedCapabilities(file: string, policy: Pick<BuildPolicy, 'capabilities'>): string[] {
  const granted = new Set<string>();
  let matched = false;
  for (const [glob, caps] of Object.entries(policy.capabilities.modules)) {
    if (glob === file || globToRegExp(glob).test(file)) {
      matched = true;
      for (const c of caps) granted.add(c);
    }
  }
  if (!matched) for (const c of policy.capabilities.default_app) granted.add(c);
  return [...granted].sort();
}

function covered(cap: string, granted: readonly string[]): boolean {
  // `fs` covers `fs:read:/x`; `net` covers `net:host`.
  return granted.some((g) => g === cap || cap.startsWith(`${g}:`));
}

/**
 * Builds the panel rows. `facts` is keyed by route source file (as in the
 * manifest's `file`), typically from `collectRouteSecurityFacts`.
 */
export function securityPanelData(input: {
  routes: readonly Pick<ManifestRouteV2, 'path' | 'file' | 'js_bytes' | 'client_assets' | 'capabilities'>[];
  policy: Pick<BuildPolicy, 'capabilities' | 'js_budgets'>;
  facts?: Record<string, RouteSecurityFacts>;
}): RouteSecurityPanel[] {
  return input.routes
    .map((r) => {
      const granted = grantedCapabilities(r.file, input.policy);
      const used = [...new Set(r.capabilities)].sort();
      const ungranted = used.filter((c) => !covered(c, granted));
      const facts = input.facts?.[r.file] ?? { permissions: [], validatedInputs: [] };
      const budget = budgetFor(r.path, input.policy.js_budgets);
      const warnings: string[] = [];
      if (ungranted.length) warnings.push(`uses ungranted capabilities: ${ungranted.join(', ')}`);
      if (r.js_bytes > budget) warnings.push(`ships ${r.js_bytes} bytes of JS (budget ${budget})`);
      if (used.includes('db') && facts.permissions.length === 0) warnings.push('reads data but checks no permission');
      return {
        path: r.path,
        file: r.file,
        capabilities: { used, granted, ungranted },
        permissions: facts.permissions,
        validatedInputs: facts.validatedInputs,
        js: { bytes: r.js_bytes, budget, assets: (r.client_assets ?? []).map((a) => a.file), overBudget: r.js_bytes > budget },
        warnings,
      };
    })
    .sort((a, b) => a.path.localeCompare(b.path));
}

/** What `pledge dev` serves at `/__pledge__/security-panel.json` (ROADMAP-2 goal 122). */
export interface DevSecurityPanel {
  /** `build`: routes, used capabilities and JS from the last `pledge build`; `dev`: declared capabilities only, JS unknown. */
  source: 'build' | 'dev';
  mode: string;
  routes: RouteSecurityPanel[];
}

type PanelPolicy = Pick<BuildPolicy, 'capabilities' | 'js_budgets'> & { mode?: string };

function readJson(file: string): unknown {
  try {
    return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : null;
  } catch {
    return null;
  }
}

/**
 * The panel for a running dev server: the policy `pledge dev` wrote
 * (`.pledge/build-policy.json`), the last build's manifest when there is one
 * (used capabilities and shipped JS per route), else the app's pages with
 * their declared capabilities (`export const capabilities`); permissions and
 * validated inputs from a scan of the sources.
 */
export function devSecurityPanel(input: {
  rootDir: string;
  appDir: string;
  outDir: string;
  pages: ReadonlyArray<{ path: string; pageFile: string }>;
  declaredCapabilities: Record<string, string[]>;
}): DevSecurityPanel {
  const rawPolicy = readJson(join(input.rootDir, '.pledge', 'build-policy.json')) as Partial<PanelPolicy> | null;
  const policy: PanelPolicy = {
    mode: typeof rawPolicy?.mode === 'string' ? rawPolicy.mode : 'unknown',
    capabilities: {
      modules: rawPolicy?.capabilities?.modules ?? {},
      packages: rawPolicy?.capabilities?.packages ?? {},
      default_app: rawPolicy?.capabilities?.default_app ?? [],
      default_package: rawPolicy?.capabilities?.default_package ?? [],
    },
    js_budgets: { routes: rawPolicy?.js_budgets?.routes ?? {}, ...(rawPolicy?.js_budgets?.default !== undefined ? { default: rawPolicy.js_budgets.default } : {}) },
  };
  const facts = collectRouteSecurityFacts(input.rootDir, input.appDir);
  const manifest = readJson(join(input.rootDir, input.outDir, '__pledge_ps_manifest.json')) as { routes?: unknown } | null;
  const built = Array.isArray(manifest?.routes)
    ? (manifest.routes as Array<Partial<ManifestRouteV2>>).filter((r): r is ManifestRouteV2 => typeof r?.path === 'string' && typeof r.file === 'string')
    : null;
  const routes = built?.length
    ? built.map((r) => ({ ...r, capabilities: Array.isArray(r.capabilities) ? r.capabilities : [], js_bytes: Number(r.js_bytes) || 0 }))
    : input.pages.map((p) => ({ path: p.path, file: p.pageFile, js_bytes: 0, client_assets: [], capabilities: input.declaredCapabilities[p.pageFile] ?? [] }));
  return {
    source: built?.length ? 'build' : 'dev',
    mode: policy.mode ?? 'unknown',
    routes: securityPanelData({ routes, policy, facts }),
  };
}
