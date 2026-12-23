export const metadata = {
  title: 'Home — My PledgeStack app',
  description: 'A new app built with PledgeStack.',
};

const steps = [
  { title: 'Change this page', file: 'app/page.tsx', text: 'Save it, and the browser shows the change. The frame around every page is in app/layout.tsx.' },
  { title: 'Add a page', file: 'app/about/page.tsx', text: 'Its folder is its address: this one answers at /about. [slug] in a folder name is a parameter.' },
  { title: 'Add an API route', file: 'app/api/health/route.ts', text: 'Export GET, POST or another method. This one is there already: open /api/health.' },
  { title: 'Add something interactive', file: 'app/Counter.sprout.tsx', text: 'Pages send no JavaScript. A *.sprout.tsx file is a React component that also runs in the browser.' },
];

const commands = [
  { command: 'npx pledge add auth', text: 'Sign-in, sessions and password reset.' },
  { command: 'npx pledge typecheck', text: 'Types, routes and links, checked together.' },
  { command: 'npx pledge build', text: 'The production build. It stops on security problems.' },
  { command: 'npx pledge doctor', text: 'What is still missing before you go live.' },
];

export default function HomePage() {
  return (
    <div className="container stack">
      <section className="hero">
        <h1>Your app is running</h1>
        <p>This is <code>app/page.tsx</code>. Forms, sessions and pages are protected from the start, so you can begin with what your app does.</p>
        <div className="actions">
          <a href="/features" className="button primary">See what is included</a>
          <a href="/blog" className="button">Read the sample posts</a>
        </div>
      </section>

      <h2>First steps</h2>
      <div className="grid">
        {steps.map((step) => (
          <div className="card" key={step.title}>
            <h3>{step.title}</h3>
            <p><code>{step.file}</code></p>
            <p>{step.text}</p>
          </div>
        ))}
      </div>

      <h2>Useful commands</h2>
      <div className="grid">
        {commands.map((c) => (
          <div className="card" key={c.command}>
            <h3><code>{c.command}</code></h3>
            <p>{c.text}</p>
          </div>
        ))}
      </div>
    </div>
  );
}
