/**
 * ROADMAP-2 goal 165: tenants pinned to a region use that region's
 * database, file storage and job queue — and nothing in the other region.
 */
import { describe, expect, it } from 'vitest';
import { createQueue, memoryStorage, openSqlite, sql, type Database, type JobHandle, type Queue, type StorageDriver } from '@pledgestack/kit';
import { defineResidency, ResidencyError, type ResidentJobPayload } from './residency';

interface RegionResources { db: Database; storage: StorageDriver; queue: Queue }

async function region(): Promise<RegionResources> {
  const db = await openSqlite();
  await db.exec('CREATE TABLE notes (id INTEGER PRIMARY KEY, tenant_id TEXT NOT NULL, body TEXT NOT NULL)');
  return { db, storage: memoryStorage(), queue: createQueue() };
}

describe('goal 165: data residency', () => {
  it('two regions: each tenant\'s rows, files and jobs stay in its region', async () => {
    const regions = { eu: await region(), us: await region() };
    const pinned: Record<string, string> = { 'acme-eu': 'eu', 'globex-us': 'us' };
    const residency = defineResidency({ regions, regionOf: (t) => pinned[t] });

    // Writes go through the tenant's resources.
    async function saveNote(tenantId: string, body: string) {
      const { db, storage, queue, region: r } = await residency.forTenant(tenantId);
      await db.execute(sql`INSERT INTO notes (tenant_id, body) VALUES (${tenantId}, ${body})`);
      await storage.put(`notes/${tenantId.replace(/-/g, '')}.pdf`, new TextEncoder().encode(body), { contentType: 'application/pdf' });
      expect(queue).toBe(regions[r].queue);
    }
    await saveNote('acme-eu', 'Bonjour');
    await saveNote('globex-us', 'Howdy');

    const rows = async (db: Database) => db.query<{ tenant_id: string }>(sql`SELECT tenant_id FROM notes`);
    expect(await rows(regions.eu.db)).toEqual([{ tenant_id: 'acme-eu' }]);
    expect(await rows(regions.us.db)).toEqual([{ tenant_id: 'globex-us' }]);
    expect(await regions.eu.storage.get('notes/acmeeu.pdf')).not.toBeNull();
    expect(await regions.eu.storage.get('notes/globexus.pdf')).toBeNull();
    expect(await regions.us.storage.get('notes/globexus.pdf')).not.toBeNull();
    expect(await regions.us.storage.get('notes/acmeeu.pdf')).toBeNull();

    // Jobs: enqueued on the tenant's regional queue, run only by that region's worker.
    const ran: Array<[string, string, string]> = [];
    const indexJob = {} as Record<'eu' | 'us', JobHandle<ResidentJobPayload<{ noteBody: string }>>>;
    for (const r of ['eu', 'us'] as const) {
      indexJob[r] = regions[r].queue.job('notes.index', residency.guardJob(r, async (p: { noteBody: string }, ctx) => {
        await ctx.resources.db.execute(sql`INSERT INTO notes (tenant_id, body) VALUES (${ctx.tenantId}, ${`indexed:${p.noteBody}`})`);
        ran.push([r, ctx.tenantId, p.noteBody]);
      }), { attempts: 1 });
    }
    const pickIndexJob = (res: RegionResources) => indexJob[res === regions.eu ? 'eu' : 'us'];
    await residency.enqueue('acme-eu', pickIndexJob, { noteBody: 'Bonjour' });
    await residency.enqueue('globex-us', pickIndexJob, { noteBody: 'Howdy' });
    await regions.eu.queue.drain();
    await regions.us.queue.drain();
    expect(ran).toEqual([['eu', 'acme-eu', 'Bonjour'], ['us', 'globex-us', 'Howdy']]);
    expect(await rows(regions.eu.db)).toEqual([{ tenant_id: 'acme-eu' }, { tenant_id: 'acme-eu' }]);
    expect(await rows(regions.us.db)).toEqual([{ tenant_id: 'globex-us' }, { tenant_id: 'globex-us' }]);

    // A job that reaches the wrong region's worker is refused, not run.
    const euWorker = residency.guardJob('eu', async () => { throw new Error('must not run'); });
    await expect(euWorker({ tenantId: 'globex-us', region: 'us', payload: {} })).rejects.toThrow(/reached the "eu" worker/);
    await expect(euWorker({ tenantId: 'globex-us', region: 'eu', payload: {} })).rejects.toThrow(/now pinned to "us"/);

    for (const r of Object.values(regions)) await r.db.close();
  });

  it('no silent fallback: unpinned tenants, unknown regions and shared resources are errors', async () => {
    const eu = await region();
    const us = await region();
    const residency = defineResidency({ regions: { eu, us }, regionOf: (t) => (t === 'lost' ? 'mars' : t === 'new' ? null : 'eu') });
    await expect(residency.forTenant('new')).rejects.toBeInstanceOf(ResidencyError);
    await expect(residency.forTenant('new')).rejects.toThrow(/not pinned/);
    await expect(residency.forTenant('lost')).rejects.toThrow(/unknown region "mars"/);
    await expect(residency.forTenant('')).rejects.toThrow(/tenant id is required/);
    expect((await residency.forTenant('acme')).region).toBe('eu');
    expect(residency.forRegion('us')).toBe(us);
    expect(() => residency.forRegion('ap' as 'eu')).toThrow(/unknown region/);
    expect(() => defineResidency({ regions: { eu, us: { ...us, db: eu.db } }, regionOf: () => 'eu' })).toThrow(/share a resource/);
    expect(() => defineResidency({ regions: {}, regionOf: () => 'eu' })).toThrow(/at least one region/);
    expect(() => defineResidency({ regions: { 'EU West': eu }, regionOf: () => 'eu' })).toThrow(/invalid region name/);
    await eu.db.close();
    await us.db.close();
  });
});

