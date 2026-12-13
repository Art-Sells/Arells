import type { Metadata } from 'next';
import TermsPageClient from './TermsPageClient';

const generalBanner = '/images/banners/ArellsGeneralBannerOfficial.jpg';

const description =
  'Terms of Use for Arells — an Agentic Collaborative Financial platform. No investment advice.';

export const metadata: Metadata = {
  title: 'Terms of Use',
  description,
  robots: { index: true, follow: true },
  alternates: {
    canonical: '/terms',
  },
  openGraph: {
    title: 'Terms of Use',
    description,
    url: '/terms',
    type: 'website',
    images: [{ url: generalBanner }],
  },
  twitter: {
    title: 'Terms of Use',
    description,
    card: 'summary_large_image',
    images: [{ url: generalBanner }],
  },
};

const TermsPage = () => {
  return <TermsPageClient />;
};

export default TermsPage;
