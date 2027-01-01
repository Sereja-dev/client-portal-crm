/**
 * F1.2D.2D.1 independent review §9H — the minimal, pure id-registry logic
 * `DashboardUnsavedChangesProvider` needs TWICE (once for "which scopes are
 * currently dirty," once for "which scopes currently have an operation
 * pending"), extracted so it is directly, synchronously testable with plain
 * unit tests — no React, no DOM, no jsdom-less workaround required.
 *
 * Deliberately a `Set<string>`, never a single shared boolean: several
 * independent registrations must coexist (QuoteForm's own Save pending and
 * QuoteSendControl's own Issue pending, both under the same dashboard
 * shell) without one clearing or overwriting the other's entry. `set`
 * is idempotent — registering the same id with the same `active` value
 * twice (React Strict Mode's own double effect invocation, or a caller's
 * own optimistic synchronous mark followed by its own later reactive
 * confirmation) never changes the registry's own observable state a
 * second time.
 */
export function createScopeIdRegistry() {
  const ids = new Set<string>();

  return {
    /** Adds (active=true) or removes (active=false) one id. Idempotent. */
    set(id: string, active: boolean): void {
      if (active) {
        ids.add(id);
      } else {
        ids.delete(id);
      }
    },
    /** True while at least one id is currently registered active. */
    get hasAny(): boolean {
      return ids.size > 0;
    },
    /** The current count of registered active ids — exposed for tests only. */
    get size(): number {
      return ids.size;
    },
    /** A snapshot of the currently-registered ids — exposed for tests only. */
    snapshot(): string[] {
      return Array.from(ids);
    },
  };
}

export type ScopeIdRegistry = ReturnType<typeof createScopeIdRegistry>;
