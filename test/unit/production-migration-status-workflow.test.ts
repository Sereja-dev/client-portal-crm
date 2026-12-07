import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeAll, describe, expect, it } from "vitest";

/**
 * Database Environment Safety Phase 3 — scripts/prisma-production.mjs's
 * own target-verification guard now requires PRODUCTION_SUPABASE_PROJECT_REF
 * for every caller, including .github/workflows/production-migration-status.yml,
 * which previously materialized only DATABASE_URL/DIRECT_URL into the
 * ephemeral env file that script reads. Without the fix this file
 * verifies, that workflow's own "Check Production migration status" step
 * would fail on every future run — indistinguishably from a genuinely
 * pending migration — purely because the new required variable was
 * missing.
 *
 * This extracts the REAL "Materialize ephemeral Production read-only env
 * file" step's own shell script directly out of the live workflow file
 * (never a hand-copied duplicate, so it can't silently drift out of sync
 * with whatever the workflow actually runs) and executes it in an
 * isolated temp directory with fabricated env values — no real secret,
 * no network access, no real file outside that temp directory.
 */

const WORKFLOW_PATH = join(__dirname, "../../.github/workflows/production-migration-status.yml");
const STEP_NAME = "Materialize ephemeral Production read-only env file";

function extractStepScript(workflowSource: string, stepName: string): string {
  const lines = workflowSource.split("\n");
  const nameLineIndex = lines.findIndex((line) => line.includes(`name: ${stepName}`));
  if (nameLineIndex === -1) {
    throw new Error(`Step "${stepName}" not found in workflow file`);
  }
  const runLineIndex = lines.findIndex((line, i) => i > nameLineIndex && /^\s*run:\s*\|\s*$/.test(line));
  if (runLineIndex === -1) {
    throw new Error(`No "run: |" block found after step "${stepName}"`);
  }
  const runIndent = lines[runLineIndex].match(/^(\s*)/)![1].length;
  const scriptLines: string[] = [];
  for (let i = runLineIndex + 1; i < lines.length; i++) {
    const line = lines[i];
    const indent = line.match(/^(\s*)/)![1].length;
    if (line.trim() !== "" && indent <= runIndent) break;
    scriptLines.push(line.slice(Math.min(runIndent + 2, line.length)));
  }
  return scriptLines.join("\n");
}

