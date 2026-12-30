"use server";

import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/prisma";
import { getCurrentPortalUser } from "@/lib/current-portal-user";
import { checkRateLimit, PORTAL_QUOTE_DECISION_LIMIT } from "@/lib/rate-limit";
import { createActivity } from "@/lib/activity/create-activity";
import { buildQuoteStatusChangeMetadata } from "@/lib/activity/quote-metadata";
import { isQuoteConverted, isQuoteExpired } from "@/lib/quotes/status";
import { resolveQuoteOrganizationTimezone } from "@/lib/quotes/organization-timezone";
import { isCanonicalIso, nextRevision } from "@/lib/quotes/revision";

/**
 * Quotes / Estimates Phase 4 (Client Portal approval/decline). Both
 * actions below share one transition helper: SENT -> APPROVED or
 * SENT -> DECLINED, each the Portal-facing counterpart of Staff's own
 * existing sendQuoteAction/reopenQuoteAction (Phase 2,
 * src/app/(dashboard)/quotes/actions.ts) — this file adds no new
 * lifecycle RULE, it only adds the two transitions a Staff member was
 * never meant to trigger arbitrarily (§K of this phase's own task spec:
 * "no Staff-side arbitrary Approve/Decline buttons").
 *
 * Authorization mirrors every other Portal mutation/query in this app
 * exactly: {clientId, organizationId} come only from
 * getCurrentPortalUser() (never a client-submitted id of any kind), and
 * every read/write below is scoped by both together — a foreign-org or
 * foreign-Client Quote id is indistinguishable from a nonexistent one
 * (not_found), never a distinguishable error. A Lead-only Quote
 * (clientId still null) can never match `clientId: <this Portal
 * Client's own id>` at all, so it is excluded by construction, the same
 * way getPortalQuote/getPortalQuotes already are.
 *
 * Eligibility (all re-verified from a fresh read inside the transaction,
 * never trusting a stale pre-transaction read): not archived, status is
 * exactly SENT, and not already expired (isQuoteExpired — the same
 * shared derivation Staff's own UI and this Portal's own list/detail
 * pages use, never re-derived inline). The final guarded `updateMany`
 * (`where: {..., status: "SENT", updatedAt: expectedDate}` — F1.2D.2A
 * added the revision token alongside the pre-existing status check; see
 * transitionPortalQuote's own doc comment below) is what makes this
 * race-safe: a concurrent approve/decline/second-approve/second-decline
 * against the same Quote can only ever have exactly one winner
 * (`count === 1`); every loser's `count` is 0 and maps to the same
 * controlled "invalid_transition" result, never a corrupted or
 * double-applied state.
 */

export type PortalQuoteDecisionResult =
  | { ok: true }
  | { ok: false; reason: "rate_limited" }
  | { ok: false; reason: "not_found" }
  | { ok: false; reason: "invalid_transition" };

/**
 * `expectedUpdatedAt` (F1.2D.2A) — `isCanonicalIso`/`nextRevision`
 * themselves now live in src/lib/quotes/revision.ts, the one shared,
 * canonical implementation Staff and Portal both import (F1.2D.2A
 * follow-up — independent review: this file's own previously-duplicated
 * copy risked silently diverging from quotes/actions.ts's own). The
 * exact ISO string of this Quote's own `updatedAt` as the Portal detail
 * page last rendered it, required on every decision. Closes "a stale
 * decision against a Quote that was
 * edited, returned to DRAFT, and subsequently issued again": SENT alone
 * cannot distinguish two different issued revisions of the same row,
 * but `updatedAt` always changes across that round trip (the DRAFT->SENT
 * reset inside updateQuoteAction, and sendQuoteAction's own re-issue,
 * each bump it), so a decision bound to the OLD SENT revision's token
 * can never accidentally land on the NEW one. A missing or malformed
 * token fails safely, mapped to the same "invalid_transition" every
 * other eligibility failure already uses here — never substituted with
 * a freshly-read current revision.
 */
