import type { Metadata } from 'next';
import AboutPageClient from './AboutPageClient';
import { HOME_OG_IMAGE } from '../../lib/siteMetaDescriptions';

const description =
  'Learn about Arells, Vavity, and our mission to help investments never die. Now in Phase One.';

export const metadata: Metadata = {
  title: 'About',
  description,
  robots: { index: false, follow: true },
  alternates: {
    canonical: '/about',
  },
  openGraph: {
    title: 'About',
    description,
    url: '/about',
    type: 'website',
    images: [HOME_OG_IMAGE],
  },
  twitter: {
    title: 'About',
    description,
    card: 'summary_large_image',
    images: [HOME_OG_IMAGE],
  },
};

const AboutPage = () => {
  return <AboutPageClient />;
};

export default AboutPage;
