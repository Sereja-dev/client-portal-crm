import type { QuoteStatus } from "@/generated/prisma/browser";

/**
 * Quotes / Estimates Phase 1 — the single source of truth for every
 * derived Quote status question (docs: the approved Quotes architecture
 * audit + this phase's own correction task). No I/O, no Prisma Client
 * import, no `new Date()` call anywhere in this file by default — `now`
 * is always an optional, explicit, injected parameter (defaulting to a
 * fresh `new Date()` only at the actual call site inside each function),
 * matching the same determinism/testability discipline
 * src/lib/invoices/lifecycle.ts's own `computePaidAtUpdate()` already
 * established.
 *
 * Only DRAFT/SENT/APPROVED/DECLINED are ever a real, persisted
 * QuoteStatus value (see Quote's own schema comment). EXPIRED and
 * CONVERTED are both derived here, never stored — every consumer
 * (a future Server Action, a future UI) must call these functions rather
 * than re-deriving either rule inline a second time, the same
 * "centralize it in one module" discipline src/lib/leads/stages.ts
 * already established for Lead's own stage semantics.
 *
 * No UI colors/styles/labels of any kind belong in this file — that is a
 * later phase's own concern (see src/components/leads/lead-stage-badge.tsx
 * for the equivalent Lead-side separation).
 */

export type QuoteExpiryInput = {
  status: QuoteStatus;
  validUntil: Date | null;
  /**
   * The issuing organization's own persisted IANA timezone (see
   * src/lib/calendar-events/queries.ts's own getOrganizationTimezone() —
   * the established, single source for this app's per-organization
   * timezone, reused here rather than inventing a second one). Never the
   * server's ambient zone, the viewer's browser zone, or another
   * organization's. Falls back to "UTC" (organizationCalendarDate()'s own
   * behavior below) when omitted, null, empty, or not a timezone this
   * runtime's `Intl` can actually use (isUsableTimezone() below) — never
   * silently discarded merely for being absent from
   * `Intl.supportedValuesOf("timeZone")`, which excludes several real,
   * still-`Intl.DateTimeFormat`-accepted identifiers an already-persisted
   * value could legitimately hold (e.g. "UTC" itself, or a legacy alias
   * like "US/Pacific") — see isUsableTimezone()'s own doc comment, and
   * deliberately different from src/lib/validation/company-profile.ts's
   * own write-time VALID_TIMEZONES check (a different concern: guiding
   * new input toward one canonical modern identifier, not correctly
   * using whatever is already stored).
   */
  organizationTimezone?: string | null;
  /** Injected for determinism/testability — defaults to `new Date()` only at the call site, never read from module state. */
  now?: Date;
};

/**
 * Whether this runtime's `Intl` can actually use `timeZone` — determined
 * by the only authoritative source for that question (whether
 * `Intl.DateTimeFormat` itself accepts it), never by membership in
 * `Intl.supportedValuesOf("timeZone")` alone. Confirmed by direct
 * enumeration (F1.2C pre-push review) that several real, still-accepted
 * identifiers are absent from that canonical list on this exact runtime
 * — "UTC" itself, plus legacy aliases such as "US/Pacific", "GB",
 * "Singapore", "Etc/UTC" — each of which `Intl.DateTimeFormat` resolves
 * to a correct, real zone without throwing. Using `supportedValuesOf`
 * alone would silently discard any organization's legitimately-usable
 * stored value that happens to be one of these, replacing it with UTC
 * for every expiration calculation with no error and no indication
 * anything was wrong.
 */
export function isUsableTimezone(timeZone: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone });
    return true;
  } catch {
    return false;
  }
}

/**
 * The issuing organization's own current calendar date at `now`, in its
 * own timezone — represented in the identical UTC-midnight date-only
 * convention `validUntil` already uses (src/lib/invoices/date-only.ts's
 * own parseDateOnly contract), so a plain numeric `.getTime()` comparison
 * against `validUntil` is always correct. No fixed-24-hour-duration
 * arithmetic anywhere: leap days, DST transitions, and month/year
 * boundaries all fall out correctly for free, because `Intl`'s own
 * formatted wall-clock date components already account for every one of
 * them — converting an INSTANT to a local calendar date (unlike the
 * reverse direction) is never ambiguous or nonexistent, so no fixed-point
 * resolution of the kind src/lib/calendar-events/timezone.ts's own
 * resolveWallClockToInstant() needs is required here.
 *
 * Deliberately emits no diagnostic of any kind for an unusable
 * `organizationTimezone` — this function must stay pure and free of any
 * side effect (this module's own header comment: no I/O, nothing beyond
 * a plain calculation). The one, explicit, call-site-level place that
 * discipline is relaxed is src/lib/quotes/organization-timezone.ts's own
 * logIfOrganizationTimezoneUnusable()/resolveQuoteOrganizationTimezone()
 * — callers resolving a real organization's timezone from storage should
 * go through those, not call getOrganizationTimezone() directly, so the
 * one bounded diagnostic they provide is never bypassed.
 */
