import { profile, projects, skills, socials } from './content';

// Server-rendered HTML with no client JavaScript (see `hydration` in
// pledge.config.ts). Edit app/content.ts to make it yours.
export default function HomePage() {
  return (
    <div>
      <section className="hero container">
        <div className="avatar" aria-hidden="true">{profile.initials}</div>
        <h1>{profile.name}</h1>
        <p className="tagline">{profile.tagline}</p>
        <ul className="socials">
          {socials.map((s) => (
            <li key={s.label}>
              <a href={s.href} aria-label={s.label} title={s.label} rel="me">
                <span aria-hidden="true">{s.short}</span>
              </a>
            </li>
          ))}
        </ul>
      </section>

      <section className="section container" id="projects" aria-labelledby="projects-title">
        <h2 id="projects-title"><span className="num" aria-hidden="true">01.</span> Featured projects</h2>
        <div className="projects">
          {projects.map((p) => (
            <article className="project" key={p.title}>
              <div className="thumb" aria-hidden="true">{p.icon}</div>
              <div className="body">
                <h3>{p.title}</h3>
                <p>{p.summary}</p>
                <ul className="tags" aria-label="Technologies">
                  {p.tags.map((t) => <li className="tag" key={t}>{t}</li>)}
                </ul>
                <div className="links">
                  {p.links.map((l) => (
                    <a key={l.label} href={l.href} aria-label={`${l.label}: ${p.title}`}>
                      {l.label} <span aria-hidden="true">→</span>
                    </a>
                  ))}
                </div>
              </div>
            </article>
          ))}
        </div>
      </section>

      <section className="section container" id="about" aria-labelledby="about-title">
        <h2 id="about-title"><span className="num" aria-hidden="true">02.</span> About me</h2>
        <div className="about">
          <div>
            {profile.about.map((line) => <p key={line}>{line}</p>)}
          </div>
          <div>
            <h3 className="skills-title">Skills and tools</h3>
            <ul className="skills">
              {skills.map((s) => (
                <li className="skill" key={s.name}>
                  {s.name} <span className="level">{s.level}</span>
                </li>
              ))}
            </ul>
          </div>
        </div>
      </section>

      <section className="contact container" id="contact" aria-labelledby="contact-title">
        <h2 id="contact-title">Let's build something together</h2>
        <p>I'm available for freelance work and collaborations. Drop me a line.</p>
        <a href={`mailto:${profile.email}`} className="btn">Get in touch <span aria-hidden="true">→</span></a>
      </section>
    </div>
  );
}
