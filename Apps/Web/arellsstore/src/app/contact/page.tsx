import type { Metadata } from 'next';
import ContactPageClient from './ContactPageClient';

const generalBanner = '/images/banners/ArellsGeneralBannerOfficial.jpg';

const description = 'Contact Arells — questions or concerns about the platform.';

export const metadata: Metadata = {
  title: 'Contact',
  description,
  robots: { index: true, follow: true },
  alternates: {
    canonical: '/contact',
  },
  openGraph: {
    title: 'Contact',
    description,
    url: '/contact',
    type: 'website',
    images: [{ url: generalBanner }],
  },
  twitter: {
    title: 'Contact',
    description,
    card: 'summary_large_image',
    images: [{ url: generalBanner }],
  },
};

const ContactPage = () => {
  return <ContactPageClient />;
};

export default ContactPage;
