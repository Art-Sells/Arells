import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import type { Request, AWSError } from 'aws-sdk';
import { getServerS3 } from '../awsS3';
import { s3BucketNameOrThrow } from '../s3Bucket';
import type { InvestmentState, InvestmentStore } from './service';

export function parseInvestmentEncryptionKey(value: string | undefined): Buffer | null {
  const raw = value?.trim();
  if (!raw || !/^[A-Za-z0-9+/]{43}=?$/.test(raw)) return null;
  const key = Buffer.from(raw, 'base64');
  return key.length === 32 && key.toString('base64').replace(/=$/, '') === raw.replace(/=$/, '') ? key : null;
}

export function encryptInvestmentState(state: InvestmentState, key: Buffer, objectKey: string): Buffer {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(objectKey));
  const data = Buffer.concat([cipher.update(JSON.stringify(state)), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), data]);
}

export function decryptInvestmentState(data: Buffer, key: Buffer, objectKey: string): InvestmentState {
  const decipher = createDecipheriv('aes-256-gcm', key, data.subarray(0, 12));
  decipher.setAAD(Buffer.from(objectKey));
  decipher.setAuthTag(data.subarray(12, 28));
  return JSON.parse(Buffer.concat([decipher.update(data.subarray(28)), decipher.final()]).toString('utf8'));
}

function requestWithTimeout<T>(request: Request<T, AWSError>): Promise<T> {
  const timer = setTimeout(() => request.abort(), 4_000);
  return request.promise().finally(() => clearTimeout(timer));
}

export function createInvestmentStore(key: Buffer): InvestmentStore {
  // Keep the original authenticated ID so existing ciphertext can move without re-encryption.
  const objectName = (owner: string) => `private/investments/v1/${owner}.bin`;
  return {
    async read(owner) {
      const objectId = objectName(owner);
      try {
        const response = await requestWithTimeout(getServerS3().getObject({ Bucket: s3BucketNameOrThrow(), Key: `ACF/${objectId}` }));
        if (!response.ETag || !Buffer.isBuffer(response.Body)) throw new Error('Invalid investment state object');
        return { version: response.ETag, state: decryptInvestmentState(response.Body, key, objectId) };
      } catch (error) {
        const failure = error as AWSError;
        if (failure.code === 'NoSuchKey' || failure.code === 'NotFound') return null;
        throw error;
      }
    },
    async write(owner, version, state) {
      const objectId = objectName(owner);
      const request = getServerS3().putObject({
        Bucket: s3BucketNameOrThrow(),
        Key: `ACF/${objectId}`,
        Body: encryptInvestmentState(state, key, objectId),
        ContentType: 'application/octet-stream',
        CacheControl: 'private, no-store',
        ...(!version ? { IfNoneMatch: '*' } : {}),
      });
      if (version) {
        // The installed SDK v2 supports If-None-Match on PUT but does not model
        // If-Match. S3 does; set it before signing, without changing SDK/credentials.
        request.on('build', () => { request.httpRequest.headers['If-Match'] = version; });
      }
      try {
        const response = await requestWithTimeout(request);
        if (!response.ETag) throw new Error('Missing investment state revision');
        return response.ETag;
      } catch (error) {
        const failure = error as AWSError;
        if (failure.statusCode === 412 || failure.statusCode === 409) return null;
        throw error;
      }
    },
  };
}
