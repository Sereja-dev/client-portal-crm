#!/usr/bin/env node
// Narrow, fail-closed removal of ONLY the exact
//   GRANT SET ON PARAMETER "log_min_messages" TO "supabase_realtime_admin";
// statement from a --role-only pg_dumpall output.
//
// Investigated directly: this GUC-parameter grant fails on a restore
// target because the connecting role lacks sufficient privilege to
// delegate control of this specific parameter — it is a Supabase
// platform-internal administrative convenience grant (letting the
// Realtime service adjust its own logging verbosity), unrelated to any
// application grant this project's own code depends on. Confirmed by
// restoring the identical statement set, synthetically, into a fresh
// Supabase-managed target: every other statement (including the
// custom migration_status_readonly role's own CREATE ROLE/ALTER ROLE)
// restored correctly; only this one GRANT failed, in isolation.
//
// Never writes to its input path. Fails closed (no output written) on
// any unexpected line shape.
import { readFileSync, writeFileSync, existsSync } from "node:fs";

const EXACT_SHAPE_RE = /^GRANT SET ON PARAMETER "[a-z_]+" TO "[a-z_]+";$/;
const KNOWN_SAFE_TO_SKIP = new Set([
  'GRANT SET ON PARAMETER "log_min_messages" TO "supabase_realtime_admin";',
]);

export function stripKnownUnrestorableGrants(sourceText) {
  const lines = sourceText.split("\n");
  const kept = [];
  const skipped = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (EXACT_SHAPE_RE.test(line)) {
      if (!KNOWN_SAFE_TO_SKIP.has(line)) {
        return {
          ok: false,
          error: `Line ${i + 1} matches the GRANT ... ON PARAMETER shape but is not on the reviewed allowlist of statements known to be safe to skip. Refusing to guess — no output written. Line: ${line}`,
          lineNumber: i + 1,
        };
      }
      skipped.push({ line: i + 1, text: line });
      continue;
    }
    kept.push(line);
  }
  return { ok: true, text: kept.join("\n"), skipped };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const [inputPath, outputPath] = process.argv.slice(2);
  if (!inputPath || !outputPath) {
    console.error("Usage: node strip-realtime-param-grant.mjs <input.sql> <output.sql>");
    process.exit(1);
  }
  if (inputPath === outputPath) {
    console.error("Refusing: input and output paths are identical.");
    process.exit(1);
  }
  if (existsSync(outputPath)) {
    console.error(`Refusing: output path already exists: ${outputPath}`);
    process.exit(1);
  }
  const source = readFileSync(inputPath, "utf8");
  const result = stripKnownUnrestorableGrants(source);
  if (!result.ok) {
    console.error(result.error);
    process.exit(1);
  }
  writeFileSync(outputPath, result.text, { mode: 0o600 });
  for (const s of result.skipped) console.log(`Skipped line ${s.line}: ${s.text}`);
  console.log(`Skipped ${result.skipped.length} known-unrestorable statement(s), platform-internal, unrelated to application grants. Wrote ${outputPath} (mode 600). Input untouched.`);
}
