import type { Metadata } from 'next';
import SignInPageClient from '../../components/Auth/SignInPageClient';
import { buildWebPageJsonLd } from '../../lib/pageWebPageJsonLd';
import { HOME_OG_IMAGE } from '../../lib/siteMetaDescriptions';

const title = 'Sign in';
const description =
  'Sign in to help your investments never die. Arells is on a mission to help investments never die. We are currently in Phase One of our mission.';

export const metadata: Metadata = {
  title,
  description,
  robots: { index: true, follow: true },
  alternates: {
    canonical: '/signin',
  },
  openGraph: {
    title,
    description,
    url: '/signin',
    type: 'website',
    images: [HOME_OG_IMAGE],
  },
  twitter: {
    title,
    description,
    card: 'summary_large_image',
    images: [HOME_OG_IMAGE],
  },
};

export default function SignInPage() {
  return (
    <>
      <main>
        <div className="server-seo-summary">
          <h1>{title}</h1>
          <p>{description}</p>
        </div>
        <SignInPageClient />
      </main>
      <script
        type="application/ld+json"
        // eslint-disable-next-line react/no-danger -- JSON-LD requires raw script injection
        dangerouslySetInnerHTML={{
          __html: JSON.stringify(buildWebPageJsonLd({ title, description, path: '/signin' })),
        }}
      />
    </>
  );
}
