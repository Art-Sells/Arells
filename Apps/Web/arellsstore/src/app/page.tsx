
// Change below link after test

import Index from '../components/Index';
import React from 'react';
import type { Metadata } from 'next';
import { buildWebPageJsonLd } from '../lib/pageWebPageJsonLd';
import { HOME_OG_IMAGE } from '../lib/siteMetaDescriptions';

const title = 'Arells';
const description =
  'AI helps your investments never die. Arells is on a mission to help investments never die. We are currently in Phase One of our mission.';

export const metadata: Metadata = {
  title,
  description,
  robots: { index: true, follow: true },
  alternates: {
    canonical: '/',
  },
  openGraph: {
    title,
    description,
    url: "/",
    type: "website",
    images: [HOME_OG_IMAGE]
  },
  twitter: {
    title,
    description,
    card: "summary_large_image",
    images: [HOME_OG_IMAGE]
  }
};

const Home = async () => {
  return (
    <div id="overlayy">
      <main>
        {/* data-nosnippet: Google joined this hidden copy with the visible slogan, so results said it twice. */}
        <div className="server-seo-summary" data-nosnippet="">
          <h1>{title}</h1>
          <p>{description}</p>
        </div>
        <Index />
      </main>
      <script
        type="application/ld+json"
        // eslint-disable-next-line react/no-danger -- JSON-LD requires raw script injection
        dangerouslySetInnerHTML={{
          __html: JSON.stringify(buildWebPageJsonLd({ title, description, path: '/' })),
        }}
      />
    </div>
  );
};

export default Home;
