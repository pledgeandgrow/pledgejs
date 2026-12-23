/** `redirects` in the config: old addresses that lead to new ones. */
import { canonicalPath } from './canonical-path';

export interface RedirectRule {
  /** The old path: `/old`, `/blog/:slug` or `/docs/*rest`. */
  from: string;
  /** The new path or an https address; it may use the names of `from`. */
  to: string;
  /** Default 308 (permanent). 307 and 302 are temporary; 301 and 302 may turn a POST into a GET. */
  status?: 301 | 302 | 307 | 308;
}

export interface CompiledRedirect extends RedirectRule {
  regex: RegExp;
  names: string[];
}

const STATUSES: readonly unknown[] = [301, 302, 307, 308];

export function compileRedirects(rules: readonly RedirectRule[]): CompiledRedirect[] {
  return rules.map((rule) => {
    const names: string[] = [];
    const source = rule.from.split('/').filter(Boolean).map((segment) => {
      if (segment[0] === ':') return names.push(segment.slice(1)), '/([^/]+)';
      if (segment[0] === '*') return names.push(segment.slice(1)), '(?:/(.*?))?';
      return `/${canonicalPath(segment).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`;
    }).join('');
    return { ...rule, names, regex: new RegExp(`^${source}/?$`) };
  });
}

function decode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function oneStep(address: string, rules: readonly CompiledRedirect[]): { to: string; status: number } | null {
  const path = canonicalPath(address);
  for (const rule of rules) {
    const match = rule.regex.exec(path);
    if (!match) continue;
    const values = new Map(rule.names.map((name, i) => [name, decode(match[i + 1] ?? '')]));
    const to = rule.to.split('/').flatMap((segment) => {
      const value = segment[0] === ':' || segment[0] === '*' ? values.get(segment.slice(1)) : undefined;
      if (value === undefined) return [segment];
      // Every part is encoded, so a value can never add a host or a query.
      return (segment[0] === '*' ? value.split('/').filter(Boolean) : [value]).map(encodeURIComponent);
    }).join('/') || '/';
    return { to, status: rule.status ?? 308 };
  }
  return null;
}

/** `to` with the query `search` ("?a=1" or "") added: before its fragment, after its own query. */
export function withSearch(to: string, search: string): string {
  if (search.length < 2) return to;
  const at = to.indexOf('#');
  const [address, fragment] = at < 0 ? [to, ''] : [to.slice(0, at), to.slice(at)];
  return address + (address.includes('?') ? `&${search.slice(1)}` : search) + fragment;
}

/**
 * Where `path` leads, following rules that lead to each other so the visitor
 * makes one step. Temporary as soon as one of the steps is.
 */
export function findRedirect(path: string, rules: readonly CompiledRedirect[]): { to: string; status: number } | null {
  let found = oneStep(path, rules);
  for (let i = 0; found && i <= rules.length; i++) {
    const next = found.to.startsWith('/') ? oneStep(found.to.split(/[?#]/)[0], rules) : null;
    if (!next) return found;
    const [, query = '', fragment = ''] = /^[^?#]*(\?[^#]*)?(#.*)?$/s.exec(found.to) ?? [];
    const to = withSearch(next.to, query);
    found = { to: to.includes('#') ? to : to + fragment, status: found.status === 302 || found.status === 307 ? found.status : next.status };
  }
  return null;
}

/** What is wrong with the rules, loops included. */
export function checkRedirects(rules: unknown): string[] {
  if (!Array.isArray(rules)) return ['config.redirects must be an array of { from, to }'];
  const errors: string[] = [];
  rules.forEach((rule: Partial<RedirectRule> | null, i) => {
    const at = `config.redirects[${i}]`;
    if (typeof rule?.from !== 'string' || !rule.from.startsWith('/')) errors.push(`${at}.from must be a path that starts with "/"`);
    if (typeof rule?.to !== 'string' || !/^(?:\/(?![/\\])|https?:\/\/)/.test(rule.to)) errors.push(`${at}.to must be a path or an http(s) address`);
    if (rule?.status !== undefined && !STATUSES.includes(rule.status)) errors.push(`${at}.status must be 301, 302, 307 or 308`);
    if (errors.length > 0 || typeof rule?.from !== 'string' || typeof rule.to !== 'string') return;
    const names = (path: string) => path.split('/').filter((s) => /^[:*]./.test(s)).map((s) => s.slice(1));
    for (const name of names(rule.to)) if (!names(rule.from).includes(name)) errors.push(`${at}.to uses "${name}", which ${rule.from} does not have`);
  });
  if (errors.length > 0) return errors;
  const compiled = compileRedirects(rules as RedirectRule[]);
  const seen = new Set<string>();
  for (const rule of compiled) {
    if (seen.has(rule.from)) errors.push(`config.redirects has two rules for ${rule.from}`);
    seen.add(rule.from);
    const sample = rule.from.split('/').map((s) => (/^[:*]./.test(s) ? 'sample' : s)).join('/') || '/';
    if (oneStep(sample, compiled) && !findRedirect(sample, compiled)) errors.push(`config.redirects: ${rule.from} leads back to itself (through ${rule.to})`);
  }
  return errors;
}
