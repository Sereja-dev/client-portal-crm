#!/usr/bin/env node
// Read-only export of Supabase Storage object BYTES via Supabase's
// S3-compatible endpoint, using dedicated S3 access keys (Supabase
// Dashboard -> Project Settings -> Storage -> S3 Connection) instead of
// the project's SUPABASE_SERVICE_ROLE_KEY. Those S3 keys are scoped to
// Storage alone — unlike the service-role key, they cannot read or
// bypass RLS on anything outside Storage — which is why this script
// exists as an alternative to export-storage-objects.mjs (the
// supabase-js/Storage-API version, which needs the broader key).
//
// Same behavior and output format as export-storage-objects.mjs:
// downloads every object from every bucket into a protected local
// directory, preserving bucket/path structure, and writes a manifest
// (paths, sizes, sha256) — never printing object contents, paths, or
// credentials to the console. Only calls S3 read operations (List*,
// GetObject) — never PutObject/DeleteObject, and never changes a
// bucket's visibility.
//
// Required environment variables (never hardcoded, never logged):
//   STORAGE_S3_ENDPOINT          — e.g. https://<ref>.supabase.co/storage/v1/s3
//   STORAGE_S3_ACCESS_KEY_ID
//   STORAGE_S3_SECRET_ACCESS_KEY
//   STORAGE_S3_REGION             — from the same dashboard panel that
//                                   issued the access key; Supabase's
//                                   gateway requires a non-empty value
//                                   for SigV4 signing but does not
//                                   validate it against a real AWS region
//
// Usage:
//   node export-storage-objects-s3.mjs <output-directory> <bucket> [bucket ...]
// Unlike the Storage-API version, bucket names must be given explicitly
// — Supabase's S3 gateway has no "list all buckets" operation.
import {
  S3Client,
  ListObjectsV2Command,
  GetObjectCommand,
} from "@aws-sdk/client-s3";
import { createHash } from "node:crypto";
import { mkdir, writeFile, rename, stat } from "node:fs/promises";
import { dirname, join } from "node:path";

async function listAllObjects(client, bucket) {
  const objects = [];
  let continuationToken;
  do {
    const res = await client.send(
      new ListObjectsV2Command({ Bucket: bucket, ContinuationToken: continuationToken }),
    );
    for (const obj of res.Contents ?? []) {
      objects.push({ path: obj.Key, size: obj.Size ?? null });
    }
    continuationToken = res.IsTruncated ? res.NextContinuationToken : undefined;
  } while (continuationToken);
  return objects;
}

async function downloadOne(client, bucket, path, destRoot) {
  let body;
  try {
    const res = await client.send(new GetObjectCommand({ Bucket: bucket, Key: path }));
    body = Buffer.from(await res.Body.transformToByteArray());
  } catch (err) {
    return { ok: false, path, error: err.message };
  }
  const sha256 = createHash("sha256").update(body).digest("hex");
  const destFinal = join(destRoot, bucket, path);
  const destPartial = `${destFinal}.partial`;
  await mkdir(dirname(destFinal), { recursive: true, mode: 0o700 });
  await writeFile(destPartial, body, { mode: 0o600 });
  const written = await stat(destPartial);
  if (written.size !== body.length) {
    return { ok: false, path, error: `short write: expected ${body.length} bytes, wrote ${written.size}` };
  }
  await rename(destPartial, destFinal);
  return { ok: true, path, bytes: body.length, sha256 };
}

async function main() {
  const outputDir = process.argv[2];
  const buckets = process.argv.slice(3);
  if (!outputDir || buckets.length === 0) {
    console.error("Usage: node export-storage-objects-s3.mjs <output-directory> <bucket> [bucket ...]");
    process.exit(1);
  }
  const endpoint = process.env.STORAGE_S3_ENDPOINT;
  const accessKeyId = process.env.STORAGE_S3_ACCESS_KEY_ID;
  const secretAccessKey = process.env.STORAGE_S3_SECRET_ACCESS_KEY;
  const region = process.env.STORAGE_S3_REGION;
  if (!endpoint || !accessKeyId || !secretAccessKey || !region) {
    console.error(
      "Refusing: STORAGE_S3_ENDPOINT, STORAGE_S3_ACCESS_KEY_ID, STORAGE_S3_SECRET_ACCESS_KEY and STORAGE_S3_REGION must all be set in the environment.",
    );
    process.exit(1);
  }

  const client = new S3Client({
    endpoint,
    region,
    credentials: { accessKeyId, secretAccessKey },
    forcePathStyle: true,
  });

  await mkdir(outputDir, { recursive: true, mode: 0o700 });

  const manifest = { exportedAt: new Date().toISOString(), buckets: {} };
  let totalOk = 0;
  let totalFailed = 0;

  for (const bucket of buckets) {
    console.log(`Listing bucket "${bucket}"...`);
    const objects = await listAllObjects(client, bucket);
    console.log(`  ${objects.length} object(s) found.`);
    const results = [];
    for (const obj of objects) {
      const result = await downloadOne(client, bucket, obj.path, outputDir);
      results.push({ ...obj, ...result });
      if (result.ok) totalOk++;
      else {
        totalFailed++;
        console.error(`  FAILED: an object in "${bucket}" could not be downloaded — ${result.error}`);
      }
    }
    manifest.buckets[bucket] = {
      objectCount: objects.length,
      succeeded: results.filter((r) => r.ok).length,
      failed: results.filter((r) => !r.ok).length,
      objects: results,
    };
    console.log(`  Bucket "${bucket}": ${manifest.buckets[bucket].succeeded}/${objects.length} downloaded.`);
  }

  const manifestPath = join(outputDir, "manifest.json");
  await writeFile(manifestPath, JSON.stringify(manifest, null, 2), { mode: 0o600 });

  console.log("");
  console.log(`Done: ${totalOk} object(s) downloaded, ${totalFailed} failed.`);
  console.log(`Manifest: ${manifestPath} (per-object sha256 and size — never printed to the console).`);
  if (totalFailed > 0) {
    console.error("Completed with failures — do not treat this export as complete. See the manifest for which objects failed.");
    process.exit(1);
  }
}

main().catch((err) => {
  console.error(`Export aborted: ${err.message}`);
  process.exit(1);
});
