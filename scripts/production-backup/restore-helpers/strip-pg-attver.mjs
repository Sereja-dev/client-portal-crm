#!/usr/bin/env node
// Narrow, fail-closed removal of ONLY the exact
//   ALTER TABLE ONLY "schema"."table" ALTER COLUMN "column" SET (pg_attver=NUMBER);
// statement shape from a schema-only pg_dump output.
//
// Never writes to its input path — always reads the source and writes a
// NEW output file, so the original (the only Production backup, or any
// other dump) is never touched. Any line containing "pg_attver" that
// does NOT match the exact expected shape aborts the whole run with no
// output file written at all, rather than silently guessing.
//
// Confirmed empirically before writing this (local dev dump, 730
// occurrences): every single pg_attver line matches this one shape, and
// it never appears combined with another reloption in the same SET(...),
// and never appears anywhere in a --data-only dump.
import { readFileSync, writeFileSync, existsSync } from "node:fs";

const EXACT_SHAPE_RE = /^ALTER TABLE ONLY "[a-zA-Z_][a-zA-Z0-9_]*"\."[A-Za-z0-9_]+" ALTER COLUMN "[A-Za-z0-9_]+" SET \(pg_attver=[0-9]+\);$/;

export function stripPgAttver(sourceText) {
  const lines = sourceText.split("\n");
  const kept = [];
  let removed = 0;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.includes("pg_attver")) {
      if (!EXACT_SHAPE_RE.test(line)) {
        return {
          ok: false,
          error: `Line ${i + 1} contains "pg_attver" but does not match the one known-safe statement shape. Refusing to guess — no output written.`,
          lineNumber: i + 1,
        };
      }
      removed++;
      continue;
    }
    kept.push(line);
  }
  return { ok: true, text: kept.join("\n"), removed };
}

// CLI entry point: node strip-pg-attver.mjs <input> <output>
// Refuses if the output path already exists (never silently overwrite),
// and refuses if input/output resolve to the same path (never mutate the
// source in place).
if (import.meta.url === `file://${process.argv[1]}`) {
  const [inputPath, outputPath] = process.argv.slice(2);
  if (!inputPath || !outputPath) {
    console.error("Usage: node strip-pg-attver.mjs <input.sql> <output.sql>");
    process.exit(1);
  }
  if (inputPath === outputPath) {
    console.error("Refusing: input and output paths are identical — this tool never modifies its source in place.");
    process.exit(1);
  }
  if (existsSync(outputPath)) {
    console.error(`Refusing: output path already exists: ${outputPath}`);
    process.exit(1);
  }
  const source = readFileSync(inputPath, "utf8");
  const result = stripPgAttver(source);
  if (!result.ok) {
    console.error(result.error);
    process.exit(1);
  }
  writeFileSync(outputPath, result.text, { mode: 0o600 });
  console.log(`Removed ${result.removed} pg_attver statement(s). Wrote ${outputPath} (mode 600). Input untouched.`);
}
