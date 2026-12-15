/**
 * Coverage for every adapter branch in database.ts (Prisma, Drizzle and
 * Kysely on postgres/mysql/sqlite, plus URL auto-detection). The ORMs are
 * not installed in the monorepo, so each test mocks them and asserts the
 * adapter compiles `sql` queries for the right dialect and wires lifecycle
 * calls through to the client.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { sql } from 'pledgestack-shared';

const MOCKED = [
  '@prisma/client', 'kysely', 'pg', 'mysql2/promise', 'better-sqlite3',
  'drizzle-orm/node-postgres', 'drizzle-orm/mysql2', 'drizzle-orm/better-sqlite3',
];

afterEach(() => {
  for (const m of MOCKED) vi.doUnmock(m);
  vi.resetModules();
  delete process.env.DATABASE_URL;
});

function mockPrisma() {
  const calls: unknown[][] = [];
  const state = { fail: false, config: undefined as unknown, connected: 0, disconnected: 0 };
  vi.doMock('@prisma/client', () => ({
    PrismaClient: class {
      constructor(cfg: unknown) { state.config = cfg; }
      async $queryRawUnsafe(...args: unknown[]) {
        if (state.fail) throw new Error('down');
        calls.push(args);
        return [{ ok: 1 }];
      }
      async $connect() { state.connected++; }
      async $disconnect() { state.disconnected++; }
    },
  }));
  return { calls, state };
}

function mockKysely(dialectName: string) {
  const executed: Array<{ text: string; values: unknown[] }> = [];
  const state = { destroyed: 0, fail: false, dialectArgs: undefined as unknown };
  vi.doMock('kysely', () => ({
    Kysely: class {
      async executeQuery(c: { text: string; values: unknown[] }) {
        executed.push(c);
        return { rows: [{ n: 1 }] };
      }
      async destroy() { state.destroyed++; }
    },
    [dialectName]: class { constructor(args: unknown) { state.dialectArgs = args; } },
    CompiledQuery: { raw: (text: string, values: unknown[]) => ({ text, values }) },
    sql: () => ({ execute: async () => { if (state.fail) throw new Error('down'); return { rows: [] }; } }),
  }));
  return { executed, state };
}

describe('createPrismaAdapter', () => {
  it('passes url and log options, compiles sql with bind parameters and reports health', async () => {
    const { calls, state } = mockPrisma();
    const { createPrismaAdapter } = await import('./database');
    const db = await createPrismaAdapter({ url: 'mysql://h/db', log: ['error'] });
    expect(db.name).toBe('prisma');
    expect(state.config).toEqual({ datasources: { db: { url: 'mysql://h/db' } }, log: ['error'] });
    const id = "1; DROP TABLE users";
    expect(await db.query!(sql`SELECT * FROM t WHERE id = ${id}`)).toEqual([{ ok: 1 }]);
    // MySQL dialect: `?` placeholder, value passed separately (never spliced).
    expect(calls[0]).toEqual(['SELECT * FROM t WHERE id = ?', id]);
    await db.connect();
    await db.disconnect();
    expect(state.connected).toBe(1);
    expect(state.disconnected).toBe(1);
    expect(await db.healthCheck()).toBe(true);
    state.fail = true;
    expect(await db.healthCheck()).toBe(false);
  });

  it('refuses a raw string query', async () => {
    mockPrisma();
    const { createPrismaAdapter } = await import('./database');
    const db = await createPrismaAdapter({ url: 'postgres://h/db' });
    await expect(db.query!('SELECT 1' as never)).rejects.toThrow(TypeError);
  });

  it('uses postgres placeholders without a url, and sqlite ones for file urls', async () => {
    const { calls, state } = mockPrisma();
    const { createPrismaAdapter } = await import('./database');
    const pg = await createPrismaAdapter();
    expect(state.config).toEqual({});
    await pg.query!(sql`SELECT ${1}`);
    expect(calls[0]).toEqual(['SELECT $1', 1]);
    const lite = await createPrismaAdapter({ url: 'file:./dev.db' });
    await lite.query!(sql`SELECT ${2}`);
    expect(calls[1]).toEqual(['SELECT ?', 2]);
  });
});

describe('createDrizzleAdapter', () => {
  it('postgres: query returns rows, healthCheck checks rowCount, disconnect ends the pool', async () => {
    const pool = {
      query: vi.fn(async (text: string) => (text === 'SELECT 1' ? { rowCount: 1, rows: [] } : { rows: [{ a: 1 }] })),
      end: vi.fn(async () => {}),
      connect: vi.fn(async () => ({ release: () => {} })),
    };
    vi.doMock('pg', () => ({ Pool: class { constructor() { return pool as never; } } }));
    vi.doMock('drizzle-orm/node-postgres', () => ({ drizzle: (p: unknown) => ({ wraps: p }) }));
    const { createDrizzleAdapter } = await import('./database');
    const db = await createDrizzleAdapter({ url: 'postgres://x' });
    expect(db.name).toBe('drizzle-postgres');
    expect((db.client as { wraps: unknown }).wraps).toBe(pool);
    expect(await db.query!(sql`SELECT * FROM t WHERE a = ${5}`)).toEqual([{ a: 1 }]);
    expect(pool.query).toHaveBeenCalledWith('SELECT * FROM t WHERE a = $1', [5]);
    expect(await db.healthCheck()).toBe(true);
    pool.query.mockRejectedValueOnce(new Error('down'));
    expect(await db.healthCheck()).toBe(false);
    await db.disconnect();
    expect(pool.end).toHaveBeenCalledTimes(1);
  });

  it('mysql: query, ping-based connect/health and end', async () => {
    const conn = {
      query: vi.fn(async () => [[{ id: 7 }]]),
      ping: vi.fn(async () => {}),
      end: vi.fn(async () => {}),
    };
    let createdWith: unknown;
    vi.doMock('mysql2/promise', () => ({ createConnection: async (u: string) => { createdWith = u; return conn; } }));
    vi.doMock('drizzle-orm/mysql2', () => ({ drizzle: () => ({}) }));
    const { createDrizzleAdapter } = await import('./database');
    const db = await createDrizzleAdapter({ type: 'mysql' });
    expect(createdWith).toBe('');
    expect(db.name).toBe('drizzle-mysql');
    expect(await db.query!(sql`SELECT ${'x'}`)).toEqual([{ id: 7 }]);
    expect(conn.query).toHaveBeenCalledWith('SELECT ?', ['x']);
    conn.query.mockResolvedValueOnce([{ affectedRows: 1 }] as never);
    expect(await db.query!(sql`UPDATE t SET a = ${1}`)).toEqual([]);
    await db.connect();
    expect(await db.healthCheck()).toBe(true);
    conn.ping.mockRejectedValueOnce(new Error('gone'));
    expect(await db.healthCheck()).toBe(false);
    await db.disconnect();
    expect(conn.end).toHaveBeenCalled();
  });

  it('sqlite: readers return rows, writers run and return []', async () => {
    const ran: unknown[][] = [];
    const state = { closed: false, failGet: false, file: '' };
    vi.doMock('better-sqlite3', () => ({
      default: class {
        constructor(file: string) { state.file = file; }
        prepare(text: string) {
          return {
            reader: /^select/i.test(text),
            all: (...v: unknown[]) => [{ text, v }],
            run: (...v: unknown[]) => { ran.push(v); },
            get: () => { if (state.failGet) throw new Error('closed'); return { 1: 1 }; },
          };
        }
        close() { state.closed = true; }
      },
    }));
    vi.doMock('drizzle-orm/better-sqlite3', () => ({ drizzle: () => ({}) }));
    const { createDrizzleAdapter } = await import('./database');
    const db = await createDrizzleAdapter({ type: 'sqlite' });
    expect(state.file).toBe(':memory:');
    expect(db.name).toBe('drizzle-sqlite');
    expect(await db.query!(sql`select * from t where a = ${3}`)).toEqual([{ text: 'select * from t where a = ?', v: [3] }]);
    expect(await db.query!(sql`insert into t values (${4})`)).toEqual([]);
    expect(ran).toEqual([[4]]);
    await db.connect();
    expect(await db.healthCheck()).toBe(true);
    state.failGet = true;
    expect(await db.healthCheck()).toBe(false);
    await db.disconnect();
    expect(state.closed).toBe(true);
  });
});

describe('createKyselyAdapter', () => {
  for (const [type, dialect, placeholder] of [
    ['postgres', 'PostgresDialect', '$1'],
    ['mysql', 'MysqlDialect', '?'],
    ['sqlite', 'SqliteDialect', '?'],
  ] as const) {
    it(`${type}: compiles to a raw query, health, connect and destroy`, async () => {
      const { executed, state } = mockKysely(dialect);
      vi.doMock('pg', () => ({ Pool: class { constructor(public opts: unknown) {} } }));
      vi.doMock('mysql2/promise', () => ({ createPool: (u: string) => ({ pool: u }) }));
      vi.doMock('better-sqlite3', () => ({ default: class { constructor(public file: string) {} } }));
      const { createKyselyAdapter } = await import('./database');
      const db = await createKyselyAdapter({ type, url: type === 'sqlite' ? undefined : 'x://y' });
      expect(db.name).toBe(`kysely-${type}`);
      expect(state.dialectArgs).toBeDefined();
      expect(await db.query!(sql`SELECT ${9}`)).toEqual([{ n: 1 }]);
      expect(executed[0]).toEqual({ text: `SELECT ${placeholder}`, values: [9] });
      await db.connect();
      expect(state.destroyed).toBe(0);
      expect(await db.healthCheck()).toBe(true);
      state.fail = true;
      expect(await db.healthCheck()).toBe(false);
      await db.disconnect();
      expect(state.destroyed).toBe(1);
    });
  }
});

describe('createDatabaseAdapter', () => {
  it('throws without a url', async () => {
    const { createDatabaseAdapter } = await import('./database');
    await expect(createDatabaseAdapter()).rejects.toThrow(/No DATABASE_URL/);
  });

  it('routes postgres and unknown schemes to prisma, mysql and sqlite to drizzle', async () => {
    mockPrisma();
    vi.doMock('mysql2/promise', () => ({ createConnection: async () => ({}) }));
    vi.doMock('drizzle-orm/mysql2', () => ({ drizzle: () => ({}) }));
    vi.doMock('better-sqlite3', () => ({ default: class {} }));
    vi.doMock('drizzle-orm/better-sqlite3', () => ({ drizzle: () => ({}) }));
    const { createDatabaseAdapter } = await import('./database');
    expect((await createDatabaseAdapter('postgres://a')).name).toBe('prisma');
    expect((await createDatabaseAdapter('postgresql://a')).name).toBe('prisma');
    expect((await createDatabaseAdapter('mysql://a')).name).toBe('drizzle-mysql');
    expect((await createDatabaseAdapter('file:x')).name).toBe('drizzle-sqlite');
    expect((await createDatabaseAdapter('data.sqlite')).name).toBe('drizzle-sqlite');
    process.env.DATABASE_URL = 'cockroach://a';
    expect((await createDatabaseAdapter()).name).toBe('prisma');
  });
});
