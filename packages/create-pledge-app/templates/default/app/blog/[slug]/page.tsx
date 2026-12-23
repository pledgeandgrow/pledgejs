import { notFound } from 'pledgestack/server';
import { findPost, formatDate, posts } from '../../posts';

// Plain server-rendered page: no client JS, so it can call notFound() from pledgestack/server.
export const hydration = 'none';

/** `pledge build` writes one finished page per post. */
export function generateStaticParams() {
  return posts.map(({ slug }) => ({ slug }));
}

// generateMetadata receives the route params directly (unlike the page component's props).
export function generateMetadata(params: { slug: string }) {
  const post = findPost(params.slug);
  if (!post) return { title: 'Post not found — My PledgeStack app' };
  return {
    title: `${post.title} — My PledgeStack app`,
    description: post.excerpt,
    openGraph: { title: post.title, description: post.excerpt, type: 'article', article: { publishedTime: post.date } },
  };
}

export default function BlogPostPage({ params }: { params: { slug: string } }) {
  const post = findPost(params.slug);
  if (!post) notFound();

  return (
    <article className="container stack">
      <a href="/blog">All posts</a>
      <h1>{post.title}</h1>
      <p className="muted"><time dateTime={post.date}>{formatDate(post.date)}</time></p>
      <p>{post.body}</p>
    </article>
  );
}
