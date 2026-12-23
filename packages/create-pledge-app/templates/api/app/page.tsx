// The API's documentation page: server-rendered HTML with no client
// JavaScript (see `hydration` in pledge.config.ts).
export const metadata = { title: 'Documentation — PledgeStack API' };

const endpoints = [
  { method: 'GET', path: '/api/items', desc: 'List items, oldest first' },
  { method: 'POST', path: '/api/items', desc: 'Create an item' },
  { method: 'GET', path: '/api/items/:id', desc: 'Get one item' },
  { method: 'PATCH', path: '/api/items/:id', desc: 'Change some fields of an item' },
  { method: 'DELETE', path: '/api/items/:id', desc: 'Delete an item' },
  { method: 'GET', path: '/api', desc: 'This list, for programs' },
  { method: 'GET', path: '/api/openapi', desc: 'The OpenAPI description, for API clients and code generators' },
];

const query = [
  { name: 'limit', desc: 'How many items: 1 to 100, 20 if left out' },
  { name: 'offset', desc: 'How many items to skip' },
  { name: 'done', desc: 'Only items that are done (true) or not (false)' },
  { name: 'q', desc: 'Only items with this text in their name' },
  { name: 'sort', desc: 'created_at, updated_at or name; with a minus in front for the reverse order' },
];

const examples = `# List what is not done yet, newest first
curl "http://localhost:3000/api/items?done=false&sort=-created_at"

# Create an item
curl http://localhost:3000/api/items -H "Content-Type: application/json" -d "{\\"name\\":\\"Widget\\"}"

# Invalid input: 422 with an error per field
curl http://localhost:3000/api/items -H "Content-Type: application/json" -d "{\\"name\\":\\"\\"}"`;

const handler = `// app/api/items/route.ts
export async function POST(request: Request) {
  const body = await readJsonObject(request);
  if (body instanceof Response) return body;
  const parsed = Item.parse(body);
  if (!parsed.ok) return jsonError(422, 'Validation failed', parsed.errors);
  // parsed.value is typed, and holds only the fields of the schema
  …
}`;

export default function HomePage() {
  return (
    <div className="container stack">
      <h1>API documentation</h1>
      <p className="muted">A REST API for items. Requests and answers are JSON. Items are kept in memory: they are gone after a restart.</p>

      <h2 id="endpoints">Endpoints</h2>
      <div className="table-scroll" tabIndex={0} role="region" aria-labelledby="endpoints">
        <table>
          <thead><tr><th scope="col">Method</th><th scope="col">Path</th><th scope="col">What it does</th></tr></thead>
          <tbody>
            {endpoints.map((e) => (
              <tr key={e.method + e.path}><td><strong>{e.method}</strong></td><td><code>{e.path}</code></td><td>{e.desc}</td></tr>
            ))}
          </tbody>
        </table>
      </div>

      <h2 id="query">Paging, filters and sorting</h2>
      <p>For <code>GET /api/items</code>. The answer has the <code>total</code>, and a <code>Link</code> header with the next and previous page.</p>
      <div className="table-scroll" tabIndex={0} role="region" aria-labelledby="query">
        <table>
          <thead><tr><th scope="col">Parameter</th><th scope="col">Meaning</th></tr></thead>
          <tbody>
            {query.map((p) => <tr key={p.name}><td><code>{p.name}</code></td><td>{p.desc}</td></tr>)}
          </tbody>
        </table>
      </div>

      <h2 id="errors">Errors</h2>
      <p>Every error is <code>{'{ "error": "…" }'}</code>. A 422 also has <code>fields</code>, with a message for each wrong field or parameter.</p>

      <h2 id="try">Try it</h2>
      <pre className="code-block" tabIndex={0} role="region" aria-labelledby="try">{examples}</pre>

      <h2 id="how">How it works</h2>
      <p>Each file under <code>app/api/</code> exports functions named after HTTP methods. The <code>Item</code> schema in <code>app/api/items/store.ts</code> checks every body:</p>
      <pre className="code-block" tabIndex={0} role="region" aria-labelledby="how">{handler}</pre>
    </div>
  );
}
