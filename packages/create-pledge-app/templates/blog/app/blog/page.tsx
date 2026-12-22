import { formatDate, posts } from '../posts';

export const metadata = { title: 'Blog — PledgeBlog', description: 'Every post, newest first.' };

export default function BlogList() {
  const newestFirst = [...posts].sort((a, b) => b.date.localeCompare(a.date));
  return (
    <div className="container">
      <section style={{ paddingTop: '3rem' }}>
        <span className="badge">Blog</span>
        <h1 style={{ fontSize: '2.5rem', marginBottom: '2rem' }}>Latest posts</h1>
        {newestFirst.map((post) => (
          <article key={post.slug}>
            <a href={`/blog/${post.slug}`} className="post-card">
              <h2>{post.title}</h2>
              <time className="date" dateTime={post.date}>{formatDate(post.date)}</time>
              <p className="excerpt">{post.excerpt}</p>
            </a>
          </article>
        ))}
      </section>
    </div>
  );
}
