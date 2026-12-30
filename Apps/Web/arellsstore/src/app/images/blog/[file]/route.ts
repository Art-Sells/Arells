import { getServerS3, isMissingS3Object } from '../../../../lib/server/awsS3';
import { s3BucketNameOrThrow } from '../../../../lib/server/s3Bucket';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

/** Dated names only, so this can never read anything outside `blog/` in the bucket. */
const BLOG_IMAGE = /^\d{4}-\d{2}-\d{2}\.jpg$/;

/** Blog post images, stored in S3 at `blog/{YYYY-MM-DD}.jpg`. */
export async function GET(_request: Request, { params }: { params: { file: string } }) {
  if (!BLOG_IMAGE.test(params.file)) return new Response(null, { status: 404 });
  try {
    const { Body } = await getServerS3()
      .getObject({ Bucket: s3BucketNameOrThrow(), Key: `blog/${params.file}` })
      .promise();
    if (!Buffer.isBuffer(Body)) return new Response(null, { status: 404 });
    return new Response(new Uint8Array(Body), {
      headers: {
        'Content-Type': 'image/jpeg',
        'Content-Length': String(Body.length),
        'Cache-Control': 'public, max-age=86400',
        'X-Content-Type-Options': 'nosniff',
      },
    });
  } catch (error) {
    if (isMissingS3Object(error)) return new Response(null, { status: 404 });
    console.error('blog image', error);
    return new Response(null, { status: 503 });
  }
}
