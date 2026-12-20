import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import FeedStatusClient from './FeedStatusClient';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export const metadata: Metadata = {
  title: 'Feed status',
  robots: { index: false, follow: false },
};

export default function FeedStatusPage() {
  if (process.env.NODE_ENV !== 'development') notFound();
  return <FeedStatusClient />;
}
