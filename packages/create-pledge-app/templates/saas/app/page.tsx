import { features, plans, product, questions } from './content';

// A landing page: server-rendered HTML with no client JavaScript. All its
// texts are in content.ts.
export const metadata = {
  title: `${product.name} — ${product.headline}`,
  description: product.text,
};

/** Until there is a sign-up page (`npx pledge add auth`), the buttons write an email. */
const write = (subject: string) => `mailto:${product.email}?subject=${encodeURIComponent(subject)}`;

export default function HomePage() {
  return (
    <>
      <section className="hero container">
        <h1>{product.headline}</h1>
        <p>{product.text}</p>
        <div className="actions">
          <a href="#pricing" className="button primary">See the plans</a>
          <a href="#features" className="button">See what it does</a>
        </div>
      </section>

      <section className="band" id="features" aria-labelledby="features-title">
        <div className="container">
          <h2 id="features-title">What it does</h2>
          <div className="grid">
            {features.map((f) => (
              <div className="card" key={f.title}>
                <h3>{f.title}</h3>
                <p>{f.text}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      <section className="section container" id="pricing" aria-labelledby="pricing-title">
        <h2 id="pricing-title">Plans and prices</h2>
        <div className="plans">
          {plans.map((plan) => (
            <div className="plan" key={plan.name}>
              <h3>{plan.name}</h3>
              <p className="price">{plan.price ? <>{plan.price}<span> a month</span></> : 'On request'}</p>
              <ul>{plan.points.map((point) => <li key={point}>{point}</li>)}</ul>
              <a href={write(`${plan.name}: ${plan.action}`)} className={plan.main ? 'button primary' : 'button'} aria-label={`${plan.action}: ${plan.name}`}>{plan.action}</a>
            </div>
          ))}
        </div>
      </section>

      <section className="band" id="questions" aria-labelledby="questions-title">
        <div className="container">
          <h2 id="questions-title">Questions</h2>
          {questions.map((q) => (
            <details className="question" key={q.question}>
              <summary>{q.question}</summary>
              <p>{q.answer}</p>
            </details>
          ))}
          <p>Something else? <a href={write('A question')}>Write to us</a>.</p>
        </div>
      </section>
    </>
  );
}
