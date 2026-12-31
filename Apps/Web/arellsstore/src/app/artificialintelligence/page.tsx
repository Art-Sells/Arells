import type { Metadata } from 'next';
import GuestLandingCopyright from '../../components/GuestLandingCopyright';
import styles from './page.module.css';
import { HOME_OG_IMAGE } from '../../lib/siteMetaDescriptions';

const title = 'Artificial Intelligence: Season One';
const description = 'Watch Artificial Intelligence: Season One by Arells on YouTube and X.';

export const metadata: Metadata = {
  title,
  description,
  robots: { index: true, follow: true },
  alternates: { canonical: '/artificialintelligence' },
  openGraph: {
    title,
    description,
    url: '/artificialintelligence',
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

const WATCH_LINKS = [
  {
    name: 'YouTube',
    href: 'https://www.youtube.com/@ArellsInc',
    path: 'M23.5 6.19a3.02 3.02 0 0 0-2.12-2.14C19.5 3.55 12 3.55 12 3.55s-7.5 0-9.38.5A3.02 3.02 0 0 0 .5 6.19 31.5 31.5 0 0 0 0 12a31.5 31.5 0 0 0 .5 5.81 3.02 3.02 0 0 0 2.12 2.14c1.88.5 9.38.5 9.38.5s7.5 0 9.38-.5a3.02 3.02 0 0 0 2.12-2.14A31.5 31.5 0 0 0 24 12a31.5 31.5 0 0 0-.5-5.81ZM9.55 15.57V8.43L15.82 12Z',
  },
  {
    name: 'X',
    href: 'https://x.com/arellsinc',
    path: 'M18.24 2.25h3.31l-7.23 8.26 8.5 11.24h-6.65l-5.22-6.82-5.96 6.82H1.68l7.73-8.84L1.25 2.25h6.83l4.71 6.23Zm-1.16 17.52h1.83L7.08 4.13H5.12Z',
  },
];

export default function ArtificialIntelligencePage() {
  return (
    <main className={styles.page}>
      <section className={`${styles.show} home-guest-mount-slide`} aria-labelledby="ai-title">
        <h1 id="ai-title" className={styles.title}>Artificial Intelligence</h1>
        <section className={styles.box} aria-labelledby="ai-season">
          <h2 id="ai-season" className={styles.season}>Season One</h2>
          <section className={styles.box} aria-labelledby="ai-watch">
            <h3 id="ai-watch" className={styles.watch}>Watch On</h3>
            <div className={styles.links}>
              {WATCH_LINKS.map(({ name, href, path }) => (
                <a key={name} className={styles.link} href={href} target="_blank" rel="noopener noreferrer"
                  aria-label={`Watch on ${name} (opens in a new tab)`}>
                  <svg viewBox="0 0 24 24" aria-hidden="true"><path fillRule="evenodd" d={path} /></svg>
                </a>
              ))}
            </div>
          </section>
        </section>
      </section>
      <GuestLandingCopyright variant="home" className="home-guest-mount-slide home-guest-mount-slide--copyright" />
    </main>
  );
}
