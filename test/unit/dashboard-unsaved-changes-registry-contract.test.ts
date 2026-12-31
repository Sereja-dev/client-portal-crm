import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * F1.2D.2D.1 — source-contract coverage for the one architectural
 * correction this task's own instructions call out explicitly: the
 * dashboard-wide dirty registry must be keyed by independent, stable
 * scope ids (a `Set`/`Map`), never a single shared mutable boolean that
 * would let one clean/unmounting scope erase another's own dirty
 * registration.
 *
 * This repository has no jsdom/@testing-library/react harness (see
 * unsaved-changes-scope.test.tsx's own header comment), so there is no
 * way to actually mount two independent `UnsavedChangesScope` instances
 * side by side in a unit test and observe them interact — and the real
 * application never does so either (exactly one guarded form is ever
 * mounted at a time today). What IS directly, deterministically
 * verifiable from source — the same discipline this repo's own existing
 * module-boundary/contract tests already use for other
 * source-level architectural invariants — is that the implementation
 * itself is actually built the required way, not merely designed that
 * way in a comment.
 */
const REPO_ROOT = process.cwd();

function readSource(relativePath: string): string {
  return readFileSync(join(REPO_ROOT, relativePath), "utf8");
}

describe("DashboardUnsavedChangesProvider — keyed-registry contract", () => {
  const source = readSource("src/components/forms/dashboard-unsaved-changes-guard.tsx");

  it("the dirty registry is a Set, never a single shared boolean", () => {
    expect(source).toMatch(/useRef<Set<string>>\(new Set\(\)\)/);
  });

  it("setScopeDirty takes a scopeId, so clearing one scope cannot be expressed without naming it", () => {
    expect(source).toMatch(/setScopeDirty:\s*\(scopeId:\s*string,\s*dirty:\s*boolean\)\s*=>\s*void/);
  });

  it("confirmIfDirty's own immediate-run branch checks the registry's size, not a single boolean field", () => {
    expect(source).toMatch(/dirtyScopeIdsRef\.current\.size === 0/);
  });

  it("no top-level function in this file clears the whole registry at once (e.g. a bare `.clear()` call)", () => {
    expect(source).not.toMatch(/dirtyScopeIdsRef\.current\.clear\(/);
  });
});

describe("UnsavedChangesScope — per-instance registration contract", () => {
  const source = readSource("src/components/forms/unsaved-changes-scope.tsx");

  it("derives a stable, per-mount scope id via useId, never a shared constant", () => {
    expect(source).toMatch(/const scopeId = useId\(\);/);
  });

  it("reports dirty state keyed by that same scope id, not a bare boolean call", () => {
    expect(source).toMatch(/setScopeDirty\(scopeId, isDirty\)/);
  });

  it("its own cleanup clears only this one scope's id — never anyone else's", () => {
    expect(source).toMatch(/return \(\) => dashboardGuard\?\.setScopeDirty\(scopeId, false\);/);
  });
});
