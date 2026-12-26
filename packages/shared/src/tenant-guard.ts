/**
 * Raw queries name their tenant (ROADMAP-5 goal 528).
 *
 * `defineSchema(name, fields, { tenantColumn })` registers its table here.
 * Every database adapter then reads the text of a query before it runs: a
 * statement that touches such a table without tying it to one tenant is
 * refused with a `TenantQueryError`. A query that has to see several tenants
 * says so, and why: `acrossTenants(reason, sql`…`)`, listed by `pledge audit`.
 *
 * The check is made for mistakes, not for an attacker: the text of a query is
 * written by the developer (values are parameters). What it cannot follow is
 * refused, never let through.
 */

import { isAcrossTenants, isSqlQuery, type SqlQuery } from './sql';
import { tenantRegistry as registry } from './tenant';

export class TenantQueryError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TenantQueryError';
  }
}

const MAX_VERDICTS = 1000;

/** Throws a `TenantQueryError` when `q` reads or writes a tenant's table without naming the tenant. */
export function assertTenantQuery(q: SqlQuery): void {
  if (registry.tables.size === 0 || !isSqlQuery(q) || isAcrossTenants(q)) return;
  const text = q.text;
  let problem = registry.verdicts.get(text);
  if (problem === undefined) {
    problem = findTenantProblem(text, registry.tables);
    if (registry.verdicts.size >= MAX_VERDICTS) registry.verdicts.clear();
    registry.verdicts.set(text, problem);
  }
  if (problem) {
    throw new TenantQueryError(`${problem} If this query is meant to see every tenant, wrap it: acrossTenants('why', sql\`…\`). Query: ${text.replace(/\s+/g, ' ').trim().slice(0, 300)}`);
  }
}

// ── Reading the text ────────────────────────────────────────────────────────

/** `word`: a bare word, lower case. `name`: a quoted identifier. `value`: a literal or `$n`. `group`: ( … ). */
type Token =
  | { t: 'word' | 'name' | 'value' | 'op'; v: string }
  | { t: 'group'; v: ''; items: Token[] };

function tokenize(text: string): Token[] {
  const root: Token[] = [];
  const stack: Token[][] = [root];
  const push = (tok: Token) => stack[stack.length - 1]!.push(tok);
  const until = (close: string, from: number) => {
    const at = text.indexOf(close, from);
    return at < 0 ? text.length : at + close.length;
  };
  /** The end of a quoted run; the quote is written twice inside it. */
  const quoted = (quote: string, from: number, backslash = false) => {
    let i = from;
    while (i < text.length) {
      if (backslash && text[i] === '\\') i += 2;
      else if (text[i] !== quote) i++;
      else if (text[i + 1] === quote) i += 2;
      else return i + 1;
    }
    return text.length;
  };
  let i = 0;
  while (i < text.length) {
    const ch = text[i]!;
    if (/\s/.test(ch)) i++;
    else if (ch === '-' && text[i + 1] === '-') i = until('\n', i + 2);
    else if (ch === '/' && text[i + 1] === '*') i = until('*/', i + 2);
    else if (ch === "'" || (/[eE]/.test(ch) && text[i + 1] === "'")) {
      i = ch === "'" ? quoted("'", i + 1) : quoted("'", i + 2, true);
      push({ t: 'value', v: 'text' });
    } else if (ch === '"' || ch === '`') {
      const end = quoted(ch, i + 1);
      push({ t: 'name', v: text.slice(i + 1, end - 1).toLowerCase() });
      i = end;
    } else if (ch === '$') {
      const tag = /^\$(?:[A-Za-z_]\w*)?\$/.exec(text.slice(i, i + 70))?.[0];
      const end = tag ? until(tag, i + tag.length) : i + 1 + /^\d*/.exec(text.slice(i + 1))![0].length;
      push({ t: 'value', v: tag ? 'text' : 'bind' });
      i = end;
    } else if (ch === '(') {
      const group: Token = { t: 'group', v: '', items: [] };
      push(group);
      stack.push(group.items);
      i++;
    } else if (ch === ')') {
      if (stack.length > 1) stack.pop();
      i++;
    } else if (/[A-Za-z_\u0080-\uffff]/.test(ch)) {
      const word = /^[\w$\u0080-\uffff]+/.exec(text.slice(i))![0];
      push({ t: 'word', v: word.toLowerCase() });
      i += word.length;
    } else if (/\d/.test(ch)) {
      i += /^[\w.]+/.exec(text.slice(i))![0].length;
      push({ t: 'value', v: 'number' });
    } else {
      const op = /^(?:<>|!=|<=|>=|\|\||::|==)/.exec(text.slice(i, i + 2))?.[0] ?? ch;
      push({ t: 'op', v: op });
      i += op.length;
    }
  }
  return root;
}

