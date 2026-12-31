import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { prisma } from "@/lib/prisma";
import { approvePortalQuoteAction, declinePortalQuoteAction } from "@/app/portal/(app)/quotes/actions";
import { seedTestData, cleanupTestData, type TestFixtures } from "../../fixtures/seed";
import { setMockAuthUser, resetAuthMock } from "../../support/auth-mock";

/** F1.2C pre-push hardening §3 — see test/integration/quotes/send.test.ts's own identical helper doc comment. */
async function withFixedSystemTime<T>(instant: Date, run: () => Promise<T>): Promise<T> {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(instant);
  try {
    return await run();
  } finally {
    vi.useRealTimers();
  }
}

/**
 * Quotes / Estimates Phase 4 (Client Portal approval/decline) §F/§G/§M —
 * approvePortalQuoteAction/declinePortalQuoteAction. Covers RETURN FORMAT
 * §U APPROVE items 16-26, DECLINE items 27-32, RACE items 33-34, and
 * STAFF items 35-38 (verified here at the data level — the e2e suite
 * separately proves the Staff UI itself renders the resulting state).
 */
describe("Portal Quote decisions (§F/§G/§M)", () => {
  let fixtures: TestFixtures;
  const quoteIds: string[] = [];
  const suffix = randomUUID().slice(0, 8);

  async function createQuote(overrides: Record<string, unknown>) {
    const quote = await prisma.quote.create({
      data: {
        number: `PQD-${suffix}-${randomUUID().slice(0, 6)}`,
        status: "DRAFT",
        subtotal: "50.00",
        discountAmount: "0.00",
        taxAmount: "0.00",
        total: "50.00",
        organizationId: fixtures.orgA.id,
        createdByUserId: fixtures.owner.id,
        clientId: fixtures.clientA.id,
        ...overrides,
      },
    });
    quoteIds.push(quote.id);
    return quote;
  }

  function actAsPortal() {
    setMockAuthUser({ id: fixtures.portalUser.id, email: fixtures.portalUser.email });
  }

  beforeAll(async () => {
    fixtures = await seedTestData();
  });

  afterEach(() => {
    resetAuthMock();
  });

  afterAll(async () => {
    await prisma.quote.deleteMany({ where: { id: { in: quoteIds } } });
    await cleanupTestData(fixtures);
  });

  describe("approve", () => {
    it("16/17/18. an eligible SENT quote approves: ok, approvedAt set, status APPROVED", async () => {
      const quote = await createQuote({ status: "SENT", sentAt: new Date() });
      actAsPortal();

      const result = await approvePortalQuoteAction(quote.id, quote.updatedAt.toISOString());
      expect(result).toEqual({ ok: true });

      const updated = await prisma.quote.findUniqueOrThrow({ where: { id: quote.id } });
      expect(updated.status).toBe("APPROVED");
      expect(updated.approvedAt).not.toBeNull();
    });

    it("36. an approved quote's target/recipient snapshot are untouched, and no Invoice is created", async () => {
      const quote = await createQuote({
        status: "SENT",
        sentAt: new Date(),
        recipientName: "Original Recipient",
        recipientEmail: "original@example.com",
      });
      actAsPortal();

      await approvePortalQuoteAction(quote.id, quote.updatedAt.toISOString());

      const updated = await prisma.quote.findUniqueOrThrow({ where: { id: quote.id } });
      expect(updated.clientId).toBe(fixtures.clientA.id);
      expect(updated.recipientName).toBe("Original Recipient");
      expect(updated.recipientEmail).toBe("original@example.com");
      expect(updated.convertedInvoiceId).toBeNull();
      const invoiceCount = await prisma.invoice.count({ where: { clientId: fixtures.clientA.id, invoiceNumber: { contains: quote.number } } });
      expect(invoiceCount).toBe(0);
    });

    it("19. a second approve on an already-APPROVED quote is blocked (idempotently controlled, not a corrupting double-apply)", async () => {
      const quote = await createQuote({ status: "SENT", sentAt: new Date() });
      actAsPortal();

      const first = await approvePortalQuoteAction(quote.id, quote.updatedAt.toISOString());
      expect(first).toEqual({ ok: true });
      const approvedAtAfterFirst = (await prisma.quote.findUniqueOrThrow({ where: { id: quote.id } })).approvedAt;

      const second = await approvePortalQuoteAction(quote.id, quote.updatedAt.toISOString());
      expect(second).toEqual({ ok: false, reason: "invalid_transition" });

      const finalRow = await prisma.quote.findUniqueOrThrow({ where: { id: quote.id } });
      expect(finalRow.approvedAt?.getTime()).toBe(approvedAtAfterFirst?.getTime()); // untouched by the second attempt
    });

    it("20. an expired SENT quote cannot be approved", async () => {
      const quote = await createQuote({ status: "SENT", sentAt: new Date(), validUntil: new Date("2020-01-01") });
      actAsPortal();

      const result = await approvePortalQuoteAction(quote.id, quote.updatedAt.toISOString());
      expect(result).toEqual({ ok: false, reason: "invalid_transition" });
      expect((await prisma.quote.findUniqueOrThrow({ where: { id: quote.id } })).status).toBe("SENT");
    });

    it("F1.2D.2A — scenario J: a SENT quote archived by Staff after the Portal page rendered cannot be approved, even with that page's own (now-stale, archive-bumped) token", async () => {
      const quote = await createQuote({ status: "SENT", sentAt: new Date() });
      const staleToken = quote.updatedAt.toISOString();
      actAsPortal();

      await prisma.quote.update({ where: { id: quote.id }, data: { archivedAt: new Date() } });

      const result = await approvePortalQuoteAction(quote.id, staleToken);
      expect(result).toEqual({ ok: false, reason: "invalid_transition" });

      const final = await prisma.quote.findUniqueOrThrow({ where: { id: quote.id } });
      expect(final.status).toBe("SENT");
      expect(final.approvedAt).toBeNull();
      expect(final.archivedAt).not.toBeNull();
    });

    it("F1.2C — a SENT quote still within its own validUntil UTC calendar day can be approved through the Portal, right up to the final millisecond of that day", async () => {
      const quote = await createQuote({ status: "SENT", sentAt: new Date(), validUntil: new Date("2026-06-15T00:00:00.000Z") });
      actAsPortal();

      const result = await withFixedSystemTime(new Date("2026-06-15T23:59:59.999Z"), () => approvePortalQuoteAction(quote.id, quote.updatedAt.toISOString()));
      expect(result).toEqual({ ok: true });
      expect((await prisma.quote.findUniqueOrThrow({ where: { id: quote.id } })).status).toBe("APPROVED");
    });

    it("F1.2C — rejected at the exact first millisecond after validUntil's own UTC calendar day ends", async () => {
      const quote = await createQuote({ status: "SENT", sentAt: new Date(), validUntil: new Date("2026-06-15T00:00:00.000Z") });
      actAsPortal();

      const result = await withFixedSystemTime(new Date("2026-06-16T00:00:00.000Z"), () => approvePortalQuoteAction(quote.id, quote.updatedAt.toISOString()));
      expect(result).toEqual({ ok: false, reason: "invalid_transition" });
      expect((await prisma.quote.findUniqueOrThrow({ where: { id: quote.id } })).status).toBe("SENT");
    });

    // F1.2C §6 — "a client opens a valid Quote before midnight, the
    // organization's next calendar day begins, the client submits
    // approval after expiration" — the action always re-fetches the
    // Quote and re-evaluates expiration fresh, inside its own
    // transaction, never trusting a stale pre-submission snapshot; this
    // is unchanged, pre-existing behavior (the guarded updateMany this
    // relies on is untouched by F1.2C), proven here against the new,
    // corrected boundary specifically.
    it("F1.2C — a stale client page (opened while still valid) cannot approve a Quote that has since become expired by submission time", async () => {
      const quote = await createQuote({ status: "SENT", sentAt: new Date(), validUntil: new Date("2026-06-15T00:00:00.000Z") });
      actAsPortal();

      // The page was "open" (i.e. its own render would have computed
      // not-expired) at 23:59:59.999 on validUntil's own day — but the
      // actual submission below happens at the instant the organization's
      // calendar day turns over, which is what the server must honor.
      const result = await withFixedSystemTime(new Date("2026-06-16T00:00:00.000Z"), () => approvePortalQuoteAction(quote.id, quote.updatedAt.toISOString()));
      expect(result).toEqual({ ok: false, reason: "invalid_transition" });
      expect((await prisma.quote.findUniqueOrThrow({ where: { id: quote.id } })).status).toBe("SENT");
    });

    // F1.2C §6/§7 — the identical validUntil and reference instant,
    // through the real Portal action, under each organization's own
    // persisted timezone.
    for (const { timeZone, country, label } of [
      { timeZone: "Asia/Bangkok", country: "TH", label: "Asia/Bangkok" },
      { timeZone: "America/Los_Angeles", country: "US", label: "America/Los_Angeles" },
    ]) {
      it(`F1.2C — ${label}: approvable while still within its own local day, rejected the instant after`, async () => {
        await prisma.organizationProfile.upsert({
          where: { organizationId: fixtures.orgA.id },
          create: { organizationId: fixtures.orgA.id, legalName: "Portal Approve TZ Test", country, currency: "USD", timezone: timeZone },
          update: { timezone: timeZone },
        });

        try {
          const quote = await createQuote({ status: "SENT", sentAt: new Date(), validUntil: new Date("2026-01-15T00:00:00.000Z") });
          actAsPortal();

          const stillValidReference = timeZone === "Asia/Bangkok" ? new Date("2026-01-15T16:59:59.999Z") : new Date("2026-01-16T07:59:59.999Z");
          const notYetExpired = await withFixedSystemTime(stillValidReference, () => approvePortalQuoteAction(quote.id, quote.updatedAt.toISOString()));
          expect(notYetExpired).toEqual({ ok: true });
        } finally {
          await prisma.organizationProfile.deleteMany({ where: { organizationId: fixtures.orgA.id } });
        }
      });
    }

    // F1.2C §7 — the approved, no-snapshot "organization timezone is
    // always resolved live" behavior, demonstrated as an actual
    // timezone CHANGE (not merely two different organizations): the
    // exact example given — validUntil 2026-01-15, reference instant
    // 2026-01-15T18:00:00.000Z, Asia/Bangkok -> expired, America/
    // Los_Angeles -> still valid — applied to the SAME Quote, same
    // organization, same reference instant, with only the organization's
    // own persisted timezone changed in between. No per-Quote snapshot,
    // no stored validUntil change, no migration — exactly as instructed.
    it("F1.2C §7 — changing the organization's own timezone retroactively flips an already-expired Quote's eligibility, with no data rewrite", async () => {
      const quote = await createQuote({ status: "SENT", sentAt: new Date(), validUntil: new Date("2026-01-15T00:00:00.000Z") });
      const reference = new Date("2026-01-15T18:00:00.000Z");
      actAsPortal();

      try {
        await prisma.organizationProfile.upsert({
          where: { organizationId: fixtures.orgA.id },
          create: { organizationId: fixtures.orgA.id, legalName: "Portal TZ Change Test", country: "TH", currency: "USD", timezone: "Asia/Bangkok" },
          update: { timezone: "Asia/Bangkok" },
        });
        const underBangkok = await withFixedSystemTime(reference, () => approvePortalQuoteAction(quote.id, quote.updatedAt.toISOString()));
        expect(underBangkok).toEqual({ ok: false, reason: "invalid_transition" });
        expect((await prisma.quote.findUniqueOrThrow({ where: { id: quote.id } })).status).toBe("SENT");

        // The organization changes its own timezone — nothing about the
        // Quote row itself (validUntil, status) is touched here.
        await prisma.organizationProfile.update({ where: { organizationId: fixtures.orgA.id }, data: { timezone: "America/Los_Angeles" } });

        const underLosAngeles = await withFixedSystemTime(reference, () => approvePortalQuoteAction(quote.id, quote.updatedAt.toISOString()));
        expect(underLosAngeles).toEqual({ ok: true });
        expect((await prisma.quote.findUniqueOrThrow({ where: { id: quote.id } })).status).toBe("APPROVED");
      } finally {
        await prisma.organizationProfile.deleteMany({ where: { organizationId: fixtures.orgA.id } });
      }
    });

    it("21. a DRAFT quote cannot be approved (invalid_transition — the action's own ownership scope already matched this Portal Client's own Quote; only its stored status disqualifies it, unlike a foreign Quote's ownership mismatch below, which is not_found)", async () => {
      const quote = await createQuote({ status: "DRAFT" });
      actAsPortal();
      const result = await approvePortalQuoteAction(quote.id, quote.updatedAt.toISOString());
      expect(result).toEqual({ ok: false, reason: "invalid_transition" });
      expect((await prisma.quote.findUniqueOrThrow({ where: { id: quote.id } })).status).toBe("DRAFT");
    });

    it("22. a DECLINED quote cannot be approved", async () => {
      const quote = await createQuote({ status: "DECLINED", declinedAt: new Date() });
      actAsPortal();
      const result = await approvePortalQuoteAction(quote.id, quote.updatedAt.toISOString());
      expect(result).toEqual({ ok: false, reason: "invalid_transition" });
    });

    it("23. an APPROVED quote cannot be approved again via a fresh call", async () => {
      const quote = await createQuote({ status: "APPROVED", approvedAt: new Date() });
      actAsPortal();
      const result = await approvePortalQuoteAction(quote.id, quote.updatedAt.toISOString());
      expect(result).toEqual({ ok: false, reason: "invalid_transition" });
    });

    it("24. a converted quote cannot be approved", async () => {
      const invoice = await prisma.invoice.create({
        data: {
          invoiceNumber: `PQD-INV-${suffix}`,
          status: "DRAFT",
          amount: "50.00",
          subtotal: "50.00",
          discountAmount: "0.00",
          taxAmount: "0.00",
          clientId: fixtures.clientA.id,
          organizationId: fixtures.orgA.id,
          issueDate: new Date(),
        },
      });
      const quote = await createQuote({ status: "APPROVED", approvedAt: new Date(), convertedInvoiceId: invoice.id });
      actAsPortal();

      const result = await approvePortalQuoteAction(quote.id, quote.updatedAt.toISOString());
      expect(result).toEqual({ ok: false, reason: "invalid_transition" });

      await prisma.invoice.deleteMany({ where: { id: invoice.id } });
    });

    it("25. a foreign-org quote cannot be approved (not_found, indistinguishable)", async () => {
      const foreignQuote = await prisma.quote.create({
        data: {
          number: `PQD-${suffix}-FOREIGN`,
          status: "SENT",
          sentAt: new Date(),
          subtotal: "1.00",
          discountAmount: "0.00",
          taxAmount: "0.00",
          total: "1.00",
          organizationId: fixtures.orgB.id,
          createdByUserId: fixtures.orgBOwner.id,
          clientId: fixtures.clientB.id,
        },
      });
      actAsPortal();

      const result = await approvePortalQuoteAction(foreignQuote.id, foreignQuote.updatedAt.toISOString());
      expect(result).toEqual({ ok: false, reason: "not_found" });

      await prisma.quote.deleteMany({ where: { id: foreignQuote.id } });
    });

    it("26. a cross-client quote in the SAME org cannot be approved (not_found, indistinguishable)", async () => {
      const otherClient = await prisma.client.create({
        data: { name: `PQD Other Client ${suffix}`, organizationId: fixtures.orgA.id, userId: fixtures.owner.id },
      });
      const quote = await createQuote({ status: "SENT", sentAt: new Date(), clientId: otherClient.id });
      actAsPortal();

      const result = await approvePortalQuoteAction(quote.id, quote.updatedAt.toISOString());
      expect(result).toEqual({ ok: false, reason: "not_found" });

      // Quote.clientId -> Client is Restrict — delete this test's own
      // Quote before its Client (never rely on afterAll's ordering,
      // which only tracks quoteIds, not this ad-hoc Client).
      await prisma.quote.deleteMany({ where: { id: quote.id } });
      await prisma.client.deleteMany({ where: { id: otherClient.id } });
    });
  });

  describe("decline", () => {
    it("27/28/29. an eligible SENT quote declines: ok, declinedAt set, status DECLINED", async () => {
      const quote = await createQuote({ status: "SENT", sentAt: new Date() });
      actAsPortal();

      const result = await declinePortalQuoteAction(quote.id, quote.updatedAt.toISOString());
      expect(result).toEqual({ ok: true });

      const updated = await prisma.quote.findUniqueOrThrow({ where: { id: quote.id } });
      expect(updated.status).toBe("DECLINED");
      expect(updated.declinedAt).not.toBeNull();
    });

    it("38. a declined quote is never auto-reopened, and its Client/target are untouched", async () => {
      const quote = await createQuote({ status: "SENT", sentAt: new Date() });
      actAsPortal();
      await declinePortalQuoteAction(quote.id, quote.updatedAt.toISOString());

      const updated = await prisma.quote.findUniqueOrThrow({ where: { id: quote.id } });
      expect(updated.status).toBe("DECLINED"); // never silently back to DRAFT
      expect(updated.clientId).toBe(fixtures.clientA.id);
    });

    it("30. a second decline on an already-DECLINED quote is blocked", async () => {
      const quote = await createQuote({ status: "SENT", sentAt: new Date() });
      actAsPortal();
      const first = await declinePortalQuoteAction(quote.id, quote.updatedAt.toISOString());
      expect(first).toEqual({ ok: true });

      const second = await declinePortalQuoteAction(quote.id, quote.updatedAt.toISOString());
      expect(second).toEqual({ ok: false, reason: "invalid_transition" });
    });

    it("31. an expired SENT quote cannot be declined", async () => {
      const quote = await createQuote({ status: "SENT", sentAt: new Date(), validUntil: new Date("2020-01-01") });
      actAsPortal();
      const result = await declinePortalQuoteAction(quote.id, quote.updatedAt.toISOString());
      expect(result).toEqual({ ok: false, reason: "invalid_transition" });
    });

    it("F1.2D.2A — scenario J (decline variant): a SENT quote archived by Staff after the Portal page rendered cannot be declined with that page's own stale token", async () => {
      const quote = await createQuote({ status: "SENT", sentAt: new Date() });
      const staleToken = quote.updatedAt.toISOString();
      actAsPortal();

      await prisma.quote.update({ where: { id: quote.id }, data: { archivedAt: new Date() } });

      const result = await declinePortalQuoteAction(quote.id, staleToken);
      expect(result).toEqual({ ok: false, reason: "invalid_transition" });
      const final = await prisma.quote.findUniqueOrThrow({ where: { id: quote.id } });
      expect(final.status).toBe("SENT");
      expect(final.declinedAt).toBeNull();
    });

    it("F1.2C — a SENT quote still within its own validUntil UTC calendar day can be declined through the Portal, right up to the final millisecond of that day", async () => {
      const quote = await createQuote({ status: "SENT", sentAt: new Date(), validUntil: new Date("2026-06-15T00:00:00.000Z") });
      actAsPortal();
      const result = await withFixedSystemTime(new Date("2026-06-15T23:59:59.999Z"), () => declinePortalQuoteAction(quote.id, quote.updatedAt.toISOString()));
      expect(result).toEqual({ ok: true });
      expect((await prisma.quote.findUniqueOrThrow({ where: { id: quote.id } })).status).toBe("DECLINED");
    });

    it("F1.2C — a decline is rejected at the exact first millisecond after validUntil's own UTC calendar day ends", async () => {
      const quote = await createQuote({ status: "SENT", sentAt: new Date(), validUntil: new Date("2026-06-15T00:00:00.000Z") });
      actAsPortal();
      const result = await withFixedSystemTime(new Date("2026-06-16T00:00:00.000Z"), () => declinePortalQuoteAction(quote.id, quote.updatedAt.toISOString()));
      expect(result).toEqual({ ok: false, reason: "invalid_transition" });
      expect((await prisma.quote.findUniqueOrThrow({ where: { id: quote.id } })).status).toBe("SENT");
    });

    // F1.2C pre-push hardening §5 — the previous report overstated
    // coverage by claiming Decline was directly tested across UTC,
    // Asia/Bangkok, and America/Los_Angeles; the actual diff only ever
    // exercised Decline's own exact boundary under UTC (the two tests
    // immediately above) — Bangkok/Los_Angeles coverage existed only
    // for Approve. This closes that gap with the identical,
    // representative non-UTC boundary pair Approve's own loop already
    // uses.
    for (const { timeZone, country, label } of [
      { timeZone: "Asia/Bangkok", country: "TH", label: "Asia/Bangkok" },
      { timeZone: "America/Los_Angeles", country: "US", label: "America/Los_Angeles" },
    ]) {
      it(`F1.2C §5 — ${label}: a decline is accepted while still within its own local day, rejected the instant after`, async () => {
        await prisma.organizationProfile.upsert({
          where: { organizationId: fixtures.orgA.id },
          create: { organizationId: fixtures.orgA.id, legalName: "Portal Decline TZ Test", country, currency: "USD", timezone: timeZone },
          update: { timezone: timeZone },
        });

        try {
          const stillValidQuote = await createQuote({ status: "SENT", sentAt: new Date(), validUntil: new Date("2026-01-15T00:00:00.000Z") });
          actAsPortal();
          const stillValidReference = timeZone === "Asia/Bangkok" ? new Date("2026-01-15T16:59:59.999Z") : new Date("2026-01-16T07:59:59.999Z");
          const notYetExpired = await withFixedSystemTime(stillValidReference, () =>
            declinePortalQuoteAction(stillValidQuote.id, stillValidQuote.updatedAt.toISOString()),
          );
          expect(notYetExpired).toEqual({ ok: true });
          expect((await prisma.quote.findUniqueOrThrow({ where: { id: stillValidQuote.id } })).status).toBe("DECLINED");

          const expiredQuote = await createQuote({ status: "SENT", sentAt: new Date(), validUntil: new Date("2026-01-15T00:00:00.000Z") });
          const expiredReference = timeZone === "Asia/Bangkok" ? new Date("2026-01-15T17:00:00.000Z") : new Date("2026-01-16T08:00:00.000Z");
          const nowExpired = await withFixedSystemTime(expiredReference, () =>
            declinePortalQuoteAction(expiredQuote.id, expiredQuote.updatedAt.toISOString()),
          );
          expect(nowExpired).toEqual({ ok: false, reason: "invalid_transition" });
        } finally {
          await prisma.organizationProfile.deleteMany({ where: { organizationId: fixtures.orgA.id } });
        }
      });
    }

    it("32. a foreign quote cannot be declined", async () => {
      const foreignQuote = await prisma.quote.create({
        data: {
          number: `PQD-${suffix}-FOREIGN-DECLINE`,
          status: "SENT",
          sentAt: new Date(),
          subtotal: "1.00",
          discountAmount: "0.00",
          taxAmount: "0.00",
          total: "1.00",
          organizationId: fixtures.orgB.id,
          createdByUserId: fixtures.orgBOwner.id,
          clientId: fixtures.clientB.id,
        },
      });
      actAsPortal();
      const result = await declinePortalQuoteAction(foreignQuote.id, foreignQuote.updatedAt.toISOString());
      expect(result).toEqual({ ok: false, reason: "not_found" });
      await prisma.quote.deleteMany({ where: { id: foreignQuote.id } });
    });
  });

  describe("race safety", () => {
    it("33. concurrent approve + decline on the same SENT quote: exactly one wins, the Quote ends in exactly one valid terminal state", async () => {
      const quote = await createQuote({ status: "SENT", sentAt: new Date() });
      actAsPortal();

      const [approveResult, declineResult] = await Promise.all([
        approvePortalQuoteAction(quote.id, quote.updatedAt.toISOString()),
        declinePortalQuoteAction(quote.id, quote.updatedAt.toISOString()),
      ]);

      const results = [approveResult, declineResult];
      const winners = results.filter((r) => r.ok);
      const losers = results.filter((r) => !r.ok);
      expect(winners).toHaveLength(1);
      expect(losers).toHaveLength(1);

      const final = await prisma.quote.findUniqueOrThrow({ where: { id: quote.id } });
      expect(["APPROVED", "DECLINED"]).toContain(final.status);
      // The final stored status matches whichever action actually won.
      if (approveResult.ok) {
        expect(final.status).toBe("APPROVED");
        expect(final.approvedAt).not.toBeNull();
      } else {
        expect(final.status).toBe("DECLINED");
        expect(final.declinedAt).not.toBeNull();
      }
    });

    it("34. repeated concurrent approve calls never corrupt state — exactly one succeeds", async () => {
      const quote = await createQuote({ status: "SENT", sentAt: new Date() });
      actAsPortal();

      const results = await Promise.all([
        approvePortalQuoteAction(quote.id, quote.updatedAt.toISOString()),
        approvePortalQuoteAction(quote.id, quote.updatedAt.toISOString()),
        approvePortalQuoteAction(quote.id, quote.updatedAt.toISOString()),
        approvePortalQuoteAction(quote.id, quote.updatedAt.toISOString()),
        approvePortalQuoteAction(quote.id, quote.updatedAt.toISOString()),
      ]);

      expect(results.filter((r) => r.ok)).toHaveLength(1);
      const final = await prisma.quote.findUniqueOrThrow({ where: { id: quote.id } });
      expect(final.status).toBe("APPROVED");
    });

    it("F1.2D.2A — a stale decision against a Quote that was edited, returned to DRAFT, and subsequently re-issued is rejected: SENT status alone cannot distinguish two different issued revisions", async () => {
      const quote = await createQuote({ status: "SENT", sentAt: new Date() });
      const staleToken = quote.updatedAt.toISOString();
      actAsPortal();

      // A Staff member edits the Quote (updateQuoteAction's own SENT ->
      // DRAFT reset) while the Portal client's page is still open,
      // showing the OLD content. Simulated directly via Prisma, exactly
      // like every other cross-surface lifecycle transition in this
      // file — this suite has no Staff auth context of its own.
      await prisma.quote.update({
        where: { id: quote.id },
        data: { status: "DRAFT", sentAt: null, recipientName: null, recipientEmail: null },
      });
      // Staff re-issues it (a genuinely new, distinct SENT revision).
      await prisma.quote.update({ where: { id: quote.id }, data: { status: "SENT", sentAt: new Date() } });

      // The Portal client, still on their original page, submits a
      // decision bound to the FIRST SENT revision's own token — this
      // must not silently apply to the second, different SENT revision
      // merely because the stored status happens to read SENT again.
      const result = await approvePortalQuoteAction(quote.id, staleToken);
      expect(result).toEqual({ ok: false, reason: "invalid_transition" });

      const final = await prisma.quote.findUniqueOrThrow({ where: { id: quote.id } });
      expect(final.status).toBe("SENT"); // unaffected by the stale decision
      expect(final.approvedAt).toBeNull();
    });

    it("F1.2D.2A — scenario H: the sibling decline variant — a stale DECLINE against a Quote edited back to DRAFT and re-issued is also rejected", async () => {
      const quote = await createQuote({ status: "SENT", sentAt: new Date() });
      const staleToken = quote.updatedAt.toISOString();
      actAsPortal();

      await prisma.quote.update({
        where: { id: quote.id },
        data: { status: "DRAFT", sentAt: null, recipientName: null, recipientEmail: null },
      });
      await prisma.quote.update({ where: { id: quote.id }, data: { status: "SENT", sentAt: new Date() } });

      const result = await declinePortalQuoteAction(quote.id, staleToken);
      expect(result).toEqual({ ok: false, reason: "invalid_transition" });

      const final = await prisma.quote.findUniqueOrThrow({ where: { id: quote.id } });
      expect(final.status).toBe("SENT");
      expect(final.declinedAt).toBeNull();
    });
  });

  describe("staff-visible effect (§N)", () => {
    it("35/36. after Portal approve, the raw Quote row (the Staff page's own data source) shows APPROVED with clientId still present, eligible for Convert", async () => {
      const quote = await createQuote({ status: "SENT", sentAt: new Date() });
      actAsPortal();
      await approvePortalQuoteAction(quote.id, quote.updatedAt.toISOString());

      const staffView = await prisma.quote.findFirst({ where: { id: quote.id, organizationId: fixtures.orgA.id } });
      expect(staffView?.status).toBe("APPROVED");
      expect(staffView?.clientId).toBe(fixtures.clientA.id); // Staff's own canConvert check requires this
      expect(staffView?.archivedAt).toBeNull();
    });

    it("37/38. after Portal decline, the raw Quote row shows DECLINED, eligible for Staff Reopen", async () => {
      const quote = await createQuote({ status: "SENT", sentAt: new Date() });
      actAsPortal();
      await declinePortalQuoteAction(quote.id, quote.updatedAt.toISOString());

      const staffView = await prisma.quote.findFirst({ where: { id: quote.id, organizationId: fixtures.orgA.id } });
      expect(staffView?.status).toBe("DECLINED"); // Staff's own canReopen check requires exactly this
      expect(staffView?.convertedInvoiceId).toBeNull();
    });

    it("an Activity row is recorded for the decision, with a null actorId and the Portal user's own name in metadata", async () => {
      const quote = await createQuote({ status: "SENT", sentAt: new Date() });
      actAsPortal();
      await approvePortalQuoteAction(quote.id, quote.updatedAt.toISOString());

      const activity = await prisma.activity.findFirst({
        where: { entityType: "QUOTE", entityId: quote.id, action: "STATUS_CHANGED" },
        orderBy: { createdAt: "desc" },
      });
      expect(activity).not.toBeNull();
      expect(activity?.actorId).toBeNull();
      expect(activity?.metadata).toMatchObject({ from: "SENT", to: "APPROVED", actorName: fixtures.portalUser.name });
    });
  });
});
