import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createScopeIdRegistry } from "@/lib/forms/scope-id-registry";

/**
 * F1.2D.2D.1 — source-contract coverage for the one architectural
 * correction this task's own instructions call out explicitly: the
 * dashboard-wide dirty (and, independent review §2/§3, pending) registry
 * must be keyed by independent, stable scope ids (a `Set`/`Map`), never a
 * single shared mutable boolean that would let one clean/unmounting scope
 * erase another's own registration.
 *
 * This repository has no jsdom/@testing-library/react harness (see
 * unsaved-changes-scope.test.tsx's own header comment), so there is no
 * way to actually mount two independent `UnsavedChangesScope` instances
 * side by side in a unit test and observe them interact — and the real
 * application never does so either (exactly one guarded form is ever
 * mounted at a time today). What IS directly, deterministically
 * verifiable — independent review §9H — is the minimal registry logic
 * itself, extracted into the plain, dependency-free `createScopeIdRegistry`
 * module below (no React, no DOM), exercised with real executable
 * assertions rather than only read as source text. The remaining
 * source-contract checks confirm the actual provider/scope/leaf files are
 * genuinely built on that same module, not merely designed that way in a
 * comment.
 */
const REPO_ROOT = process.cwd();

function readSource(relativePath: string): string {
  return readFileSync(join(REPO_ROOT, relativePath), "utf8");
}

describe("createScopeIdRegistry — executable, direct-runtime proof", () => {
  it("starts with nothing registered", () => {
    const registry = createScopeIdRegistry();
    expect(registry.hasAny).toBe(false);
    expect(registry.size).toBe(0);
  });

  it("two independent ids coexist — clearing one never erases the other", () => {
    const registry = createScopeIdRegistry();
    registry.set("save", true);
    registry.set("issue", true);
    expect(registry.size).toBe(2);
    expect(registry.hasAny).toBe(true);

    registry.set("save", false);
    expect(registry.hasAny).toBe(true);
    expect(registry.snapshot()).toEqual(["issue"]);

    registry.set("issue", false);
    expect(registry.hasAny).toBe(false);
    expect(registry.size).toBe(0);
  });

  it("repeated registration of the same id is idempotent", () => {
    const registry = createScopeIdRegistry();
    registry.set("a", true);
    registry.set("a", true);
    registry.set("a", true);
    expect(registry.size).toBe(1);

    registry.set("a", false);
    registry.set("a", false);
    expect(registry.size).toBe(0);
    expect(registry.hasAny).toBe(false);
  });

  it("clearing an id that was never registered is a safe no-op", () => {
    const registry = createScopeIdRegistry();
    registry.set("never-registered", false);
    expect(registry.size).toBe(0);
  });

  it("re-registering an id after it was cleared works exactly like a fresh registration", () => {
    const registry = createScopeIdRegistry();
    registry.set("a", true);
    registry.set("a", false);
    registry.set("a", true);
    expect(registry.hasAny).toBe(true);
    expect(registry.snapshot()).toEqual(["a"]);
  });
});

