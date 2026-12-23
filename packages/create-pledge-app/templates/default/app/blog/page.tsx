import { formatDate, posts } from '../posts';

export const metadata = {
  title: 'Blog — My PledgeStack app',
  description: 'All posts, newest first.',
};

export default function BlogPage() {
  const newestFirst = [...posts].sort((a, b) => b.date.localeCompare(a.date));
  return (
    <div className="container stack">
      <h1>Latest posts</h1>
      {newestFirst.map((post) => (
        <article key={post.slug} className="card">
          <h2><a href={`/blog/${post.slug}`}>{post.title}</a></h2>
          <p><time dateTime={post.date}>{formatDate(post.date)}</time></p>
          <p>{post.excerpt}</p>
        </article>
      ))}
    </div>
  );
}
