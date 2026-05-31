// =============================================================================
// Cloudflare R2 object storage (private bucket, tenant-scoped keys)
// =============================================================================
// R2 is S3-compatible. We use the AWS SDK v3 S3 client pointed at the R2
// endpoint. The bucket is PRIVATE — objects are never publicly readable; the
// app hands out short-lived presigned GET URLs instead.
//
// Key layout (tenant isolation is structural):
//   ${tenant_id}/${resourceType}/${resourceId}/${filename}
// The files route asserts the leading segment equals the caller's tenant_id
// before ever issuing a signed URL, so a cross-tenant key is a 404, not a leak.
//
// Verified against the Cloudflare R2 S3 API docs:
//   https://developers.cloudflare.com/r2/api/s3/api/
// (region "auto", path-style addressing, endpoint
//  https://<account_id>.r2.cloudflarestorage.com).
// =============================================================================
import {
  S3Client,
  PutObjectCommand,
  GetObjectCommand,
  DeleteObjectCommand,
  HeadBucketCommand,
} from "@aws-sdk/client-s3";
import { getSignedUrl as presign } from "@aws-sdk/s3-request-presigner";
import { getStorageConfig } from "./settings.js";
import { ServiceUnavailable } from "../utils/errors.js";
import { logger } from "../utils/logger.js";

let cached: { client: S3Client; bucket: string } | null = null;
let cacheKey = "";

async function getClient(): Promise<{ client: S3Client; bucket: string }> {
  const cfg = await getStorageConfig();
  if (!cfg.enabled || !cfg.account_id || !cfg.access_key_id || !cfg.secret_access_key || !cfg.bucket_name) {
    throw ServiceUnavailable("R2 storage is not configured. Add credentials in Settings → Storage.");
  }
  // Re-create the client only when credentials change.
  const key = `${cfg.account_id}:${cfg.access_key_id}:${cfg.bucket_name}`;
  if (cached && cacheKey === key) return cached;

  const client = new S3Client({
    region: "auto",
    endpoint: `https://${cfg.account_id}.r2.cloudflarestorage.com`,
    forcePathStyle: true,
    credentials: {
      accessKeyId: cfg.access_key_id,
      secretAccessKey: cfg.secret_access_key,
    },
  });
  cached = { client, bucket: cfg.bucket_name };
  cacheKey = key;
  return cached;
}

const ALLOWED_CONTENT_TYPES = new Set(["application/pdf", "image/jpeg", "image/png"]);

export function isAllowedContentType(ct: string): boolean {
  return ALLOWED_CONTENT_TYPES.has(ct);
}

/** Build a tenant-scoped object key. */
export function buildKey(
  tenantId: string,
  resourceType: string,
  resourceId: string,
  filename: string,
): string {
  const safeName = filename.replace(/[^A-Za-z0-9._-]/g, "_");
  return `${tenantId}/${resourceType}/${resourceId}/${safeName}`;
}

export async function uploadPdf(
  key: string,
  bytes: Uint8Array | Buffer,
  contentType = "application/pdf",
): Promise<{ key: string }> {
  const { client, bucket } = await getClient();
  await client.send(
    new PutObjectCommand({
      Bucket: bucket,
      Key: key,
      Body: Buffer.from(bytes),
      ContentType: contentType,
    }),
  );
  logger.info({ key }, "r2 object uploaded");
  return { key };
}

export async function getSignedUrl(key: string, expiresIn = 300): Promise<string> {
  const { client, bucket } = await getClient();
  return presign(client, new GetObjectCommand({ Bucket: bucket, Key: key }), { expiresIn });
}

export async function deleteFile(key: string): Promise<void> {
  const { client, bucket } = await getClient();
  await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: key }));
  logger.info({ key }, "r2 object deleted");
}

export async function ping(): Promise<{ ok: boolean; error?: string }> {
  try {
    const cfg = await getStorageConfig();
    if (!cfg.enabled || !cfg.bucket_name) return { ok: false, error: "not configured" };
    const { client, bucket } = await getClient();
    await client.send(new HeadBucketCommand({ Bucket: bucket }));
    return { ok: true };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}