export function organizationCalendarDate(now: Date, organizationTimezone?: string | null): Date {
  const timeZone = organizationTimezone && isUsableTimezone(organizationTimezone) ? organizationTimezone : "UTC";
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now);
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value);
  return new Date(Date.UTC(get("year"), get("month") - 1, get("day")));
}

/**
 * The one shared, pure date-only predicate behind every "has this
 * validUntil's organization-local calendar day already passed" question
 * in the Quote domain (F1.2C review §8) — used both by isQuoteExpired()
 * below (gated on status === "SENT") and by sendQuoteAction's own
 * DRAFT-send guard (src/app/(dashboard)/quotes/actions.ts), which asks
 * the identical date question without any status gate of its own (a
 * DRAFT is never "expired" in the EXPIRED-derived-status sense, but it
 * can still have an already-past validUntil that blocks sending).
 * `organizationToday` is always the caller's own already-resolved
 * organizationCalendarDate() result — this function performs no
 * timezone resolution of its own.
 */
export function isValidUntilPast(validUntil: Date | null, organizationToday: Date): boolean {
  return validUntil !== null && validUntil.getTime() < organizationToday.getTime();
}

/**
 * EXPIRED is derived, never stored: only a SENT Quote can be expired (a
 * DRAFT was never sent, and APPROVED/DECLINED are already resolved
 * outcomes — a Quote approved before its own deadline stays approved
 * even if `validUntil` has since passed; re-opening an APPROVED/DECLINED
 * Quote for a fresh round is what the DRAFT-first re-send rule is for,
 * not this check). `validUntil === null` means "no expiry was ever set"
 * — never treated as expired.
 *
 * Boundary (approved correction — F1.2C): a Quote remains valid through
 * its ENTIRE selected `validUntil` calendar day, inclusive, in the
 * issuing organization's own local timezone — it becomes expired only at
 * the start of the following organization-local calendar day, never a
 * few hours into `validUntil`'s own day (the previously-shipped bare
 * instant comparison's own defect, confirmed and fixed here).
 */
export function isQuoteExpired({ status, validUntil, organizationTimezone, now }: QuoteExpiryInput): boolean {
  if (status !== "SENT") return false;
  const organizationToday = organizationCalendarDate(now ?? new Date(), organizationTimezone);
  return isValidUntilPast(validUntil, organizationToday);
}

export type QuoteConvertedInput = {
  convertedInvoiceId: string | null | undefined;
};

/** CONVERTED is derived, never stored: a Quote is converted exactly when it has a linked Invoice. */
export function isQuoteConverted({ convertedInvoiceId }: QuoteConvertedInput): boolean {
  return convertedInvoiceId !== null && convertedInvoiceId !== undefined;
}

/**
 * Whether this Quote's own financial content (line items, totals,
 * discount/tax, recipient) may still be edited right now. APPROVED is
 * immutable — once a client has accepted a Quote, nothing may silently
 * change what they saw (see this module's own header comment and Quote's
 * own `approvedAt` field comment). A converted Quote (a real Invoice
 * already exists from it) is likewise never editable, regardless of its
 * own stored status — it is now a historical record of exactly what was
 * converted. `convertedInvoiceId` is optional here precisely so a caller
 * that hasn't loaded it (or knows it can't apply, e.g. a brand-new
 * in-memory draft) can still ask this question from `status` alone.
 */
export function isQuoteEditable(status: QuoteStatus, convertedInvoiceId?: string | null): boolean {
  if (isQuoteConverted({ convertedInvoiceId })) return false;
  return status !== "APPROVED";
}

/**
 * Whether this Quote may currently be approved (or declined — the two
 * share the same precondition: a live, still-open offer). Only a SENT
 * Quote qualifies, and only if it hasn't already expired — an expired
 * Quote must be reactivated (moved back to DRAFT and re-sent) before it
 * can be approved again, never approved directly past its own deadline.
 */
export function isQuoteApprovable({ status, validUntil, organizationTimezone, now }: QuoteExpiryInput): boolean {
  if (status !== "SENT") return false;
  return !isQuoteExpired({ status, validUntil, organizationTimezone, now });
}
