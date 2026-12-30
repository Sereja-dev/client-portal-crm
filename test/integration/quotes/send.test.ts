import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { prisma } from "@/lib/prisma";
import { createQuoteAction, sendQuoteAction, updateQuoteAction } from "@/app/(dashboard)/quotes/actions";
import { seedTestData, cleanupTestData, type TestFixtures } from "../../fixtures/seed";
import { actAs, resetAuthMock } from "../../support/auth-mock";

/**
 * F1.2C pre-push hardening §3 — every exact-boundary test below uses
 * `vi.useFakeTimers({ toFake: ["Date"] })` + `vi.setSystemTime(...)`,
 * never the real wall clock, so these are fully deterministic
 * regardless of when the suite actually runs — zero risk of the test
 * itself crossing organization-local midnight mid-run (the exact class
 * of flakiness this corrects). Only `Date`/`Date.now()` is faked —
 * `setTimeout`/`setInterval`/`performance.now()` stay real, so the
 * actual async database I/O these integration tests perform is
 * unaffected (a full `vi.useFakeTimers()` with no `toFake` filter can
 * stall real async I/O that itself relies on a real timer internally).
 */
async function withFixedSystemTime<T>(instant: Date, run: () => Promise<T>): Promise<T> {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(instant);
  try {
    return await run();
  } finally {
    vi.useRealTimers();
  }
}

/** F1.2D.2A — this Quote's own CURRENT `updatedAt`, as the required `expectedUpdatedAt` revision token every call below must now supply. */
async function currentToken(quoteId: string): Promise<string> {
  const quote = await prisma.quote.findUniqueOrThrow({ where: { id: quoteId } });
  return quote.updatedAt.toISOString();
}

/**
 * Quotes / Estimates Phase 2 — sendQuoteAction. Covers RETURN FORMAT §T
 * SEND items 24-31. "Send" here is purely the lifecycle transition to
 * SENT — no Resend call, no PDF, matching this phase's own explicit scope.
 */

const NAME_PREFIX = "Quote-Send";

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

