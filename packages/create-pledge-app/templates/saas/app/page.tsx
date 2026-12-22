// Sample landing page for a fictional product, "ShipFaster": replace the
// copy, plans and testimonials with your own. It is server-rendered HTML
// with no client JavaScript (see `hydration` in pledge.config.ts).
const contact = 'mailto:hello@example.com';

export default function HomePage() {
  return (
    <div>
      <section className="hero container">
        <h1>Launch your SaaS in <span className="gradient-text">days, not months</span></h1>
        <p>ShipFaster is a production-ready SaaS starter with authentication, payments, dashboards, and landing pages — secure by default, built on PledgeStack.</p>
        <div className="hero-actions">
          <a href="#pricing" className="btn btn-primary">See plans</a>
          <a href="#features" className="btn btn-secondary">View Features</a>
        </div>
      </section>

      <section className="section" id="features">
        <div className="container">
          <h2>Everything you need to ship</h2>
          <p className="subtitle">From idea to production in one command</p>
          <div className="grid">
            <div className="card">
              <div className="icon" aria-hidden="true">🔐</div>
              <h3>Authentication</h3>
              <p>Built-in auth with email, OAuth, and magic links. Session management and role-based access control out of the box.</p>
            </div>
            <div className="card">
              <div className="icon" aria-hidden="true">💳</div>
              <h3>Payments</h3>
              <p>Stripe integration with subscriptions, one-time payments, and usage-based billing. Webhooks handled automatically.</p>
            </div>
            <div className="card">
              <div className="icon" aria-hidden="true">📊</div>
              <h3>Dashboard</h3>
              <p>Beautiful admin dashboard with charts, data tables, and real-time updates. Dark mode included.</p>
            </div>
            <div className="card">
              <div className="icon" aria-hidden="true">📧</div>
              <h3>Email</h3>
              <p>Transactional email for welcome flows, password resets and notifications, with previews in development.</p>
            </div>
            <div className="card">
              <div className="icon" aria-hidden="true">🚀</div>
              <h3>Deploy Anywhere</h3>
              <p>Deploy to Vercel, Railway, Fly.io, or your own VPS. Docker support with multi-stage builds.</p>
            </div>
            <div className="card">
              <div className="icon" aria-hidden="true">🛡️</div>
              <h3>Secure by Default</h3>
              <p>CSRF on every action, hash-based CSP, revocable sessions and typed HTML, URL and SQL sinks. No setup required.</p>
            </div>
          </div>
        </div>
      </section>

      <section className="section" id="pricing" style={{ background: 'var(--surface)' }}>
        <div className="container">
          <h2>Simple, transparent pricing</h2>
          <p className="subtitle">Start free, scale as you grow</p>
          <div className="pricing">
            <div className="price-card">
              <h3>Starter</h3>
              <div className="price">$0<span>/mo</span></div>
              <ul>
                <li>Up to 100 users</li>
                <li>Community support</li>
                <li>Basic analytics</li>
                <li>1 project</li>
              </ul>
              <a href={`${contact}?subject=Starter%20plan`} className="btn btn-secondary">Start free</a>
            </div>
            <div className="price-card featured">
              <div className="badge">Most Popular</div>
              <h3>Pro</h3>
              <div className="price">$29<span>/mo</span></div>
              <ul>
                <li>Up to 10,000 users</li>
                <li>Priority support</li>
                <li>Advanced analytics</li>
                <li>Unlimited projects</li>
                <li>Custom domains</li>
                <li>API access</li>
              </ul>
              <a href={`${contact}?subject=Pro%20trial`} className="btn btn-primary">Start Pro trial</a>
            </div>
            <div className="price-card">
              <h3>Enterprise</h3>
              <div className="price">Custom</div>
              <ul>
                <li>Unlimited users</li>
                <li>Dedicated support</li>
                <li>SSO & SAML</li>
                <li>SLA guarantee</li>
                <li>On-premise option</li>
              </ul>
              <a href={`${contact}?subject=Enterprise`} className="btn btn-secondary">Contact sales</a>
            </div>
          </div>
        </div>
      </section>

      <section className="section" id="testimonials">
        <div className="container">
          <h2>Loved by developers</h2>
          <p className="subtitle">Join thousands of builders shipping faster</p>
          <div className="testimonials">
            <div className="testimonial">
              <p>"We launched our SaaS in 3 days instead of 3 months. Auth, CSRF and permissions were already done, so we spent our time on the product."</p>
              <div className="author">
                <div className="avatar" aria-hidden="true">SK</div>
                <div>
                  <div className="name">Sarah Kim</div>
                  <div className="role">CTO, LinkFlow</div>
                </div>
              </div>
            </div>
            <div className="testimonial">
              <p>"File-based routing, typed links and safe defaults. We wrote product code from the first day."</p>
              <div className="author">
                <div className="avatar" aria-hidden="true">JM</div>
                <div>
                  <div className="name">James Martinez</div>
                  <div className="role">Founder, DevPort</div>
                </div>
              </div>
            </div>
            <div className="testimonial">
              <p>"Pages load instantly because they ship no JavaScript, and the security review took an afternoon instead of a month."</p>
              <div className="author">
                <div className="avatar" aria-hidden="true">AL</div>
                <div>
                  <div className="name">Anna Liu</div>
                  <div className="role">Lead Dev, CloudPeak</div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </section>

      <section className="cta-section">
        <h2>Ready to ship?</h2>
        <p>Start building your SaaS today. No credit card required.</p>
        <a href="#pricing" className="btn btn-primary" style={{ fontSize: '1.1rem', padding: '1rem 2.5rem' }}>See plans <span aria-hidden="true">→</span></a>
      </section>
    </div>
  );
}