async function transitionPortalQuote(
  quoteId: string,
  to: "APPROVED" | "DECLINED",
  expectedUpdatedAt: string,
): Promise<PortalQuoteDecisionResult> {
  if (!isCanonicalIso(expectedUpdatedAt)) {
    return { ok: false, reason: "invalid_transition" };
  }
  const expectedDate = new Date(expectedUpdatedAt);

  const { clientId, organizationId, portalUser } = await getCurrentPortalUser(`/portal/quotes/${quoteId}`);

  const limitCheck = checkRateLimit(PORTAL_QUOTE_DECISION_LIMIT, portalUser.id);
  if (limitCheck.limited) {
    return { ok: false, reason: "rate_limited" };
  }

  // F1.2C — this Quote's own OWNING organization's timezone (never the
  // server's ambient zone, this Portal viewer's browser zone, or any
  // other organization's); a single read, outside the transaction below
  // since OrganizationProfile.timezone is never written by it.
  const organizationTimezone = await resolveQuoteOrganizationTimezone(organizationId);

  const outcome = await prisma.$transaction(async (tx) => {
    const existing = await tx.quote.findFirst({
      where: { id: quoteId, clientId, organizationId },
    });
    if (!existing) {
      return "not_found" as const;
    }
    if (existing.archivedAt !== null) {
      return "invalid_transition" as const;
    }
    if (isQuoteConverted({ convertedInvoiceId: existing.convertedInvoiceId })) {
      return "invalid_transition" as const;
    }
    if (existing.status !== "SENT") {
      return "invalid_transition" as const;
    }
    if (isQuoteExpired({ status: existing.status, validUntil: existing.validUntil, organizationTimezone })) {
      return "invalid_transition" as const;
    }

    // F1.2D.2A follow-up — no explicit `convertedInvoiceId: null`
    // condition is needed in this guard, formally: conversion only ever
    // starts from status "APPROVED" (convertQuoteToInvoiceAction's own
    // eligibility check), and no code path ever moves a Quote back from
    // APPROVED to SENT — there is no "un-approve" transition anywhere in
    // this domain. A row with `convertedInvoiceId` set therefore can
    // never also have `status: "SENT"`, which this guard already
    // requires explicitly; the two conditions are structurally mutually
    // exclusive by construction of the state machine, not merely by
    // coincidence of today's data.
    const decidedAt = new Date();
    const result = await tx.quote.updateMany({
      where: { id: quoteId, clientId, organizationId, status: "SENT", archivedAt: null, updatedAt: expectedDate },
      data: {
        ...(to === "APPROVED"
          ? { status: "APPROVED" as const, approvedAt: decidedAt, declinedAt: null }
          : { status: "DECLINED" as const, declinedAt: decidedAt }),
        updatedAt: nextRevision(expectedDate, decidedAt),
      },
    });
    if (result.count === 0) {
      return "invalid_transition" as const;
    }

    // actorId is always null: Activity.actor is a relation to the staff
    // User model, and a PortalUser is never a valid actor there —
    // portalUser.name doubles as the display name via formatActivity's
    // own metadata.actorName fallback, the same established convention
    // src/app/portal/invite/[token]/actions.ts already uses for
    // PORTAL_INVITATION_ACCEPTED. Reuses the exact same STATUS_CHANGED
    // action every other Quote lifecycle transition (send/reopen)
    // already writes — no new ActivityAction value is introduced.
    await createActivity(tx, {
      organizationId,
      actorId: null,
      entityType: "QUOTE",
      entityId: quoteId,
      action: "STATUS_CHANGED",
      metadata: buildQuoteStatusChangeMetadata("SENT", to, portalUser.name),
    });

    return "updated" as const;
  });

  if (outcome === "not_found") return { ok: false, reason: "not_found" };
  if (outcome === "invalid_transition") return { ok: false, reason: "invalid_transition" };

  // Both the Portal's own surfaces and every Staff surface that shows
  // this same Quote need to reflect the new state — no separate
  // synchronization mechanism exists or is needed beyond DB state plus
  // revalidating every path that reads it (§N).
  revalidatePath("/portal/quotes");
  revalidatePath(`/portal/quotes/${quoteId}`);
  revalidatePath("/quotes");
  revalidatePath(`/quotes/${quoteId}/edit`);
  return { ok: true };
}

export async function approvePortalQuoteAction(quoteId: string, expectedUpdatedAt: string): Promise<PortalQuoteDecisionResult> {
  return transitionPortalQuote(quoteId, "APPROVED", expectedUpdatedAt);
}

export async function declinePortalQuoteAction(quoteId: string, expectedUpdatedAt: string): Promise<PortalQuoteDecisionResult> {
  return transitionPortalQuote(quoteId, "DECLINED", expectedUpdatedAt);
}
