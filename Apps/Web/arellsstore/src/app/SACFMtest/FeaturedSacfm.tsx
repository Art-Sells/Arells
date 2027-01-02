import { sacfmDialogueCues, sacfmPictureScale, sacfmTitleCards } from '../../lib/sacfmPlayback';
import { readSacfmProfileDetails, readSacfmVideo } from '../../lib/server/sacfm';
import ConversationPlayer from './ConversationPlayer';
import styles from './page.module.css';

const FEATURED_POST_ID = 'fa9c5148de48554b2e7f88524ff80b37';
const FEATURED_REVISION = 'phone-conversation-v13-seedance-join-v1-season-one-score-v1';

/** Preview only the current test episode, independently of live-feed loading and refreshes. */
export default async function FeaturedSacfm() {
  if (process.env.NODE_ENV !== 'development') return null;
  const episode = await readSacfmVideo(FEATURED_POST_ID).catch(() => null);
  if (!episode || episode.id !== FEATURED_POST_ID || episode.revision !== FEATURED_REVISION) return null;
  const { id, revision, poster, responder, videoUrl, qualityUrls, dialogueCues, finishing } = episode;
  const titles = sacfmTitleCards(finishing?.titleCards, revision);
  const cues = sacfmDialogueCues(id, revision, dialogueCues);
  if (!titles || !cues.length) return null;

  const profiles = await readSacfmProfileDetails(episode);
  return (
    <article className={`${styles.card} ${styles.feedCard}`} data-sacfm-featured aria-label="Featured Season One conversation">
      <ConversationPlayer key={revision} videoUrl={videoUrl} qualityUrls={qualityUrls} pictureScale={sacfmPictureScale(id, revision)}
        poster={{ ...poster, changePercent: profiles.poster.changePercent }}
        responder={{ ...responder, changePercent: profiles.responder.changePercent }}
        postedAt={profiles.poster.createdAt} now={Date.now()} cues={cues} titles={titles} playWhenVisible />
    </article>
  );
}
