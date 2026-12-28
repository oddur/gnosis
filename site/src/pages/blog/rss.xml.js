// The blog's RSS feed at /blog/rss.xml: each post's title, summary, date and link, newest first.
// A .js file, so the repository's root `tsc` (which includes every .ts file) does not try to resolve astro:content.
import rss from '@astrojs/rss';
import { getCollection } from 'astro:content';
import { newestFirst } from '../../lib/blog';

/** @param {import('astro').APIContext} context */
export async function GET(context) {
  const posts = newestFirst(await getCollection('blog'));
  return rss({
    title: 'Gnosis blog',
    description: 'What’s new in Gnosis, and why it works the way it does.',
    site: context.site ?? 'https://gnosis.to',
    items: posts.map((post) => ({
      title: post.data.title,
      description: post.data.description,
      pubDate: post.data.date,
      link: `/blog/${post.id}/`,
    })),
  });
}