describe("DashboardUnsavedChangesProvider — keyed-registry contract", () => {
  const source = readSource("src/components/forms/dashboard-unsaved-changes-guard.tsx");

  it("the dirty registry is built on the shared, Set-backed createScopeIdRegistry — never a single shared boolean", () => {
    expect(source).toMatch(/dirtyRegistryRef = useRef\(createScopeIdRegistry\(\)\)/);
  });

  it("the pending registry is a SEPARATE registry instance from the dirty one", () => {
    expect(source).toMatch(/pendingRegistryRef = useRef\(createScopeIdRegistry\(\)\)/);
  });

  it("setScopeDirty takes a scopeId, so clearing one scope cannot be expressed without naming it", () => {
    expect(source).toMatch(/setScopeDirty:\s*\(scopeId:\s*string,\s*dirty:\s*boolean\)\s*=>\s*void/);
  });

  it("setScopePending takes a scopeId, so it can never collapse two independent operations into one boolean", () => {
    expect(source).toMatch(/setScopePending:\s*\(scopeId:\s*string,\s*pending:\s*boolean\)\s*=>\s*void/);
  });

  it("confirmIfDirty checks the pending registry FIRST, before ever consulting the dirty registry", () => {
    const pendingCheckIndex = source.indexOf("pendingRegistryRef.current.hasAny");
    const dirtyCheckIndex = source.indexOf("!dirtyRegistryRef.current.hasAny");
    expect(pendingCheckIndex).toBeGreaterThan(-1);
    expect(dirtyCheckIndex).toBeGreaterThan(-1);
    expect(pendingCheckIndex).toBeLessThan(dirtyCheckIndex);
  });

  it("a blocked-pending navigation never stores or queues `run` anywhere", () => {
    const pendingBranch = source.slice(
      source.indexOf("if (pendingRegistryRef.current.hasAny)"),
      source.indexOf("if (!dirtyRegistryRef.current.hasAny)"),
    );
    expect(pendingBranch).not.toMatch(/pendingRunRef\.current\s*=/);
  });

  it("no top-level function in this file clears the whole dirty registry at once (e.g. a bare `.clear()` call)", () => {
    expect(source).not.toMatch(/dirtyRegistryRef\.current\.clear\(/);
  });

  it("no top-level function in this file clears the whole pending registry at once", () => {
    expect(source).not.toMatch(/pendingRegistryRef\.current\.clear\(/);
  });

  it("the open/already-open decision reads the native dialog's own `isOpen()` directly, never a parallel piece of React state", () => {
    expect(source).toMatch(/dialogRef\.current\?\.isOpen\(\)/);
    expect(source).not.toMatch(/useState\(false\)/);
  });

  it("onConfirm clears pendingRunRef BEFORE invoking it — consumed at most once", () => {
    const onConfirmBody = source.slice(source.indexOf("onConfirm={() => {"), source.indexOf("onDismiss={() => {"));
    const clearIndex = onConfirmBody.indexOf("pendingRunRef.current = null");
    const invokeIndex = onConfirmBody.indexOf("run?.()");
    expect(clearIndex).toBeGreaterThan(-1);
    expect(invokeIndex).toBeGreaterThan(-1);
    expect(clearIndex).toBeLessThan(invokeIndex);
  });

  it("F1.2D.2D.1 independent review (final round) §3 — the dialog is wired with onDismiss, not onClose, for clearing pendingRunRef", () => {
    expect(source).toMatch(/onDismiss=\{\(\) => \{/);
    const onDismissBody = source.slice(source.indexOf("onDismiss={() => {"));
    expect(onDismissBody.indexOf("pendingRunRef.current = null")).toBeGreaterThan(-1);
  });

  it("F1.2D.2D.1 independent review (final round) §3 — this file never passes onClose to ConfirmDialog (the stale-close race's own root cause)", () => {
    expect(source).not.toMatch(/onClose=\{/);
  });
});

describe("ConfirmDialog — onDismiss fires synchronously for every non-confirm dismissal path", () => {
  const source = readSource("src/components/ui/confirm-dialog.tsx");

  it("the native cancel event (Escape) is wired to onDismiss", () => {
    expect(source).toMatch(/onCancel=\{\(\) => onDismiss\?\.\(\)\}/);
  });

  it("the backdrop click calls onDismiss before close()", () => {
    const clickBody = source.slice(source.indexOf("onClick={(event) => {"), source.indexOf("}}\n    >"));
    const dismissIndex = clickBody.indexOf("onDismiss?.()");
    const closeIndex = clickBody.indexOf("dialogRef.current?.close()");
    expect(dismissIndex).toBeGreaterThan(-1);
    expect(closeIndex).toBeGreaterThan(-1);
    expect(dismissIndex).toBeLessThan(closeIndex);
  });

  it("onDismiss?.() appears exactly three times — the native cancel event, the backdrop click, and the Stay/Cancel button — never for onConfirm's own path", () => {
    const occurrences = source.split("onDismiss?.()").length - 1;
    expect(occurrences).toBe(3);
  });

  it("the Stay/Cancel button (the one with cancelLabel) calls onDismiss before close()", () => {
    const cancelButtonStart = source.indexOf("{cancelLabel}");
    const precedingSlice = source.slice(0, cancelButtonStart);
    const dismissIndex = precedingSlice.lastIndexOf("onDismiss?.()");
    const closeIndex = precedingSlice.lastIndexOf("dialogRef.current?.close()");
    expect(dismissIndex).toBeGreaterThan(-1);
    expect(closeIndex).toBeGreaterThan(-1);
    expect(dismissIndex).toBeLessThan(closeIndex);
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
