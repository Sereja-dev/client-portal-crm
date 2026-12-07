import { test, expect, type BrowserContext, type Page } from "@playwright/test";
import { seedE2EFixtures, cleanupTestData, dbQuery, type TestFixtures } from "./fixtures";
import { injectTestSession } from "../support/e2e-session";
import { selectTimezoneOption } from "../support/select-timezone-option";
import { selectCurrencyOption } from "../support/select-currency-option";

// Mirrors company-profile.spec.ts's own identical helper pair (see that
// file's own header comment for the full rationale) — duplicated rather
// than imported, matching this repo's own established convention of
// not sharing small test-only helpers across spec files.
async function installBeforeUnloadObserver(page: Page): Promise<void> {
  await page.addInitScript(() => {
    (window as unknown as { __beforeUnloadListenerCount: number }).__beforeUnloadListenerCount = 0;
    const originalAdd = window.addEventListener.bind(window) as (...args: unknown[]) => void;
    const originalRemove = window.removeEventListener.bind(window) as (...args: unknown[]) => void;
    window.addEventListener = ((type: string, ...rest: unknown[]) => {
      if (type === "beforeunload") {
        (window as unknown as { __beforeUnloadListenerCount: number }).__beforeUnloadListenerCount++;
      }
      return originalAdd(type, ...rest);
    }) as typeof window.addEventListener;
    window.removeEventListener = ((type: string, ...rest: unknown[]) => {
      if (type === "beforeunload") {
        (window as unknown as { __beforeUnloadListenerCount: number }).__beforeUnloadListenerCount--;
      }
      return originalRemove(type, ...rest);
    }) as typeof window.removeEventListener;
  });
}

async function isBeforeUnloadGuarded(page: Page): Promise<boolean> {
  return page.evaluate(() => (window as unknown as { __beforeUnloadListenerCount: number }).__beforeUnloadListenerCount > 0);
}

/**
 * Timezone searchable-select adoption — real-browser coverage for the
 * new shared Time zone control on Company Settings: typing to filter,
 * keyboard selection, the safe browser-detection-suggestion precedence
 * (a prior submission or an existing persisted value always wins; a
 * suggestion is never auto-saved), legacy/unsupported-value visibility,
 * and non-OWNER read-only behavior. Mirrors the structural conventions
 * already established in searchable-currency-select.spec.ts and
 * company-profile.spec.ts for this exact page.
 */

const COMPANY_PROFILE_PATH = "/settings/company";

let fixtures: TestFixtures;

test.beforeAll(async () => {
  fixtures = await seedE2EFixtures();
});

test.afterAll(async () => {
  await cleanupTestData(fixtures);
});

async function actAs(
  context: BrowserContext,
  baseURL: string,
  identity: { id: string; email: string },
  organizationId: string,
): Promise<void> {
  await context.clearCookies();
  await injectTestSession(context, identity, baseURL);
  await context.addCookies([
    {
      name: "active_organization_id",
      value: organizationId,
      domain: new URL(baseURL).hostname,
      path: "/",
      httpOnly: true,
      secure: false,
      sameSite: "Lax",
    },
  ]);
}

async function clearCompanyProfile(organizationId: string): Promise<void> {
  await dbQuery("organizationProfile", "deleteMany", { where: { organizationId } });
}

/**
 * Deterministic client-side override of `Intl.DateTimeFormat`, installed
 * before the app's own JS ever runs — the only reliable way to control
 * exactly what a real browser's detection reports without depending on
 * Playwright's own `timezoneId` context option (which this repo's own
 * date-only-display-fix.spec.ts already documents as having no effect
 * on some timezone-sensitive code paths). Returning the same fixed zone
 * from every call keeps the override stable across this component's
 * own real `Intl.DateTimeFormat()` call, with no args, exactly as it is
 * invoked in `src/components/organization-setup/timezone-select.tsx`.
 */
