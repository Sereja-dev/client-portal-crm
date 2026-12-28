"use client";

import { useSyncExternalStore } from "react";

function subscribeNoop(): () => void {
  return () => {};
}
function getClientSnapshot(): boolean {
  return true;
}
function getServerSnapshot(): boolean {
  return false;
}

/**
 * Same useSyncExternalStore hydration-safety idiom as Tasks' own
 * useIsHydrated (task-list-with-selection.tsx): React calls
 * getServerSnapshot for both the real SSR pass and the first client
 * render, so this starts `false` identically in both, then flips to
 * `true` once mounted — never a hydration-time mismatch.
 */
function useIsHydrated(): boolean {
  return useSyncExternalStore(subscribeNoop, getClientSnapshot, getServerSnapshot);
}

/**
 * Invoice.createdAt is a real timestamp, not a date-only value — see
 * formatDateOnlyForDisplay's own doc comment, which is explicit that it
 * must never be used for createdAt/paidAt. A DRAFT invoice's "Created"
 * date is meant to show the viewer's own local calendar day, not the
 * server's — the identical confirmed hydration-mismatch class already
 * fixed for Tasks' completedAt/createdAt
 * (task-list-with-selection.tsx): before hydration, a deterministic UTC
 * rendering, identical on the server and the first client paint (so no
 * React #418); once mounted, the viewer's real local calendar date.
 *
 * This is the one genuinely client-rendered piece inside the otherwise
 * plain-Server-Component Invoices tabs (Project Hub and Client Hub) —
 * everything else in either tab stays server-only, never hydrates, and
 * so carries no such risk. A pure Server Component has no way to know
 * the viewer's actual browser timezone; this small client island is
 * what makes "viewer-local calendar day" possible at all for createdAt.
 */
export function InvoiceCreatedDate({ createdAt }: { createdAt: Date }) {
  const isHydrated = useIsHydrated();
  return (
    <>{isHydrated ? createdAt.toLocaleDateString("en-US") : createdAt.toLocaleDateString("en-US", { timeZone: "UTC" })}</>
  );
}
