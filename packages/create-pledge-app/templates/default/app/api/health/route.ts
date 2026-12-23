/**
 * GET /api/health, for uptime checks. Check what your app needs here (such as
 * a query to the database) and answer 503 when it is down. Anyone can read
 * this, so it says nothing about versions.
 */
export async function GET() {
  return Response.json({ status: 'ok' }, { headers: { 'cache-control': 'no-store' } });
}
