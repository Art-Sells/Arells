import type { Metadata } from 'next';
import PrivacyPageClient from './PrivacyPageClient';
import { HOME_OG_IMAGE } from '../../lib/siteMetaDescriptions';

const description =
  'Privacy Policy for Arells — how we collect, use, and protect your information.';

export const metadata: Metadata = {
  title: 'Privacy Policy',
  description,
  robots: { index: false, follow: true },
  alternates: {
    canonical: '/privacy',
  },
  openGraph: {
    title: 'Privacy Policy',
    description,
    url: '/privacy',
    type: 'website',
    images: [HOME_OG_IMAGE],
  },
  twitter: {
    title: 'Privacy Policy',
    description,
    card: 'summary_large_image',
    images: [HOME_OG_IMAGE],
  },
};

const PrivacyPage = () => {
  return <PrivacyPageClient />;
};

export default PrivacyPage;