const isWord = (t: Token | undefined, ...words: string[]) => t?.t === 'word' && words.includes(t.v);
const isOp = (t: Token | undefined, op: string) => t?.t === 'op' && t.v === op;
const isIdent = (t: Token | undefined): t is Token => t?.t === 'word' || t?.t === 'name';

function splitAt(tokens: Token[], at: (t: Token, i: number) => boolean): Token[][] {
  const out: Token[][] = [[]];
  tokens.forEach((t, i) => (at(t, i) ? out.push([]) : out[out.length - 1]!.push(t)));
  return out;
}

/** Words that end a table reference: what follows a table and is not its alias. */
const AFTER_TABLE = new Set([
  'where', 'on', 'using', 'join', 'inner', 'left', 'right', 'full', 'cross', 'natural', 'outer', 'group', 'order', 'having', 'limit', 'offset',
  'fetch', 'for', 'set', 'values', 'returning', 'window', 'union', 'intersect', 'except', 'select', 'default', 'indexed', 'not', 'tablesample', 'from', 'when',
]);

interface Ref { table: string; column: string; alias: string }
/** Aliases of the tables of a query and whether each is tied to one tenant. */
type Env = Map<string, { column: string; bound: boolean }>;

/** Reads `[schema.]table [AS] alias` at `i`. */
function readTable(tokens: Token[], i: number): { name: string; alias: string; next: number } | null {
  if (isWord(tokens[i], 'only', 'lateral')) i++;
  if (!isIdent(tokens[i])) return null;
  let name = tokens[i]!.v;
  let next = i + 1;
  while (isOp(tokens[next], '.') && isIdent(tokens[next + 1])) {
    name = tokens[next + 1]!.v;
    next += 2;
  }
  if (isOp(tokens[next], '*')) next++;
  let alias = name;
  if (isWord(tokens[next], 'as') && isIdent(tokens[next + 1])) {
    alias = tokens[next + 1]!.v;
    next += 2;
  } else if (tokens[next]?.t === 'name' || (tokens[next]?.t === 'word' && !AFTER_TABLE.has(tokens[next]!.v))) {
    alias = tokens[next]!.v;
    next++;
  }
  return { name, alias, next };
}

/**
 * The parts of a condition that all have to hold: split at every AND, nothing
 * when an OR stands beside them. Parentheses around such parts are opened.
 */
function conjuncts(tokens: Token[]): Token[][] {
  let depth = 0;
  let between = false;
  let or = false;
  const parts = splitAt(tokens, (t) => {
    if (isWord(t, 'case')) depth++;
    else if (isWord(t, 'end') && depth > 0) depth--;
    else if (depth > 0) return false;
    else if (isWord(t, 'between')) between = true;
    else if (isWord(t, 'or')) or = true;
    else if (isWord(t, 'and')) {
      if (!between) return true;
      between = false;
    }
    return false;
  });
  if (or) return [];
  return parts.flatMap((p) => (p.length === 1 && p[0]!.t === 'group' ? conjuncts((p[0] as { items: Token[] }).items) : [p]));
}

/** `[alias.]column` that is the tenant column of a table in `env`: its alias. */
function tenantColumn(tokens: Token[], env: Env, own: readonly Ref[]): string | null {
  if (tokens.length === 3 && isIdent(tokens[0]) && isOp(tokens[1], '.') && isIdent(tokens[2])) {
    return env.get(tokens[0]!.v)?.column === tokens[2]!.v ? tokens[0]!.v : null;
  }
  if (tokens.length !== 1 || !isIdent(tokens[0])) return null;
  // Without a table before it the column may be any table's: clear only when one has it.
  const having = own.filter((r) => r.column === tokens[0]!.v);
  return having.length === 1 ? having[0]!.alias : null;
}

const uncast = (tokens: Token[]) => {
  const cast = tokens.findIndex((t) => isOp(t, '::'));
  return cast > 0 ? tokens.slice(0, cast) : tokens;
};

/** Marks the tables that `condition` ties to a tenant; `only`: the alias a LEFT JOIN's condition can narrow. */
function bind(condition: Token[], env: Env, own: readonly Ref[], only?: string): boolean {
  let changed = false;
  for (const part of conjuncts(condition)) {
    const sides = splitAt(part, (t) => isOp(t, '=') || isOp(t, '=='));
    if (sides.length !== 2) continue;
    const [a, b] = [uncast(sides[0]!), uncast(sides[1]!)];
    for (const [col, other] of [[a, b], [b, a]] as const) {
      const alias = tenantColumn(col, env, own);
      if (!alias || (only !== undefined && alias !== only)) continue;
      const entry = env.get(alias)!;
      if (entry.bound) continue;
      const peer = tenantColumn(other, env, own);
      if ((other.length === 1 && other[0]!.t === 'value') || (peer && env.get(peer)!.bound)) {
        entry.bound = true;
        changed = true;
      }
    }
  }
  return changed;
}

