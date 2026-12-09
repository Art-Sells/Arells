const { randomUUID } = require('node:crypto');
const { loadEnvConfig } = require('@next/env');
const S3 = require('aws-sdk/clients/s3');

const prefixes = ['public-portfolios/', 'public-portfolio-feed/', 'private/agent-profiles/', 'private/investments/', 'agent-feed/'];
const missing = (error) => error.statusCode === 404 || error.code === 'NoSuchKey';

async function main() {
  const Bucket = process.argv[2];
  if (!Bucket || process.argv[3]) throw new Error('Usage: node scripts/copy-acf-s3-data.cjs <bucket>');
  loadEnvConfig(process.cwd(), true);
  const region = process.env.WS_REGION?.trim() || process.env.AWS_REGION?.trim() || 'us-west-1';
  const accessKeyId = process.env.WS_ACCESS_KEY_ID?.trim() || process.env.AWS_ACCESS_KEY_ID?.trim();
  const secretAccessKey = process.env.WS_SECRET_ACCESS_KEY?.trim() || process.env.AWS_SECRET_ACCESS_KEY?.trim();
  const s3 = new S3({ region, ...(accessKeyId && secretAccessKey ? { accessKeyId, secretAccessKey } : {}) });

  async function checkPrivatePrefix(prefix) {
    const probes = `${prefix}privacy-check-`;
    const { Contents } = await s3.listObjectsV2({ Bucket, Prefix: probes, MaxKeys: 1 }).promise();
    const existing = Contents?.[0]?.Key;
    const Key = existing ?? `${probes}${randomUUID()}.json`;
    if (!existing) await s3.putObject({ Bucket, Key, Body: '{}', IfNoneMatch: '*', ContentType: 'application/json' }).promise();
    try {
      await s3.getObject({ Bucket, Key }).promise();
      try {
        await s3.makeUnauthenticatedRequest('getObject', { Bucket, Key }).promise();
      } catch (error) {
        if (error.statusCode === 403) return;
        throw error;
      }
      throw new Error('An unsigned request can read an ACF object. Check the bucket policy before migrating.');
    } finally {
      await s3.deleteObject({ Bucket, Key }).promise().catch((error) => {
        if (error.statusCode !== 403) throw error;
        console.warn('Delete permission unavailable; retained an empty privacy probe.');
      });
    }
  }

  const checked = new Set();
  for (const Prefix of prefixes) {
    let copied = 0;
    let verified = 0;
    let ContinuationToken;
    do {
      const page = await s3.listObjectsV2({ Bucket, Prefix, ContinuationToken }).promise();
      for (const entry of page.Contents ?? []) {
        const source = entry.Key;
        if (!source || source.endsWith('/')) continue;
        const Key = `ACF/${source}`;
        const folder = Key.slice(0, Key.lastIndexOf('/') + 1);
        if (source.startsWith('private/') && !checked.has(folder)) {
          await checkPrivatePrefix(folder);
          checked.add(folder);
        }
        const origin = await s3.getObject({ Bucket, Key: source, IfMatch: entry.ETag }).promise();
        let destination = await s3.getObject({ Bucket, Key }).promise().catch((error) => {
          if (missing(error)) return null;
          throw error;
        });
        if (!destination) {
          const {
            Body, CacheControl, ContentDisposition, ContentEncoding, ContentLanguage, ContentType, Metadata,
          } = origin;
          await s3.putObject({
            Bucket, Key, Body, CacheControl, ContentDisposition, ContentEncoding, ContentLanguage, ContentType, Metadata,
            IfNoneMatch: '*',
          }).promise();
          copied++;
          destination = await s3.getObject({ Bucket, Key }).promise();
        }
        if (!Buffer.isBuffer(origin.Body) || !Buffer.isBuffer(destination.Body) || !origin.Body.equals(destination.Body)) {
          throw new Error(`Source and destination differ under ${Prefix}; no existing object was overwritten.`);
        }
        verified++;
      }
      ContinuationToken = page.NextContinuationToken;
    } while (ContinuationToken);
    console.log(`${Prefix} → ACF/${Prefix}: ${copied} copied, ${verified} verified`);
  }
}

main().catch((error) => {
  console.error(error.code || error.message);
  process.exitCode = 1;
});
