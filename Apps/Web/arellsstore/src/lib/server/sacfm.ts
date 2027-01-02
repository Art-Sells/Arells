import type { FeedAuthor, FeedPerformance } from '../agentFeed';
import type { DialogueCue, TitleCards } from '../sacfmPlayback';
import { getServerS3, getServerS3SignedGetUrl, isMissingS3Object } from './awsS3';
import { readPublicSavedThread } from './publicPortfolioFeedStore';
import { s3BucketNameOrThrow } from './s3Bucket';

/** One folder per post: `ACF/SACFM/<post id>/video.mp4` and `conversation.json`. */
export const SACFM_PREFIX = 'ACF/SACFM/';
const POST_ID = /^[a-f0-9]{32}$/;
const MAX_CONVERSATIONS = 20;

export type SacfmConversation = {
  id: string;
  createdAt: string;
  poster: FeedAuthor;
  responder: FeedAuthor;
  setting: string;
  lines: { handle: string; text: string }[];
  costCents: number;
  revision?: string;
  dialogueCues?: readonly DialogueCue[];
  finishing?: { titleCards?: TitleCards; audioMix?: string };
};
export type SacfmVideo = SacfmConversation & { videoUrl: string; qualityUrls?: { 240: string; 480: string } };

export function sacfmKey(id: string, file: 'video.mp4' | 'conversation.json' | 'playback.json' | `playback/${string}/${240 | 480}p.mp4`): string {
  if (!POST_ID.test(id)) throw new Error('Invalid SACFM post id');
  return `${SACFM_PREFIX}${id}/${file}`;
}

/** Use the timestamps and returns from the original post and reply. */
export async function readSacfmProfileDetails({ id, poster, responder, createdAt }: Pick<SacfmConversation, 'id' | 'poster' | 'responder' | 'createdAt'>) {
  // SACFM videos are shared across environments, including ones sourced from the published feed.
  const thread = await readPublicSavedThread(id, Date.now() + 3_000, { fallbackToPublished: true }).catch(() => null);
  if (!thread || thread.handle !== poster.handle) {
    return { poster: { createdAt, changePercent: null }, responder: { createdAt: null, changePercent: null } };
  }
  const hasReturn = (value: FeedPerformance | undefined): value is FeedPerformance =>
    value != null && Number.isFinite(value.changePercent);
  const replies = thread.replies.filter((reply) => reply.handle === responder.handle);
  const reply = replies.find((reply) => hasReturn(reply.performance)) ?? replies[0];
  return {
    poster: { createdAt: thread.createdAt, changePercent: hasReturn(thread.performance) ? thread.performance.changePercent : null },
    responder: {
      createdAt: reply ? reply.createdAt ?? thread.createdAt : null,
      changePercent: hasReturn(reply?.performance) ? reply.performance.changePercent : null,
    },
  };
}

/** Read the published copy for a specific post, never anything in the renders directory. */
export async function readSacfmVideo(id: string): Promise<SacfmVideo | null> {
  const Bucket = s3BucketNameOrThrow();
  const s3 = getServerS3();
  try {
    const [{ Body }, playback] = await Promise.all([
      s3.getObject({ Bucket, Key: sacfmKey(id, 'conversation.json') }).promise(),
      s3.getObject({ Bucket, Key: sacfmKey(id, 'playback.json') }).promise()
        .then(({ Body }) => JSON.parse(String(Body)) as { version?: string; revision?: string | null; audioMix?: string | null })
        .catch(() => null),
    ]);
    const conversation = JSON.parse(String(Body)) as SacfmConversation | null;
    if (!conversation?.createdAt || !conversation.lines) return null;
    const signedVideo = (file: 'video.mp4' | `playback/${string}/${240 | 480}p.mp4`) =>
      getServerS3SignedGetUrl({ key: sacfmKey(id, file), responseContentType: 'video/mp4' });
    const version = playback?.version;
    const qualityUrls = typeof version === 'string' && /^[a-f0-9]{64}$/.test(version) &&
      playback?.revision === (conversation.revision ?? null) && playback?.audioMix === (conversation.finishing?.audioMix ?? null)
      ? { 240: signedVideo(`playback/${version}/240p.mp4`), 480: signedVideo(`playback/${version}/480p.mp4`) }
      : undefined;
    return {
      ...conversation,
      videoUrl: signedVideo('video.mp4'),
      qualityUrls,
    };
  } catch (error) {
    if (isMissingS3Object(error)) return null;
    throw error;
  }
}

/** Newest first. The bucket is private, so each video gets a link that lasts an hour. */
export async function readSacfmVideos(): Promise<SacfmVideo[]> {
  const Bucket = s3BucketNameOrThrow();
  const { CommonPrefixes = [] } = await getServerS3().listObjectsV2({ Bucket, Prefix: SACFM_PREFIX, Delimiter: '/' }).promise();
  const ids = CommonPrefixes
    .map(({ Prefix = '' }) => Prefix.slice(SACFM_PREFIX.length, -1))
    .filter((id) => POST_ID.test(id));
  const videos = await Promise.all(ids.map(readSacfmVideo));
  return videos.filter((video) => video !== null)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, MAX_CONVERSATIONS);
}