const CLAUSES = new Set(['where', 'group', 'order', 'having', 'limit', 'offset', 'fetch', 'returning', 'window', 'for']);

function clause(tokens: Token[], word: string, from = 0): Token[] {
  const at = tokens.findIndex((t, i) => i >= from && isWord(t, word));
  if (at < 0) return [];
  const rest = tokens.slice(at + 1);
  const end = rest.findIndex((t) => t.t === 'word' && CLAUSES.has(t.v));
  return end < 0 ? rest : rest.slice(0, end);
}

type Tables = ReadonlyMap<string, string>;

const missing = (r: Ref) => `The query on "${r.table}" does not say whose rows it wants: add ${r.alias === r.table ? '' : `${r.alias}.`}${r.column} = \${tenant.tenantId} to its conditions, joined with AND.`;

/** Tables after FROM (or USING), with the condition each join puts on them. */
function readFrom(tokens: Token[], tables: Tables): { refs: Ref[]; joins: Array<{ on: Token[]; only?: string; ignore?: boolean }>; groups: Token[][] } {
  const refs: Ref[] = [];
  const joins: Array<{ on: Token[]; only?: string; ignore?: boolean }> = [];
  const groups: Token[][] = [];
  let side = '';
  let i = 0;
  let expect = true;
  let alias = '';
  while (i < tokens.length) {
    const t = tokens[i]!;
    if (isOp(t, ',') || isWord(t, 'join')) {
      expect = true;
      if (!isWord(t, 'join')) side = '';
      i++;
    } else if (isWord(t, 'left', 'right', 'full', 'inner', 'cross', 'natural')) {
      side = t.v;
      i++;
    } else if (isWord(t, 'on')) {
      let end = i + 1;
      while (end < tokens.length && !isOp(tokens[end], ',') && !isWord(tokens[end], 'join', 'left', 'right', 'full', 'inner', 'cross', 'natural')) end++;
      joins.push({ on: tokens.slice(i + 1, end), ...(side === 'left' ? { only: alias } : {}), ignore: side === 'right' || side === 'full' });
      side = '';
      i = end;
    } else if (expect && t.t === 'group') {
      // A subquery, or tables joined inside parentheses.
      if (isWord(t.items[0], 'select', 'with', 'values', 'table')) groups.push(t.items);
      else {
        const inner = readFrom(t.items, tables);
        refs.push(...inner.refs);
        joins.push(...inner.joins);
        groups.push(...inner.groups);
      }
      expect = false;
      i++;
      if (isWord(tokens[i], 'as')) i++;
      if (isIdent(tokens[i]) && !(tokens[i]!.t === 'word' && AFTER_TABLE.has(tokens[i]!.v))) alias = tokens[i++]!.v;
    } else if (expect && isIdent(t)) {
      const table = readTable(tokens, i);
      if (!table) { i++; continue; }
      const column = tables.get(table.name);
      alias = table.alias;
      if (column) refs.push({ table: table.name, column, alias });
      expect = false;
      i = table.next;
    } else i++;
  }
  return { refs, joins, groups };
}

/** Every subquery inside `tokens`, however deep. */
function subqueries(tokens: Token[]): Token[][] {
  return tokens.flatMap((t) => (t.t !== 'group' ? [] : isWord(t.items[0], 'select', 'with', 'values', 'table', 'insert', 'update', 'delete') ? [t.items] : subqueries(t.items)));
}

function checkRefs(tokens: Token[], from: Token[], extra: Ref[], where: Token[], tables: Tables, outer: Env): string | null {
  const { refs, joins } = readFrom(from, tables);
  const own = [...extra, ...refs];
  const env: Env = new Map(outer);
  for (const r of own) env.set(r.alias, { column: r.column, bound: false });
  // One table tied to a tenant can tie the next, in any order.
  for (let again = true; again;) {
    again = bind(where, env, own);
    for (const j of joins) if (!j.ignore && bind(j.on, env, own, j.only)) again = true;
  }
  const open = own.find((r) => !env.get(r.alias)!.bound);
  if (open) return missing(open);
  for (const sub of subqueries(tokens)) {
    const problem = checkStatement(sub, tables, env);
    if (problem) return problem;
  }
  return null;
}

