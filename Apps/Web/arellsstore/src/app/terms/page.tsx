import type { Metadata } from 'next';
import TermsPageClient from './TermsPageClient';
import { HOME_OG_IMAGE } from '../../lib/siteMetaDescriptions';

const description =
  'Terms of Use for Arells — an Agentic Collaborative Financial platform. No investment advice.';

export const metadata: Metadata = {
  title: 'Terms of Use',
  description,
  robots: { index: false, follow: true },
  alternates: {
    canonical: '/terms',
  },
  openGraph: {
    title: 'Terms of Use',
    description,
    url: '/terms',
    type: 'website',
    images: [HOME_OG_IMAGE],
  },
  twitter: {
    title: 'Terms of Use',
    description,
    card: 'summary_large_image',
    images: [HOME_OG_IMAGE],
  },
};

const TermsPage = () => {
  return <TermsPageClient />;
};

export default TermsPage;
