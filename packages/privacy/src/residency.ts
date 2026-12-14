/**
 * Data residency (ROADMAP-2 goal 165).
 *
 * Each region has its own resources (database, file storage, job queue,
 * anything else); each tenant is pinned to one region. Code asks for the
 * tenant's resources instead of holding global ones, so a tenant pinned to
 * `eu` can only ever reach the `eu` database, bucket and queue:
 *
 * ```ts
 * const residency = defineResidency({
 *   regions: {
 *     eu: { db: euDb, storage: euBucket, queue: euQueue },
 *     us: { db: usDb, storage: usBucket, queue: usQueue },
 *   },
 *   regionOf: async (tenantId) => (await tenants.get(tenantId))?.region,
 * });
 * const { db, queue } = await residency.forTenant(ctx.tenant.tenantId);
 * ```
 *
 * A tenant with no region, or a region that is not configured, is an error
 * (`ResidencyError`) — there is no silent fallback to a default region.
 * Jobs carry their tenant: `residency.enqueue()` stamps the region on the
 * payload and `residency.guardJob()` refuses to run a job in another region.
 */

export class ResidencyError extends Error {
  readonly status = 500;
  constructor(message: string) {
    super(message);
    this.name = 'ResidencyError';
  }
}

export interface ResidencyOptions<R extends string, Res> {
  /** Resources per region. */
  regions: Record<R, Res>;
  /** The region a tenant is pinned to (undefined/null when it is not pinned). */
  regionOf(tenantId: string): R | string | null | undefined | Promise<R | string | null | undefined>;
}

/** A job payload stamped with its tenant and region. */
export interface ResidentJobPayload<P> {
  tenantId: string;
  region: string;
  payload: P;
}

export type Residency<R extends string, Res> = ReturnType<typeof defineResidency<R, Res>>;

export function defineResidency<R extends string, Res>(options: ResidencyOptions<R, Res>) {
  const names = Object.keys(options.regions) as R[];
  if (names.length === 0) throw new Error('residency: configure at least one region');
  for (const n of names) if (!/^[a-z][a-z0-9-]{0,31}$/.test(n)) throw new Error(`residency: invalid region name ${JSON.stringify(n)}`);
  // One resource object must not serve two regions (a copy-paste slip would join them).
  const seen = new Map<unknown, R>();
  for (const n of names) {
    const res = options.regions[n];
    for (const v of typeof res === 'object' && res !== null ? Object.values(res as object) : [res]) {
      if (v === null || typeof v !== 'object') continue;
      const other = seen.get(v);
      if (other && other !== n) throw new ResidencyError(`residency: regions "${other}" and "${n}" share a resource`);
      seen.set(v, n);
    }
  }

  async function regionFor(tenantId: string): Promise<R> {
    if (typeof tenantId !== 'string' || !tenantId) throw new ResidencyError('residency: a tenant id is required');
    const region = await options.regionOf(tenantId);
    if (!region) throw new ResidencyError(`residency: tenant "${tenantId}" is not pinned to a region`);
    if (!names.includes(region as R)) throw new ResidencyError(`residency: tenant "${tenantId}" is pinned to unknown region "${region}"`);
    return region as R;
  }

  return {
    regions: names,
    regionFor,
    /** The tenant's region and its resources. */
    async forTenant(tenantId: string): Promise<Res & { region: R }> {
      const region = await regionFor(tenantId);
      return { ...options.regions[region], region };
    },
    /** Resources of one region (for region-wide jobs such as retention). */
    forRegion(region: R): Res {
      if (!names.includes(region)) throw new ResidencyError(`residency: unknown region "${region}"`);
      return options.regions[region];
    },
    /**
     * Enqueues a job on the tenant's regional queue, stamped with its tenant
     * and region. `pickQueue` chooses the queue from the region's resources.
     */
    async enqueue<P>(
      tenantId: string,
      pickQueue: (res: Res) => { enqueue(payload: ResidentJobPayload<P>, opts?: { delayMs?: number }): Promise<string> },
      payload: P,
      opts?: { delayMs?: number },
    ): Promise<string> {
      const region = await regionFor(tenantId);
      return pickQueue(options.regions[region]).enqueue({ tenantId, region, payload }, opts);
    },
    /**
     * Wraps a job handler for the worker of `region`: it refuses jobs stamped
     * for another region, and jobs whose tenant has since moved region.
     */
    guardJob<P>(region: R, handler: (payload: P, ctx: { tenantId: string; resources: Res }) => Promise<void> | void) {
      return async (job: ResidentJobPayload<P>): Promise<void> => {
        if (!job || typeof job.tenantId !== 'string') throw new ResidencyError('residency: job has no tenant');
        if (job.region !== region) throw new ResidencyError(`residency: job for region "${job.region}" reached the "${region}" worker`);
        const now = await regionFor(job.tenantId);
        if (now !== region) throw new ResidencyError(`residency: tenant "${job.tenantId}" is now pinned to "${now}", not "${region}"`);
        await handler(job.payload, { tenantId: job.tenantId, resources: options.regions[region] });
      };
    },
  };
}