describe("production-migration-status.yml — \"Materialize ephemeral Production read-only env file\" step", () => {
  let script: string;

  beforeAll(() => {
    const workflowSource = readFileSync(WORKFLOW_PATH, "utf8");
    script = extractStepScript(workflowSource, STEP_NAME);
    // Sanity check the extraction itself found something real, not an
    // empty string from a parsing mistake.
    expect(script).toContain(".env.production.db.local");
    expect(script).toContain("PROJECT_REF_SECRET");
  });

  let scratchDir: string;

  afterEach(() => {
    if (scratchDir) rmSync(scratchDir, { recursive: true, force: true });
  });

  function runStep(env: Record<string, string>): { status: number; stdout: string; stderr: string } {
    scratchDir = mkdtempSync(join(tmpdir(), "workflow-step-test-"));
    const fullEnv: NodeJS.ProcessEnv = { NODE_ENV: "test", ...env };
    try {
      // The real step's own missing-secret branch deliberately writes a
      // GitHub Actions `::error::` workflow command to its stderr (see
      // the workflow file's own comment on that line) — exactly the
      // diagnostic this suite exists to prove. execFileSync's default
      // stdio forwards a child's stderr straight through to THIS test
      // runner's own real stderr in addition to capturing it on the
      // thrown error, so that literal `::error::` text would otherwise
      // reach the outer `vitest`/CI process's own output and get
      // reinterpreted as a real annotation on this (ci-fast.yml) job,
      // about an unrelated (production-migration-status.yml) workflow —
      // confirmed directly: GitHub's log scanner matches `::error::`
      // syntax anywhere in a step's raw output, not only text the step
      // itself intended as its own diagnostic. Explicit `stdio: "pipe"`
      // for every stream keeps the capture (err.stdout/err.stderr below
      // are unaffected) while stopping that forwarding — confirmed
      // directly: the captured text is identical either way, only the
      // parent-process passthrough changes.
      const stdout = execFileSync("bash", ["-c", script], {
        cwd: scratchDir,
        env: fullEnv,
        encoding: "utf8",
        stdio: ["pipe", "pipe", "pipe"],
      });
      return { status: 0, stdout, stderr: "" };
    } catch (err) {
      const execError = err as { status?: number; stdout?: string; stderr?: string };
      return { status: execError.status ?? 1, stdout: execError.stdout ?? "", stderr: execError.stderr ?? "" };
    }
  }

  it("fails before writing any file when PRODUCTION_SUPABASE_PROJECT_REF is empty, with a diagnostic distinguishing a configuration gap from a migration-status signal", () => {
    const result = runStep({
      DB_URL_SECRET: "postgresql://fake-user:fake-password@fake-host:5432/postgres",
      DIRECT_URL_SECRET: "postgresql://fake-user:fake-password@fake-host:5432/postgres",
      PROJECT_REF_SECRET: "",
    });

    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("configuration gap, not a migration-status signal");
    // No file was ever written — confirmed by trying to read it from the
    // same scratch directory the step itself ran in.
    expect(() => readFileSync(join(scratchDir, ".env.production.db.local"), "utf8")).toThrow();
  });

  it("fails the same way when PRODUCTION_SUPABASE_PROJECT_REF is entirely unset, not merely set to an empty string", () => {
    const result = runStep({
      DB_URL_SECRET: "postgresql://fake-user:fake-password@fake-host:5432/postgres",
      DIRECT_URL_SECRET: "postgresql://fake-user:fake-password@fake-host:5432/postgres",
    });

    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("configuration gap, not a migration-status signal");
  });

  it("never discloses a fabricated secret's own value in its diagnostic output", () => {
    const result = runStep({
      DB_URL_SECRET: "postgresql://fake-user:very-secret-password@fake-host:5432/postgres",
      DIRECT_URL_SECRET: "postgresql://fake-user:very-secret-password@fake-host:5432/postgres",
      PROJECT_REF_SECRET: "",
    });

    expect(result.stdout).not.toContain("very-secret-password");
    expect(result.stderr).not.toContain("very-secret-password");
  });

  it("writes the complete, correctly-formatted env file, mode 600, when all three fabricated values are present", () => {
    const result = runStep({
      DB_URL_SECRET: "postgresql://fake-user:fake-password@fake-host:5432/postgres",
      DIRECT_URL_SECRET: "postgresql://fake-user:fake-password@fake-host:5432/postgres",
      PROJECT_REF_SECRET: "sentinelfakerefabc123",
    });

    expect(result.status).toBe(0);
    const filePath = join(scratchDir, ".env.production.db.local");
    const contents = readFileSync(filePath, "utf8");
    expect(contents).toBe(
      "DATABASE_URL=postgresql://fake-user:fake-password@fake-host:5432/postgres\n" +
        "DIRECT_URL=postgresql://fake-user:fake-password@fake-host:5432/postgres\n" +
        "PRODUCTION_SUPABASE_PROJECT_REF=sentinelfakerefabc123\n",
    );
    const mode = statSync(filePath).mode & 0o777;
    expect(mode).toBe(0o600);
  });

  it("the resulting file, handed to the real production wrapper, passes target verification and reaches the point of spawning Prisma — proving the fix actually closes the gap, not merely that a file gets written", async () => {
    const result = runStep({
      DB_URL_SECRET: "postgresql://postgres.sentinelfakerefabc123:fakepw@aws-0-us-east-1.pooler.supabase.com:6543/postgres",
      DIRECT_URL_SECRET: "postgresql://postgres.sentinelfakerefabc123:fakepw@aws-0-us-east-1.pooler.supabase.com:5432/postgres",
      PROJECT_REF_SECRET: "sentinelfakerefabc123",
    });
    expect(result.status).toBe(0);
    const envFileContents = readFileSync(join(scratchDir, ".env.production.db.local"), "utf8");

    const { runProductionPrismaCommand } = await import("../../scripts/prisma-production.mjs");
    let spawnReached = false;
    const commandResult = runProductionPrismaCommand({
      command: "status",
      envFilePath: "/fake/.env.production.db.local",
      fileExists: () => true,
      readFile: () => envFileContents,
      inheritedEnv: { NODE_ENV: "test" },
      spawn: () => {
        spawnReached = true;
        return "";
      },
    });

    expect(spawnReached).toBe(true);
    expect(commandResult).toEqual({ ok: true, exitCode: 0 });
  });

  it("the existing event filter, read-only Production environment scoping, and cleanup step are unchanged by this fix", () => {
    const workflowSource = readFileSync(WORKFLOW_PATH, "utf8");
    expect(workflowSource).toContain("github.event.deployment_status.state == 'success' &&");
    expect(workflowSource).toContain("github.event.deployment.environment == 'Production'");
    expect(workflowSource).toContain("environment:\n      name: Production");
    expect(workflowSource).toContain("name: Remove ephemeral Production env file");
    expect(workflowSource).toContain("rm -f .env.production.db.local");
    // The cleanup step still runs unconditionally, success or failure.
    const cleanupIndex = workflowSource.indexOf("name: Remove ephemeral Production env file");
    expect(workflowSource.slice(cleanupIndex, cleanupIndex + 120)).toContain("if: always()");
  });
});
