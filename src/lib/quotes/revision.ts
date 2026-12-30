import "server-only";

/**
 * F1.2D.2A follow-up — the single, canonical implementation of the
 * Quote revision-token mechanism (independent review: this was
 * previously duplicated, near-identically, across
 * src/app/(dashboard)/quotes/actions.ts and
 * src/app/portal/(app)/quotes/actions.ts, which risked Staff and Portal
 * behavior silently diverging if one copy was ever changed without the
 * other). Every Quote mutation that acts on an EXISTING row requires an
 * `expectedUpdatedAt` — the exact ISO string of that row's own
 * `updatedAt` as the caller last observed it (bound into a Server
 * Action at render time, or otherwise supplied by an already-informed
 * caller), never re-derived from a fresh read performed inside the
 * action itself ("Fetching the latest revision inside the Server Action
 * and using it as the caller's expected revision is insufficient for
 * stale browser sessions").
 *
 * This follows src/lib/invoices/pdf/issue-invoice.ts's own already-
 * shipped `expectedUpdatedAt`/`isCanonicalIso`/monotonic-`nextUpdatedAt`
 * pattern exactly (Invoice's own copy is deliberately left untouched and
 * unrelated here — this module is Quote-specific, matching Quote's own
 * schema-identical `updatedAt` column: both `TIMESTAMP(3)`, millisecond
 * precision, confirmed directly against this project's own migration
 * SQL).
 *
 * The real protection, in every caller, is always the final, single
 * guarded `updateMany`'s own WHERE clause (`updatedAt: expectedDate`),
 * never an earlier same-transaction read: under Postgres READ COMMITTED
 * (this project's — and Prisma's — default) isolation, two statements
 * in one transaction are not guaranteed to see the same snapshot if a
 * concurrent transaction commits in between. Whenever a guarded
 * `updateMany` actually matches a row, that alone proves `updatedAt` was
 * still exactly `expectedDate` at the instant of that UPDATE — which,
 * since every write path to Quote bumps `updatedAt` (this module's own
 * `nextRevision` below, used everywhere), also proves nothing else
 * committed against that row since the caller's own observation.
 */

/**
 * Whether `raw` is both a `string` AND a canonical ISO-8601 instant —
 * i.e. `new Date(raw).toISOString() === raw` exactly, round-tripping
 * with no loss or reformatting.
 *
 * Deliberately typed to accept `unknown`, not `string`: a Server
 * Action's own TypeScript parameter type (`expectedUpdatedAt: string`)
 * is erased at runtime and provides no actual protection against a
 * crafted request that bypasses the generated client bundle entirely —
 * Next.js's own Server Action deserialization does not enforce a
 * parameter's declared type before the action body runs. This function
 * is therefore the real runtime boundary, and is safe against every
 * input shape that can arrive there:
 *
 * - `undefined`/`null`: `new Date(undefined)` and `new Date(null)`
 *   either produce an Invalid Date (NaN getTime, rejected by the first
 *   check) or coerce to a valid Date (`null` -> epoch 0) whose
 *   `toISOString()` output can never equal `null` under `===` (rejected
 *   by the second check, a strict comparison against the ORIGINAL
 *   value, never a stringified one).
 * - Any non-string JSON value (number, boolean, array, plain object):
 *   same reasoning — `typeof raw === "string"` is checked FIRST, before
 *   `raw` is ever passed to `new Date(...)`, so none of these can reach
 *   the Date parsing step at all.
 * - Empty string, whitespace, non-ISO or partially-ISO strings (a date
 *   without a time component, a timezone-offset form instead of "Z",
 *   trailing/leading characters, lowercase "t"/"z"): `new Date(...)`
 *   either fails to parse (NaN) or parses successfully but its own
 *   canonical `toISOString()` output differs byte-for-byte from the
 *   non-canonical input that was supplied — rejected by the
 *   round-trip-equality check either way.
 * - Out-of-range / boundary timestamps: `new Date(...)` itself defines
 *   the representable range (approximately ±275,760 years from the
 *   epoch); anything outside it already produces an Invalid Date
 *   (NaN getTime), handled identically to any other malformed input —
 *   no separate bounds check is needed or added.
 *
 * Never throws for any input shape — every branch is itself a type
 * guard or a comparison, never a call that can reject.
 */
export function isCanonicalIso(raw: unknown): raw is string {
  if (typeof raw !== "string") return false;
  const date = new Date(raw);
  return !Number.isNaN(date.getTime()) && date.toISOString() === raw;
}

/**
 * Strictly-monotonic replacement for Prisma's implicit `@updatedAt`
 * stamp. A bare `new Date()` is not safe on its own: two writes
 * completing within the same millisecond (TIMESTAMP(3) precision) would
 * otherwise leave the stored value unchanged relative to `current`, and
 * a clock that has not advanced — or a row already pushed ahead of the
 * real wall clock by an earlier call to this very function — could
 * otherwise leave the new value LESS than or equal to `current`, failing
 * to invalidate a token that should no longer be valid. Taking the max
 * of the real current time and `current + 1ms` guarantees the result is
 * always strictly greater than `current`, regardless of wall-clock
 * behavior in either direction.
 */
export function nextRevision(current: Date, now: Date = new Date()): Date {
  return new Date(Math.max(now.getTime(), current.getTime() + 1));
}
