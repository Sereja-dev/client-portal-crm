import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { prisma } from "@/lib/prisma";
import { createQuoteAction, reopenQuoteAction } from "@/app/(dashboard)/quotes/actions";
import { seedTestData, cleanupTestData, type TestFixtures } from "../../fixtures/seed";
import { actAs, resetAuthMock } from "../../support/auth-mock";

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
 * Quotes / Estimates Phase 2 — reopenQuoteAction. Covers RETURN FORMAT §T
 * REOPEN items 32-36.
 */

const NAME_PREFIX = "Quote-Reopen";

function uniqueNumber(): string {
  return `${NAME_PREFIX}-${randomUUID().slice(0, 8)}`;
}

function baseInput(overrides: Record<string, unknown> = {}) {
  return {
    number: uniqueNumber(),
    issueDate: "2026-06-01",
    currency: "USD",
    items: [{ description: "Design", quantity: "1", unitPrice: "50.00" }],
    ...overrides,
  };
}

describe("reopenQuoteAction", () => {
  let fixtures: TestFixtures;

  beforeAll(async () => {
    fixtures = await seedTestData();
  });

  afterEach(() => {
    resetAuthMock();
  });

  afterAll(async () => {
    await prisma.quote.deleteMany({ where: { organizationId: { in: [fixtures.orgA.id, fixtures.orgB.id] } } });
    await cleanupTestData(fixtures);
  });

  it("32 & 34. DECLINED -> DRAFT, clearing declinedAt/sentAt/recipient snapshot, preserving createdAt and issueDate", async () => {
    actAs(fixtures.owner, fixtures.orgA.id);
    const created = await createQuoteAction(baseInput({ clientId: fixtures.clientA.id }));
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    const beforeReopen = await prisma.quote.findUniqueOrThrow({ where: { id: created.quoteId } });
    const declined = await prisma.quote.update({
      where: { id: created.quoteId },
      data: {
        status: "DECLINED",
        sentAt: new Date(),
        declinedAt: new Date(),
        recipientName: "Stale Name",
        recipientEmail: "stale@example.com",
      },
    });

    const result = await reopenQuoteAction(created.quoteId, declined.updatedAt.toISOString());
    expect(result.ok).toBe(true);

    const quote = await prisma.quote.findUniqueOrThrow({ where: { id: created.quoteId } });
    expect(quote.status).toBe("DRAFT");
    expect(quote.declinedAt).toBeNull();
    expect(quote.sentAt).toBeNull();
    expect(quote.recipientName).toBeNull();
    expect(quote.recipientEmail).toBeNull();
    // F1.2A — the Client Hub Quotes tab's own DRAFT "Created" date
    // depends entirely on reopen never touching createdAt/issueDate.
    expect(quote.createdAt).toEqual(beforeReopen.createdAt);
    expect(quote.issueDate).toEqual(beforeReopen.issueDate);

    const activity = await prisma.activity.findFirst({
      where: { entityType: "QUOTE", entityId: created.quoteId, action: "STATUS_CHANGED" },
      orderBy: { createdAt: "desc" },
    });
    expect(activity?.metadata).toMatchObject({ from: "DECLINED", to: "DRAFT" });
  });

  it("33 & 34. an expired SENT Quote reopens to DRAFT, clearing sentAt/recipient snapshot", async () => {
    actAs(fixtures.owner, fixtures.orgA.id);
    const created = await createQuoteAction(
      baseInput({ clientId: fixtures.clientA.id, issueDate: "2019-01-01", validUntil: "2020-01-01" }),
    );
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    const sent = await prisma.quote.update({
      where: { id: created.quoteId },
      data: { status: "SENT", sentAt: new Date(), recipientName: "Stale Name", recipientEmail: "stale@example.com" },
    });

    const result = await reopenQuoteAction(created.quoteId, sent.updatedAt.toISOString());
    expect(result.ok).toBe(true);

    const quote = await prisma.quote.findUniqueOrThrow({ where: { id: created.quoteId } });
    expect(quote.status).toBe("DRAFT");
    expect(quote.sentAt).toBeNull();
    expect(quote.recipientName).toBeNull();
    expect(quote.recipientEmail).toBeNull();
  });

  it("F1.2C — a SENT Quote still within its own validUntil UTC calendar day (up to its final millisecond) is not yet expired and cannot use reopen", async () => {
    actAs(fixtures.owner, fixtures.orgA.id);
    const created = await createQuoteAction(
      baseInput({ clientId: fixtures.clientA.id, issueDate: "2026-06-15", validUntil: "2026-06-15" }),
    );
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    const sent = await prisma.quote.update({ where: { id: created.quoteId }, data: { status: "SENT", sentAt: new Date() } });

    const result = await withFixedSystemTime(new Date("2026-06-15T23:59:59.999Z"), () =>
      reopenQuoteAction(created.quoteId, sent.updatedAt.toISOString()),
    );
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toBe("invalid_transition");

    const quote = await prisma.quote.findUniqueOrThrow({ where: { id: created.quoteId } });
    expect(quote.status).toBe("SENT");
  });

  it("F1.2C — reopenable at the exact first millisecond after validUntil's own UTC calendar day ends", async () => {
    actAs(fixtures.owner, fixtures.orgA.id);
    const created = await createQuoteAction(
      baseInput({ clientId: fixtures.clientA.id, issueDate: "2026-06-15", validUntil: "2026-06-15" }),
    );
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    const sent = await prisma.quote.update({ where: { id: created.quoteId }, data: { status: "SENT", sentAt: new Date() } });

    const result = await withFixedSystemTime(new Date("2026-06-16T00:00:00.000Z"), () =>
      reopenQuoteAction(created.quoteId, sent.updatedAt.toISOString()),
    );
    expect(result.ok).toBe(true);

    const quote = await prisma.quote.findUniqueOrThrow({ where: { id: created.quoteId } });
    expect(quote.status).toBe("DRAFT");
  });

  // F1.2C §6/§7 — the identical validUntil and reference instant, through
  // the real action, under each organization's own persisted timezone.
  for (const { timeZone, country, label } of [
    { timeZone: "Asia/Bangkok", country: "TH", label: "Asia/Bangkok" },
    { timeZone: "America/Los_Angeles", country: "US", label: "America/Los_Angeles" },
  ]) {
    it(`F1.2C — ${label}: not reopenable while still within its own local day, reopenable the instant after`, async () => {
      actAs(fixtures.owner, fixtures.orgA.id);
      await prisma.organizationProfile.upsert({
        where: { organizationId: fixtures.orgA.id },
        create: { organizationId: fixtures.orgA.id, legalName: "Reopen TZ Test", country, currency: "USD", timezone: timeZone },
        update: { timezone: timeZone },
      });

      try {
        const created = await createQuoteAction(
          baseInput({ clientId: fixtures.clientA.id, issueDate: "2026-01-15", validUntil: "2026-01-15" }),
        );
        expect(created.ok).toBe(true);
        if (!created.ok) return;
        const sent = await prisma.quote.update({ where: { id: created.quoteId }, data: { status: "SENT", sentAt: new Date() } });

        const stillValidReference = timeZone === "Asia/Bangkok" ? new Date("2026-01-15T16:59:59.999Z") : new Date("2026-01-16T07:59:59.999Z");
        const notYetExpired = await withFixedSystemTime(stillValidReference, () =>
          reopenQuoteAction(created.quoteId, sent.updatedAt.toISOString()),
        );
        expect(notYetExpired.ok).toBe(false);

        // The first attempt above was rejected on eligibility before ever
        // reaching the guarded write, so the row's own `updatedAt` is
        // still exactly `sent.updatedAt` — the same token remains valid
        // for this second attempt.
        const expiredReference = timeZone === "Asia/Bangkok" ? new Date("2026-01-15T17:00:00.000Z") : new Date("2026-01-16T08:00:00.000Z");
        const nowExpired = await withFixedSystemTime(expiredReference, () =>
          reopenQuoteAction(created.quoteId, sent.updatedAt.toISOString()),
        );
        expect(nowExpired.ok).toBe(true);
      } finally {
        await prisma.organizationProfile.deleteMany({ where: { organizationId: fixtures.orgA.id } });
      }
    });
  }

  it("35. an APPROVED Quote cannot reopen", async () => {
    actAs(fixtures.owner, fixtures.orgA.id);
    const created = await createQuoteAction(baseInput({ clientId: fixtures.clientA.id }));
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    const approved = await prisma.quote.update({ where: { id: created.quoteId }, data: { status: "APPROVED", approvedAt: new Date() } });

    const result = await reopenQuoteAction(created.quoteId, approved.updatedAt.toISOString());
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toBe("invalid_transition");

    const quote = await prisma.quote.findUniqueOrThrow({ where: { id: created.quoteId } });
    expect(quote.status).toBe("APPROVED");
  });

  it("36. an ordinary, non-expired SENT Quote cannot use reopen (editing it already resets to DRAFT)", async () => {
    actAs(fixtures.owner, fixtures.orgA.id);
    const created = await createQuoteAction(baseInput({ clientId: fixtures.clientA.id, validUntil: "2099-01-01" }));
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    const sent = await prisma.quote.update({ where: { id: created.quoteId }, data: { status: "SENT", sentAt: new Date() } });

    const result = await reopenQuoteAction(created.quoteId, sent.updatedAt.toISOString());
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toBe("invalid_transition");

    const quote = await prisma.quote.findUniqueOrThrow({ where: { id: created.quoteId } });
    expect(quote.status).toBe("SENT");
  });

  it("a converted Quote cannot reopen", async () => {
    actAs(fixtures.owner, fixtures.orgA.id);
    const created = await createQuoteAction(baseInput({ clientId: fixtures.clientA.id }));
    expect(created.ok).toBe(true);
    if (!created.ok) return;

    const invoice = await prisma.invoice.create({
      data: {
        invoiceNumber: `${NAME_PREFIX}-INV-${randomUUID().slice(0, 8)}`,
        clientId: fixtures.clientA.id,
        projectId: fixtures.project.id,
        organizationId: fixtures.orgA.id,
        amount: "500.00",
        subtotal: "500.00",
      },
    });
    try {
      const converted = await prisma.quote.update({
        where: { id: created.quoteId },
        data: { status: "DECLINED", declinedAt: new Date(), convertedInvoiceId: invoice.id },
      });

      const result = await reopenQuoteAction(created.quoteId, converted.updatedAt.toISOString());
      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.reason).toBe("immutable");
    } finally {
      await prisma.quote.updateMany({ where: { id: created.quoteId }, data: { convertedInvoiceId: null } });
      await prisma.invoice.deleteMany({ where: { id: invoice.id } });
    }
  });

  it("a not-found quoteId (foreign org) is rejected", async () => {
    actAs(fixtures.orgBOwner, fixtures.orgB.id);
    const foreignCreated = await createQuoteAction(baseInput({ clientId: fixtures.clientB.id }));
    expect(foreignCreated.ok).toBe(true);
    if (!foreignCreated.ok) return;
    await prisma.quote.update({ where: { id: foreignCreated.quoteId }, data: { status: "DECLINED", declinedAt: new Date() } });
    resetAuthMock();

    actAs(fixtures.owner, fixtures.orgA.id);
    const result = await reopenQuoteAction(foreignCreated.quoteId, new Date().toISOString());
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toBe("not_found");
  });

  it("F1.2D.2A follow-up — existing, pre-F1.2D.2A policy preserved: an ARCHIVED, DECLINED Quote still reopens normally (reopenQuoteAction has never conditioned on archivedAt, matching the Staff UI's own canReopen gate) — the revision guard still applies normally", async () => {
    actAs(fixtures.owner, fixtures.orgA.id);
    const created = await createQuoteAction(baseInput({ clientId: fixtures.clientA.id }));
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    const declinedAndArchived = await prisma.quote.update({
      where: { id: created.quoteId },
      data: { status: "DECLINED", declinedAt: new Date(), archivedAt: new Date() },
    });

    const result = await reopenQuoteAction(created.quoteId, declinedAndArchived.updatedAt.toISOString());
    expect(result.ok).toBe(true);

    const quote = await prisma.quote.findUniqueOrThrow({ where: { id: created.quoteId } });
    expect(quote.status).toBe("DRAFT");
    expect(quote.archivedAt).not.toBeNull(); // archive state itself is untouched by reopening
  });

  it("F1.2D.2A — scenario K: duplicate Reopen attempts using the SAME stale token — only the first succeeds, the second safely reports a conflict rather than a second STATUS_CHANGED Activity row", async () => {
    actAs(fixtures.owner, fixtures.orgA.id);
    const created = await createQuoteAction(baseInput({ clientId: fixtures.clientA.id }));
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    const staleToken = (await prisma.quote.update({ where: { id: created.quoteId }, data: { status: "DECLINED", declinedAt: new Date() } })).updatedAt.toISOString();

    const first = await reopenQuoteAction(created.quoteId, staleToken);
    expect(first.ok).toBe(true);

    const second = await reopenQuoteAction(created.quoteId, staleToken);
    expect(second.ok).toBe(false);
    if (second.ok) return;
    // Caught by this function's own pre-existing eligibility check — the
    // first Reopen already moved status to DRAFT, so the second
    // attempt's early read no longer finds DECLINED/expired-SENT at all
    // (never reaching the guarded updateMany to produce "immutable").
    // Either way, the outcome is the same: no second transition applied.
    expect(second.reason).toBe("invalid_transition");

    const quote = await prisma.quote.findUniqueOrThrow({ where: { id: created.quoteId } });
    expect(quote.status).toBe("DRAFT");
    const activities = await prisma.activity.findMany({ where: { entityType: "QUOTE", entityId: created.quoteId, action: "STATUS_CHANGED" } });
    expect(activities).toHaveLength(1);
  });
});
