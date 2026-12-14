export const metadata = {
  title: 'PledgeStack — the secure React framework for apps with a login',
  description: 'Dashboards, client portals and shops. You write the business logic; PledgeStack handles security, auth, forms, permissions and the backend plumbing.',
  openGraph: {
    title: 'PledgeStack — the secure React framework for apps with a login',
    description: 'Secure by default: typed HTML, URL, SQL and path sinks, CSRF on every action, hash-based CSP, revocable sessions.',
  },
};

export default function HomePage() {
  return (
    <div className="container">
      <section className="hero">
        <span className="badge">Secure by default</span>
        <h1>The secure React framework for apps with a login</h1>
        <p>Dashboards, client portals and shops. You write the business logic. PledgeStack handles security, auth, forms, permissions and the backend plumbing.</p>
        <div className="hero-actions">
          <a href="/features" className="btn btn-primary">Explore Features</a>
          <a href="/blog" className="btn btn-secondary">Read Blog</a>
        </div>
      </section>

      <section className="grid">
        <div className="card">
          <h3>🧱 Typed sinks</h3>
          <p>HTML takes only SafeHtml, redirects only SafeUrl, queries only sql`…`, files only SafePath. The unsafe version is a type error.</p>
        </div>
        <div className="card">
          <h3>🛡️ CSRF on every action</h3>
          <p>Server actions check a CSRF token for you, and forms keep working without JavaScript.</p>
        </div>
        <div className="card">
          <h3>🔒 CSP and Trusted Types</h3>
          <p>Hash-based Content-Security-Policy and Trusted Types are on from the first build. No inline-script exceptions to maintain.</p>
        </div>
        <div className="card">
          <h3>🎫 Capabilities</h3>
          <p>Routes declare what they may touch: db, net, fs, env. The build and the server both refuse anything undeclared. See pledge.config.ts.</p>
        </div>
        <div className="card">
          <h3>🤫 Secret&lt;T&gt;</h3>
          <p>Secrets can't be logged or serialised, and the build fails if one reaches client code.</p>
        </div>
        <div className="card">
          <h3>🔑 Revocable sessions</h3>
          <p>Sessions live on the server, so signing someone out really signs them out.</p>
        </div>
        <div className="card">
          <h3>📁 File-based routing</h3>
          <p>app/page.tsx → /, app/blog/[slug]/page.tsx → /blog/:slug. Nested layouts, loading and error states, and route.ts API handlers.</p>
        </div>
        <div className="card">
          <h3>📦 PledgePack builds</h3>
          <p>Production builds run on PledgePack, which checks the security policy and writes a manifest the server validates before serving.</p>
        </div>
        <div className="card">
          <h3>🔁 Reproducible</h3>
          <p>pledge verify rebuilds from source and compares the output byte for byte.</p>
        </div>
      </section>

      <section style={{ marginTop: '3rem' }}>
        <h2 style={{ marginBottom: '1rem' }}>Quick Start</h2>
        <div className="code-block">npx create-pledge-app my-app
cd my-app
npx pledge dev</div>
        <p style={{ color: 'var(--muted)', marginTop: '0.5rem', fontSize: '0.85rem' }}>Or with pnpm: <code style={{ color: 'var(--accent)' }}>pnpm dev</code> · <code style={{ color: 'var(--accent)' }}>pnpm build</code></p>
      </section>

      <section style={{ marginTop: '2rem' }}>
        <h2 style={{ marginBottom: '1rem' }}>CLI Commands</h2>
        <div className="grid">
          <div className="card">
            <h3>npx pledge dev</h3>
            <p>Start the dev server with hot reload. Edit app/page.tsx and watch it update.</p>
          </div>
          <div className="card">
            <h3>npx pledge build</h3>
            <p>Production build with PledgePack. Exits with code 3 if it finds a security problem.</p>
          </div>
          <div className="card">
            <h3>npx pledge audit</h3>
            <p>List every escape hatch in your code. Fails on any without a // SAFETY: reason.</p>
          </div>
        </div>
      </section>
    </div>
  );
}
