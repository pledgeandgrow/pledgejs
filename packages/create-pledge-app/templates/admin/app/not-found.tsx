export default function NotFoundPage() {
  return (
    <main id="main" tabIndex={-1}>
      <h1>Page not found</h1>
      <p className="muted">There is no page at this address, or you may not see it. The link may be old or mistyped.</p>
      <a href="/">Go to the start page</a>
    </main>
  );
}
