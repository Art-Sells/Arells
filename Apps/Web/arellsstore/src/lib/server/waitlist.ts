import { createHash } from 'node:crypto';
import type { S3 } from 'aws-sdk';

const WAITLIST_PREFIX = 'interestedusers/';
const SIGNUP_FILENAME = /^[0-9a-f]{64}\.json$/;

export function waitlistSignupKey(normalizedEmail: string): string {
  const hash = createHash('sha256').update(normalizedEmail).digest('hex');
  return `${WAITLIST_PREFIX}${hash}.json`;
}

export async function countWaitlistSignups(s3: Pick<S3, 'listObjectsV2'>, bucket: string): Promise<number> {
  let count = 0;
  let continuationToken: string | undefined;

  while (true) {
    const page = await s3.listObjectsV2({
      Bucket: bucket,
      Prefix: WAITLIST_PREFIX,
      Delimiter: '/',
      ContinuationToken: continuationToken,
    }).promise();

    for (const { Key } of page.Contents ?? []) {
      if (Key?.startsWith(WAITLIST_PREFIX) && SIGNUP_FILENAME.test(Key.slice(WAITLIST_PREFIX.length))) {
        count += 1;
      }
    }

    if (!page.IsTruncated) return count;
    const next = page.NextContinuationToken;
    if (!next || next === continuationToken) {
      throw new Error('Waitlist listing did not provide a new continuation token.');
    }
    continuationToken = next;
  }
}
