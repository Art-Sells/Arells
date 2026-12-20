import type { AWSError } from 'aws-sdk';
import { getServerS3, isMissingS3Object } from '../awsS3';
import { s3BucketNameOrThrow } from '../s3Bucket';

export const PUBLIC_PORTFOLIO_AVATAR_PREFIX = 'ACF/public-agents/avatars/';
export const PUBLIC_PORTFOLIO_AVATAR_VERSION = '2';
const AVATAR_ID = /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/;
const AVATAR_URL_PATTERN = /^\/api\/public-portfolio-avatar\?id=([a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?)(?:&v=[a-z0-9]+)?$/;
const S3_TIMEOUT_MS = 4_000;

export function isPublicPortfolioAvatarId(id: string): boolean {
  return AVATAR_ID.test(id);
}

export function publicPortfolioAvatarKey(id: string): string {
  return `${PUBLIC_PORTFOLIO_AVATAR_PREFIX}${id}.webp`;
}

export function publicPortfolioAvatarUrl(id: string): string {
  return `/api/public-portfolio-avatar?id=${id}&v=${PUBLIC_PORTFOLIO_AVATAR_VERSION}`;
}

export function parsePublicPortfolioAvatarId(avatarUrl: string | null | undefined): string | null {
  if (!avatarUrl) return null;
  const match = AVATAR_URL_PATTERN.exec(avatarUrl);
  return match ? match[1] : null;
}

/** Read a public roster agent portrait from S3 (`ACF/public-agents/avatars/<id>.webp`). */
export async function readPublicPortfolioAvatar(id: string): Promise<Buffer | null> {
  if (!isPublicPortfolioAvatarId(id)) return null;
  const request = getServerS3().getObject({
    Bucket: s3BucketNameOrThrow(),
    Key: publicPortfolioAvatarKey(id),
  });
  const timer = setTimeout(() => request.abort(), S3_TIMEOUT_MS);
  try {
    const response = await request.promise();
    return Buffer.isBuffer(response.Body) ? response.Body : null;
  } catch (error) {
    if (isMissingS3Object(error as AWSError)) return null;
    throw error;
  } finally {
    clearTimeout(timer);
  }
}
