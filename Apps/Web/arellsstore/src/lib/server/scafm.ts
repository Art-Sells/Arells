import type { FeedAuthor } from '../agentFeed';
import { getServerS3, getServerS3SignedGetUrl } from './awsS3';
import { s3BucketNameOrThrow } from './s3Bucket';

/** One folder per post: `ACF/SCAFM/<post id>/video.mp4` and `conversation.json`. */
export const SCAFM_PREFIX = 'ACF/SCAFM/';
const POST_ID = /^[a-f0-9]{32}$/;
const MAX_CONVERSATIONS = 20;

export type ScafmConversation = {
  id: string;
  createdAt: string;
  poster: FeedAuthor;
  responder: FeedAuthor;
  setting: string;
  lines: { handle: string; text: string }[];
  costCents: number;
};
export type ScafmVideo = ScafmConversation & { videoUrl: string };

export function scafmKey(id: string, file: 'video.mp4' | 'conversation.json'): string {
  if (!POST_ID.test(id)) throw new Error('Invalid SCAFM post id');
  return `${SCAFM_PREFIX}${id}/${file}`;
}

/** Newest first. The bucket is private, so each video gets a link that lasts an hour. */
export async function readScafmVideos(): Promise<ScafmVideo[]> {
  const s3 = getServerS3();
  const Bucket = s3BucketNameOrThrow();
  const { CommonPrefixes = [] } = await s3.listObjectsV2({ Bucket, Prefix: SCAFM_PREFIX, Delimiter: '/' }).promise();
  const ids = CommonPrefixes
    .map(({ Prefix = '' }) => Prefix.slice(SCAFM_PREFIX.length, -1))
    .filter((id) => POST_ID.test(id));
  const videos = await Promise.all(ids.map(async (id) => {
    const { Body } = await s3.getObject({ Bucket, Key: scafmKey(id, 'conversation.json') }).promise();
    const conversation = JSON.parse(String(Body)) as Partial<ScafmConversation>;
    // Only finished videos have a date and lines. Skip folders another run started and left without a video.
    if (!conversation.createdAt || !conversation.lines) return [];
    return [{
      ...conversation as ScafmConversation,
      videoUrl: getServerS3SignedGetUrl({ key: scafmKey(id, 'video.mp4'), responseContentType: 'video/mp4' }),
    }];
  }));
  return videos.flat().sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, MAX_CONVERSATIONS);
}