function checkSelect(tokens: Token[], tables: Tables, outer: Env): string | null {
  // `IS DISTINCT FROM` and `EXTRACT(… FROM …)`: the first is no FROM clause, the second is in its own group.
  const at = tokens.findIndex((t, i) => isWord(t, 'from') && !isWord(tokens[i - 1], 'distinct'));
  if (at < 0) return checkRefs(tokens, [], [], [], tables, outer);
  const rest = tokens.slice(at + 1);
  const end = rest.findIndex((t) => t.t === 'word' && CLAUSES.has(t.v));
  return checkRefs(tokens, end < 0 ? rest : rest.slice(0, end), [], clause(rest, 'where'), tables, outer);
}

function setsColumn(set: Token[], column: string): boolean {
  return splitAt(set, (t) => isOp(t, ',')).some((p) => {
    const eq = p.findIndex((t) => isOp(t, '='));
    const target = eq < 0 ? p : p.slice(0, eq);
    return target.some((t) => (t.t === 'group' ? t.items.some((x) => isIdent(x) && x.v === column) : isIdent(t) && t.v === column));
  });
}

function checkUpdate(tokens: Token[], tables: Tables, outer: Env): string | null {
  let i = 1;
  if (isWord(tokens[i], 'or')) i += 2; // UPDATE OR IGNORE
  const target = readTable(tokens, i);
  if (!target) return 'This UPDATE cannot be read.';
  const column = tables.get(target.name);
  const setAt = tokens.findIndex((t) => isWord(t, 'set'));
  const rest = tokens.slice(setAt + 1);
  const setEnd = rest.findIndex((t, k) => t.t === 'word' && (CLAUSES.has(t.v) || (t.v === 'from' && !isWord(rest[k - 1], 'distinct'))));
  const set = setEnd < 0 ? rest : rest.slice(0, setEnd);
  if (column && setsColumn(set, column)) return `The query moves rows of "${target.name}" to another tenant (it sets ${column}).`;
  const after = setEnd < 0 ? [] : rest.slice(setEnd);
  const from = isWord(after[0], 'from') ? after.slice(1) : [];
  const end = from.findIndex((t) => t.t === 'word' && CLAUSES.has(t.v));
  const own = column ? [{ table: target.name, column, alias: target.alias }] : [];
  return checkRefs(tokens, end < 0 ? from : from.slice(0, end), own, clause(after, 'where'), tables, outer);
}

function checkDelete(tokens: Token[], tables: Tables, outer: Env): string | null {
  const target = isWord(tokens[1], 'from') ? readTable(tokens, 2) : null;
  if (!target) return 'This DELETE cannot be read.';
  const column = tables.get(target.name);
  const rest = tokens.slice(target.next);
  const using = isWord(rest[0], 'using') ? rest.slice(1) : [];
  const end = using.findIndex((t) => t.t === 'word' && CLAUSES.has(t.v));
  const own = column ? [{ table: target.name, column, alias: target.alias }] : [];
  return checkRefs(tokens, end < 0 ? using : using.slice(0, end), own, clause(rest, 'where'), tables, outer);
}

function checkInsert(tokens: Token[], tables: Tables, outer: Env): string | null {
  const into = tokens.findIndex((t) => isWord(t, 'into'));
  const target = into < 0 ? null : readTable(tokens, into + 1);
  if (!target) return 'This INSERT cannot be read.';
  const column = tables.get(target.name);
  let i = target.next;
  const columns = tokens[i]?.t === 'group' && !isWord((tokens[i] as { items: Token[] }).items[0], 'select', 'with') ? (tokens[i++] as { items: Token[] }).items : null;
  if (column) {
    if (isWord(tokens[0], 'replace') || isWord(tokens[into - 1], 'replace')) return `REPLACE on "${target.name}" can delete a row of another tenant: use INSERT … ON CONFLICT.`;
    if (!columns?.some((t) => isIdent(t) && t.v === column)) return `The new row in "${target.name}" does not say whose it is: list ${column} among the columns.`;
    const conflict = tokens.findIndex((t, k) => k >= i && isWord(t, 'conflict'));
    const update = tokens.findIndex((t, k) => conflict >= 0 && k > conflict && isWord(t, 'update'));
    if (update >= 0) {
      const set = tokens.slice(update + 2);
      const end = set.findIndex((t) => t.t === 'word' && CLAUSES.has(t.v));
      if (setsColumn(end < 0 ? set : set.slice(0, end), column)) return `The query moves rows of "${target.name}" to another tenant (it sets ${column}).`;
      const by = tokens[conflict + 1];
      const byTenant = by?.t === 'group' && by.items.some((t) => isIdent(t) && t.v === column);
      // The row that is in the way may be another tenant's: the key or the WHERE has to rule that out.
      const env: Env = new Map([[target.alias, { column, bound: false }], ['excluded', { column, bound: true }]]);
      bind(clause(set, 'where'), env, [{ table: target.name, column, alias: target.alias }]);
      if (!byTenant && !env.get(target.alias)!.bound) {
        return `ON CONFLICT … DO UPDATE on "${target.name}" can overwrite a row of another tenant: add WHERE ${target.alias}.${column} = excluded.${column}, or put ${column} in the conflict key.`;
      }
    }
  }
  const select = tokens.findIndex((t, k) => k >= i && isWord(t, 'select', 'with'));
  if (select >= 0) {
    const end = tokens.findIndex((t, k) => k > select && isWord(t, 'on') && isWord(tokens[k + 1], 'conflict'));
    return checkStatement(tokens.slice(select, end < 0 ? undefined : end), tables, outer);
  }
  for (const sub of subqueries(tokens.slice(i))) {
    const problem = checkStatement(sub, tables, outer);
    if (problem) return problem;
  }
  return null;
}