describe("sendQuoteAction", () => {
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

  it("24 & 25. DRAFT -> SENT, and sentAt is set", async () => {
    actAs(fixtures.owner, fixtures.orgA.id);
    const created = await createQuoteAction(baseInput({ clientId: fixtures.clientA.id }));
    expect(created.ok).toBe(true);
    if (!created.ok) return;

    const before = Date.now();
    const result = await sendQuoteAction(created.quoteId, await currentToken(created.quoteId));
    expect(result.ok).toBe(true);

    const quote = await prisma.quote.findUniqueOrThrow({ where: { id: created.quoteId } });
    expect(quote.status).toBe("SENT");
    expect(quote.sentAt).not.toBeNull();
    expect(quote.sentAt!.getTime()).toBeGreaterThanOrEqual(before);

    const activity = await prisma.activity.findFirst({
      where: { entityType: "QUOTE", entityId: created.quoteId, action: "STATUS_CHANGED" },
    });
    expect(activity?.metadata).toMatchObject({ from: "DRAFT", to: "SENT" });
  });

  it("26. the recipient snapshot is derived from the Client when clientId is set", async () => {
    actAs(fixtures.owner, fixtures.orgA.id);
    const client = await prisma.client.create({
      data: {
        name: `${NAME_PREFIX}-Client`,
        email: "client-recipient@example.com",
        organizationId: fixtures.orgA.id,
        userId: fixtures.owner.id,
      },
    });
    try {
      const created = await createQuoteAction(baseInput({ clientId: client.id }));
      expect(created.ok).toBe(true);
      if (!created.ok) return;

      const result = await sendQuoteAction(created.quoteId, await currentToken(created.quoteId));
      expect(result.ok).toBe(true);

      const quote = await prisma.quote.findUniqueOrThrow({ where: { id: created.quoteId } });
      expect(quote.recipientName).toBe(client.name);
      expect(quote.recipientEmail).toBe("client-recipient@example.com");
    } finally {
      await prisma.quote.deleteMany({ where: { clientId: client.id } });
      await prisma.client.deleteMany({ where: { id: client.id } });
    }
  });

  it("27. the recipient snapshot is derived from the Lead when only leadId is set", async () => {
    actAs(fixtures.owner, fixtures.orgA.id);
    const lead = await prisma.lead.create({
      data: { name: `${NAME_PREFIX}-Lead`, email: "lead-recipient@example.com", organizationId: fixtures.orgA.id },
    });
    try {
      const created = await createQuoteAction(baseInput({ leadId: lead.id }));
      expect(created.ok).toBe(true);
      if (!created.ok) return;

      const result = await sendQuoteAction(created.quoteId, await currentToken(created.quoteId));
      expect(result.ok).toBe(true);

      const quote = await prisma.quote.findUniqueOrThrow({ where: { id: created.quoteId } });
      expect(quote.recipientName).toBe(lead.name);
      expect(quote.recipientEmail).toBe("lead-recipient@example.com");
    } finally {
      await prisma.quote.deleteMany({ where: { leadId: lead.id } });
      await prisma.lead.deleteMany({ where: { id: lead.id } });
    }
  });

  it("28. sendQuoteAction takes no recipient input at all — a caller can never influence the snapshot", async () => {
    actAs(fixtures.owner, fixtures.orgA.id);
    const client = await prisma.client.create({
      data: {
        name: `${NAME_PREFIX}-Real-Client`,
        email: "real@example.com",
        organizationId: fixtures.orgA.id,
        userId: fixtures.owner.id,
      },
    });
    try {
      const created = await createQuoteAction(baseInput({ clientId: client.id }));
      expect(created.ok).toBe(true);
      if (!created.ok) return;

      // sendQuoteAction's own signature is (quoteId, expectedUpdatedAt) —
      // there is no parameter position for a recipient override at all,
      // so this call (identical to every other call site) is the
      // strongest possible proof: whatever it derives always comes from
      // the live Client row.
      await sendQuoteAction(created.quoteId, await currentToken(created.quoteId));
      const quote = await prisma.quote.findUniqueOrThrow({ where: { id: created.quoteId } });
      expect(quote.recipientEmail).toBe("real@example.com");
    } finally {
      await prisma.quote.deleteMany({ where: { clientId: client.id } });
      await prisma.client.deleteMany({ where: { id: client.id } });
    }
  });

  it("29. a Quote whose validUntil has already passed is rejected", async () => {
    actAs(fixtures.owner, fixtures.orgA.id);
    // issueDate must be <= validUntil (this action's own cross-field
    // validation) — both set in the past relative to "now" so validUntil
    // is genuinely expired, not merely earlier than issueDate.
    const created = await createQuoteAction(
      baseInput({ clientId: fixtures.clientA.id, issueDate: "2019-01-01", validUntil: "2020-01-01" }),
    );
    expect(created.ok).toBe(true);
    if (!created.ok) return;

    const result = await sendQuoteAction(created.quoteId, await currentToken(created.quoteId));
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toBe("invalid_transition");

    const quote = await prisma.quote.findUniqueOrThrow({ where: { id: created.quoteId } });
    expect(quote.status).toBe("DRAFT");
  });

  it("a Quote with a future validUntil sends normally", async () => {
    actAs(fixtures.owner, fixtures.orgA.id);
    const created = await createQuoteAction(baseInput({ clientId: fixtures.clientA.id, validUntil: "2099-01-01" }));
    expect(created.ok).toBe(true);
    if (!created.ok) return;

    const result = await sendQuoteAction(created.quoteId, await currentToken(created.quoteId));
    expect(result.ok).toBe(true);
  });

  it("F1.2C — a Quote whose validUntil is the server's exact current UTC calendar day still sends successfully, right up to the final millisecond of that day", async () => {
    actAs(fixtures.owner, fixtures.orgA.id);
    const created = await createQuoteAction(
      baseInput({ clientId: fixtures.clientA.id, issueDate: "2026-06-15", validUntil: "2026-06-15" }),
    );
    expect(created.ok).toBe(true);
    if (!created.ok) return;

    const token = await currentToken(created.quoteId);
    const result = await withFixedSystemTime(new Date("2026-06-15T23:59:59.999Z"), () => sendQuoteAction(created.quoteId, token));
    expect(result.ok).toBe(true);

    const quote = await prisma.quote.findUniqueOrThrow({ where: { id: created.quoteId } });
    expect(quote.status).toBe("SENT");
  });

  it("F1.2C — rejected at the exact first millisecond after validUntil's own UTC calendar day ends", async () => {
    actAs(fixtures.owner, fixtures.orgA.id);
    const created = await createQuoteAction(
      baseInput({ clientId: fixtures.clientA.id, issueDate: "2026-06-15", validUntil: "2026-06-15" }),
    );
    expect(created.ok).toBe(true);
    if (!created.ok) return;

    const token = await currentToken(created.quoteId);
    const result = await withFixedSystemTime(new Date("2026-06-16T00:00:00.000Z"), () => sendQuoteAction(created.quoteId, token));
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toBe("invalid_transition");

    const quote = await prisma.quote.findUniqueOrThrow({ where: { id: created.quoteId } });
    expect(quote.status).toBe("DRAFT");
  });

  // F1.2C pre-push hardening §2 — the reviewed diff resolved
  // organizationToday BEFORE entering prisma.$transaction, so a stale
  // value captured just before organization-local midnight could still
  // be in effect when the actual guard ran inside the transaction,
  // after the Quote's own retrieval — incorrectly authorizing a send
  // that should by then be rejected. Fixed by computing
  // organizationToday fresh, inside the transaction, immediately before
  // the guard it feeds (see sendQuoteAction's own updated comment) — the
  // only `new Date()` call left anywhere in this function that feeds
  // this guard. This test proves the observable contract that fix
  // guarantees: two back-to-back calls, with the clock advanced by
  // exactly one day between them and no other state changed, see that
  // advance immediately — nothing captured by the first call is cached
  // or reused by (or carried into) the second. A genuine sub-call race
  // specifically inside the `tx.quote.findFirst` await itself cannot be
  // constructed deterministically from outside the action without
  // either modifying the action to accept an injectable clock or
  // introducing a real delay/contention mechanism — both out of this
  // narrowly-scoped fix's bounds — so the fix's placement is verified by
  // direct source inspection (reproduced in this task's own report)
  // together with this cross-call-independence proof.
  it("F1.2C §2 — the send guard's calendar day is re-evaluated fresh on every call, never cached or reused from an earlier call", async () => {
    actAs(fixtures.owner, fixtures.orgA.id);
    const first = await createQuoteAction(
      baseInput({ clientId: fixtures.clientA.id, issueDate: "2026-06-15", validUntil: "2026-06-15" }),
    );
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    const second = await createQuoteAction(
      baseInput({ clientId: fixtures.clientA.id, issueDate: "2026-06-15", validUntil: "2026-06-15" }),
    );
    expect(second.ok).toBe(true);
    if (!second.ok) return;

    const firstToken = await currentToken(first.quoteId);
    const firstResult = await withFixedSystemTime(new Date("2026-06-15T23:59:59.999Z"), () => sendQuoteAction(first.quoteId, firstToken));
    expect(firstResult.ok).toBe(true);

    // The very next call, one millisecond later by the clock alone — if
    // organizationToday were somehow captured once and reused, this
    // would incorrectly still see "today" as 2026-06-15 and allow it too.
    // A separate Quote (`second`), so its own token is unaffected by the
    // first call above.
    const secondToken = await currentToken(second.quoteId);
    const secondResult = await withFixedSystemTime(new Date("2026-06-16T00:00:00.000Z"), () => sendQuoteAction(second.quoteId, secondToken));
    expect(secondResult.ok).toBe(false);
  });

  // F1.2C §6 — the identical validUntil, the identical reference instant,
  // through the real action, under each organization's own persisted
  // timezone — never a shared ambient ("UTC ends up being whatever the
  // server happens to be") ones.
  for (const { timeZone, country, label } of [
    { timeZone: "Asia/Bangkok", country: "TH", label: "Asia/Bangkok" },
    { timeZone: "America/Los_Angeles", country: "US", label: "America/Los_Angeles" },
  ]) {
    it(`F1.2C — ${label}: sends up to its own local midnight, rejected the instant after, under the SAME reference instants an organization in a different zone would disagree with`, async () => {
      actAs(fixtures.owner, fixtures.orgA.id);
      await prisma.organizationProfile.upsert({
        where: { organizationId: fixtures.orgA.id },
        create: { organizationId: fixtures.orgA.id, legalName: "Send TZ Test", country, currency: "USD", timezone: timeZone },
        update: { timezone: timeZone },
      });

      try {
        const stillValid = await createQuoteAction(
          baseInput({ clientId: fixtures.clientA.id, issueDate: "2026-01-15", validUntil: "2026-01-15" }),
        );
        expect(stillValid.ok).toBe(true);
        if (!stillValid.ok) return;
        // The exact America/Los_Angeles boundary instant from the task's
        // own explicit example; Asia/Bangkok's own boundary is 15 hours
        // earlier in UTC — both checked against a reference instant
        // confirmed (F1.2C unit tests) to still be within 2026-01-15 in
        // that organization's own zone.
        const stillValidReference = timeZone === "Asia/Bangkok" ? new Date("2026-01-15T16:59:59.999Z") : new Date("2026-01-16T07:59:59.999Z");
        const stillValidToken = await currentToken(stillValid.quoteId);
        const resultStillValid = await withFixedSystemTime(stillValidReference, () => sendQuoteAction(stillValid.quoteId, stillValidToken));
        expect(resultStillValid.ok).toBe(true);

        const nowExpired = await createQuoteAction(
          baseInput({ clientId: fixtures.clientA.id, issueDate: "2026-01-15", validUntil: "2026-01-15" }),
        );
        expect(nowExpired.ok).toBe(true);
        if (!nowExpired.ok) return;
        const expiredReference = timeZone === "Asia/Bangkok" ? new Date("2026-01-15T17:00:00.000Z") : new Date("2026-01-16T08:00:00.000Z");
        const nowExpiredToken = await currentToken(nowExpired.quoteId);
        const resultExpired = await withFixedSystemTime(expiredReference, () => sendQuoteAction(nowExpired.quoteId, nowExpiredToken));
        expect(resultExpired.ok).toBe(false);
      } finally {
        await prisma.organizationProfile.deleteMany({ where: { organizationId: fixtures.orgA.id } });
      }
    });
  }

  // F1.2C §6 — a real database-backed boundary scenario covering a DST
  // transition: America/Los_Angeles springs forward (2am PST -> 3am PDT)
  // on 2026-03-08, making that one calendar day only 23 hours long
  // (2026-03-08T08:00:00.000Z through 2026-03-09T06:59:59.999Z,
  // independently confirmed in the F1.2C unit tests). A fixed-24-hour-
  // duration implementation would miscompute this boundary; this proves
  // the real sendQuoteAction does not.
  it("F1.2C — DST spring-forward (America/Los_Angeles): a Quote valid through the short 23-hour day still sends right up to its own real local midnight", async () => {
    actAs(fixtures.owner, fixtures.orgA.id);
    await prisma.organizationProfile.upsert({
      where: { organizationId: fixtures.orgA.id },
      create: { organizationId: fixtures.orgA.id, legalName: "Send DST Test", country: "US", currency: "USD", timezone: "America/Los_Angeles" },
      update: { timezone: "America/Los_Angeles" },
    });

    try {
      const created = await createQuoteAction(
        baseInput({ clientId: fixtures.clientA.id, issueDate: "2026-03-08", validUntil: "2026-03-08" }),
      );
      expect(created.ok).toBe(true);
      if (!created.ok) return;

      const token = await currentToken(created.quoteId);
      const result = await withFixedSystemTime(new Date("2026-03-09T06:59:59.999Z"), () => sendQuoteAction(created.quoteId, token));
      expect(result.ok).toBe(true);
    } finally {
      await prisma.organizationProfile.deleteMany({ where: { organizationId: fixtures.orgA.id } });
    }
  });

  it("30. a non-DRAFT Quote cannot be sent", async () => {
    actAs(fixtures.owner, fixtures.orgA.id);
    const created = await createQuoteAction(baseInput({ clientId: fixtures.clientA.id }));
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    const firstSend = await sendQuoteAction(created.quoteId, await currentToken(created.quoteId));
    expect(firstSend.ok).toBe(true);

    // A fresh token, deliberately — this test proves the STATUS guard
    // (already SENT, no longer DRAFT) rejects the second attempt, kept
    // independent of the separate stale-token/F1.2D.2A conflict path.
    const secondSend = await sendQuoteAction(created.quoteId, await currentToken(created.quoteId));
    expect(secondSend.ok).toBe(false);
    if (secondSend.ok) return;
    expect(secondSend.reason).toBe("invalid_transition");
  });

  it("F1.2D.2A — a duplicate Issue attempt using the SAME stale token as the first (successful) Issue is also rejected, not merely the already-SENT status check above", async () => {
    actAs(fixtures.owner, fixtures.orgA.id);
    const created = await createQuoteAction(baseInput({ clientId: fixtures.clientA.id }));
    expect(created.ok).toBe(true);
    if (!created.ok) return;

    const staleToken = await currentToken(created.quoteId);
    const firstSend = await sendQuoteAction(created.quoteId, staleToken);
    expect(firstSend.ok).toBe(true);

    const secondSend = await sendQuoteAction(created.quoteId, staleToken);
    expect(secondSend.ok).toBe(false);
    if (secondSend.ok) return;
    expect(secondSend.reason).toBe("invalid_transition");
  });

  it("31. an archived Quote cannot be sent", async () => {
    actAs(fixtures.owner, fixtures.orgA.id);
    const created = await createQuoteAction(baseInput({ clientId: fixtures.clientA.id }));
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    const archived = await prisma.quote.update({ where: { id: created.quoteId }, data: { archivedAt: new Date() } });

    const result = await sendQuoteAction(created.quoteId, archived.updatedAt.toISOString());
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toBe("invalid_transition");
  });

  it("F1.2D.2A — issuance is rejected after a stale-token archive race: an Issue click using the pre-archive token must not win against a concurrent Archive", async () => {
    actAs(fixtures.owner, fixtures.orgA.id);
    const created = await createQuoteAction(baseInput({ clientId: fixtures.clientA.id }));
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    const preArchiveToken = await currentToken(created.quoteId);
    await prisma.quote.update({ where: { id: created.quoteId }, data: { archivedAt: new Date() } });

    const result = await sendQuoteAction(created.quoteId, preArchiveToken);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toBe("invalid_transition");

    const quote = await prisma.quote.findUniqueOrThrow({ where: { id: created.quoteId } });
    expect(quote.status).toBe("DRAFT");
    expect(quote.sentAt).toBeNull();
  });

  it("a not-found quoteId (foreign org) is rejected", async () => {
    actAs(fixtures.orgBOwner, fixtures.orgB.id);
    const foreignCreated = await createQuoteAction(baseInput({ clientId: fixtures.clientB.id }));
    expect(foreignCreated.ok).toBe(true);
    if (!foreignCreated.ok) return;
    resetAuthMock();

    actAs(fixtures.owner, fixtures.orgA.id);
    const result = await sendQuoteAction(foreignCreated.quoteId, new Date().toISOString());
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toBe("not_found");
  });

  it("F1.2D.2A — scenario D: issuance using a token made stale by an intervening real Save (updateQuoteAction, not a raw DB mutation) is rejected, never issuing content the user never reviewed", async () => {
    actAs(fixtures.owner, fixtures.orgA.id);
    const created = await createQuoteAction(baseInput({ clientId: fixtures.clientA.id }));
    expect(created.ok).toBe(true);
    if (!created.ok) return;

    // The Issue button's own page load captures this token.
    const staleToken = await currentToken(created.quoteId);

    // A genuinely separate Save lands in between — through the real
    // updateQuoteAction, not a raw DB mutation standing in for it —
    // changing the amount the original page never saw.
    const saveResult = await updateQuoteAction(
      created.quoteId,
      staleToken,
      baseInput({ clientId: fixtures.clientA.id, items: [{ description: "Updated item", quantity: "1", unitPrice: "500.00" }] }),
    );
    expect(saveResult.ok).toBe(true);

    const result = await sendQuoteAction(created.quoteId, staleToken);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toBe("invalid_transition");

    const quote = await prisma.quote.findUniqueOrThrow({ where: { id: created.quoteId } });
    expect(quote.status).toBe("DRAFT"); // never issued behind the Save's own back
    expect(quote.total.toString()).toBe("500");
  });
});
