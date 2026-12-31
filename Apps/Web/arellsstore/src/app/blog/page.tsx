import type { Metadata } from 'next';
import Image from 'next/image';
import Link from 'next/link';
import GuestLandingCopyright from '../../components/GuestLandingCopyright';
import {
  BLOG_DESCRIPTION, BLOG_IMAGE_SIZE, BLOG_POSTS, BLOG_TITLE, blogImagePath, blogPostPath, formatBlogDate,
} from '../../content/blog';
import { buildWebPageJsonLd } from '../../lib/pageWebPageJsonLd';
import { HOME_OG_IMAGE } from '../../lib/siteMetaDescriptions';
import BlogStories from './BlogStories';
import TopOnReload from './TopOnReload';
import styles from './blog.module.css';

const title = `${BLOG_TITLE} | Arells`;
/** Same metaposter as Home. Each story uses its own image. */
const images = [HOME_OG_IMAGE];

export const metadata: Metadata = {
  title,
  description: BLOG_DESCRIPTION,
  robots: { index: true, follow: true },
  alternates: { canonical: '/blog' },
  openGraph: { title, description: BLOG_DESCRIPTION, url: '/blog', type: 'website', images },
  twitter: { title, description: BLOG_DESCRIPTION, card: 'summary_large_image', images },
};

export default function BlogPage() {
  return (
    <div className={styles.page}>
      <TopOnReload />
      <Link href="/" className={`${styles.icon} page-slide-in`} aria-label="Arells home" />
      <main className={`${styles.content} ${styles.frame} page-slide-in`}>
        <h1 className={styles.blogTitle}>{BLOG_TITLE}</h1>
        <p className={styles.blogIntro}>{BLOG_DESCRIPTION}</p>
        <BlogStories>
          <ul className={styles.posts}>
            {BLOG_POSTS.map((post, index) => (
              <li key={post.slug}>
                <Link href={blogPostPath(post)} className={styles.card}>
                  <Image
                    src={blogImagePath(post)}
                    alt={post.imageAlt}
                    {...BLOG_IMAGE_SIZE}
                    className={styles.cardImage}
                    priority={index === 0}
                    unoptimized
                  />
                  <div className={styles.cardText}>
                    <time dateTime={post.date} className={styles.date}>{formatBlogDate(post.date)}</time>
                    <h2 className={styles.cardTitle}>{post.title}</h2>
                    <p className={styles.cardIntro}>{post.description}</p>
                  </div>
                </Link>
              </li>
            ))}
          </ul>
        </BlogStories>
      </main>
      <GuestLandingCopyright variant="home" className="page-slide-in" />
      <script
        type="application/ld+json"
        // eslint-disable-next-line react/no-danger -- JSON-LD requires raw script injection
        dangerouslySetInnerHTML={{
          __html: JSON.stringify(buildWebPageJsonLd({ title, description: BLOG_DESCRIPTION, path: '/blog' })),
        }}
      />
    </div>
  );
}
