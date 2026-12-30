import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { prisma } from "@/lib/prisma";
import { createQuoteAction, updateQuoteAction } from "@/app/(dashboard)/quotes/actions";
import { approvePortalQuoteAction, declinePortalQuoteAction } from "@/app/portal/(app)/quotes/actions";
import { seedTestData, cleanupTestData, type TestFixtures } from "../../fixtures/seed";
import { actAs, setMockAuthUser, resetAuthMock } from "../../support/auth-mock";

/**
 * Quotes / Estimates Phase 2 — updateQuoteAction. Covers RETURN FORMAT
 * §T UPDATE items 13-22 (item 23, the update rate limit, is covered
 * separately in update-rate-limit.test.ts).
 */

const NAME_PREFIX = "Quote-Update";

function uniqueNumber(): string {
  return `${NAME_PREFIX}-${randomUUID().slice(0, 8)}`;
}

function baseInput(overrides: Record<string, unknown> = {}) {
  return {
    number: uniqueNumber(),
    title: "Original title",
    issueDate: "2026-06-01",
    currency: "USD",
    items: [{ description: "Design", quantity: "10", unitPrice: "50.00" }],
    ...overrides,
  };
}

describe("updateQuoteAction", () => {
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

  it("13. a DRAFT Quote is freely editable", async () => {
    actAs(fixtures.owner, fixtures.orgA.id);
    const created = await createQuoteAction(baseInput({ clientId: fixtures.clientA.id }));
    expect(created.ok).toBe(true);
    if (!created.ok) return;

    const current = await prisma.quote.findUniqueOrThrow({ where: { id: created.quoteId } });
    const result = await updateQuoteAction(
      created.quoteId,
      current.updatedAt.toISOString(),
      baseInput({ clientId: fixtures.clientA.id, title: "Updated title" }),
    );
    expect(result.ok).toBe(true);

    const quote = await prisma.quote.findUniqueOrThrow({ where: { id: created.quoteId } });
    expect(quote.title).toBe("Updated title");
    expect(quote.status).toBe("DRAFT");
  });

  it("14. the target can change while DRAFT, and is revalidated", async () => {
    actAs(fixtures.owner, fixtures.orgA.id);
    const created = await createQuoteAction(baseInput({ clientId: fixtures.clientA.id }));
    expect(created.ok).toBe(true);
    if (!created.ok) return;

    const otherClient = await prisma.client.create({
      data: { name: `${NAME_PREFIX}-Other-Client`, organizationId: fixtures.orgA.id, userId: fixtures.owner.id },
    });
    try {
      const current = await prisma.quote.findUniqueOrThrow({ where: { id: created.quoteId } });
      const result = await updateQuoteAction(created.quoteId, current.updatedAt.toISOString(), baseInput({ clientId: otherClient.id }));
      expect(result.ok).toBe(true);
      const quote = await prisma.quote.findUniqueOrThrow({ where: { id: created.quoteId } });
      expect(quote.clientId).toBe(otherClient.id);
    } finally {
      await prisma.quote.updateMany({ where: { id: created.quoteId }, data: { clientId: fixtures.clientA.id } });
      await prisma.client.deleteMany({ where: { id: otherClient.id } });
    }
  });

  it("15. a foreign-org target on update is rejected", async () => {
    actAs(fixtures.owner, fixtures.orgA.id);
    const created = await createQuoteAction(baseInput({ clientId: fixtures.clientA.id }));
    expect(created.ok).toBe(true);
    if (!created.ok) return;

    const current = await prisma.quote.findUniqueOrThrow({ where: { id: created.quoteId } });
    const result = await updateQuoteAction(created.quoteId, current.updatedAt.toISOString(), baseInput({ clientId: fixtures.clientB.id }));
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toBe("invalid_target");

    const quote = await prisma.quote.findUniqueOrThrow({ where: { id: created.quoteId } });
    expect(quote.clientId).toBe(fixtures.clientA.id);
  });

  it("16. totals are recalculated on update", async () => {
    actAs(fixtures.owner, fixtures.orgA.id);
    const created = await createQuoteAction(baseInput({ clientId: fixtures.clientA.id }));
    expect(created.ok).toBe(true);
    if (!created.ok) return;

    const current = await prisma.quote.findUniqueOrThrow({ where: { id: created.quoteId } });
    const result = await updateQuoteAction(
      created.quoteId,
      current.updatedAt.toISOString(),
      baseInput({
        clientId: fixtures.clientA.id,
        items: [{ description: "New item", quantity: "2", unitPrice: "25.00" }],
        discountType: "FIXED",
        discountValue: "10",
      }),
    );
    expect(result.ok).toBe(true);
    const quote = await prisma.quote.findUniqueOrThrow({ where: { id: created.quoteId } });
    expect(quote.subtotal.toString()).toBe("50");
    expect(quote.discountAmount.toString()).toBe("10");
    expect(quote.total.toString()).toBe("40");
  });

  it("17 & 18. editing a SENT Quote resets it to DRAFT and clears sentAt/recipient snapshot", async () => {
    actAs(fixtures.owner, fixtures.orgA.id);
    const created = await createQuoteAction(baseInput({ clientId: fixtures.clientA.id }));
    expect(created.ok).toBe(true);
    if (!created.ok) return;

    const sent = await prisma.quote.update({
      where: { id: created.quoteId },
      data: { status: "SENT", sentAt: new Date(), recipientName: "Snapshot Name", recipientEmail: "snapshot@example.com" },
    });

    const result = await updateQuoteAction(created.quoteId, sent.updatedAt.toISOString(), baseInput({ clientId: fixtures.clientA.id, title: "Post-send edit" }));
    expect(result.ok).toBe(true);

    const quote = await prisma.quote.findUniqueOrThrow({ where: { id: created.quoteId } });
    expect(quote.status).toBe("DRAFT");
    expect(quote.sentAt).toBeNull();
    expect(quote.recipientName).toBeNull();
    expect(quote.recipientEmail).toBeNull();
    expect(quote.title).toBe("Post-send edit");

    const statusChanged = await prisma.activity.findFirst({
      where: { entityType: "QUOTE", entityId: created.quoteId, action: "STATUS_CHANGED" },
    });
    expect(statusChanged).not.toBeNull();
    expect(statusChanged?.metadata).toMatchObject({ from: "SENT", to: "DRAFT" });
  });

  it("19. editing an APPROVED Quote is rejected", async () => {
    actAs(fixtures.owner, fixtures.orgA.id);
    const created = await createQuoteAction(baseInput({ clientId: fixtures.clientA.id }));
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    const approved = await prisma.quote.update({ where: { id: created.quoteId }, data: { status: "APPROVED", approvedAt: new Date() } });

    const result = await updateQuoteAction(created.quoteId, approved.updatedAt.toISOString(), baseInput({ clientId: fixtures.clientA.id, title: "Should not apply" }));
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toBe("immutable");

    const quote = await prisma.quote.findUniqueOrThrow({ where: { id: created.quoteId } });
    expect(quote.title).not.toBe("Should not apply");
  });

  it("20. editing a DECLINED Quote directly is rejected (must reopen first)", async () => {
    actAs(fixtures.owner, fixtures.orgA.id);
    const created = await createQuoteAction(baseInput({ clientId: fixtures.clientA.id }));
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    const declined = await prisma.quote.update({ where: { id: created.quoteId }, data: { status: "DECLINED", declinedAt: new Date() } });

    const result = await updateQuoteAction(created.quoteId, declined.updatedAt.toISOString(), baseInput({ clientId: fixtures.clientA.id, title: "Should not apply" }));
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toBe("immutable");
  });

  it("21. editing a converted Quote is rejected, even though its stored status is APPROVED", async () => {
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
        data: { status: "APPROVED", approvedAt: new Date(), convertedInvoiceId: invoice.id },
      });

      const result = await updateQuoteAction(created.quoteId, converted.updatedAt.toISOString(), baseInput({ clientId: fixtures.clientA.id, title: "Should not apply" }));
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
    resetAuthMock();

    actAs(fixtures.owner, fixtures.orgA.id);
    const result = await updateQuoteAction(foreignCreated.quoteId, new Date().toISOString(), baseInput({ clientId: fixtures.clientA.id }));
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toBe("not_found");
  });

  it("F1.2D.2A — organization isolation holds even with the foreign Quote's OWN genuinely-current (never stale) token: tenant scoping, not token freshness, is what rejects this", async () => {
    actAs(fixtures.orgBOwner, fixtures.orgB.id);
    const foreignCreated = await createQuoteAction(baseInput({ clientId: fixtures.clientB.id }));
    expect(foreignCreated.ok).toBe(true);
    if (!foreignCreated.ok) return;
    const foreignQuote = await prisma.quote.findUniqueOrThrow({ where: { id: foreignCreated.quoteId } });
    resetAuthMock();

    actAs(fixtures.owner, fixtures.orgA.id);
    // The foreign Quote's own exact, currently-valid token — not an
    // arbitrary or stale one — to isolate the variable this test is
    // actually about: isolation must hold regardless of token freshness.
    const result = await updateQuoteAction(foreignCreated.quoteId, foreignQuote.updatedAt.toISOString(), baseInput({ clientId: fixtures.clientA.id }));
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toBe("not_found");

    resetAuthMock();
    actAs(fixtures.orgBOwner, fixtures.orgB.id);
    const unchanged = await prisma.quote.findUniqueOrThrow({ where: { id: foreignCreated.quoteId } });
    expect(unchanged.clientId).toBe(fixtures.clientB.id);
  });

  it("F1.2D.2A — a genuinely malformed revision token (not merely stale — not a canonical ISO string at all) is rejected safely, with no thrown exception and no write", async () => {
    actAs(fixtures.owner, fixtures.orgA.id);
    const created = await createQuoteAction(baseInput({ clientId: fixtures.clientA.id }));
    expect(created.ok).toBe(true);
    if (!created.ok) return;

    for (const malformed of ["not-a-date", "", "2026-01-01", "123456789", "2026-01-01T00:00:00+00:00"]) {
      const result = await updateQuoteAction(created.quoteId, malformed, baseInput({ clientId: fixtures.clientA.id, title: "Should never apply" }));
      expect(result).toEqual({ ok: false, reason: "conflict" });
    }

    const quote = await prisma.quote.findUniqueOrThrow({ where: { id: created.quoteId } });
    expect(quote.title).not.toBe("Should never apply");
  });

  it("F1.2D.2A follow-up — revision-boundary values (Date's own actual max/min representable instants, both now outside the safe accepted domain) are rejected safely through the real action, with no thrown exception and no write", async () => {
    actAs(fixtures.owner, fixtures.orgA.id);
    const created = await createQuoteAction(baseInput({ clientId: fixtures.clientA.id }));
    expect(created.ok).toBe(true);
    if (!created.ok) return;

    // The exact values this task's own review flagged: Date's own true
    // maximum (which would overflow nextRevision's own +1ms arithmetic)
    // and Date's own true minimum (far below PostgreSQL's real minimum
    // timestamp) — both canonical, round-tripping ISO strings, rejected
    // only by the narrower safe-domain check, never by malformed syntax.
    const boundaryValues = ["+275760-09-13T00:00:00.000Z", "-271821-04-20T00:00:00.000Z"];
    for (const boundary of boundaryValues) {
      // Round-trips cleanly on its own — confirms this is exercising the
      // domain check specifically, not a parsing failure.
      expect(new Date(boundary).toISOString()).toBe(boundary);
      const result = await updateQuoteAction(created.quoteId, boundary, baseInput({ clientId: fixtures.clientA.id, title: "Should never apply" }));
      expect(result).toEqual({ ok: false, reason: "conflict" });
    }

    const quote = await prisma.quote.findUniqueOrThrow({ where: { id: created.quoteId } });
    expect(quote.title).not.toBe("Should never apply");
  });

  // Deliberately the LAST test in this file — see create.test.ts's own
  // comment on this same ordering discipline: a genuine, real Postgres
  // unique-constraint violation mid-transaction (even one this action
  // correctly catches and maps) can leave the shared local PGlite/
  // pg-adapter test harness's one pooled connection in a state where the
  // very next, otherwise-unrelated query intermittently misbehaves.
  it("22. a duplicate Quote number on update is controlled, not a raw P2002", async () => {
    actAs(fixtures.owner, fixtures.orgA.id);
    const existingNumber = uniqueNumber();
    const existing = await createQuoteAction(baseInput({ number: existingNumber, clientId: fixtures.clientA.id }));
    expect(existing.ok).toBe(true);

    const created = await createQuoteAction(baseInput({ clientId: fixtures.clientA.id }));
    expect(created.ok).toBe(true);
    if (!created.ok || !existing.ok) return;

    const current = await prisma.quote.findUniqueOrThrow({ where: { id: created.quoteId } });
    const result = await updateQuoteAction(created.quoteId, current.updatedAt.toISOString(), baseInput({ number: existingNumber, clientId: fixtures.clientA.id }));
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toBe("duplicate_quote_number");
  });

  it("F1.2D.2A — a stale Save is rejected with 'conflict', and its own QuoteItems are left completely intact — never deleted ahead of the (failing) guarded write", async () => {
    actAs(fixtures.owner, fixtures.orgA.id);
    const created = await createQuoteAction(baseInput({ clientId: fixtures.clientA.id }));
    expect(created.ok).toBe(true);
    if (!created.ok) return;

    const staleToken = (await prisma.quote.findUniqueOrThrow({ where: { id: created.quoteId } })).updatedAt.toISOString();
    // A concurrent write lands first — any write bumps updatedAt, making
    // the token above stale for the attempt below.
    await prisma.quote.update({ where: { id: created.quoteId }, data: { title: "Changed concurrently" } });

    const beforeItems = await prisma.quoteItem.findMany({ where: { quoteId: created.quoteId }, orderBy: { position: "asc" } });
    expect(beforeItems).toHaveLength(1);

    const result = await updateQuoteAction(
      created.quoteId,
      staleToken,
      baseInput({ clientId: fixtures.clientA.id, items: [{ description: "Never persisted", quantity: "1", unitPrice: "999.00" }] }),
    );
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toBe("conflict");

    const afterItems = await prisma.quoteItem.findMany({ where: { quoteId: created.quoteId }, orderBy: { position: "asc" } });
    expect(afterItems).toHaveLength(1);
    expect(afterItems[0].id).toBe(beforeItems[0].id); // the SAME row, never deleted and recreated
    expect(afterItems[0].unitPrice.toString()).toBe(beforeItems[0].unitPrice.toString());

    const quote = await prisma.quote.findUniqueOrThrow({ where: { id: created.quoteId } });
    expect(quote.title).toBe("Changed concurrently"); // the concurrent write's own content, untouched by the rejected attempt
  });

  it("F1.2D.2A — scenario A: two staff members saving the same initial DRAFT revision concurrently — exactly one succeeds, the loser reports a conflict, never a silent overwrite", async () => {
    actAs(fixtures.owner, fixtures.orgA.id);
    const created = await createQuoteAction(baseInput({ clientId: fixtures.clientA.id }));
    expect(created.ok).toBe(true);
    if (!created.ok) return;

    const sharedToken = (await prisma.quote.findUniqueOrThrow({ where: { id: created.quoteId } })).updatedAt.toISOString();
    const [resultA, resultB] = await Promise.all([
      updateQuoteAction(created.quoteId, sharedToken, baseInput({ clientId: fixtures.clientA.id, title: "Edit A" })),
      updateQuoteAction(created.quoteId, sharedToken, baseInput({ clientId: fixtures.clientA.id, title: "Edit B" })),
    ]);

    const results = [resultA, resultB];
    const wins = results.filter((r) => r.ok);
    const losses = results.filter((r) => !r.ok);
    expect(wins).toHaveLength(1);
    expect(losses).toHaveLength(1);
    expect((losses[0] as { reason: string }).reason).toBe("conflict");

    const quote = await prisma.quote.findUniqueOrThrow({ where: { id: created.quoteId } });
    // Whichever edit actually won is the one persisted — never a mix of
    // both, and never silently reported as a success for the loser too.
    expect(["Edit A", "Edit B"]).toContain(quote.title);
  });

  it("F1.2D.2A — the highest-severity scenario this task exists to close: a stale Staff Save (its own token captured while this Quote was still SENT) cannot silently overwrite a Portal approval that has since landed — rejected, not silently reverted to DRAFT carrying the Staff member's own edit", async () => {
    actAs(fixtures.owner, fixtures.orgA.id);
    const created = await createQuoteAction(baseInput({ clientId: fixtures.clientA.id }));
    expect(created.ok).toBe(true);
    if (!created.ok) return;

    // The Staff member's page loads a still-SENT Quote and captures this
    // exact revision token.
    const sentToken = (await prisma.quote.update({ where: { id: created.quoteId }, data: { status: "SENT", sentAt: new Date() } })).updatedAt.toISOString();

    // Before the Staff member submits Save, the actual Client approves
    // it through the real Portal action (never a raw DB mutation
    // standing in for it) — a genuine cross-surface sequence, not
    // merely simulated.
    resetAuthMock();
    setMockAuthUser({ id: fixtures.portalUser.id, email: fixtures.portalUser.email });
    const approval = await approvePortalQuoteAction(created.quoteId, sentToken);
    expect(approval).toEqual({ ok: true });
    resetAuthMock();

    // The Staff member, still looking at their own stale, pre-approval
    // page, submits Save.
    actAs(fixtures.owner, fixtures.orgA.id);
    const result = await updateQuoteAction(created.quoteId, sentToken, baseInput({ clientId: fixtures.clientA.id, title: "Should never apply" }));
    expect(result.ok).toBe(false);
    if (result.ok) return;
    // Caught here by this function's own pre-existing early status check
    // (existing.status === "APPROVED" -> "immutable") — this exact
    // SEQUENTIAL ordering (the approval fully commits before the Save's
    // own transaction even starts) was already safe before F1.2D.2A.
    // What F1.2D.2A actually adds is the final guarded write's own
    // `status`/`convertedInvoiceId`/`updatedAt` WHERE clause as
    // defense-in-depth for this same outcome, AND — critically — closes
    // the genuinely new gap this early check alone cannot: the approval
    // landing mid-flight, between THIS transaction's own early read and
    // its own final write (that interleaving cannot be deterministically
    // constructed from outside the transaction without either modifying
    // the action's source or relying on non-deterministic timing, both
    // disallowed as proof here — it is CONFIRMED BY SOURCE in the final
    // report, not reproduced). In that interleaved case, this function's
    // early read would itself see "SENT" (stale), so the early check
    // above would NOT catch it — only the final guarded `updateMany`'s
    // own `updatedAt: expectedDate` would, for exactly the same reason
    // the "two staff members saving the same revision" test above
    // demonstrates directly against a content-only (non-status) race.
    expect(result.reason).toBe("immutable");

    // The Client's own approval is exactly what remains persisted — not
    // silently reverted to DRAFT, and not carrying the Staff member's
    // own rejected edit.
    const quote = await prisma.quote.findUniqueOrThrow({ where: { id: created.quoteId } });
    expect(quote.status).toBe("APPROVED");
    expect(quote.approvedAt).not.toBeNull();
    expect(quote.title).not.toBe("Should never apply");
  });

  it("F1.2D.2A — scenario F: a stale Staff Save cannot silently overwrite a Portal DECLINE (the sibling of the highest-severity approval scenario above)", async () => {
    actAs(fixtures.owner, fixtures.orgA.id);
    const created = await createQuoteAction(baseInput({ clientId: fixtures.clientA.id }));
    expect(created.ok).toBe(true);
    if (!created.ok) return;

    const sentToken = (await prisma.quote.update({ where: { id: created.quoteId }, data: { status: "SENT", sentAt: new Date() } })).updatedAt.toISOString();

    resetAuthMock();
    setMockAuthUser({ id: fixtures.portalUser.id, email: fixtures.portalUser.email });
    const decline = await declinePortalQuoteAction(created.quoteId, sentToken);
    expect(decline).toEqual({ ok: true });
    resetAuthMock();

    actAs(fixtures.owner, fixtures.orgA.id);
    const result = await updateQuoteAction(created.quoteId, sentToken, baseInput({ clientId: fixtures.clientA.id, title: "Should never apply" }));
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toBe("immutable"); // caught by the pre-existing DECLINED early check, same reasoning as the approval variant

    const quote = await prisma.quote.findUniqueOrThrow({ where: { id: created.quoteId } });
    expect(quote.status).toBe("DECLINED");
    expect(quote.declinedAt).not.toBeNull();
    expect(quote.title).not.toBe("Should never apply");
  });

  it("F1.2D.2A follow-up — existing, pre-F1.2D.2A policy preserved: an ARCHIVED DRAFT Quote remains fully editable (Archive is visibility only, never a lifecycle restriction) — the revision guard still applies normally", async () => {
    actAs(fixtures.owner, fixtures.orgA.id);
    const created = await createQuoteAction(baseInput({ clientId: fixtures.clientA.id }));
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    const archived = await prisma.quote.update({ where: { id: created.quoteId }, data: { archivedAt: new Date() } });

    const result = await updateQuoteAction(created.quoteId, archived.updatedAt.toISOString(), baseInput({ clientId: fixtures.clientA.id, title: "Edited while archived" }));
    expect(result.ok).toBe(true);

    const quote = await prisma.quote.findUniqueOrThrow({ where: { id: created.quoteId } });
    expect(quote.title).toBe("Edited while archived");
    expect(quote.archivedAt).not.toBeNull(); // archive state itself is untouched by an edit
  });
});
