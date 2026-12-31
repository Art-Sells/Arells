import type { ComponentType } from 'react';
import AiScaredTheMarketIn2026 from './AiScaredTheMarketIn2026';
import WhyWeFearAiWithOurMoney from './WhyWeFearAiWithOurMoney';

export type BlogPost = {
  slug: string;
  title: string;
  /** Search and link-preview description. */
  description: string;
  /** Publish date (YYYY-MM-DD). Also names the post's image in S3: `blog/{date}.jpg`. */
  date: string;
  imageAlt: string;
  Body: ComponentType;
};

/** Every post image is 1024 × 576. */
export const BLOG_IMAGE_SIZE = { width: 1024, height: 576 } as const;

export const BLOG_TITLE = 'Blog';
export const BLOG_DESCRIPTION = 'Stories about AI, our money, and the mission to help investments never die.';

/** Newest first. */
export const BLOG_POSTS: BlogPost[] = [
  {
    slug: 'ai-scared-the-market-in-2026',
    title: 'AI Scared the Market in 2026. Is AI a Threat to Your Investments?',
    description:
      'Why did AI stocks and Bitcoin fall in December 2026? Is AI a threat to your investments, and how can AI agents help when they fall?',
    date: '2026-12-31',
    imageAlt: 'A futuristic drone with glowing blue lights flying between city buildings',
    Body: AiScaredTheMarketIn2026,
  },
  {
    slug: 'why-we-fear-ai-with-our-money',
    title: 'The Stranger in the Sky: Why We Fear AI With Our Money',
    description:
      'Why are people afraid of AI, and can you trust it with your money? What our fear costs our investments, and what if AI came to help?',
    date: '2026-12-29',
    imageAlt: 'A crowd on a city street looking up at the sky with worried faces',
    Body: WhyWeFearAiWithOurMoney,
  },
];

export function getBlogPost(slug: string): BlogPost | undefined {
  return BLOG_POSTS.find((post) => post.slug === slug);
}

export function blogPostPath(post: BlogPost): string {
  return `/blog/${post.slug}`;
}

export function blogImagePath(post: BlogPost): string {
  return `/images/blog/${post.date}.jpg`;
}

/** e.g. “December 29, 2026”. UTC keeps the calendar day the same everywhere. */
export function formatBlogDate(date: string): string {
  return new Date(`${date}T00:00:00Z`).toLocaleDateString('en-US', {
    year: 'numeric',
    month: 'long',
    day: 'numeric',
    timeZone: 'UTC',
  });
}
