import { formatDate, newestFirst } from '../posts';

export const metadata = { title: 'Blog — PledgeBlog', description: 'Every post, newest first.' };

export default function BlogList() {
  return (
    <div className="container stack">
      <h1>All posts</h1>
      {newestFirst().map((post) => (
        <article key={post.slug}>
          <a href={`/blog/${post.slug}`} className="post-card">
            <h2>{post.title}</h2>
            <time className="date" dateTime={post.date}>{formatDate(post.date)}</time>
            <p className="excerpt">{post.excerpt}</p>
          </a>
        </article>
      ))}
    </div>
  );
}
