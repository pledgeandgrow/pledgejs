/**
 * Readiness checks: what an instance needs before a load balancer should send
 * it traffic. `/ready` answers 503 while one fails, and 200 again by itself.
 */
export type ReadinessCheck = () => Promise<boolean | void> | boolean | void;

const CHECKS = Symbol.for('pledgestack.readinessChecks');
const CHECK_TIMEOUT_MS = 2000;
/** Probes from several load balancers share one round of checks. */
const REUSE_MS = 1000;

type Registry = Map<string, ReadinessCheck>;
function registry(): Registry {
  const g = globalThis as { [CHECKS]?: Registry };
  return (g[CHECKS] ??= new Map());
}

/**
 * Registers a check for `/ready`, e.g. in `instrumentation.ts`:
 * `addReadinessCheck('database', () => db.query('select 1').then(() => true))`.
 * It fails when it returns false, throws, or takes over two seconds. Returns
 * a function that removes it.
 */
export function addReadinessCheck(name: string, check: ReadinessCheck): () => void {
  if (!/^[\w.-]{1,64}$/.test(name)) throw new Error(`addReadinessCheck: "${name}" is not a valid name (letters, digits, ".", "_" and "-", up to 64)`);
  registry().set(name, check);
  return () => {
    if (registry().get(name) === check) registry().delete(name);
  };
}

export function createReadinessProbe(now: () => number = Date.now): () => Promise<string[]> {
  let last: { at: number; failed: Promise<string[]> } | undefined;
  return () => {
    if (registry().size === 0) return Promise.resolve([]);
    if (last && now() - last.at < REUSE_MS) return last.failed.then((names) => [...names]);
    const failed = Promise.all([...registry()].map(async ([name, check]) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        const late = new Promise<false>((resolve) => { timer = setTimeout(resolve, CHECK_TIMEOUT_MS, false); });
        return (await Promise.race([Promise.resolve().then(check), late])) === false ? name : null;
      } catch {
        return name;
      } finally {
        clearTimeout(timer);
      }
    })).then((names) => names.filter((n): n is string => n !== null));
    last = { at: now(), failed };
    return failed.then((names) => [...names]);
  };
}
