import {
  createAuditLog, GENESIS_HASH, sql, verifyAuditChain,
  type AuditChainResult, type AuditEvent, type AuditLog, type AuditSink, type Database,
} from '@pledgestack/kit';

/**
 * The audit log lives in the database: an append-only table whose rows are
 * hash-chained by the kit (`createAuditLog`), so an edited, deleted or
 * reordered row breaks `verifyAuditChain`. After a restart the chain is
 * resumed from the last stored row.
 */
export function sqliteAuditSink(db: Database): AuditSink {
  return {
    async write(e: AuditEvent) {
      await db.execute(sql`INSERT INTO audit_events (seq, at, actor, action, target, outcome, prev_hash, hash, entry)
        VALUES (${e.seq}, ${e.at}, ${e.actor}, ${e.action}, ${e.target ?? null}, ${e.outcome}, ${e.prevHash ?? ''}, ${e.hash ?? ''}, ${JSON.stringify(e)})`);
    },
  };
}

export async function openAuditLog(db: Database): Promise<AuditLog> {
  const [last] = await db.query<{ seq: number; hash: string }>(sql`SELECT seq, hash FROM audit_events ORDER BY seq DESC LIMIT 1`);
  return createAuditLog({ sinks: [sqliteAuditSink(db)], ...(last ? { resume: { seq: Number(last.seq), hash: last.hash } } : {}) });
}

export interface AuditFilter {
  actor?: string;
  action?: string;
  target?: string;
  outcome?: AuditEvent['outcome'];
  limit?: number;
  before?: number;
}

/** Newest first. Filters are bind parameters; the action filter is a prefix match. */
export async function listAudit(db: Database, f: AuditFilter = {}): Promise<AuditEvent[]> {
  const limit = Math.min(Math.max(1, f.limit ?? 50), 500);
  const conds = [sql`1 = 1`];
  if (f.actor) conds.push(sql`actor = ${f.actor}`);
  if (f.action) conds.push(sql`action LIKE ${`${f.action.replace(/[\\%_]/g, (c) => `\\${c}`)}%`} ESCAPE '\\'`);
  if (f.target) conds.push(sql`target = ${f.target}`);
  if (f.outcome) conds.push(sql`outcome = ${f.outcome}`);
  if (f.before) conds.push(sql`seq < ${f.before}`);
  const rows = await db.query<{ entry: string }>(sql`SELECT entry FROM audit_events WHERE ${sql.join(conds, sql` AND `)} ORDER BY seq DESC LIMIT ${limit}`);
  return rows.map((r) => JSON.parse(r.entry) as AuditEvent);
}

/** Verifies the whole stored chain (from the retention anchor when old rows were pruned). */
export async function verifyStoredChain(db: Database): Promise<AuditChainResult & { from: string }> {
  const [anchor] = await db.query<{ prev_hash: string }>(sql`SELECT prev_hash FROM audit_anchor WHERE id = 1`);
  const from = anchor?.prev_hash ?? GENESIS_HASH;
  const rows = await db.query<{ entry: string }>(sql`SELECT entry FROM audit_events ORDER BY seq ASC`);
  return { ...verifyAuditChain(rows.map((r) => JSON.parse(r.entry) as object), from), from };
}

/**
 * Retention for the audit log: drops events older than `keepMs` and moves
 * the anchor to the hash the oldest retained event points at, in one
 * transaction. The remaining chain still verifies end to end.
 */
export async function pruneAudit(db: Database, keepMs: number, now = Date.now()): Promise<number> {
  const cutoff = new Date(now - keepMs).toISOString();
  return db.transaction(async (tx) => {
    const [edge] = await tx.query<{ seq: number }>(sql`SELECT MAX(seq) AS seq FROM audit_events WHERE at < ${cutoff}`);
    if (edge?.seq === null || edge?.seq === undefined) return 0;
    const [next] = await tx.query<{ prev_hash: string }>(sql`SELECT prev_hash FROM audit_events WHERE seq > ${edge.seq} ORDER BY seq ASC LIMIT 1`);
    const [lastPruned] = await tx.query<{ hash: string }>(sql`SELECT hash FROM audit_events WHERE seq = ${edge.seq}`);
    const anchor = next?.prev_hash ?? lastPruned.hash;
    const { rowsAffected } = await tx.execute(sql`DELETE FROM audit_events WHERE seq <= ${edge.seq}`);
    await tx.execute(sql`INSERT INTO audit_anchor (id, prev_hash, pruned_through, pruned_at) VALUES (1, ${anchor}, ${edge.seq}, ${new Date(now).toISOString()})
      ON CONFLICT (id) DO UPDATE SET prev_hash = excluded.prev_hash, pruned_through = excluded.pruned_through, pruned_at = excluded.pruned_at`);
    return rowsAffected;
  });
}
