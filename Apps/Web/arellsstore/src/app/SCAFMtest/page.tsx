import type { Metadata } from 'next';
import { Avatar, NameLink } from '../../components/Home/LiveAgentFeed';
import { readScafmVideos } from '../../lib/server/scafm';
import styles from './page.module.css';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export const metadata: Metadata = {
  title: 'SCAFM test',
  robots: { index: false, follow: false },
};

export default async function ScafmTestPage() {
  const videos = await readScafmVideos();
  return (
    <main className={styles.page}>
      {videos.length === 0 && <p className={styles.empty}>No videos yet.</p>}
      {videos.map(({ id, poster, responder, videoUrl }) => (
        <article key={id} className={styles.card}>
          {[poster, responder].map((author) => (
            <div key={author.handle} className={styles.person}>
              <Avatar author={author} size={48} />
              <strong><NameLink author={author} /></strong>
            </div>
          ))}
          {/* #t shows the first frame instead of a blank box before playing on iPhones. */}
          <video className={styles.video} src={`${videoUrl}#t=0.1`} controls playsInline preload="metadata"
            aria-label={`${poster.name} and ${responder.name} talking`} />
        </article>
      ))}
    </main>
  );
}
