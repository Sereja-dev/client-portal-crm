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
 * Same useSyncExternalStore hydration-safety idiom as InvoiceCreatedDate
 * (src/components/invoices/invoice-created-date.tsx): React calls
 * getServerSnapshot for both the real SSR pass and the first client
 * render, so this starts `false` identically in both, then flips to
 * `true` once mounted — never a hydration-time mismatch.
 */
function useIsHydrated(): boolean {
  return useSyncExternalStore(subscribeNoop, getClientSnapshot, getServerSnapshot);
}

/**
 * Quote.createdAt is a real timestamp, not a date-only value — see
 * formatDateOnlyForDisplay's own doc comment, which is explicit that it
 * must never be used for createdAt. A DRAFT Quote's "Created" date is
 * meant to show the viewer's own local calendar day, not the server's:
 * before hydration, a deterministic UTC rendering, identical on the
 * server and the first client paint (so no React #418); once mounted,
 * the viewer's real local calendar date.
 */
export function QuoteCreatedDate({ createdAt }: { createdAt: Date }) {
  const isHydrated = useIsHydrated();
  return (
    <>{isHydrated ? createdAt.toLocaleDateString("en-US") : createdAt.toLocaleDateString("en-US", { timeZone: "UTC" })}</>
  );
}
