// The API's documentation page: server-rendered HTML with no client
// JavaScript (see `hydration` in pledge.config.ts).
export default function HomePage() {
  const endpoints = [
    { method: 'GET', path: '/api', desc: 'Machine-readable index of the endpoints' },
    { method: 'GET', path: '/api/items', desc: 'List items (?limit=1-100, ?offset)' },
    { method: 'POST', path: '/api/items', desc: 'Create an item (validated)' },
    { method: 'GET', path: '/api/items/:id', desc: 'Get a single item' },
    { method: 'PATCH', path: '/api/items/:id', desc: 'Update some fields of an item' },
    { method: 'DELETE', path: '/api/items/:id', desc: 'Delete an item' },
  ];

  return (
    <div className="container">
      <section style={{ paddingTop: '3rem' }}>
        <h1 style={{ fontSize: '2.5rem', marginBottom: '0.5rem' }}>API Server</h1>
        <p style={{ color: 'var(--muted)', marginBottom: '2rem' }}>
          A REST API built with PledgeStack file-based routing. Each route handler exports HTTP methods as async functions, and every request body is validated against one schema.
        </p>

        <h2 style={{ fontSize: '1.5rem', marginBottom: '1rem' }}>Endpoints</h2>
        {endpoints.map((e) => (
          <div key={e.method + e.path} className="endpoint">
            <span className={`method ${e.method}`}>{e.method}</span>
            <span className="path">{e.path}</span>
            <span className="desc">{e.desc}</span>
          </div>
        ))}

        <h2 style={{ fontSize: '1.5rem', marginTop: '2rem', marginBottom: '1rem' }}>Try it</h2>
        <div className="code-block">
          <pre style={{ margin: 0 }}><span className="comment"># List all items</span>{'\n'}<span className="key">curl</span> http://localhost:3000/api/items{'\n\n'}<span className="comment"># Create an item</span>{'\n'}<span className="key">curl</span> -X POST http://localhost:3000/api/items{'\n'}  -H 'Content-Type: application/json'{'\n'}  -d '{`{"name":"Widget"}`}'{'\n\n'}<span className="comment"># Invalid input: 422 with an error per field</span>{'\n'}<span className="key">curl</span> -X POST http://localhost:3000/api/items{'\n'}  -H 'Content-Type: application/json'{'\n'}  -d '{`{"name":""}`}'</pre>
        </div>

        <h2 style={{ fontSize: '1.5rem', marginTop: '2rem', marginBottom: '1rem' }}>How it works</h2>
        <p style={{ color: 'var(--muted)', marginBottom: '1rem' }}>
          Each file under <code style={{ color: 'var(--accent)' }}>app/api/</code> exports async functions named after HTTP methods. Bodies are checked with the <code style={{ color: 'var(--accent)' }}>Item</code> schema in <code style={{ color: 'var(--accent)' }}>app/api/items/store.ts</code>:
        </p>
        <div className="code-block">
          <pre style={{ margin: 0 }}><span className="comment">// app/api/items/route.ts</span>{'\n'}<span className="key">export async function</span> POST(request: Request) {'{'}{'\n'}  const parsed = Item.parse(await request.json());{'\n'}  if (!parsed.ok) return jsonError(422, 'Validation failed', parsed.errors);{'\n'}  {'// parsed.value is typed, unknown keys dropped'}{'\n'}{'}'}</pre>
        </div>
      </section>
    </div>
  );
}
