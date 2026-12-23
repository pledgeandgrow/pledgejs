import { formatDate, newestFirst } from './posts';
import { site } from './site';

export const metadata = { title: `Home — ${site.name}`, description: site.description };

export default function HomePage() {
  return (
    <div className="container stack">
      <section className="hero">
        <h1>{site.name}</h1>
        <p className="muted">{site.description}</p>
      </section>
      <h2>Latest posts</h2>
      {newestFirst().slice(0, 3).map((post) => (
        <article key={post.slug}>
          <a href={`/blog/${post.slug}`} className="post-card">
            <h3>{post.title}</h3>
            <time className="date" dateTime={post.date}>{formatDate(post.date)}</time>
            <p className="excerpt">{post.excerpt}</p>
          </a>
        </article>
      ))}
      <a href="/blog" className="button">All posts</a>
    </div>
  );
}