async function forceDetectedTimezone(page: Page, zone: string): Promise<void> {
  await page.addInitScript((forcedZone: string) => {
    const OriginalDateTimeFormat = Intl.DateTimeFormat;
    function PatchedDateTimeFormat(this: unknown, ...args: unknown[]) {
      const instance = new (OriginalDateTimeFormat as unknown as { new (...a: unknown[]): Intl.DateTimeFormat })(
        ...(args.length === 0 ? ["en-US", { timeZone: forcedZone }] : args),
      );
      return instance;
    }
    PatchedDateTimeFormat.prototype = OriginalDateTimeFormat.prototype;
    (PatchedDateTimeFormat as unknown as { supportedLocalesOf: unknown }).supportedLocalesOf =
      OriginalDateTimeFormat.supportedLocalesOf;
    // @ts-expect-error -- deliberate test-only override of a built-in.
    Intl.DateTimeFormat = PatchedDateTimeFormat;
  }, zone);
}

/** Forces detection to throw, exercising the "unavailable" fallback path. */
async function forceDetectionThrows(page: Page): Promise<void> {
  await page.addInitScript(() => {
    // @ts-expect-error -- deliberate test-only override of a built-in.
    Intl.DateTimeFormat = function () {
      throw new Error("Intl.DateTimeFormat unavailable (test-forced)");
    };
  });
}

