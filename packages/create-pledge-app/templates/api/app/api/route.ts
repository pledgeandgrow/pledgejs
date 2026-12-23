/** GET /api — a machine-readable index of this API's endpoints. */
export async function GET() {
  return Response.json({
    openapi: '/api/openapi',
    endpoints: [
      {
        method: 'GET', path: '/api/items',
        query: { limit: '1-100 (default 20)', offset: '0+', done: 'true or false', q: 'text in the name', sort: 'created_at, updated_at or name; -name for the reverse order' },
      },
      { method: 'POST', path: '/api/items', body: { name: 'string, 1-120 chars', description: 'string, optional', done: 'boolean, optional' } },
      { method: 'GET', path: '/api/items/:id' },
      { method: 'PATCH', path: '/api/items/:id', body: 'any subset of the POST fields' },
      { method: 'DELETE', path: '/api/items/:id' },
    ],
    errors: '{ "error": string, "fields"?: { [field]: message } }',
  });
}