/** Statements that neither read nor write rows. */
const NO_ROWS = new Set(['begin', 'commit', 'rollback', 'savepoint', 'release', 'set', 'show', 'pragma', 'analyze', 'vacuum', 'reindex', 'listen', 'notify', 'lock', 'create', 'alter', 'comment', 'grant', 'revoke']);

function checkStatement(tokens: Token[], tables: Tables, outer: Env): string | null {
  const parts = splitAt(tokens, (t) => isWord(t, 'union', 'intersect', 'except'));
  if (parts.length > 1) {
    for (const p of parts) {
      const body = isWord(p[0], 'all', 'distinct') ? p.slice(1) : p;
      const problem = checkStatement(body, tables, outer);
      if (problem) return problem;
    }
    return null;
  }
  const first = tokens[0];
  if (!first) return null;
  if (first.t === 'group') return checkStatement(first.items, tables, outer) ?? (tokens.length > 1 ? checkRefs(tokens.slice(1), [], [], [], tables, outer) : null);
  switch (first.v) {
    case 'explain': {
      const at = tokens.findIndex((t) => isWord(t, 'select', 'with', 'insert', 'update', 'delete'));
      return at < 0 ? null : checkStatement(tokens.slice(at), tables, outer);
    }
    case 'with': {
      // The named queries, then the statement that uses them.
      for (let i = 1; i < tokens.length; i++) {
        const t = tokens[i]!;
        if (isWord(t, 'select', 'insert', 'update', 'delete', 'values') || (t.t === 'word' && t.v === 'replace')) return checkStatement(tokens.slice(i), tables, outer);
        if (t.t === 'group') {
          // `name (columns) AS (query)`: a list of columns holds no statement.
          const problem = isWord(t.items[0], 'select', 'with', 'insert', 'update', 'delete', 'values', 'table') ? checkStatement(t.items, tables, outer) : null;
          if (problem) return problem;
        }
      }
      return null;
    }
    case 'select': return checkSelect(tokens, tables, outer);
    case 'values': return checkRefs(tokens, [], [], [], tables, outer);
    case 'insert':
    case 'replace': return checkInsert(tokens, tables, outer);
    case 'update': return checkUpdate(tokens, tables, outer);
    case 'delete': return checkDelete(tokens, tables, outer);
    default: {
      // `CREATE TABLE … AS SELECT` copies rows.
      const select = first.v === 'create' ? tokens.findIndex((t) => isWord(t, 'select', 'with')) : -1;
      if (select > 0) return checkStatement(tokens.slice(select), tables, outer);
      if (first.t === 'word' && NO_ROWS.has(first.v)) return null;
      // TRUNCATE, MERGE, COPY, TABLE, CALL…: nothing in them can be tied to a tenant.
      const named = tokens.find((t) => isIdent(t) && tables.has(t.v));
      return named ? `${first.v.toUpperCase()} on "${named.v}" cannot be held to one tenant.` : null;
    }
  }
}

/** @internal What is wrong with `text`, or null. */
export function findTenantProblem(text: string, tables: Tables): string | null {
  const lower = text.toLowerCase();
  if (![...tables.keys()].some((t) => lower.includes(t))) return null;
  for (const statement of splitAt(tokenize(text), (t) => isOp(t, ';'))) {
    const problem = checkStatement(statement, tables, new Map());
    if (problem) return problem;
  }
  return null;
}
