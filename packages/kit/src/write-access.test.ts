/**
 * Writing files under Node's permission model, the sandbox `pledge start`
 * runs in: a real `node --permission` process with the grants that
 * `nodePermissionArgs` makes of `fs:write:./data`.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { nodePermissionArgs } from '../../server/src/runtime-security';
import { writeGrant } from './write-access';

const nodeHasSqlite = (() => {
  const [major, minor] = process.versions.node.split('.').map(Number);
  return major > 22 || (major === 22 && minor >= 13);
})();

let work = '';
beforeAll(async () => {
  // The real path, as process.cwd() gives it to `pledge start`: on macOS the temp folder is a link.
  work = realpathSync(mkdtempSync(join(tmpdir(), 'pledge-write-access-')));
  const src = (file: string) => JSON.stringify(fileURLToPath(new URL(file, import.meta.url)));
  await build({
    stdin: { contents: ['db', 'uploads', 'email', 'audit', 'write-access'].map((f) => `export * from ${src(`./${f}.ts`)};`).join('\n'), resolveDir: work },
    outfile: join(work, 'kit.mjs'), bundle: true, format: 'esm', platform: 'node', external: ['better-sqlite3', 'pg'], logLevel: 'silent',
  });
});
afterAll(() => rmSync(work, { recursive: true, force: true }));

let apps = 0;
/** Runs `code` in an app of its own, as the server would run it; what it returns is printed as JSON. */
function run(code: string, capabilities: string[], opts: { data?: boolean; node?: string[] } = {}) {
  const app = join(work, `app-${++apps}`);
  mkdirSync(opts.data ? join(app, 'data') : app, { recursive: true });
  writeFileSync(join(app, 'main.mjs'), `import * as kit from '../kit.mjs';
const refusal = (run) => Promise.resolve().then(run).then(() => null, (e) => e.message);
console.log(JSON.stringify(await (async () => { ${code} })()));`);
  // The temp folder is readable by default; there is no write grant but the given ones.
  const args = nodePermissionArgs({ rootDir: app, capabilities, extraRead: [work] })!;
  const r = spawnSync(process.execPath, [...(opts.node ?? []), ...args, 'main.mjs'], { cwd: app, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(r.stderr);
  return { app, result: JSON.parse(r.stdout.trim().split('\n').at(-1)!) as unknown };
}

describe('writing files in the sandbox of pledge start', () => {
  const useDb = "const db = await kit.openSqlite('data/app.db', { wal: true }); await db.exec('CREATE TABLE t (a)'); await db.exec('INSERT INTO t VALUES (1)'); const rows = await db.query(kit.sql`SELECT a FROM t`); await db.close(); return rows;";

  it.runIf(nodeHasSqlite)('opens a database in data/, with a write-ahead log, whether or not the folder is there', () => {
    for (const data of [false, true]) expect(run(useDb, ['db', 'fs:write:./data'], { data }).result).toEqual([{ a: 1 }]);
  });

  it.runIf(nodeHasSqlite)('does not ask for a folder that exists', () => {
    // Making a folder that is there is refused too, without the right to write.
    const { result } = run("return [await refusal(() => kit.ensureFolder('data')), await refusal(() => kit.openSqlite('data/app.db'))];", ['db'], { data: true });
    const [folder, database] = result as (string | null)[];
    expect(folder).toBeNull();
    // Node 24.10 does not check node:sqlite itself; one that does says which grant is missing.
    if (database !== null) expect(database).toContain("add 'fs:write:./data'");
  });

  it('names the grant to add when writing is refused', () => {
    const { app, result } = run(`
      const sink = kit.jsonlAuditSink('data/log/audit.jsonl');
      return [
        await refusal(() => kit.openSqlite('data/app.db')),
        await refusal(() => kit.localDiskStorage('data/uploads').put('acme/a.png', new Uint8Array(4))),
        await refusal(() => kit.fileTransport('mail').send({ id: 'm1', from: 'a', to: ['b'], subject: 's', text: 't' })),
        await refusal(() => sink.write({ seq: 1 })),
      ];`, ['db', 'env']);
    const grants = ['fs:write:./data', 'fs:write:./data/uploads', 'fs:write:./mail', 'fs:write:./data/log'];
    (result as string[]).forEach((message, i) => expect(message).toContain(`In pledge.config.ts, add '${grants[i]}' to capabilities.defaultApp`));
    expect(readdirSync(app)).toEqual(['main.mjs']);
  });

  it('keeps uploads, emails and the audit log in data/ with the grant the starters have', () => {
    const { app } = run(`
      await kit.localDiskStorage('data/uploads').put('acme/a.png', new Uint8Array(4));
      await kit.fileTransport('data/mail').send({ id: 'm1', from: 'a', to: ['b'], subject: 's', text: 't' });
      await kit.jsonlAuditSink('data/audit.jsonl').write({ seq: 1 });
      return null;`, ['fs:write:./data']);
    for (const file of ['uploads/acme/a.png', 'mail/m1.eml', 'audit.jsonl']) expect(existsSync(join(app, 'data', file)), file).toBe(true);
  });

  it('writes and reads in a granted folder outside the app', () => {
    const outside = join(mkdtempSync(join(resolve(work, '..'), 'pledge-write-outside-')), 'files');
    try {
      const code = `const s = kit.localDiskStorage(${JSON.stringify(outside)}); await s.put('a.png', new Uint8Array(4)); return (await s.get('a.png')).bytes.length;`;
      expect(run(code, [`fs:write:${outside}`]).result).toBe(4);
    } finally {
      rmSync(resolve(outside, '..'), { recursive: true, force: true });
    }
  });

  it('spells the grant as pledge.config.ts takes it, and never opens the whole app', () => {
    const root = resolve('/srv/app');
    expect(writeGrant('data', root)).toBe('fs:write:./data');
    expect(writeGrant('./data/uploads/', root)).toBe('fs:write:./data/uploads');
    expect(writeGrant(resolve('/var/lib/app'), root)).toBe(`fs:write:${resolve('/var/lib/app').replaceAll('\\', '/')}`);
    expect(writeGrant('.', root)).toBeNull();
  });

  it.runIf(nodeHasSqlite)('says which Node has SQLite when this one does not', () => {
    const { result } = run("return refusal(() => kit.openSqlite('data/app.db'));", ['fs:write:./data'], { node: ['--no-experimental-sqlite'] });
    expect(result).toMatch(/built into Node 22\.13 and later.*better-sqlite3/);
  });
});
