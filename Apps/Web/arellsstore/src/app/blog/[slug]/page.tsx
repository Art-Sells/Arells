import type { Metadata } from 'next';
import Image from 'next/image';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import GuestLandingCopyright from '../../../components/GuestLandingCopyright';
import {
  BLOG_IMAGE_SIZE, BLOG_POSTS, blogImagePath, blogPostPath, formatBlogDate, getBlogPost, type BlogPost,
} from '../../../content/blog';
import { pageCanonicalUrl } from '../../../lib/pageWebPageJsonLd';
import { getSiteMetadataBase } from '../../../lib/siteMetadataBase';
import TopOnReload from '../TopOnReload';
import styles from '../blog.module.css';

type Props = { params: { slug: string } };

const SNEAK_PEEK_URL = 'https://www.youtube.com/watch?v=kIwGj-QG9cc';

export const dynamicParams = false;

export function generateStaticParams() {
  return BLOG_POSTS.map(({ slug }) => ({ slug }));
}

export function generateMetadata({ params }: Props): Metadata {
  const post = getBlogPost(params.slug);
  if (!post) return {};
  const { title, description } = post;
  const url = blogPostPath(post);
  const images = [{ url: blogImagePath(post), ...BLOG_IMAGE_SIZE, alt: post.imageAlt }];
  return {
    title,
    description,
    authors: [{ name: 'Arells' }],
    robots: { index: true, follow: true, 'max-image-preview': 'large' },
    alternates: { canonical: url },
    openGraph: { type: 'article', title, description, url, images, siteName: 'Arells', publishedTime: post.date },
    twitter: { card: 'summary_large_image', title, description, images },
  };
}

/** Article details for search, including the publish date. */
function blogPostJsonLd(post: BlogPost) {
  const url = pageCanonicalUrl(blogPostPath(post));
  const { origin } = getSiteMetadataBase();
  return {
    '@context': 'https://schema.org',
    '@type': 'BlogPosting',
    '@id': `${url}#article`,
    mainEntityOfPage: url,
    url,
    headline: post.title,
    description: post.description,
    image: pageCanonicalUrl(blogImagePath(post)),
    datePublished: post.date,
    dateModified: post.date,
    inLanguage: 'en-US',
    author: { '@type': 'Organization', '@id': `${origin}/#organization`, name: 'Arells', url: origin },
    publisher: { '@id': `${origin}/#organization` },
    isPartOf: { '@id': `${origin}/#website` },
  };
}

export default function BlogPostPage({ params }: Props) {
  const post = getBlogPost(params.slug);
  if (!post) notFound();
  const { Body } = post;
  return (
    <div className={styles.page}>
      <TopOnReload />
      <Link href="/" className={`${styles.icon} page-slide-in`} aria-label="Arells home" />
      <main className={`${styles.content} page-slide-in`}>
        <article>
          <Image
            src={blogImagePath(post)}
            alt={post.imageAlt}
            {...BLOG_IMAGE_SIZE}
            className={styles.hero}
            priority
            unoptimized
          />
          <header className={styles.postHeader}>
            <h1 className={styles.postTitle}>{post.title}</h1>
            <p className={styles.date}>
              By Arells · <time dateTime={post.date}>{formatBlogDate(post.date)}</time>
            </p>
          </header>
          <div className={styles.body}>
            <Body />
          </div>
          <div className={styles.actions}>
            <a href={SNEAK_PEEK_URL} target="_blank" rel="noopener noreferrer" className={styles.action}>
              Watch the Season One sneak peek
            </a>
            <Link href="/" className={styles.action}>Meet the AI agents</Link>
          </div>
          <p className={styles.disclaimer}>For information only. Not investment advice.</p>
        </article>
        <Link href="/blog" className={`asset-range-button myinv-range-button about-cta-button ${styles.morePosts}`}>
          View More Blog Posts
        </Link>
      </main>
      <GuestLandingCopyright variant="home" className="page-slide-in" />
      <script
        type="application/ld+json"
        // eslint-disable-next-line react/no-danger -- JSON-LD requires raw script injection
        dangerouslySetInnerHTML={{ __html: JSON.stringify(blogPostJsonLd(post)) }}
      />
    </div>
  );
}
