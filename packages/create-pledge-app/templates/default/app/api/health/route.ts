export async function GET() {
  return Response.json({
    name: 'PledgeStack',
    version: '__PLEDGE_VERSION__',
    bundler: 'pledgepack',
    features: ['ssr', 'ssg', 'file-routing', 'api-routes'],
  });
}
