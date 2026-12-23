export default function ErrorPage({ error }: { error: Error & { digest?: string } }) {
  return (
    <div className="container message">
      <h1>Something went wrong</h1>
      {/* The error's own text can name tables, files or people: it is for the log, not for visitors. */}
      <p className="muted">
        {process.env.NODE_ENV === 'production' ? 'The page could not be shown. Please try again.' : error.message || 'An unexpected error occurred.'}
        {error.digest && <> Reference: <code>{error.digest}</code></>}
      </p>
      {/* A link to this page reloads it, with no client JS. */}
      <a href="" className="button primary">Reload the page</a>
    </div>
  );
}
