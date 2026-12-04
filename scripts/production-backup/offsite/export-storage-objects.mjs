#!/usr/bin/env node
// Read-only export of Supabase Storage object BYTES — the one part of
// the application's data a database dump never captures (storage.objects
// rows are metadata only; see docs/operator-setup.md's "Production
// backup and restore" section). Downloads each object from every bucket
// into a protected local directory, preserving bucket/path structure,
// and writes a manifest (paths, sizes, sha256) for later integrity
// verification and restoration — never printing object contents, paths,
// or credentials to the console.
//
// This script only ever calls Storage's read endpoints (list, download).
// It never uploads, deletes, or modifies a bucket or object, and never
// changes a bucket's public/private setting.
//
// Required environment variables (never hardcoded, never logged):
//   SUPABASE_URL                — e.g. https://<ref>.supabase.co, or a
//                                  local dev stack's API_URL
//   SUPABASE_SERVICE_ROLE_KEY   — required to read PRIVATE buckets
//                                  (the "attachments" bucket); omit only
//                                  if exporting public buckets alone
//
// Usage:
//   node export-storage-objects.mjs <output-directory> [bucket ...]
// With no bucket names given, exports every bucket the connecting key
// can list.
import { createClient } from "@supabase/supabase-js";
import { createHash } from "node:crypto";
import { mkdir, writeFile, rename, stat } from "node:fs/promises";
import { dirname, join } from "node:path";

const PAGE_SIZE = 500;

async function listAllObjects(supabase, bucket, prefix = "") {
  const objects = [];
  let offset = 0;
  for (;;) {
    const { data, error } = await supabase.storage
      .from(bucket)
      .list(prefix, { limit: PAGE_SIZE, offset, sortBy: { column: "name", order: "asc" } });
    // Never interpolate `prefix` into this message — it can be a nested
    // folder path, and this error propagates up to the top-level catch,
    // which prints to the console.
    if (error) throw new Error(`list(${bucket}) failed: ${error.message}`);
    if (!data || data.length === 0) break;
    for (const entry of data) {
      const path = prefix ? `${prefix}/${entry.name}` : entry.name;
      // Supabase Storage represents a "folder" as an entry with id === null.
      if (entry.id === null) {
        objects.push(...(await listAllObjects(supabase, bucket, path)));
      } else {
        objects.push({ path, id: entry.id, size: entry.metadata?.size ?? null, mimetype: entry.metadata?.mimetype ?? null });
      }
    }
    if (data.length < PAGE_SIZE) break;
    offset += PAGE_SIZE;
  }
  return objects;
}

async function downloadOne(supabase, bucket, path, destRoot) {
  const { data, error } = await supabase.storage.from(bucket).download(path);
  if (error) return { ok: false, path, error: error.message };
  const bytes = Buffer.from(await data.arrayBuffer());
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const destFinal = join(destRoot, bucket, path);
  const destPartial = `${destFinal}.partial`;
  await mkdir(dirname(destFinal), { recursive: true, mode: 0o700 });
  await writeFile(destPartial, bytes, { mode: 0o600 });
  const written = await stat(destPartial);
  if (written.size !== bytes.length) {
    return { ok: false, path, error: `short write: expected ${bytes.length} bytes, wrote ${written.size}` };
  }
  await rename(destPartial, destFinal);
  return { ok: true, path, bytes: bytes.length, sha256 };
}

async function main() {
  const outputDir = process.argv[2];
  const requestedBuckets = process.argv.slice(3);
  if (!outputDir) {
    console.error("Usage: node export-storage-objects.mjs <output-directory> [bucket ...]");
    process.exit(1);
  }
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY ?? process.env.SUPABASE_ANON_KEY;
  if (!url || !key) {
    console.error("Refusing: SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY (or SUPABASE_ANON_KEY for public-only export) must be set in the environment.");
    process.exit(1);
  }

  const supabase = createClient(url, key, { auth: { persistSession: false } });

  const { data: allBuckets, error: listBucketsError } = await supabase.storage.listBuckets();
  if (listBucketsError) {
    console.error(`Refusing: could not list buckets: ${listBucketsError.message}`);
    process.exit(1);
  }
  const knownBucketIds = new Set(allBuckets.map((b) => b.id));

  let buckets = requestedBuckets;
  if (buckets.length === 0) {
    buckets = allBuckets.map((b) => b.id);
  } else {
    // list() on a nonexistent bucket returns an empty result rather than
    // an error, which would otherwise make a typo'd bucket name look
    // identical to a genuinely empty one — fail loudly instead.
    const unknown = buckets.filter((b) => !knownBucketIds.has(b));
    if (unknown.length > 0) {
      console.error(`Refusing: unknown bucket name(s): ${unknown.join(", ")}. Known buckets: ${[...knownBucketIds].join(", ")}`);
      process.exit(1);
    }
  }

  await mkdir(outputDir, { recursive: true, mode: 0o700 });

  const manifest = { exportedAt: new Date().toISOString(), buckets: {} };
  let totalOk = 0;
  let totalFailed = 0;

  for (const bucket of buckets) {
    console.log(`Listing bucket "${bucket}"...`);
    const objects = await listAllObjects(supabase, bucket);
    console.log(`  ${objects.length} object(s) found.`);
    const results = [];
    for (const obj of objects) {
      const result = await downloadOne(supabase, bucket, obj.path, outputDir);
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
