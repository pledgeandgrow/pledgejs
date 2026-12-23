import { profile, projects, skills, socials } from './content';

export const metadata = {
  title: `${profile.name} — ${profile.jobTitle}`,
  description: profile.tagline,
  // Lets search engines connect this page with your profiles elsewhere.
  structuredData: {
    '@type': 'Person',
    name: profile.name,
    jobTitle: profile.jobTitle,
    sameAs: socials.map((s) => s.href),
  },
};

// Server-rendered HTML with no client JavaScript (see `hydration` in
// pledge.config.ts). Edit app/content.ts to make it yours.
export default function HomePage() {
  return (
    <>
      <section className="hero container">
        <div className="avatar" aria-hidden="true">{profile.initials}</div>
        <h1>{profile.name}</h1>
        <p className="muted">{profile.tagline}</p>
        <ul className="socials">
          {socials.map((s) => <li key={s.label}><a href={s.href} rel="me" className="button">{s.label}</a></li>)}
          <li><a href="#contact" className="button primary">Contact me</a></li>
        </ul>
      </section>

      <section className="section container" id="projects" aria-labelledby="projects-title">
        <h2 id="projects-title">Projects</h2>
        <div className="projects">
          {projects.map((p) => (
            <article className="project" key={p.title}>
              <h3>{p.title}</h3>
              <p>{p.summary}</p>
              <ul className="tags" aria-label="Technologies">
                {p.tags.map((t) => <li key={t}>{t}</li>)}
              </ul>
              <div className="links">
                {p.links.map((l) => <a key={l.label} href={l.href} aria-label={`${l.label}: ${p.title}`}>{l.label}</a>)}
              </div>
            </article>
          ))}
        </div>
      </section>

      <section className="section container" id="about" aria-labelledby="about-title">
        <h2 id="about-title">About me</h2>
        <div className="about">
          <div>{profile.about.map((line) => <p key={line}>{line}</p>)}</div>
          <div>
            <h3>Skills and tools</h3>
            <ul className="tags">{skills.map((s) => <li key={s}>{s}</li>)}</ul>
          </div>
        </div>
      </section>

      <section className="section container" id="contact" aria-labelledby="contact-title">
        <h2 id="contact-title">Contact</h2>
        <p>{profile.contact}</p>
        <p><a href={`mailto:${profile.email}`} className="button primary">{profile.email}</a></p>
      </section>
    </>
  );
}
