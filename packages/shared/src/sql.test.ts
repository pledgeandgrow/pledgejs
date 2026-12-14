import { describe, it, expect } from 'vitest';
import { sql, unsafeSql, isSqlQuery, assertSqlQuery } from './sql';

/** ROADMAP goal 36 — sql tagged template. */
describe('sql tagged template', () => {
  it('turns interpolations into $n bind parameters', () => {
    const id = "1 OR 1=1; DROP TABLE users --";
    const q = sql`select * from users where id = ${id} and org = ${7}`;
    expect(q.text).toBe('select * from users where id = $1 and org = $2');
    expect(q.values).toEqual([id, 7]);
    expect(isSqlQuery(q)).toBe(true);
  });

  it('compiles to ? for sqlite and mysql', () => {
    const q = sql`select ${sql.identifier('name')} from t where a = ${1} and b = ${2}`;
    expect(q.toSqlite()).toEqual({ text: 'select "name" from t where a = ? and b = ?', values: [1, 2] });
    expect(q.toMysql()).toEqual({ text: 'select `name` from t where a = ? and b = ?', values: [1, 2] });
    expect(q.toPostgres()).toEqual({ text: 'select "name" from t where a = $1 and b = $2', values: [1, 2] });
  });

  it('composes nested fragments and renumbers placeholders', () => {
    const where = sql`status = ${'open'} and total > ${100}`;
    const q = sql`select * from orders where tenant = ${'t1'} and ${where} limit ${10}`;
    expect(q.text).toBe('select * from orders where tenant = $1 and status = $2 and total > $3 limit $4');
    expect(q.values).toEqual(['t1', 'open', 100, 10]);
  });

  it('joins fragments', () => {
    const cols = sql.join(['a', 'b'].map((c) => sql.identifier(c)));
    const vals = sql.join([1, 2]);
    const q = sql`insert into t (${cols}) values (${vals})`;
    expect(q.text).toBe('insert into t ("a", "b") values ($1, $2)');
    expect(q.values).toEqual([1, 2]);
    expect(sql`x${sql.empty}`.text).toBe('x');
  });

  it('validates identifiers', () => {
    expect(sql.identifier('public.users').text).toBe('"public"."users"');
    for (const bad of ['users; drop table x', 'a"b', '1abc', '', 'a..b', 'a-b']) {
      expect(() => sql.identifier(bad)).toThrow(TypeError);
    }
  });

  it('unsafeSql requires a justification', () => {
    expect(unsafeSql('select 1', 'static health check').text).toBe('select 1');
    expect(() => unsafeSql('select 1', '')).toThrow(/justification/);
  });

  it('a raw string reaching a DB sink throws at runtime', () => {
    expect(() => assertSqlQuery("select * from t where id = '" + 1 + "'")).toThrow(TypeError);
    expect(assertSqlQuery(sql`select 1`).text).toBe('select 1');
  });
});
