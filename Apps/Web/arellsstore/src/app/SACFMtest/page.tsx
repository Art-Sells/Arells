import type { Metadata } from 'next';
import { sacfmDialogueCues, sacfmPictureScale, sacfmTitleCards } from '../../lib/sacfmPlayback';
import { readSacfmProfileDetails, readSacfmVideos } from '../../lib/server/sacfm';
import ConversationPlayer from './ConversationPlayer';
import styles from './page.module.css';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export const metadata: Metadata = {
  title: 'SACFM test',
  robots: { index: false, follow: false },
};

export default async function SacfmTestPage() {
  const videos = await readSacfmVideos();
  const entries = await Promise.all(videos.map(async (video) => ({ video, profiles: await readSacfmProfileDetails(video) })));
  const now = Date.now();
  return (
    <main className={styles.page}>
      {entries.length === 0 && <p className={styles.empty}>No videos yet.</p>}
      {entries.map(({ video: { id, poster, responder, videoUrl, qualityUrls, revision, dialogueCues, finishing }, profiles }) => (
        <article key={id} className={styles.card}>
          <ConversationPlayer key={revision} videoUrl={videoUrl} qualityUrls={qualityUrls} pictureScale={sacfmPictureScale(id, revision)}
            poster={{ ...poster, changePercent: profiles.poster.changePercent }}
            responder={{ ...responder, changePercent: profiles.responder.changePercent }}
            postedAt={profiles.poster.createdAt} now={now} cues={sacfmDialogueCues(id, revision, dialogueCues)}
            titles={sacfmTitleCards(finishing?.titleCards, revision)}
          />
        </article>
      ))}
    </main>
  );
}
