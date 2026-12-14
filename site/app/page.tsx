import { VISION } from '../lib/generated/content';
import { Blocks } from '../lib/markdown';
import { REPO_URL } from '../lib/site';

export const hydration = 'none';

const START = [
  { href: '/tutorial', title: 'Tutorial', text: 'Build a secure admin dashboard: sign-in, a role-protected orders table, a validated form, an audit log. Tested end to end in CI.' },
  { href: '/security', title: 'Security', text: 'The threat model, what is on by default and what you turn on, the exploit-class table, and the gaps we know about.' },
  { href: '/guides', title: 'Guides', text: 'Dashboards, internal portals, shops, JavaScript budgets, and moving off Vite.' },
  { href: '/benchmarks', title: 'Benchmarks', text: 'PledgePack against esbuild and Vite, from committed raw results, including where PledgePack loses.' },
];

/** The positioning comes from VISION.md, rendered as-is (VISION.md is the source). */
export default function Home() {
  return (
    <div className="home">
      <section className="hero prose">
        <h1>PledgeStack</h1>
        <Blocks blocks={VISION.oneSentence} />
      </section>
      <section className="cards" aria-label="Start here">
        {START.map((card) => (
          <a key={card.href} className="card" href={card.href}>
            <h2>{card.title}</h2>
            <p>{card.text}</p>
          </a>
        ))}
      </section>
      <section className="prose">
        <h2 id="who-it-is-for">Who it is for</h2>
        <Blocks blocks={VISION.who} />
      </section>
      <section className="prose">
        <h2 id="honesty-rule">What we claim, and what we don&apos;t</h2>
        <Blocks blocks={VISION.honesty} />
        <p>
          What works today and what does not is on the <a href="/reference/status">status page</a>, generated from the
          roadmap: each finished goal names the test or script that proves it. The full direction is in{' '}
          <a href={`${REPO_URL}/blob/main/VISION.md`} rel="noopener noreferrer"><code>VISION.md</code></a>.
        </p>
      </section>
    </div>
  );
}
