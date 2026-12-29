import type { MetadataRoute } from 'next';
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

  return staticPaths.map((path) => ({
    url: `${base}${path}`,
    lastModified: now,
    changeFrequency: 'daily',
    priority: path === '' ? 1 : 0.8,
  }));
}
