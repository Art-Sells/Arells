import type { MetadataRoute } from 'next';
import { BLOG_POSTS, blogPostPath } from '../content/blog';
import { getSiteMetadataBase } from '../lib/siteMetadataBase';

export default function sitemap(): MetadataRoute.Sitemap {
  const base = getSiteMetadataBase().origin;
  const now = new Date();

  const staticPaths = [
    '',
    '/signin',
    '/signup',
    '/about',
    '/artificialintelligence',
    '/privacy',
    '/terms',
    '/contact',
    '/vavity',
  ];

  return [
    ...staticPaths.map((path) => ({
      url: `${base}${path}`,
      lastModified: now,
      changeFrequency: 'daily' as const,
      priority: path === '' ? 1 : 0.8,
    })),
    {
      url: `${base}/blog`,
      lastModified: BLOG_POSTS[0].date,
      changeFrequency: 'weekly' as const,
      priority: 0.8,
    },
    ...BLOG_POSTS.map((post) => ({
      url: `${base}${blogPostPath(post)}`,
      lastModified: post.date,
      changeFrequency: 'monthly' as const,
      priority: 0.8,
    })),
  ];
}
