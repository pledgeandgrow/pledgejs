import { notFound } from 'pledgestack/server';
import { findPost, formatDate, posts } from '../../posts';
import ShareButton from './ShareButton.sprout';

export function generateStaticParams() {
  return posts.map(({ slug }) => ({ slug }));
}

// generateMetadata receives the route params directly (unlike the page component's props).
export function generateMetadata(params: { slug: string }) {
  const post = findPost(params.slug);
  if (!post) return { title: 'Post not found' };
  return {
    title: `${post.title} — PledgeBlog`,
    description: post.excerpt,
    openGraph: { title: post.title, description: post.excerpt, type: 'article' },
  };
}

export default function BlogPost({ params }: { params: { slug: string } }) {
  const post = findPost(params.slug);
  if (!post) notFound();

  return (
    <article className="container post" style={{ paddingTop: '3rem' }}>
      <a href="/blog" className="back-link"><span aria-hidden="true">←</span> Back to the blog</a>
      <h1>{post.title}</h1>
      <time className="date" dateTime={post.date}>{formatDate(post.date)}</time>
      {post.body.map((para, i) => (
        <p key={i}>{para}</p>
      ))}
      {/* The only JavaScript on this page: a sprout that grows on first interaction. */}
      <ShareButton title={post.title} grow="interaction" />
    </article>
  );
}
