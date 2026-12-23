import { posts } from './posts.ts';

/** The items of /rss.xml, /atom.xml and /feed.json; their title is in pledge.config.ts. */
export default function feed() {
  return posts.map((post) => ({ title: post.title, description: post.excerpt, link: `/blog/${post.slug}`, pubDate: post.date }));
}
