export const metadata = {
  title: 'Features — My PledgeStack app',
  description: 'What a new PledgeStack app does for you from the first build.',
};

const features = [
  { title: 'Typed sinks', text: 'HTML takes only SafeHtml, redirects only SafeUrl, queries only sql`…`, files only SafePath. Passing a raw string is a type error.' },
  { title: 'Untrusted input', text: 'Request input arrives as Untrusted<T> and stays that way until a schema validates it.' },
  { title: 'CSRF on every action', text: 'Every server action checks a token. Forms post and validate without JavaScript.' },
  { title: 'CSP and Trusted Types', text: 'A hash-based Content Security Policy and Trusted Types are on, in development too.' },
  { title: 'Capabilities', text: 'Code declares its use of the database, network, files and environment. The build refuses the rest, and fetch reaches only hosts you allow.' },
  { title: 'Secret<T>', text: 'Secrets cannot be printed or serialised, and the build fails if one ends up in browser code.' },
  { title: 'Revocable sessions', text: 'Sessions live on the server, so you can list and end them. Add sign-in with npx pledge add auth.' },
  { title: 'Privacy defaults', text: 'No third-party requests, shortened IP addresses in logs, and no analytics until you turn it on.' },
  { title: 'Pages without JavaScript', text: 'Pages are finished HTML. Only the interactive parts you mark send code to the browser.' },
  { title: 'Builds you can check', text: 'npx pledge verify builds again from the source and compares every file.' },
];

export default function FeaturesPage() {
  return (
    <div className="container stack">
      <h1>What is included</h1>
      <p className="muted">All of this is on from the first build. Replace this page with your own; it is app/features/page.tsx.</p>
      <div className="grid">
        {features.map((f) => (
          <div key={f.title} className="card">
            <h2>{f.title}</h2>
            <p>{f.text}</p>
          </div>
        ))}
      </div>
    </div>
  );
}
