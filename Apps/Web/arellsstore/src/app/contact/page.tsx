import type { Metadata } from 'next';
import ContactPageClient from './ContactPageClient';
import { HOME_OG_IMAGE } from '../../lib/siteMetaDescriptions';

const description = 'Contact Arells — questions or concerns about the platform.';

export const metadata: Metadata = {
  title: 'Contact',
  description,
  robots: { index: false, follow: true },
  alternates: {
    canonical: '/contact',
  },
  openGraph: {
    title: 'Contact',
    description,
    url: '/contact',
    type: 'website',
    images: [HOME_OG_IMAGE],
  },
  twitter: {
    title: 'Contact',
    description,
    card: 'summary_large_image',
    images: [HOME_OG_IMAGE],
  },
};

const ContactPage = () => {
  return <ContactPageClient />;
};

export default ContactPage;
