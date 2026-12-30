import type { Metadata } from 'next';
import ForgotPasswordPageClient from '../../components/Auth/ForgotPasswordPageClient';
import { HOME_OG_IMAGE } from '../../lib/siteMetaDescriptions';

export const metadata: Metadata = {
  title: 'Forgot Password',
  description: 'Request a password reset for your account.',
  robots: { index: false, follow: true },
  alternates: {
    canonical: '/forgot-password',
  },
  openGraph: {
    title: 'Forgot Password',
    description: 'Request a password reset for your account.',
    url: '/forgot-password',
    type: 'website',
    images: [HOME_OG_IMAGE],
  },
  twitter: {
    title: 'Forgot Password',
    description: 'Request a password reset for your account.',
    card: 'summary_large_image',
    images: [HOME_OG_IMAGE],
  },
};

export default function ForgotPasswordPage() {
  return <ForgotPasswordPageClient />;
}
