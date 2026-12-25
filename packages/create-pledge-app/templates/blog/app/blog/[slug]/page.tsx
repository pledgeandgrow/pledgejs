import type { PageInputProps } from 'pledgestack';
import { notFound } from 'pledgestack/server';
import { findPost, formatDate, neighbours, posts } from '../../posts';
import { site } from '../../site';
import ShareButton from './ShareButton.sprout';

export function generateStaticParams() {
  return posts.map(({ slug }) => ({ slug }));
}

// The address must name a post, or the visitor gets the 404 page: the page never sees another slug.
const isPost = (v: unknown): v is { slug: string } => posts.some((post) => post.slug === (v as { slug?: unknown }).slug);
export const input = { params: isPost };

// generateMetadata receives the route params directly (unlike the page component's props).
export function generateMetadata(params: { slug: string }) {
  const post = findPost(params.slug);
  if (!post) return { title: 'Post not found' };
  return {
    title: `${post.title} — ${site.name}`,
    description: post.excerpt,
    openGraph: { title: post.title, description: post.excerpt, type: 'article', article: { publishedTime: post.date } },
    // What search engines read: title, date and author of the article.
    structuredData: {
      '@type': 'BlogPosting',
      headline: post.title,
      description: post.excerpt,
      datePublished: post.date,
      author: { '@type': 'Person', name: site.author },
    },
  };
}

/** Text between backticks becomes code. For links and pictures, use Markdown files instead. */
function Paragraph({ text }: { text: string }) {
  return <p>{text.split(/`([^`]+)`/).map((part, i) => (i % 2 ? <code key={i}>{part}</code> : part))}</p>;
}

export default function BlogPost({ params }: PageInputProps<typeof input>) {
  const post = findPost(params.slug);
  if (!post) notFound();
  const { newer, older } = neighbours(post.slug);

  return (
    <article className="container post stack">
      <a href="/blog">All posts</a>
      <h1>{post.title}</h1>
      <time className="date" dateTime={post.date}>{formatDate(post.date)}</time>
      {post.body.map((text, i) => <Paragraph key={i} text={text} />)}
      {/* The only JavaScript on this page: a sprout that grows on first interaction. */}
      <ShareButton title={post.title} grow="interaction" />
      <nav className="more" aria-label="More posts">
        {older && <a rel="prev" href={`/blog/${older.slug}`}>Older: {older.title}</a>}
        {newer && <a rel="next" href={`/blog/${newer.slug}`}>Newer: {newer.title}</a>}
      </nav>
    </article>
  );
}
