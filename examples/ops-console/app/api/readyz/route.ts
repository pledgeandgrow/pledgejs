import { readiness } from '../../lib/health';
import { getOps } from '../../lib/ops';

/**
 * Readiness for load balancers and the container healthcheck: 200 when the
 * database answers and is migrated. The framework's own /ready only reports
 * shutdown, not the app's dependencies. No details leave the process.
 */
export async function GET() {
  try {
    const checks = await readiness(await getOps());
    const ok = checks.every((c) => c.ok);
    return Response.json({ status: ok ? 'ready' : 'not-ready' }, { status: ok ? 200 : 503, headers: { 'cache-control': 'no-store' } });
  } catch {
    return Response.json({ status: 'not-ready' }, { status: 503, headers: { 'cache-control': 'no-store' } });
  }
}
