export default function NotFoundPage() {
  return (
    <div className="container message">
      <h1>Page not found</h1>
      <p className="muted">This page could not be found. The address may be mistyped, or the page has moved.</p>
      <a href="/" className="button primary">Read the documentation</a>
    </div>
  );
}
