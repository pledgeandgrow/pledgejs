import { describe, expect, it } from 'vitest';
import { FUZZ_RUNS, FUZZ_SEED, Rng, nastyString } from '../../../test/fuzz';
import { openSqlite } from './db';
import { defineSchema, f } from './schema';
import { createRepository, tenantScope, type Repository } from './tenancy';

/**
 * ROADMAP-2 goal 140 — tenant isolation as a property: random sequences of
 * every repository method (list with filters/search/sort/paging, get,
 * create, update, remove), issued by two tenants against one table, never
 * let a tenant see, change or delete the other tenant's rows. Checked
 * against an in-memory model after every operation. Replay a failure with
 * FUZZ_SEED=<seed>.
 */
const Doc = defineSchema('docs', {
  id: f.id(),
  title: f.string({ max: 60 }),
  status: f.enum(['draft', 'live'] as const),
  rank: f.int(),
}, { tenantColumn: 'tenant_id' });

type Row = { id: string; title: string; status: 'draft' | 'live'; rank: number };
const TENANTS = ['acme', 'globex'] as const;

describe('tenant isolation (property)', () => {
  it(`no repository method ever crosses tenants (${Math.max(5, Math.floor(FUZZ_RUNS / 10))} sequences, FUZZ_SEED=${FUZZ_SEED})`, async () => {
    const rng = new Rng(FUZZ_SEED);
    const sequences = Math.max(5, Math.floor(FUZZ_RUNS / 10));
    for (let s = 0; s < sequences; s++) {
      const db = await openSqlite(':memory:');
      await db.exec(Doc.createTableSql('sqlite'));
      const repo: Repository<typeof Doc> = createRepository(db, Doc);
      const model: Record<string, Map<string, Row>> = { acme: new Map(), globex: new Map() };
      const allIds = () => [...model.acme.keys(), ...model.globex.keys()];
      const ownerOf = (id: string) => (model.acme.has(id) ? 'acme' : model.globex.has(id) ? 'globex' : null);
      const title = () => (rng.bool(0.3) ? nastyString(rng, 1, 8) : rng.string('abcde', 1, 6)).replaceAll('\0', '').slice(0, 60).trim() || 'x';

      for (let i = 0; i < 30; i++) {
        const t = rng.pick(TENANTS);
        const scope = tenantScope(t);
        const op = rng.pick(['create', 'create', 'get', 'update', 'remove', 'list'] as const);
        const where = `seq ${s} op ${i} ${op} as ${t} (FUZZ_SEED=${FUZZ_SEED})`;
        // Target: half the time another tenant's row.
        const target = allIds().length && rng.bool(0.8) ? rng.pick(allIds()) : 'missing-id';
        if (op === 'create') {
          const row = await repo.create(scope, { title: title(), status: rng.pick(['draft', 'live'] as const), rank: rng.int(0, 5) });
          model[t].set(row.id, row as Row);
        } else if (op === 'get') {
          const got = await repo.get(scope, target);
          if (ownerOf(target) === t) expect(got?.id, where).toBe(target);
          else expect(got, where).toBeNull();
        } else if (op === 'update') {
          const patch = { title: title(), rank: rng.int(0, 5) };
          const res = await repo.update(scope, target, patch);
          if (ownerOf(target) === t) {
            // (Titles may be normalized by the schema, e.g. trimmed: keep what the repo stored.)
            expect(res?.id, where).toBe(target);
            expect(res?.rank, where).toBe(patch.rank);
            model[t].set(target, res as Row);
          } else {
            expect(res, where).toBeNull();
          }
        } else if (op === 'remove') {
          const ok = await repo.remove(scope, target);
          expect(ok, where).toBe(ownerOf(target) === t);
          if (ok) model[t].delete(target);
        } else {
          const filters = rng.bool(0.5) ? { status: rng.pick(['draft', 'live'] as const) } : rng.bool(0.3) ? { rank: rng.int(0, 5) } : undefined;
          const q = rng.bool(0.3) ? rng.string('abcde%_', 1, 2) : undefined;
          const res = await repo.list(scope, { filters, q, searchFields: q ? ['title'] : undefined, sort: rng.pick(['title', 'rank', undefined]), dir: rng.pick(['asc', 'desc'] as const), page: rng.int(1, 2), pageSize: rng.int(1, 10) });
          for (const row of res.rows) expect(ownerOf(row.id), where).toBe(t);
          const expected = [...model[t].values()].filter((r) =>
            (!filters || Object.entries(filters).every(([k, v]) => (r as Record<string, unknown>)[k] === v)) &&
            (!q || r.title.toLowerCase().includes(q.toLowerCase())));
          expect(res.total, where).toBe(expected.length);
        }
        // Global invariant: each tenant's full listing equals its model.
        for (const tt of TENANTS) {
          const all = await repo.list(tenantScope(tt), { pageSize: 200 });
          expect(all.rows.map((r) => r.id).sort(), `${where}: ${tt} view`).toEqual([...model[tt].keys()].sort());
          for (const r of all.rows) expect(r, where).toEqual(model[tt].get(r.id));
        }
      }
      await db.close();
    }
  }, 60_000);
});
