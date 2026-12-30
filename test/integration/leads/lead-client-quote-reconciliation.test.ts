import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { prisma } from "@/lib/prisma";
import { createLeadAction, convertLeadToClientAction } from "@/app/(dashboard)/leads/actions";
import { createQuoteAction, updateQuoteAction, sendQuoteAction } from "@/app/(dashboard)/quotes/actions";
import { createActivity } from "@/lib/activity/create-activity";
import { seedTestData, cleanupTestData, type TestFixtures } from "../../fixtures/seed";
import { actAs, resetAuthMock } from "../../support/auth-mock";

/**
 * F1.2D.2A follow-up — the exact same real module-mocking technique
 * already established in test/integration/invoices/activity-atomicity.test.ts
 * (itself citing test/integration/comments/create.test.ts): wraps the
 * imported createActivity in vi.fn() so one specific call can be forced
 * to reject, proving the surrounding prisma.$transaction(...) rolls back
 * atomically. No production code branches on test state anywhere.
 */
vi.mock("@/lib/activity/create-activity", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/activity/create-activity")>();
  return { ...actual, createActivity: vi.fn(actual.createActivity) };
});

/**
 * Quotes / Estimates Phase 2 — the Lead -> Client Quote reconciliation
 * step added inside convertLeadToClientAction's own existing transaction
 * (src/app/(dashboard)/leads/actions.ts). Covers RETURN FORMAT §T LEAD
 * RECONCILIATION items 41-46. Never touches Lead conversion's own UX or
 * duplicate-email semantics — this file only proves the additive Quote
 * side effect.
 */

const NAME_PREFIX = "Quote-LeadReconcile";

function uniqueNumber(): string {
  return `${NAME_PREFIX}-${randomUUID().slice(0, 8)}`;
}

function baseQuoteInput(overrides: Record<string, unknown> = {}) {
  return {
    number: uniqueNumber(),
    issueDate: "2026-06-01",
    currency: "USD",
    items: [{ description: "Design", quantity: "1", unitPrice: "50.00" }],
    ...overrides,
  };
}

