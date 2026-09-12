import { S3Client, PutObjectCommand, GetObjectCommand, DeleteObjectCommand, DeleteObjectsCommand, CopyObjectCommand, HeadObjectCommand } from '@aws-sdk/client-s3';
import dotenv from 'dotenv';
dotenv.config();

// R2 は S3 互換 API のため @aws-sdk/client-s3 でそのまま利用できる。
// ローカル開発時は MinIO (S3互換) を使うことも可能。
const endpoint = process.env.R2_ENDPOINT || process.env.S3_ENDPOINT;
const region = process.env.R2_REGION || 'auto';
const forcePathStyle = String(process.env.S3_FORCE_PATH_STYLE || 'true') === 'true';

export const BUCKET = process.env.R2_BUCKET || 'ai-drive-files';

export const s3 = new S3Client({
  region,
  endpoint,
  forcePathStyle, // MinIO/R2 は path-style が必要
  credentials: {
    accessKeyId: process.env.R2_ACCESS_KEY_ID || process.env.S3_ACCESS_KEY_ID || '',
    secretAccessKey: process.env.R2_SECRET_ACCESS_KEY || process.env.S3_SECRET_ACCESS_KEY || '',
  },
});

export async function putObject(key, body, contentType) {
  await s3.send(new PutObjectCommand({
    Bucket: BUCKET,
    Key: key,
    Body: body,
    ContentType: contentType || 'application/octet-stream',
  }));
}

export async function getObjectBuffer(key) {
  const res = await s3.send(new GetObjectCommand({ Bucket: BUCKET, Key: key }));
  const chunks = [];
  for await (const chunk of res.Body) chunks.push(chunk);
  return Buffer.concat(chunks);
}

export function getObjectStream(key) {
  return s3.send(new GetObjectCommand({ Bucket: BUCKET, Key: key }));
}

export async function deleteObject(key) {
  await s3.send(new DeleteObjectCommand({ Bucket: BUCKET, Key: key }));
}

export async function deleteObjects(keys) {
  if (!keys.length) return;
  // S3 DeleteObjects は最大1000件/回
  for (let i = 0; i < keys.length; i += 1000) {
    const batch = keys.slice(i, i + 1000);
    await s3.send(new DeleteObjectsCommand({
      Bucket: BUCKET,
      Delete: { Objects: batch.map(k => ({ Key: k })) },
    }));
  }
}

export async function copyObjectKey(srcKey, destKey) {
  await s3.send(new CopyObjectCommand({
    Bucket: BUCKET,
    CopySource: `${BUCKET}/${encodeURIComponent(srcKey)}`,
    Key: destKey,
  }));
}

export async function headObject(key) {
  try {
    return await s3.send(new HeadObjectCommand({ Bucket: BUCKET, Key: key }));
  } catch (e) {
    return null;
  }
}
