/** GET /api — a machine-readable index of this API's endpoints. */
export async function GET() {
  return Response.json({
    endpoints: [
      { method: 'GET', path: '/api/items', query: { limit: '1-100 (default 20)', offset: '0+' } },
      { method: 'POST', path: '/api/items', body: { name: 'string, 1-120 chars', description: 'string, optional', done: 'boolean, optional' } },
      { method: 'GET', path: '/api/items/:id' },
      { method: 'PATCH', path: '/api/items/:id', body: 'any subset of the POST fields' },
      { method: 'DELETE', path: '/api/items/:id' },
    ],
    errors: '{ "error": string, "fields"?: { [field]: message } }',
  });
}
