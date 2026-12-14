export default function FeaturesPage() {
  const features = [
    { icon: '🧱', title: 'Typed sinks', desc: 'HTML sinks take only SafeHtml, redirects only SafeUrl, queries only sql`…`, file access only SafePath. Passing a raw string is a type error.' },
    { icon: '📥', title: 'Untrusted input', desc: 'Request input arrives as Untrusted<T> and stays that way until a schema validates it.' },
    { icon: '🛡️', title: 'CSRF on every action', desc: 'Every server action checks a CSRF token. Forms post and validate without JavaScript, then enhance when it loads.' },
    { icon: '🔒', title: 'CSP and Trusted Types', desc: 'Hash-based Content-Security-Policy and Trusted Types are on by default, in dev and in production.' },
    { icon: '🎫', title: 'Capabilities', desc: 'Routes declare db, net, fs and env access. The build refuses undeclared use, and outbound fetch only reaches hosts you allow.' },
    { icon: '🤫', title: 'Secret<T>', desc: 'Secrets cannot be printed or serialised. The build fails if one ends up in client code.' },
    { icon: '🔑', title: 'Revocable sessions', desc: 'Server-side sessions you can list and revoke. Add sign-in with npx pledge add auth.' },
    { icon: '🙈', title: 'Privacy defaults', desc: 'No third-party requests, Referrer-Policy: no-referrer, truncated IPs in logs, and analytics off until you configure consent.' },
    { icon: '📁', title: 'File-based routing', desc: 'app/page.tsx maps to /. app/blog/[slug]/page.tsx maps to /blog/:slug. Nested layouts, loading states and error boundaries.' },
    { icon: '🔌', title: 'API routes', desc: 'Export GET, POST, PUT, PATCH or DELETE from app/api/health/route.ts. They run behind the same security checks as your pages.' },
    { icon: '⚠️', title: 'Error boundaries', desc: 'error.tsx catches runtime errors per route. loading.tsx shows Suspense fallbacks. not-found.tsx renders custom 404 pages.' },
    { icon: '📦', title: 'PledgePack builds', desc: 'npx pledge build runs PledgePack, which enforces the security policy and writes a manifest the server checks before serving. Set a signing key and it is signed with Ed25519.' },
    { icon: '🔁', title: 'Reproducible builds', desc: 'npx pledge verify rebuilds from source and compares every output file byte for byte.' },
    { icon: '🔍', title: 'Audit and doctor', desc: 'npx pledge audit lists every escape hatch. npx pledge doctor checks capabilities, secrets, CSP and sessions.' },
  ];

  return (
    <div className="container">
      <section style={{ paddingTop: '3rem' }}>
        <span className="badge">Secure by default</span>
        <h1 style={{ fontSize: '2.5rem', marginBottom: '0.5rem' }}>Features</h1>
        <p style={{ color: 'var(--muted)', marginBottom: '2rem' }}>
          Every protection here is on from the first build. Turning one off takes an explicit unsafe key, and it is logged at startup.
        </p>
        <div className="grid">
          {features.map((f) => (
            <div key={f.title} className="card">
              <h3><span className="card-icon">{f.icon}</span> {f.title}</h3>
              <p>{f.desc}</p>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}
