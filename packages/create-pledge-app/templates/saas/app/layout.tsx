import type { ReactNode } from 'react';
import './globals.css';

export const metadata = {
  title: 'ShipFaster — SaaS Starter',
  description: 'ShipFaster — Launch your SaaS in days, not months',
  themeColor: '#6366f1',
  openGraph: {
    title: 'ShipFaster — SaaS Starter',
    description: 'ShipFaster — Launch your SaaS in days, not months',
    type: 'website',
  },
};

export const viewport = {
  width: 'device-width',
  initialScale: 1,
  themeColor: '#6366f1',
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <head>
        <style>{`*{margin:0;padding:0;box-sizing:border-box}:root{--bg:#09090b;--surface:#18181b;--surface2:#27272a;--border:#3f3f46;--text:#fafafa;--muted:#a1a1aa;--accent:#6366f1;--accent2:#8b5cf6;--accent-dim:#4f46e5;--green:#22c55e;--radius:12px;--max-w:1080px}body{background:var(--bg);color:var(--text);font-family:system-ui,-apple-system,sans-serif;line-height:1.6}a{color:var(--accent);text-decoration:none}a:hover{text-decoration:underline}.nav{display:flex;align-items:center;gap:1rem;padding:1rem 2rem;background:rgba(9,9,11,.8);backdrop-filter:blur(12px);border-bottom:1px solid var(--border);position:sticky;top:0;z-index:100}.nav-brand{font-size:1.25rem;font-weight:800;background:linear-gradient(135deg,var(--accent),var(--accent2));-webkit-background-clip:text;-webkit-text-fill-color:transparent;background-clip:text}.nav-brand:hover{text-decoration:none}.nav-links{display:flex;gap:.5rem;margin-left:auto;align-items:center}.nav-links a{color:var(--muted);padding:.5rem 1rem;border-radius:8px;transition:all .2s;font-size:.9rem;font-weight:500}.nav-links a:hover{background:var(--surface2);color:var(--text);text-decoration:none}.nav-cta{background:var(--accent);color:#fff!important;padding:.5rem 1.25rem!important;border-radius:8px;font-weight:600}.nav-cta:hover{background:var(--accent-dim);text-decoration:none}.container{max-width:var(--max-w);margin:0 auto;padding:0 2rem}.hero{text-align:center;padding:6rem 2rem 4rem;position:relative;overflow:hidden}.hero::before{content:'';position:absolute;top:-50%;left:50%;transform:translateX(-50%);width:600px;height:600px;background:radial-gradient(circle,rgba(99,102,241,.15) 0%,transparent 70%);pointer-events:none}.hero h1{font-size:3.5rem;font-weight:800;letter-spacing:-.04em;margin-bottom:1.5rem;position:relative}.hero .gradient-text{background:linear-gradient(135deg,var(--accent),var(--accent2));-webkit-background-clip:text;-webkit-text-fill-color:transparent;background-clip:text}.hero p{font-size:1.2rem;color:var(--muted);max-width:580px;margin:0 auto 2.5rem;position:relative}.hero-actions{display:flex;gap:1rem;justify-content:center;position:relative}.btn{display:inline-block;padding:.8rem 1.75rem;border-radius:10px;font-weight:600;font-size:.95rem;transition:all .2s;border:none;cursor:pointer}.btn-primary{background:var(--accent);color:#fff}.btn-primary:hover{background:var(--accent-dim);text-decoration:none;transform:translateY(-1px)}.btn-secondary{background:var(--surface);color:var(--text);border:1px solid var(--border)}.btn-secondary:hover{text-decoration:none;background:var(--surface2)}.section{padding:4rem 2rem}.section h2{font-size:2rem;font-weight:800;margin-bottom:.5rem;text-align:center}.section .subtitle{text-align:center;color:var(--muted);margin-bottom:3rem;font-size:1.1rem}.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(280px,1fr));gap:1.5rem}.card{background:var(--surface);border:1px solid var(--border);border-radius:var(--radius);padding:1.75rem;transition:all .2s}.card:hover{border-color:var(--accent);transform:translateY(-2px)}.card h3{font-size:1.1rem;font-weight:700;margin-bottom:.5rem}.card p{color:var(--muted);font-size:.95rem}.card .icon{font-size:1.75rem;margin-bottom:.75rem}.pricing{display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:1.5rem;max-width:900px;margin:0 auto}.price-card{background:var(--surface);border:1px solid var(--border);border-radius:var(--radius);padding:2rem;text-align:center}.price-card.featured{border-color:var(--accent);position:relative;box-shadow:0 0 40px rgba(99,102,241,.15)}.price-card .badge{position:absolute;top:-12px;left:50%;transform:translateX(-50%);background:var(--accent);color:#fff;padding:.25rem .75rem;border-radius:6px;font-size:.75rem;font-weight:700}.price-card h3{font-size:1.25rem;font-weight:700;margin-bottom:.5rem}.price-card .price{font-size:3rem;font-weight:800;margin:1rem 0}.price-card .price span{font-size:1rem;color:var(--muted);font-weight:400}.price-card ul{list-style:none;text-align:left;margin:1.5rem 0}.price-card li{padding:.5rem 0;color:var(--muted);font-size:.9rem}.price-card li::before{content:'✓ ';color:var(--green);font-weight:700}.price-card .btn{width:100%;text-align:center;margin-top:1rem}.testimonials{display:grid;grid-template-columns:repeat(auto-fit,minmax(300px,1fr));gap:1.5rem;max-width:900px;margin:0 auto}.testimonial{background:var(--surface);border:1px solid var(--border);border-radius:var(--radius);padding:1.75rem}.testimonial p{color:var(--text);font-style:italic;margin-bottom:1rem}.testimonial .author{display:flex;align-items:center;gap:.75rem}.testimonial .avatar{width:40px;height:40px;border-radius:50%;background:linear-gradient(135deg,var(--accent),var(--accent2));display:flex;align-items:center;justify-content:center;font-weight:700;color:#fff;font-size:.9rem}.testimonial .name{font-weight:600;font-size:.9rem}.testimonial .role{color:var(--muted);font-size:.8rem}.cta-section{text-align:center;padding:5rem 2rem;background:linear-gradient(135deg,rgba(99,102,241,.08),rgba(139,92,246,.08));border-top:1px solid var(--border);border-bottom:1px solid var(--border)}.cta-section h2{font-size:2.5rem;font-weight:800;margin-bottom:1rem}.cta-section p{color:var(--muted);margin-bottom:2rem;font-size:1.1rem}.footer{text-align:center;padding:2rem;border-top:1px solid var(--border);color:var(--muted);font-size:.85rem}.footer a{color:var(--accent)}@media(max-width:640px){.nav{flex-wrap:wrap;padding:.75rem 1rem}.nav-links{margin-left:0;flex-wrap:wrap}}.skip-link{position:absolute;left:1rem;top:-3rem;z-index:200;padding:.5rem 1rem;border-radius:8px;background:var(--accent);color:#fff}.skip-link:focus{top:1rem}`}</style>
      </head>
      <body>
        <a href="#main" className="skip-link">Skip to content</a>
        <nav className="nav" aria-label="Main">
          <a href="/" className="nav-brand">ShipFaster</a>
          <div className="nav-links">
            <a href="/#features">Features</a>
            <a href="/#pricing">Pricing</a>
            <a href="/#testimonials">Reviews</a>
            <a href="/#pricing" className="nav-cta">Get started</a>
          </div>
        </nav>
        <main id="main">{children}</main>
        <footer className="footer">
          Built with <a href="https://github.com/pledgeandgrow/pledgejs">PledgeStack</a> — secure by default
        </footer>
      </body>
    </html>
  );
}
