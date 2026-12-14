/** Never shows the error message: it may contain internal details. The server log has the request id. */
export default function ErrorPage() {
  return (
    <section className="card">
      <h1>Something went wrong</h1>
      <p>The error was logged. <a href="/">Back to the overview</a></p>
    </section>
  );
}
