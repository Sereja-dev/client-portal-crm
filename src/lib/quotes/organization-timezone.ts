import "server-only";
import { getOrganizationTimezone } from "@/lib/calendar-events/queries";
import { isUsableTimezone } from "./status";

/**
 * F1.2C pre-push hardening §4. Every Quote-domain consumer that needs an
 * organization's timezone for an expiration calculation should resolve
 * it through this module rather than calling
 * src/lib/calendar-events/queries.ts's own getOrganizationTimezone()
 * directly — that function itself is untouched (it is shared with
 * Calendar Events and is not this phase's own concern); this is a thin
 * wrapper adding exactly one diagnostic on top of its identical return
 * value.
 *
 * The diagnostic: a single, bounded, non-identifying console.warn
 * (matching this codebase's own established convention — see e.g.
 * src/lib/onboarding/next-step-context.ts's or
 * src/lib/signup-attempts/record.ts's identical "[module] fixed message"
 * shape) whenever a persisted timezone value is present but not one this
 * runtime's `Intl` can actually use (status.ts's own isUsableTimezone()).
 * Expected to never fire under normal operation —
 * src/lib/validation/company-profile.ts's own write-time validation
 * already rejects anything isUsableTimezone() would also reject — this
 * exists only to surface the otherwise-invisible case of an
 * already-persisted value failing validation after some future ICU/
 * tzdata change. Never logs the organizationId or the stored value
 * itself (never any identifying or potentially sensitive content), and
 * never fires for a missing/null/empty value — that is the ordinary,
 * expected "no company profile set up yet" case, not a diagnostic-worthy
 * one. Called once per operation (never per Quote/per row), the same as
 * every call site already resolves the timezone today.
 */
const UNUSABLE_TIMEZONE_WARNING =
  "[quotes] An organization's persisted timezone is set but not usable by this runtime — Quote expiration calculations fell back to UTC for it.";

export function logIfOrganizationTimezoneUnusable(timezone: string | null | undefined): void {
  if (timezone && !isUsableTimezone(timezone)) {
    console.warn(UNUSABLE_TIMEZONE_WARNING);
  }
}

export async function resolveQuoteOrganizationTimezone(organizationId: string): Promise<string | null> {
  const timezone = await getOrganizationTimezone(organizationId);
  logIfOrganizationTimezoneUnusable(timezone);
  return timezone;
}
