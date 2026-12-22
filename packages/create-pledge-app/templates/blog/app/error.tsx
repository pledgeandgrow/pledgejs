export default function ErrorPage({ error }: { error: Error & { digest?: string } }) {
  return (
    <div className="container">
      <div className="not-found">
        <h1>Something went wrong</h1>
        <p>{error.message || 'An unexpected error occurred.'}</p>
        {/* A link to this page reloads it, with no client JS. */}
        <a href="" style={{ color: 'var(--accent)' }}>Reload the page</a>
      </div>
    </div>
  );
}
