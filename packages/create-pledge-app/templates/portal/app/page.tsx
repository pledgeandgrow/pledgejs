// Static page: no client JS.
export const hydration = 'none';

export default function HomePage() {
  return (
    <div className="table-container" style={{ padding: '1.5rem' }}>
      <h3>Welcome to your client portal</h3>
      <p style={{ color: 'var(--muted)' }}>
        Each client organisation only sees its own <a href="/projects">projects</a>, files and <a href="/team">team</a>.
        Files are content-checked on upload and downloaded through signed, expiring links.
      </p>
    </div>
  );
}