describe("Lead -> Client conversion reconciles attached Quotes", () => {
  let fixtures: TestFixtures;

  beforeAll(async () => {
    fixtures = await seedTestData();
  });

  afterEach(() => {
    resetAuthMock();
  });

  afterAll(async () => {
    // Quote rows first (Restrict on both organizationId and clientId), then
    // the converted Clients themselves — every real conversion in this file
    // creates a Client whose name is copied straight from its
    // NAME_PREFIX-prefixed Lead, exactly mirroring convert.test.ts's own
    // established prefix-sweep convention, required here for the same
    // reason (Client.organizationId is onDelete: SetNull, not Cascade, so
    // cleanupTestData()'s Organization deletion alone would leave these
    // Client rows behind and block its final User deletion via the
    // Restrict-FK userId).
    await prisma.quote.deleteMany({ where: { organizationId: { in: [fixtures.orgA.id, fixtures.orgB.id] } } });
    await prisma.client.deleteMany({ where: { name: { startsWith: NAME_PREFIX } } });
    await cleanupTestData(fixtures);
  });

  it("41 & 42. converting the Lead populates Quote.clientId while preserving Quote.leadId", async () => {
    actAs(fixtures.owner, fixtures.orgA.id);
    const leadResult = await createLeadAction({ name: `${NAME_PREFIX}-Lead` });
    expect(leadResult.ok).toBe(true);
    if (!leadResult.ok) return;
    const leadId = leadResult.leadId;

    const quoteResult = await createQuoteAction(baseQuoteInput({ leadId }));
    expect(quoteResult.ok).toBe(true);
    if (!quoteResult.ok) return;

    const before = await prisma.quote.findUniqueOrThrow({ where: { id: quoteResult.quoteId } });
    expect(before.clientId).toBeNull();
    expect(before.leadId).toBe(leadId);

    const conversionResult = await convertLeadToClientAction(leadId);
    expect(conversionResult.ok).toBe(true);
    if (!conversionResult.ok) return;

    const after = await prisma.quote.findUniqueOrThrow({ where: { id: quoteResult.quoteId } });
    expect(after.leadId).toBe(leadId);
    expect(after.clientId).toBe(conversionResult.clientId);
  });

  it("43. multiple Quotes attached to the same Lead all reconcile", async () => {
    actAs(fixtures.owner, fixtures.orgA.id);
    const leadResult = await createLeadAction({ name: `${NAME_PREFIX}-Multi-Lead` });
    expect(leadResult.ok).toBe(true);
    if (!leadResult.ok) return;
    const leadId = leadResult.leadId;

    const quote1 = await createQuoteAction(baseQuoteInput({ leadId }));
    const quote2 = await createQuoteAction(baseQuoteInput({ leadId }));
    expect(quote1.ok).toBe(true);
    expect(quote2.ok).toBe(true);
    if (!quote1.ok || !quote2.ok) return;

    const conversionResult = await convertLeadToClientAction(leadId);
    expect(conversionResult.ok).toBe(true);
    if (!conversionResult.ok) return;

    const [after1, after2] = await Promise.all([
      prisma.quote.findUniqueOrThrow({ where: { id: quote1.quoteId } }),
      prisma.quote.findUniqueOrThrow({ where: { id: quote2.quoteId } }),
    ]);
    expect(after1.clientId).toBe(conversionResult.clientId);
    expect(after2.clientId).toBe(conversionResult.clientId);
  });

  it("a direct-Client Quote (no leadId at all) is unaffected by an unrelated Lead's conversion", async () => {
    actAs(fixtures.owner, fixtures.orgA.id);
    const directQuote = await createQuoteAction(baseQuoteInput({ clientId: fixtures.clientA.id }));
    expect(directQuote.ok).toBe(true);
    if (!directQuote.ok) return;

    const leadResult = await createLeadAction({ name: `${NAME_PREFIX}-Unrelated-Lead` });
    expect(leadResult.ok).toBe(true);
    if (!leadResult.ok) return;
    const conversionResult = await convertLeadToClientAction(leadResult.leadId);
    expect(conversionResult.ok).toBe(true);

    const after = await prisma.quote.findUniqueOrThrow({ where: { id: directQuote.quoteId } });
    expect(after.clientId).toBe(fixtures.clientA.id);
    expect(after.leadId).toBeNull();
  });

  it("44. a Quote that already has a clientId is never overwritten by a later conversion of the same Lead", async () => {
    actAs(fixtures.owner, fixtures.orgA.id);
    const leadResult = await createLeadAction({ name: `${NAME_PREFIX}-AlreadySet-Lead` });
    expect(leadResult.ok).toBe(true);
    if (!leadResult.ok) return;
    const leadId = leadResult.leadId;

    const quoteResult = await createQuoteAction(baseQuoteInput({ leadId }));
    expect(quoteResult.ok).toBe(true);
    if (!quoteResult.ok) return;

    // Simulate an already-reconciled (or otherwise pre-populated) Quote —
    // set clientId to a DIFFERENT real Client than the one this Lead is
    // about to convert into.
    await prisma.quote.update({ where: { id: quoteResult.quoteId }, data: { clientId: fixtures.clientA.id } });

    const conversionResult = await convertLeadToClientAction(leadId);
    expect(conversionResult.ok).toBe(true);
    if (!conversionResult.ok) return;
    expect(conversionResult.clientId).not.toBe(fixtures.clientA.id);

    const after = await prisma.quote.findUniqueOrThrow({ where: { id: quoteResult.quoteId } });
    // Untouched — still the pre-existing clientId, never overwritten by
    // the newly-converted Client.
    expect(after.clientId).toBe(fixtures.clientA.id);
    expect(after.leadId).toBe(leadId);
  });

  it("45. a foreign-org Quote (even one attached to a same-named Lead in another org) is never touched", async () => {
    actAs(fixtures.orgBOwner, fixtures.orgB.id);
    const foreignLeadResult = await createLeadAction({ name: `${NAME_PREFIX}-Foreign-Lead` });
    expect(foreignLeadResult.ok).toBe(true);
    if (!foreignLeadResult.ok) return;
    const foreignQuoteResult = await createQuoteAction(baseQuoteInput({ leadId: foreignLeadResult.leadId }));
    expect(foreignQuoteResult.ok).toBe(true);
    if (!foreignQuoteResult.ok) return;
    resetAuthMock();

    actAs(fixtures.owner, fixtures.orgA.id);
    const orgALeadResult = await createLeadAction({ name: `${NAME_PREFIX}-OrgA-Lead` });
    expect(orgALeadResult.ok).toBe(true);
    if (!orgALeadResult.ok) return;
    const conversionResult = await convertLeadToClientAction(orgALeadResult.leadId);
    expect(conversionResult.ok).toBe(true);

    const foreignAfter = await prisma.quote.findUniqueOrThrow({ where: { id: foreignQuoteResult.quoteId } });
    expect(foreignAfter.clientId).toBeNull();
    expect(foreignAfter.leadId).toBe(foreignLeadResult.leadId);
  });

  it("46. a failed Lead conversion (already converted) leaves attached Quotes unchanged", async () => {
    actAs(fixtures.owner, fixtures.orgA.id);
    const leadResult = await createLeadAction({ name: `${NAME_PREFIX}-Failed-Lead` });
    expect(leadResult.ok).toBe(true);
    if (!leadResult.ok) return;
    const leadId = leadResult.leadId;

    const quoteResult = await createQuoteAction(baseQuoteInput({ leadId }));
    expect(quoteResult.ok).toBe(true);
    if (!quoteResult.ok) return;

    const firstConversion = await convertLeadToClientAction(leadId);
    expect(firstConversion.ok).toBe(true);
    if (!firstConversion.ok) return;

    // A second attempt against the SAME already-converted Lead is
    // rejected — the reconciliation step must not have run a second
    // time (it wouldn't change anything here since clientId is already
    // set, but this proves the rejection path itself never touches
    // Quote rows at all, matching "no new transaction" / "rolls back
    // together" — the whole action returns already_converted before any
    // write happens).
    const secondConversion = await convertLeadToClientAction(leadId);
    expect(secondConversion.ok).toBe(false);
    if (secondConversion.ok) return;
    expect(secondConversion.reason).toBe("already_converted");

    const after = await prisma.quote.findUniqueOrThrow({ where: { id: quoteResult.quoteId } });
    expect(after.clientId).toBe(firstConversion.clientId);
  });

  // F1.2D.2A follow-up — the reconciliation step must advance each
  // affected Quote's own `updatedAt` STRICTLY past its own previous
  // value, never relying on a bare Prisma `@updatedAt` "now()" stamp
  // (which cannot guarantee that against a row already pushed ahead of
  // the wall clock, or one updated in the exact same millisecond this
  // reconciliation itself runs in). These use controlled, directly-set
  // timestamps — never a real sleep — to make both edge cases
  // deterministic.

  it("F1.2D.2A — a Quote whose own updatedAt already equals the current real-wall-clock millisecond still ends up with a STRICTLY greater revision after reconciliation", async () => {
    actAs(fixtures.owner, fixtures.orgA.id);
    const leadResult = await createLeadAction({ name: `${NAME_PREFIX}-SameMillisecond-Lead` });
    expect(leadResult.ok).toBe(true);
    if (!leadResult.ok) return;
    const leadId = leadResult.leadId;

    const quoteResult = await createQuoteAction(baseQuoteInput({ leadId }));
    expect(quoteResult.ok).toBe(true);
    if (!quoteResult.ok) return;

    // Forced to the exact current instant, down to the millisecond —
    // TIMESTAMP(3) truncates to millisecond precision, so this is a
    // genuine, deterministic "same millisecond as whatever `now()` the
    // reconciliation itself computes a moment later" collision, not a
    // probabilistic one.
    const collided = await prisma.quote.update({ where: { id: quoteResult.quoteId }, data: { updatedAt: new Date() } });

    const conversionResult = await convertLeadToClientAction(leadId);
    expect(conversionResult.ok).toBe(true);
    if (!conversionResult.ok) return;

    const after = await prisma.quote.findUniqueOrThrow({ where: { id: quoteResult.quoteId } });
    expect(after.clientId).toBe(conversionResult.clientId);
    expect(after.updatedAt.getTime()).toBeGreaterThan(collided.updatedAt.getTime());

    // The strongest, most direct proof: a revision token captured at
    // the pre-reconciliation (collided) value must be rejected by the
    // real guarded write afterward — never silently valid again.
    const staleAttempt = await updateQuoteAction(
      quoteResult.quoteId,
      collided.updatedAt.toISOString(),
      baseQuoteInput({ clientId: conversionResult.clientId, title: "Should never apply" }),
    );
    expect(staleAttempt.ok).toBe(false);
    if (staleAttempt.ok) return;
    expect(staleAttempt.reason).toBe("conflict");
  });

  it("F1.2D.2A — a Quote whose own updatedAt was already pushed AHEAD of the real wall clock (by an earlier nextRevision()-style write) still ends up with a STRICTLY greater revision — never silently reverted to a lower 'now()' stamp, and the previously-issued stale token never becomes valid again", async () => {
    actAs(fixtures.owner, fixtures.orgA.id);
    const leadResult = await createLeadAction({ name: `${NAME_PREFIX}-FutureSkew-Lead` });
    expect(leadResult.ok).toBe(true);
    if (!leadResult.ok) return;
    const leadId = leadResult.leadId;

    const quoteResult = await createQuoteAction(baseQuoteInput({ leadId }));
    expect(quoteResult.ok).toBe(true);
    if (!quoteResult.ok) return;

    // Simulates the exact scenario nextRevision()'s own `max(now,
    // expected + 1ms)` can produce under rapid successive writes: this
    // row's own `updatedAt` is already several seconds AHEAD of the
    // real current wall clock.
    const pushedAheadAt = new Date(Date.now() + 5000);
    const pushedAhead = await prisma.quote.update({ where: { id: quoteResult.quoteId }, data: { updatedAt: pushedAheadAt } });
    expect(pushedAhead.updatedAt.getTime()).toBeGreaterThan(Date.now());

    const conversionResult = await convertLeadToClientAction(leadId);
    expect(conversionResult.ok).toBe(true);
    if (!conversionResult.ok) return;

    const after = await prisma.quote.findUniqueOrThrow({ where: { id: quoteResult.quoteId } });
    expect(after.clientId).toBe(conversionResult.clientId);
    // The critical assertion: strictly greater than the ALREADY-pushed-
    // ahead value, not merely greater than "now" (a bare `now()` stamp
    // here would have been LESS than pushedAheadAt, the exact defect
    // this closes).
    expect(after.updatedAt.getTime()).toBeGreaterThan(pushedAheadAt.getTime());

    const staleAttempt = await updateQuoteAction(
      quoteResult.quoteId,
      pushedAhead.updatedAt.toISOString(),
      baseQuoteInput({ clientId: conversionResult.clientId, title: "Should never apply" }),
    );
    expect(staleAttempt.ok).toBe(false);
    if (staleAttempt.ok) return;
    expect(staleAttempt.reason).toBe("conflict");
  });

  it("F1.2D.2A — multiple Quotes on the same Lead, each with a DIFFERENT starting revision (including one pushed ahead of the wall clock), all reconcile with their OWN strictly-advanced revision", async () => {
    actAs(fixtures.owner, fixtures.orgA.id);
    const leadResult = await createLeadAction({ name: `${NAME_PREFIX}-MixedRevisions-Lead` });
    expect(leadResult.ok).toBe(true);
    if (!leadResult.ok) return;
    const leadId = leadResult.leadId;

    const quoteA = await createQuoteAction(baseQuoteInput({ leadId }));
    const quoteB = await createQuoteAction(baseQuoteInput({ leadId }));
    const quoteC = await createQuoteAction(baseQuoteInput({ leadId }));
    expect(quoteA.ok && quoteB.ok && quoteC.ok).toBe(true);
    if (!quoteA.ok || !quoteB.ok || !quoteC.ok) return;

    const beforeA = await prisma.quote.findUniqueOrThrow({ where: { id: quoteA.quoteId } }); // ordinary past revision
    const beforeB = await prisma.quote.update({ where: { id: quoteB.quoteId }, data: { updatedAt: new Date() } }); // same-millisecond collision
    const beforeC = await prisma.quote.update({ where: { id: quoteC.quoteId }, data: { updatedAt: new Date(Date.now() + 5000) } }); // pushed ahead

    const conversionResult = await convertLeadToClientAction(leadId);
    expect(conversionResult.ok).toBe(true);
    if (!conversionResult.ok) return;

    const [afterA, afterB, afterC] = await Promise.all([
      prisma.quote.findUniqueOrThrow({ where: { id: quoteA.quoteId } }),
      prisma.quote.findUniqueOrThrow({ where: { id: quoteB.quoteId } }),
      prisma.quote.findUniqueOrThrow({ where: { id: quoteC.quoteId } }),
    ]);
    expect(afterA.clientId).toBe(conversionResult.clientId);
    expect(afterB.clientId).toBe(conversionResult.clientId);
    expect(afterC.clientId).toBe(conversionResult.clientId);
    expect(afterA.updatedAt.getTime()).toBeGreaterThan(beforeA.updatedAt.getTime());
    expect(afterB.updatedAt.getTime()).toBeGreaterThan(beforeB.updatedAt.getTime());
    expect(afterC.updatedAt.getTime()).toBeGreaterThan(beforeC.updatedAt.getTime());
  });

  it("F1.2D.2A — stale Issue after Lead reconciliation: a token captured by a Staff member's page BEFORE the Lead converted (bumping the Quote's own revision while filling clientId) is rejected by sendQuoteAction afterward", async () => {
    actAs(fixtures.owner, fixtures.orgA.id);
    const leadResult = await createLeadAction({ name: `${NAME_PREFIX}-StaleIssue-Lead` });
    expect(leadResult.ok).toBe(true);
    if (!leadResult.ok) return;
    const leadId = leadResult.leadId;

    const quoteResult = await createQuoteAction(baseQuoteInput({ leadId, validUntil: "2099-01-01" }));
    expect(quoteResult.ok).toBe(true);
    if (!quoteResult.ok) return;

    // The Staff member's edit page loads the still-Lead-only DRAFT
    // Quote and captures this exact (soon-to-be-stale) token.
    const staleToken = (await prisma.quote.findUniqueOrThrow({ where: { id: quoteResult.quoteId } })).updatedAt.toISOString();

    // The Lead converts in a genuinely separate flow, reconciling this
    // Quote's own clientId and — per this task's own fix — strictly
    // advancing its revision in the process.
    const conversionResult = await convertLeadToClientAction(leadId);
    expect(conversionResult.ok).toBe(true);
    if (!conversionResult.ok) return;

    // The Staff member, still on their original page, clicks Issue.
    const result = await sendQuoteAction(quoteResult.quoteId, staleToken);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toBe("invalid_transition");

    const quote = await prisma.quote.findUniqueOrThrow({ where: { id: quoteResult.quoteId } });
    expect(quote.status).toBe("DRAFT"); // never issued behind the reconciliation's own back
    expect(quote.sentAt).toBeNull();
    expect(quote.clientId).toBe(conversionResult.clientId); // the reconciliation's own write is intact
  });

  it("F1.2D.2A follow-up — zero eligible Quotes: conversion still succeeds normally, the set-based UPDATE is a correct no-op", async () => {
    actAs(fixtures.owner, fixtures.orgA.id);
    const leadResult = await createLeadAction({ name: `${NAME_PREFIX}-ZeroQuotes-Lead` });
    expect(leadResult.ok).toBe(true);
    if (!leadResult.ok) return;

    const conversionResult = await convertLeadToClientAction(leadResult.leadId);
    expect(conversionResult.ok).toBe(true);
  });

  it("F1.2D.2A follow-up — the reconciliation retry-loop defect this task's own review found (exhaustion silently committing a partial conversion) is now structurally impossible: a forced failure strictly AFTER the reconciliation statement rolls back the reconciliation's own write together with the Client and Lead conversion, leaving no residual change at all", async () => {
    actAs(fixtures.owner, fixtures.orgA.id);
    const leadResult = await createLeadAction({ name: `${NAME_PREFIX}-Atomicity-Lead` });
    expect(leadResult.ok).toBe(true);
    if (!leadResult.ok) return;
    const leadId = leadResult.leadId;

    const quoteResult = await createQuoteAction(baseQuoteInput({ leadId }));
    expect(quoteResult.ok).toBe(true);
    if (!quoteResult.ok) return;
    const before = await prisma.quote.findUniqueOrThrow({ where: { id: quoteResult.quoteId } });

    const clientCountBefore = await prisma.client.count({ where: { organizationId: fixtures.orgA.id } });

    // The first createActivity call inside convertLeadToClientAction is
    // CLIENT.CREATED (must succeed normally, via the real implementation,
    // so the Client row genuinely exists mid-transaction); the second is
    // LEAD.CONVERTED, which runs immediately after this task's own new
    // reconciliation statement — forcing THAT one, specifically, to
    // reject is what proves the reconciliation's own already-applied
    // write rolls back too, not merely the writes that happen to precede
    // it. A plain call counter (rather than a single mockRejectedValueOnce,
    // which would instead hit the FIRST call) targets the second call
    // precisely while the first still runs the genuine implementation.
    const { createActivity: realCreateActivity } = await vi.importActual<typeof import("@/lib/activity/create-activity")>(
      "@/lib/activity/create-activity",
    );
    let createActivityCallCount = 0;
    vi.mocked(createActivity).mockImplementation(async (...args) => {
      createActivityCallCount += 1;
      if (createActivityCallCount === 2) {
        throw new Error("simulated failure after reconciliation");
      }
      return realCreateActivity(...args);
    });

    await expect(convertLeadToClientAction(leadId)).rejects.toThrow("simulated failure after reconciliation");

    const quoteAfter = await prisma.quote.findUniqueOrThrow({ where: { id: quoteResult.quoteId } });
    expect(quoteAfter.clientId).toBeNull(); // the reconciliation's own UPDATE never committed
    expect(quoteAfter.updatedAt.getTime()).toBe(before.updatedAt.getTime()); // not even the revision advanced

    const leadAfter = await prisma.lead.findUniqueOrThrow({ where: { id: leadId } });
    expect(leadAfter.convertedClientId).toBeNull(); // the Lead conversion itself rolled back too

    const clientCountAfter = await prisma.client.count({ where: { organizationId: fixtures.orgA.id } });
    expect(clientCountAfter).toBe(clientCountBefore); // no orphaned Client left behind

    const activities = await prisma.activity.findMany({ where: { entityType: "LEAD", entityId: leadId, action: "CONVERTED" } });
    expect(activities).toHaveLength(0); // no false success Activity
  });

  it("F1.2D.2A follow-up — a representative larger fixture (100 eligible Quotes on one Lead) all reconcile correctly in the one set-based statement, each with its own strictly-advanced revision", async () => {
    actAs(fixtures.owner, fixtures.orgA.id);
    const leadResult = await createLeadAction({ name: `${NAME_PREFIX}-Bulk100-Lead` });
    expect(leadResult.ok).toBe(true);
    if (!leadResult.ok) return;
    const leadId = leadResult.leadId;

    const QUOTE_COUNT = 100;
    const quoteIds: string[] = [];
    for (let i = 0; i < QUOTE_COUNT; i++) {
      const created = await createQuoteAction(baseQuoteInput({ leadId }));
      expect(created.ok).toBe(true);
      if (!created.ok) return;
      quoteIds.push(created.quoteId);
    }

    const before = await prisma.quote.findMany({ where: { id: { in: quoteIds } }, select: { id: true, updatedAt: true } });
    expect(before).toHaveLength(QUOTE_COUNT);
    const beforeById = new Map(before.map((q) => [q.id, q.updatedAt.getTime()]));

    // Architectural note on query count (see this reconciliation's own
    // header comment in leads/actions.ts): this step issues exactly ONE
    // additional statement regardless of QUOTE_COUNT — verifiable
    // directly by reading the implementation (a single `$executeRaw`
    // call, no loop over Quotes), not by a runtime measurement here. The
    // prior per-row retry loop this replaced would instead have issued
    // on the order of QUOTE_COUNT (or a multiple of it, under retry)
    // additional round trips for this same fixture size. This test
    // itself proves CORRECTNESS at this scale, not timing — no
    // execution-time threshold is asserted anywhere in it.
    const conversionResult = await convertLeadToClientAction(leadId);
    expect(conversionResult.ok).toBe(true);
    if (!conversionResult.ok) return;

    const after = await prisma.quote.findMany({ where: { id: { in: quoteIds } }, select: { id: true, clientId: true, updatedAt: true } });
    expect(after).toHaveLength(QUOTE_COUNT);
    for (const quote of after) {
      expect(quote.clientId).toBe(conversionResult.clientId);
      expect(quote.updatedAt.getTime()).toBeGreaterThan(beforeById.get(quote.id)!);
    }
  });
});
