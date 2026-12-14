export default function BlogPostPage({ params }: { params: { slug: string } }) {
  const { slug } = params;
  const posts: Record<string, { title: string; date: string; body: string }> = {
    'hello-pledgestack': {
      title: 'Hello PledgeStack',
      date: '2026-07-17',
      body: 'Most security bugs in web apps come from the same few mistakes: a raw string reaching HTML, a redirect to a user-supplied URL, a query built by concatenation, a form without a CSRF token. PledgeStack makes the safe version the only one that compiles, and turns on CSP, Trusted Types, CSRF checks and revocable sessions from the first build. You write the business logic; the framework handles the plumbing.',
    },
    'safe-by-type': {
      title: 'Safe by Type',
      date: '2026-07-16',
      body: 'HTML sinks accept only SafeHtml. Redirects accept only SafeUrl. Database queries accept only the sql`…` tag, so values are always parameters. File access accepts only a SafePath that stays inside its root. Request input arrives as Untrusted<T> until a schema validates it. When you really need an escape hatch, it carries a // SAFETY: comment, and npx pledge audit lists every one.',
    },
    'how-builds-work': {
      title: 'How a Build Works',
      date: '2026-07-15',
      body: 'npx pledge build hands your app to PledgePack, a bundler that runs as a separate process. It checks the security policy (no secrets in client code, no undeclared capabilities, CSP hashes for every script) and writes a manifest. The server validates that manifest before it serves anything, and if you set a signing key it is signed with Ed25519. npx pledge verify rebuilds from source and compares the result byte for byte.',
    },
  };

  const post = Object.prototype.hasOwnProperty.call(posts, slug) ? posts[slug] : undefined;

  if (!post) {
    return (
      <div className="container">
        <div className="not-found">
          <h1>404</h1>
          <p>Blog post not found.</p>
          <a href="/blog" className="btn btn-primary">Back to Blog</a>
        </div>
      </div>
    );
  }

  return (
    <div className="container" style={{ paddingTop: '3rem' }}>
      <a href="/blog" style={{ display: 'inline-block', marginBottom: '1rem' }}>← Back to Blog</a>
      <h1 style={{ fontSize: '2.5rem', marginBottom: '0.5rem' }}>{post.title}</h1>
      <p style={{ color: 'var(--muted)', marginBottom: '2rem' }}>{post.date}</p>
      <p style={{ fontSize: '1.1rem', lineHeight: 1.8 }}>{post.body}</p>
    </div>
  );
}