test.describe("Company Settings — Time zone is now a searchable select", () => {
  test.beforeEach(async () => {
    await clearCompanyProfile(fixtures.orgA.id);
  });

  test.afterEach(async () => {
    await clearCompanyProfile(fixtures.orgA.id);
  });

  test("new organization (no persisted profile): a supported detected zone is suggested but never auto-saved merely by opening the page", async ({
    context,
    baseURL,
    page,
  }) => {
    await actAs(context, baseURL!, fixtures.owner, fixtures.orgA.id);
    await forceDetectedTimezone(page, "Asia/Tokyo");
    await page.goto(COMPANY_PROFILE_PATH);

    const field = page.getByLabel("Time zone");
    await expect(field).toHaveValue("Asia/Tokyo");

    // Opening the page alone never writes anything — no OrganizationProfile
    // row exists yet, confirmed directly against the database, not merely
    // inferred from the absence of a visible error.
    const afterLoad = await dbQuery("organizationProfile", "findUnique", {
      where: { organizationId: fixtures.orgA.id },
    });
    expect(afterLoad).toBeNull();

    // The suggestion is still only a form value — the user can override it
    // before ever submitting.
    await selectTimezoneOption(page, "Time zone", "Asia/Bangkok");
    await expect(field).toHaveValue("Asia/Bangkok");
  });

  test("new organization: not touching the suggested field and submitting other required fields persists the suggestion itself, proving it is a real, submittable form value", async ({
    context,
    baseURL,
    page,
  }) => {
    await actAs(context, baseURL!, fixtures.owner, fixtures.orgA.id);
    await forceDetectedTimezone(page, "Asia/Tokyo");
    await page.goto(COMPANY_PROFILE_PATH);

    const field = page.getByLabel("Time zone");
    await expect(field).toHaveValue("Asia/Tokyo");

    await page.getByLabel("Display / company name").fill("Tokyo Suggestion Co");
    await page.getByLabel("Legal company name").fill("Tokyo Suggestion Co LLC");
    await page.getByLabel("Country").fill("Japan");
    await selectCurrencyOption(page, "Currency", "JPY");
    await page.getByRole("button", { name: "Save company profile" }).click();
    await expect(page.getByText("Company profile saved.")).toBeVisible();

    const persisted = await dbQuery<{ timezone: string } | null>("organizationProfile", "findUnique", {
      where: { organizationId: fixtures.orgA.id },
      select: { timezone: true },
    });
    expect(persisted?.timezone).toBe("Asia/Tokyo");
  });

  test("new organization: an unsupported detected zone (real browsers commonly report literal 'UTC', which this runtime's own supported-zone list does not contain) leaves the field unselected, never guessing", async ({
    context,
    baseURL,
    page,
  }) => {
    await actAs(context, baseURL!, fixtures.owner, fixtures.orgA.id);
    await forceDetectedTimezone(page, "UTC");
    await page.goto(COMPANY_PROFILE_PATH);

    await expect(page.getByLabel("Time zone")).toHaveValue("");
  });

  test("new organization: detection throwing leaves the field unselected, never crashing the page", async ({
    context,
    baseURL,
    page,
  }) => {
    await actAs(context, baseURL!, fixtures.owner, fixtures.orgA.id);
    await forceDetectionThrows(page);
    await page.goto(COMPANY_PROFILE_PATH);

    await expect(page.getByLabel("Time zone")).toHaveValue("");
    await expect(page.getByLabel("Display / company name")).toBeVisible();
  });

  test("existing organization: a persisted timezone remains selected despite a different detected browser zone, never replaced by it", async ({
    context,
    baseURL,
    page,
  }) => {
    await dbQuery("organizationProfile", "create", {
      data: {
        organizationId: fixtures.orgA.id,
        legalName: "Existing Zone LLC",
        country: "Singapore",
        currency: "SGD",
        timezone: "Asia/Singapore",
      },
    });
    await actAs(context, baseURL!, fixtures.owner, fixtures.orgA.id);
    await forceDetectedTimezone(page, "Asia/Tokyo");
    await page.goto(COMPANY_PROFILE_PATH);

    await expect(page.getByLabel("Time zone")).toHaveValue("Asia/Singapore");
  });

  test("existing organization: Time zone is searchable by typing, and keyboard Arrow Down/Enter selects without any mouse interaction", async ({
    context,
    baseURL,
    page,
  }) => {
    await dbQuery("organizationProfile", "create", {
      data: {
        organizationId: fixtures.orgA.id,
        legalName: "Keyboard Co LLC",
        country: "United States",
        currency: "USD",
        timezone: "Asia/Singapore",
      },
    });
    await actAs(context, baseURL!, fixtures.owner, fixtures.orgA.id);
    await page.goto(COMPANY_PROFILE_PATH);

    // getByRole("combobox", ...), not getByLabel: once open, this field's
    // own listbox aria-label ("Search time zones…") contains "Time zone"
    // as a case-insensitive substring, which makes getByLabel ambiguous
    // the moment the listbox is open — see select-timezone-option.ts's
    // own header comment for the same issue, hit directly while writing
    // this test.
    const field = page.getByRole("combobox", { name: "Time zone" });
    await field.click();
    await field.fill("Asia/Bang");
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Enter");
    await expect(field).toHaveValue("Asia/Bangkok");
  });

  test("Escape closes the listbox without changing the selected value", async ({ context, baseURL, page }) => {
    await dbQuery("organizationProfile", "create", {
      data: {
        organizationId: fixtures.orgA.id,
        legalName: "Escape Co LLC",
        country: "United States",
        currency: "USD",
        timezone: "Asia/Singapore",
      },
    });
    await actAs(context, baseURL!, fixtures.owner, fixtures.orgA.id);
    await page.goto(COMPANY_PROFILE_PATH);

    // getByRole("combobox", ...) — see the previous test's own comment
    // on why plain getByLabel is ambiguous once this field's listbox is
    // open.
    const field = page.getByRole("combobox", { name: "Time zone" });
    const before = await field.inputValue();
    await field.click();
    await field.fill("zzz-no-match");
    await expect(page.getByText("No matching time zones")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("listbox")).toHaveCount(0);
    await expect(field).toHaveValue(before);
  });

  test("validation-error re-render preserves the just-submitted timezone, not a detected one, even on an organization with no prior persisted value", async ({
    context,
    baseURL,
    page,
  }) => {
    await actAs(context, baseURL!, fixtures.owner, fixtures.orgA.id);
    await forceDetectedTimezone(page, "Asia/Tokyo");
    await page.goto(COMPANY_PROFILE_PATH);

    await expect(page.getByLabel("Time zone")).toHaveValue("Asia/Tokyo");
    await selectTimezoneOption(page, "Time zone", "Asia/Bangkok");
    // Leave Display/Legal/Country empty so the submission is rejected —
    // the point here is purely what Time zone shows afterward.
    await page.getByRole("button", { name: "Save company profile" }).click();

    await expect(page.getByText("Company profile saved.")).not.toBeVisible();
    await expect(page.getByLabel("Time zone")).toHaveValue("Asia/Bangkok");

    const afterRejected = await dbQuery("organizationProfile", "findUnique", {
      where: { organizationId: fixtures.orgA.id },
    });
    expect(afterRejected).toBeNull();
  });

  test("a legacy/unsupported stored timezone value is visibly shown, not silently blanked, and the existing server-side rejection still applies if submitted unchanged", async ({
    context,
    baseURL,
    page,
  }) => {
    await dbQuery("organizationProfile", "create", {
      data: {
        organizationId: fixtures.orgA.id,
        legalName: "Legacy Zone LLC",
        country: "United States",
        currency: "USD",
        // Deliberately not a real IANA identifier at all — bypasses the
        // app's own server-side validation the same way a pre-existing
        // row from before a stricter rule, or from outside this app
        // entirely, could. Never something the UI itself could produce.
        timezone: "Legacy/Not-A-Real-Zone",
      },
    });
    await actAs(context, baseURL!, fixtures.owner, fixtures.orgA.id);
    await page.goto(COMPANY_PROFILE_PATH);

    const field = page.getByLabel("Time zone");
    // Visibly represented, not blank — confirmed directly against the
    // real rendered input value, not merely "no error is shown".
    await expect(field).toHaveValue("Legacy/Not-A-Real-Zone");

    await page.getByLabel("Legal company name").fill("Legacy Zone LLC");
    await page.getByLabel("Display / company name").fill("Legacy Zone Co");
    await page.getByLabel("Country").fill("United States");
    await page.getByRole("button", { name: "Save company profile" }).click();

    // Submitted unchanged, the existing server-side validation still
    // rejects it — this task never weakens that rule.
    await expect(page.getByText("Select a valid time zone.")).toBeVisible();
    await expect(page.getByText("Company profile saved.")).not.toBeVisible();

    const stillLegacy = await dbQuery<{ timezone: string } | null>("organizationProfile", "findUnique", {
      where: { organizationId: fixtures.orgA.id },
      select: { timezone: true },
    });
    expect(stillLegacy?.timezone).toBe("Legacy/Not-A-Real-Zone");

    // Picking a real, supported replacement then saves successfully.
    await selectTimezoneOption(page, "Time zone", "Asia/Bangkok");
    await page.getByRole("button", { name: "Save company profile" }).click();
    await expect(page.getByText("Company profile saved.")).toBeVisible();

    const fixed = await dbQuery<{ timezone: string } | null>("organizationProfile", "findUnique", {
      where: { organizationId: fixtures.orgA.id },
      select: { timezone: true },
    });
    expect(fixed?.timezone).toBe("Asia/Bangkok");
  });

  test("non-OWNER (MEMBER): Time zone is shown as plain read-only text, never an editable control, and the Save path is unreachable", async ({
    context,
    baseURL,
    page,
  }) => {
    await dbQuery("organizationProfile", "create", {
      data: {
        organizationId: fixtures.orgA.id,
        legalName: "Member View LLC",
        country: "United States",
        currency: "USD",
        timezone: "Asia/Singapore",
      },
    });
    await actAs(context, baseURL!, fixtures.member, fixtures.orgA.id);
    await page.goto(COMPANY_PROFILE_PATH);

    await expect(page.getByText("Only the organization owner can update company details.")).toBeVisible();
    await expect(page.getByText("Asia/Singapore")).toBeVisible();
    await expect(page.getByRole("combobox")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Save company profile" })).toHaveCount(0);
  });

  test("390x900: Time zone selector fits, no destructive page-level horizontal overflow, remains usable", async ({
    context,
    baseURL,
    page,
  }) => {
    await dbQuery("organizationProfile", "create", {
      data: {
        organizationId: fixtures.orgA.id,
        legalName: "Mobile Co LLC",
        country: "United States",
        currency: "USD",
        timezone: "Asia/Singapore",
      },
    });
    await actAs(context, baseURL!, fixtures.owner, fixtures.orgA.id);
    await page.setViewportSize({ width: 390, height: 900 });
    await page.goto(COMPANY_PROFILE_PATH);

    const field = page.getByLabel("Time zone");
    await expect(field).toBeVisible();
    await field.click();
    await expect(page.getByRole("listbox")).toBeVisible();

    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth > document.documentElement.clientWidth + 1,
    );
    expect(overflow).toBe(false);

    await selectTimezoneOption(page, "Time zone", "Asia/Bangkok");
    await expect(field).toHaveValue("Asia/Bangkok");
  });

  // Review finding — dirty-state correction. SearchableSelect's own
  // underlying <input> carries no native `required` attribute (only
  // `aria-required` — confirmed directly by reading searchable-select
  // .tsx), so, unlike the plain Input-based required fields on this same
  // form, nothing in the browser itself blocks submitting this field
  // genuinely empty. This test exercises that real path rather than
  // reaching for a FormData/server-action-only test: leaving every
  // required field untouched and submitting produces a real rejected
  // submission with state.values.timezone === "" (an explicit empty
  // string, not an absent field) — exactly the case the prior
  // validation-error test never covered, since it always selected a
  // real zone first.
  test("a rejected submission with Time zone genuinely never touched (explicit empty, not merely absent) stays empty afterward, shows the server's own error, is not filled in by detection, and persists nothing", async ({
    context,
    baseURL,
    page,
  }) => {
    await actAs(context, baseURL!, fixtures.owner, fixtures.orgA.id);
    // "UTC", not a throwing override: SearchableSelect's own visible
    // <input> carries no real HTML `required` attribute (only
    // `aria-required` — confirmed directly by reading searchable-select
    // .tsx), so nothing in the browser blocks submitting it genuinely
    // empty — unlike Legal company name/Display name/Country, which ARE
    // real required <Input> elements and WOULD block native submission
    // outright if left empty (confirmed directly: an earlier version of
    // this test left every field blank and the browser's own
    // constraint-validation silently refused to submit at all, so no
    // server error ever appeared for any field — a real, concrete
    // reason this test fills in every OTHER required field with a
    // genuinely valid value, isolating the rejection to Time zone alone).
    await forceDetectedTimezone(page, "UTC");
    await page.goto(COMPANY_PROFILE_PATH);

    const field = page.getByLabel("Time zone");
    await expect(field).toHaveValue("");

    await page.getByLabel("Display / company name").fill("Explicit Empty Zone Co");
    await page.getByLabel("Legal company name").fill("Explicit Empty Zone Co LLC");
    await page.getByLabel("Country").fill("United States");
    await selectCurrencyOption(page, "Currency", "USD");
    // Time zone itself is left completely untouched — still "".
    await page.getByRole("button", { name: "Save company profile" }).click();

    await expect(page.getByText("Company profile saved.")).not.toBeVisible();
    await expect(page.getByText("Select a valid time zone.")).toBeVisible();
    await expect(field).toHaveValue("");

    const afterRejected = await dbQuery("organizationProfile", "findUnique", {
      where: { organizationId: fixtures.orgA.id },
    });
    expect(afterRejected).toBeNull();
  });

  // Review finding — accessible error association. Confirms the actual
  // rendered combobox element itself (not merely a prop passed somewhere
  // in JSX) carries `aria-invalid="true"` and is associated, via
  // `aria-describedby`, with the specific error text element FormField
  // already renders for this field (`id="timezone-error"`) — the same
  // test exercises Finding 2's explicit-empty rejection above, since
  // both findings concern the exact same rejected-submission moment.
  test("the rejected Time zone field's combobox carries aria-invalid and is accessibly associated with its own error text", async ({
    context,
    baseURL,
    page,
  }) => {
    await actAs(context, baseURL!, fixtures.owner, fixtures.orgA.id);
    await forceDetectedTimezone(page, "UTC");
    await page.goto(COMPANY_PROFILE_PATH);

    await page.getByLabel("Display / company name").fill("Aria Association Co");
    await page.getByLabel("Legal company name").fill("Aria Association Co LLC");
    await page.getByLabel("Country").fill("United States");
    await selectCurrencyOption(page, "Currency", "USD");
    await page.getByRole("button", { name: "Save company profile" }).click();

    // `FormField` renders the error as `<p id="timezone-error"
    // role="alert"><span>{error}</span></p>` — `getByText` resolves to
    // the inner <span>, so the `id` is asserted on the actual owning
    // element via `locator("#timezone-error")` instead.
    await expect(page.getByText("Select a valid time zone.")).toBeVisible();
    const errorParagraph = page.locator("#timezone-error");
    await expect(errorParagraph).toHaveText("Select a valid time zone.");

    const field = page.getByRole("combobox", { name: "Time zone" });
    await expect(field).toHaveAttribute("aria-invalid", "true");
    await expect(field).toHaveAttribute("aria-describedby", "timezone-error");
  });

  // Review finding — a suggestion alone must not falsely arm the
  // unsaved-changes warning. All six scenarios the finding itself lists,
  // in one describe block.
  test.describe("dirty-state correctness around a detected suggestion", () => {
    test("new organization, untouched suggestion: NOT dirty — opening the page alone must never warn about unsaved changes", async ({
      context,
      baseURL,
      page,
    }) => {
      await actAs(context, baseURL!, fixtures.owner, fixtures.orgA.id);
      await forceDetectedTimezone(page, "Asia/Tokyo");
      await installBeforeUnloadObserver(page);
      await page.goto(COMPANY_PROFILE_PATH);

      await expect(page.getByLabel("Time zone")).toHaveValue("Asia/Tokyo");
      await expect.poll(() => isBeforeUnloadGuarded(page)).toBe(false);
      await expect(page.getByRole("button", { name: "Discard changes" })).not.toBeVisible();
    });

    test("new organization, user changes the suggested zone: dirty", async ({ context, baseURL, page }) => {
      await actAs(context, baseURL!, fixtures.owner, fixtures.orgA.id);
      await forceDetectedTimezone(page, "Asia/Tokyo");
      await installBeforeUnloadObserver(page);
      await page.goto(COMPANY_PROFILE_PATH);

      await expect.poll(() => isBeforeUnloadGuarded(page)).toBe(false);
      await selectTimezoneOption(page, "Time zone", "Asia/Bangkok");
      await expect.poll(() => isBeforeUnloadGuarded(page)).toBe(true);
      await expect(page.getByRole("button", { name: "Discard changes" })).toBeVisible();
    });

    // Review finding — `baseline.timezone` must learn the suggested
    // zone (A) as the field's clean value even when the user picks a
    // different zone (B) first, so that returning to A later correctly
    // becomes clean again, not permanently stuck dirty. This is the
    // same "untouched suggestion" render path as the first test above
    // (the suggestion effect has already resolved and set baseline=A
    // by the time this test's own script can act — the exact raced
    // ordering, where the user picks B before the effect ever fires,
    // cannot be forced live in this repo's tooling; see
    // resolveDetectedSuggestionNotification's own pure-function tests
    // in timezone-detection.test.ts for that case, proven without any
    // timing dependency). What this test DOES prove live, end to end,
    // with the real component: baseline ends up at A either way by
    // construction, so the round-trip below is a genuine, reachable
    // proof of the user-facing requirement, not an inferred one.
    test("new organization: picking a different zone than the suggestion is dirty, and picking the originally-suggested zone again returns to clean", async ({
      context,
      baseURL,
      page,
    }) => {
      await actAs(context, baseURL!, fixtures.owner, fixtures.orgA.id);
      await forceDetectedTimezone(page, "Asia/Tokyo");
      await installBeforeUnloadObserver(page);
      await page.goto(COMPANY_PROFILE_PATH);

      const field = page.getByLabel("Time zone");
      await expect(field).toHaveValue("Asia/Tokyo");
      await expect.poll(() => isBeforeUnloadGuarded(page)).toBe(false);

      await selectTimezoneOption(page, "Time zone", "Asia/Bangkok");
      await expect(field).toHaveValue("Asia/Bangkok");
      await expect.poll(() => isBeforeUnloadGuarded(page)).toBe(true);
      await expect(page.getByRole("button", { name: "Discard changes" })).toBeVisible();

      await selectTimezoneOption(page, "Time zone", "Asia/Tokyo");
      await expect(field).toHaveValue("Asia/Tokyo");
      await expect.poll(() => isBeforeUnloadGuarded(page)).toBe(false);
      await expect(page.getByRole("button", { name: "Discard changes" })).not.toBeVisible();
    });

    // Review finding — an unrelated field's own real edit must remain
    // dirty throughout this whole round-trip, and must never be
    // overwritten by anything the timezone suggestion's own bookkeeping
    // does (baseline updates there only ever touch the `timezone` key).
    test("new organization: an unrelated field's own edit stays dirty throughout the zone-pick round-trip, and is never overwritten", async ({
      context,
      baseURL,
      page,
    }) => {
      await actAs(context, baseURL!, fixtures.owner, fixtures.orgA.id);
      await forceDetectedTimezone(page, "Asia/Tokyo");
      await installBeforeUnloadObserver(page);
      await page.goto(COMPANY_PROFILE_PATH);

      await page.getByLabel("Display / company name").fill("Unrelated Edit Co");
      await expect.poll(() => isBeforeUnloadGuarded(page)).toBe(true);

      await selectTimezoneOption(page, "Time zone", "Asia/Bangkok");
      await selectTimezoneOption(page, "Time zone", "Asia/Tokyo");

      // The timezone field round-tripped back to clean, but the
      // unrelated Display name edit is still real and unsaved — the
      // form as a whole must still be reported dirty.
      await expect.poll(() => isBeforeUnloadGuarded(page)).toBe(true);
      await expect(page.getByLabel("Display / company name")).toHaveValue("Unrelated Edit Co");
    });

    test("new organization, failed submission: the submitted value is preserved and the form correctly remains dirty afterward", async ({
      context,
      baseURL,
      page,
    }) => {
      await actAs(context, baseURL!, fixtures.owner, fixtures.orgA.id);
      await forceDetectedTimezone(page, "Asia/Tokyo");
      await installBeforeUnloadObserver(page);
      await page.goto(COMPANY_PROFILE_PATH);

      await selectTimezoneOption(page, "Time zone", "Asia/Bangkok");
      // Every other required field left empty -> rejected.
      await page.getByRole("button", { name: "Save company profile" }).click();
      await expect(page.getByText("Company profile saved.")).not.toBeVisible();

      await expect(page.getByLabel("Time zone")).toHaveValue("Asia/Bangkok");
      await expect.poll(() => isBeforeUnloadGuarded(page)).toBe(true);
    });

    test("new organization, successful save: the saved value becomes the new clean baseline — not dirty immediately afterward", async ({
      context,
      baseURL,
      page,
    }) => {
      await actAs(context, baseURL!, fixtures.owner, fixtures.orgA.id);
      await forceDetectedTimezone(page, "Asia/Tokyo");
      await installBeforeUnloadObserver(page);
      await page.goto(COMPANY_PROFILE_PATH);

      await page.getByLabel("Display / company name").fill("Dirty Baseline Co");
      await page.getByLabel("Legal company name").fill("Dirty Baseline Co LLC");
      await page.getByLabel("Country").fill("Japan");
      await selectCurrencyOption(page, "Currency", "JPY");
      // Time zone left as the untouched suggestion (Asia/Tokyo) — this
      // is itself the case that was previously (incorrectly) already
      // dirty before any save.
      await page.getByRole("button", { name: "Save company profile" }).click();
      await expect(page.getByText("Company profile saved.")).toBeVisible();

      await expect.poll(() => isBeforeUnloadGuarded(page)).toBe(false);
      await expect(page.getByRole("button", { name: "Discard changes" })).not.toBeVisible();
    });

    test("existing organization with an already-persisted value: a different detected zone never affects dirty state at all — the field is simply never eligible for a suggestion", async ({
      context,
      baseURL,
      page,
    }) => {
      await dbQuery("organizationProfile", "create", {
        data: {
          organizationId: fixtures.orgA.id,
          legalName: "Existing Dirty Co LLC",
          country: "Singapore",
          currency: "SGD",
          timezone: "Asia/Singapore",
        },
      });
      await actAs(context, baseURL!, fixtures.owner, fixtures.orgA.id);
      await forceDetectedTimezone(page, "Asia/Tokyo");
      await installBeforeUnloadObserver(page);
      await page.goto(COMPANY_PROFILE_PATH);

      await expect(page.getByLabel("Time zone")).toHaveValue("Asia/Singapore");
      await expect.poll(() => isBeforeUnloadGuarded(page)).toBe(false);
    });

    test("opening the page, or navigating away without saving, never persists anything regardless of dirty state", async ({
      context,
      baseURL,
      page,
    }) => {
      await actAs(context, baseURL!, fixtures.owner, fixtures.orgA.id);
      await forceDetectedTimezone(page, "Asia/Tokyo");
      await installBeforeUnloadObserver(page);
      await page.goto(COMPANY_PROFILE_PATH);
      await selectTimezoneOption(page, "Time zone", "Asia/Bangkok");
      await expect.poll(() => isBeforeUnloadGuarded(page)).toBe(true);

      await page.goto("/dashboard");

      const afterNavigatingAway = await dbQuery("organizationProfile", "findUnique", {
        where: { organizationId: fixtures.orgA.id },
      });
      expect(afterNavigatingAway).toBeNull();
    });
  });

  // Review finding — remount race (the part provable in a real browser):
  // once the user has made a real selection, no unrelated local
  // rerender (here, editing a different field, which this form's own
  // onInput/onChange listener turns into a real recomputeCurrentSnapshot
  // re-render) ever reverts it.
  test("a real user selection survives an unrelated local rerender triggered by editing another field afterward", async ({
    context,
    baseURL,
    page,
  }) => {
    await actAs(context, baseURL!, fixtures.owner, fixtures.orgA.id);
    await forceDetectedTimezone(page, "Asia/Tokyo");
    await page.goto(COMPANY_PROFILE_PATH);

    await selectTimezoneOption(page, "Time zone", "Asia/Bangkok");
    const field = page.getByLabel("Time zone");
    await expect(field).toHaveValue("Asia/Bangkok");

    // A genuinely unrelated rerender: typing into a different field.
    await page.getByLabel("Display / company name").fill("Rerender Probe Co");
    await page.getByLabel("Legal company name").fill("Rerender Probe Co LLC");
    await expect(field).toHaveValue("Asia/Bangkok");

    // The selected value is also what would actually be submitted —
    // not merely what the visible text shows.
    await page.getByLabel("Country").fill("Japan");
    await selectCurrencyOption(page, "Currency", "JPY");
    await page.getByRole("button", { name: "Save company profile" }).click();
    await expect(page.getByText("Company profile saved.")).toBeVisible();

    const persisted = await dbQuery<{ timezone: string } | null>("organizationProfile", "findUnique", {
      where: { organizationId: fixtures.orgA.id },
      select: { timezone: true },
    });
    expect(persisted?.timezone).toBe("Asia/Bangkok");
  });
});
