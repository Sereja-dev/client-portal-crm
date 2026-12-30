"use server";

import { revalidatePath } from "next/cache";
import { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";
import { getCurrentUserOrganization } from "@/lib/current-user";
import { checkRateLimit, QUOTE_CREATE_LIMIT, QUOTE_UPDATE_LIMIT } from "@/lib/rate-limit";
import { createActivity } from "@/lib/activity/create-activity";
import {
  diffQuoteFields,
  buildQuoteActivityMetadata,
  buildQuoteStatusChangeMetadata,
  buildQuoteConvertedMetadata,
} from "@/lib/activity/quote-metadata";
import { buildInvoiceSnapshotMetadata } from "@/lib/activity/invoice-metadata";
import {
  parseQuoteInput,
  hasQuoteFormErrors,
  mapQuoteCalculationError,
  type QuoteFieldErrors,
  type QuoteItemErrors,
  type QuoteWritableInput,
} from "@/lib/validation/quote";
import { calculateQuoteTotals } from "@/lib/quotes/calculations";
import { resolveQuoteTarget } from "@/lib/quotes/target";
import { mapQuoteWriteError } from "@/lib/quotes/write-conflict-mapper";
import { mapInvoiceWriteError } from "@/lib/invoices/write-conflict-mapper";
import { resolveInvoiceTarget } from "@/lib/invoices/target";
import { isQuoteConverted, isQuoteExpired, organizationCalendarDate, isValidUntilPast } from "@/lib/quotes/status";
import { resolveQuoteOrganizationTimezone } from "@/lib/quotes/organization-timezone";
import { isCanonicalIso, nextRevision } from "@/lib/quotes/revision";

/**
 * Quotes / Estimates Phase 2. No Quote UI exists yet (a later phase) —
 * every action here takes plain, already-typed arguments rather than
 * FormData, and every result is a discriminated union rather than a
 * redirect/toast, mirroring Leads Phase 2's own exact architecture
 * (src/app/(dashboard)/leads/actions.ts's own header comment) so a future
 * form layer can adopt whichever shape it needs without this module
 * changing.
 *
 * Every action below follows the same architecture this app already uses
 * for Client/Project/Task/Invoice/Lead mutations: resolve
 * {user, organizationId} via getCurrentUserOrganization() first (never
 * accept organizationId as input), rate-limit keyed by the resolved
 * user.id, verify any foreign-key input (leadId/clientId) actually
 * belongs to this same organization, do the write inside
 * prisma.$transaction alongside its Activity row, scope every lookup and
 * write by {id, organizationId} together so a foreign-org id is
 * indistinguishable from a nonexistent one, and revalidatePath("/quotes")
 * even though nothing renders there yet — matching every Lead action's
 * own identical precedent.
 *
 * Quote -> Invoice conversion (convertQuoteToInvoiceAction, below) was
 * deliberately NOT implemented in Phase 2 (Invoice.projectId was still a
 * required column then). Quotes / Estimates Phase 2.3 resolved that
 * blocker — Invoice.projectId is now nullable and clientId-required/
 * projectId-optional is the durable Invoice invariant everywhere — so
 * conversion is implemented here using exactly that invariant: the new
 * Invoice's clientId always comes from Quote.clientId, projectId is
 * optional and independently re-verified (never derived, never
 * auto-created) via the same resolveInvoiceTarget() every manual Invoice
 * create/edit action already uses.
 */

/**
 * Thrown only when convertQuoteToInvoiceAction's own guarded
 * `convertedInvoiceId: null` Quote update matches zero rows AND a
 * same-transaction re-read confirms convertedInvoiceId is now actually
 * set — the losing side of a genuine concurrent double-conversion race (a
 * second simultaneous call already won). Rolls the Invoice/InvoiceLineItem
 * rows this same attempt just created back with it. Never escapes this
 * module — mapped to the public "already_converted" reason.
 */
class QuoteConversionRaceError extends Error {}

/**
 * F1.2D.2A — thrown when convertQuoteToInvoiceAction's own guarded update
 * matches zero rows for a reason OTHER than an actual conversion race
 * (the re-read above found convertedInvoiceId still null) — i.e. the
 * Quote's own revision, status, or archive state changed since the page
 * that offered "Convert to invoice" was rendered (an edit, archive, or
 * reopen landed in between). Distinguished from QuoteConversionRaceError
 * so the two map to genuinely different, truthful public messages rather
 * than both claiming "already converted" when that may not be what
 * happened. Rolls back the same way. Never escapes this module — mapped
 * to the public "invalid_transition" reason.
 */
class QuoteStaleVersionError extends Error {}

/**
 * F1.2D.2A — Quote lifecycle concurrency and server-side data-integrity
 * remediation. Every mutation below that can act on an EXISTING Quote
 * (never createQuoteAction, which only ever inserts a brand-new row) now
 * requires an `expectedUpdatedAt` — the exact ISO string of
 * Quote.updatedAt as the calling page/component last observed it, bound
 * into the Server Action at render time (or passed explicitly by a
 * Client Component that already holds it), never re-derived from a
 * fresh read performed inside the action itself. This follows
 * src/lib/invoices/pdf/issue-invoice.ts's own already-shipped
 * expectedUpdatedAt/isCanonicalIso/nextUpdatedAt pattern exactly — see
 * that module's header comment for the full mechanism — because
 * Quote.updatedAt is schema-identical to Invoice.updatedAt (both
 * `TIMESTAMP(3)`, i.e. millisecond precision, confirmed directly against
 * this project's own migration SQL rather than assumed) and Prisma's
 * `@updatedAt` already stamps it on every write this module makes,
 * including ones that touch no other column (e.g. archive).
 *
 * The guard that actually matters in every case below is the FINAL,
 * single-statement `updateMany`'s own WHERE clause, never the earlier
 * `existing`-read inside the same transaction: under Postgres READ
 * COMMITTED (this project's — and Prisma's default) isolation, two
 * statements in one transaction are not guaranteed to see the same
 * snapshot if a concurrent transaction commits in between, so the early
 * read is only ever a fast-fail/UX/Activity-diff convenience, never the
 * real protection. Whenever the guarded `updateMany` actually matches a
 * row (`count === 1`), that alone proves `updatedAt` was still exactly
 * `expectedDate` at the instant of that UPDATE — which, since every
 * write path here bumps `updatedAt`, also proves nothing else committed
 * against this row between the caller's own page render and that UPDATE,
 * which in turn means the earlier same-transaction `existing` read (used
 * for `wasSent`/eligibility/Activity-diff decisions) was necessarily
 * reading that exact same, still-current state. A missing, malformed, or
 * stale token is rejected before ever reaching a write — this module
 * never substitutes the row's own current `updatedAt` for one that
 * wasn't supplied.
 *
 * F1.2D.2A follow-up — `isCanonicalIso`/`nextRevision` themselves now
 * live in src/lib/quotes/revision.ts, the one shared, canonical
 * implementation (independent review: this file's own copy and
 * src/app/portal/(app)/quotes/actions.ts's own near-identical copy
 * previously risked silently diverging) — see that module's own header
 * comment for the full runtime-safety argument (including why
 * `isCanonicalIso` accepts `unknown`, not `string`).
 */

// ---------------------------------------------------------------------------
// Create
// ---------------------------------------------------------------------------

export type CreateQuoteResult =
  | { ok: true; quoteId: string }
  | { ok: false; reason: "validation"; fieldErrors: QuoteFieldErrors; itemErrors?: QuoteItemErrors }
  | { ok: false; reason: "rate_limited" }
  | { ok: false; reason: "invalid_target" }
  | { ok: false; reason: "duplicate_quote_number" };

/**
 * Always creates at stage DRAFT — no explicit initial-status input is
 * accepted (mirrors createLeadAction's own "always NEW" discipline).
 * sentAt/approvedAt/declinedAt/recipientName/recipientEmail/
 * convertedInvoiceId/archivedAt are never set here — each is either
 * always null at creation or only ever set by its own dedicated
 * lifecycle action.
 */
export async function createQuoteAction(input: QuoteWritableInput): Promise<CreateQuoteResult> {
  const { values, fieldErrors, itemErrors } = parseQuoteInput(input);
  if (hasQuoteFormErrors(fieldErrors, itemErrors) || !values.target) {
    return { ok: false, reason: "validation", fieldErrors, itemErrors };
  }

  const { user, organizationId } = await getCurrentUserOrganization();

  const limitCheck = checkRateLimit(QUOTE_CREATE_LIMIT, user.id);
  if (limitCheck.limited) {
    return { ok: false, reason: "rate_limited" };
  }

  const calc = calculateQuoteTotals({
    subtotalSource: { mode: "lineItems", lineItems: values.items },
    discount: values.discountType === "NONE" ? { type: "NONE" } : { type: values.discountType, value: values.discountValue ?? "" },
    taxRatePercent: values.taxRatePercent,
  });
  if (!calc.ok) {
    const mapped = mapQuoteCalculationError(calc.error);
    return { ok: false, reason: "validation", fieldErrors: mapped.fieldErrors ?? {}, itemErrors: mapped.itemErrors };
  }

  const target = values.target;

  try {
    // F1.2D.2A follow-up — target resolution moved INSIDE this
    // transaction (independent review): it previously ran against the
    // bare `prisma` client, before this transaction even opened. For a
    // Lead target specifically, that meant the `SELECT ... FOR UPDATE`
    // resolveQuoteTarget now takes (see that function's own doc comment)
    // would acquire and immediately release its lock in its own
    // single-statement implicit transaction, providing no protection
    // across the gap to this later, separate `tx.quote.create()` call —
    // a genuinely reachable race (confirmed by source, not
    // sub-millisecond: real application logic, including this totals
    // calculation above, ran in between the two). Resolving the target
    // from inside `tx`, immediately before the write that depends on it,
    // is what makes the lock actually matter: it is now held from the
    // moment this Lead row is read until this entire transaction commits
    // or rolls back, serializing against convertLeadToClientAction's own
    // equivalent lock on the same row.
    const outcome = await prisma.$transaction(async (tx) => {
      const targetResult = await resolveQuoteTarget(tx, organizationId, target);
      if (!targetResult.ok) {
        return { status: "invalid_target" as const };
      }

      const created = await tx.quote.create({
        data: {
          organizationId,
          number: values.number,
          status: "DRAFT",
          title: values.title,
          leadId: targetResult.target.leadId,
          clientId: targetResult.target.clientId,
          issueDate: values.issueDate,
          validUntil: values.validUntil,
          subtotal: calc.subtotal,
          discountAmount: calc.discountAmount,
          taxAmount: calc.taxAmount,
          total: calc.total,
          discountType: values.discountType,
          discountValue: values.discountType === "NONE" ? null : values.discountValue,
          taxRatePercent: values.taxRatePercent,
          taxLabel: values.taxLabel,
          currency: values.currency,
          notes: values.notes,
          createdByUserId: user.id,
          items: {
            create: calc.lineItems.map((item, index) => ({
              description: item.description,
              quantity: item.quantity,
              unitPrice: item.unitPrice,
              lineTotal: item.lineTotal,
              position: index,
            })),
          },
        },
      });

      await createActivity(tx, {
        organizationId,
        actorId: user.id,
        entityType: "QUOTE",
        entityId: created.id,
        action: "CREATED",
        metadata: buildQuoteActivityMetadata(created, user.name),
      });

      return { status: "created" as const, quote: created };
    });

    if (outcome.status === "invalid_target") {
      return { ok: false, reason: "invalid_target" };
    }

    revalidatePath("/quotes");
    return { ok: true, quoteId: outcome.quote.id };
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002" && mapQuoteWriteError(err) === "QUOTE_NUMBER_CONFLICT") {
      return { ok: false, reason: "duplicate_quote_number" };
    }
    throw err;
  }
}

// ---------------------------------------------------------------------------
// Update (generic edit — never status/sentAt/approvedAt/declinedAt/
// recipient snapshot/convertedInvoiceId/createdByUserId/archivedAt,
// except the one documented SENT -> DRAFT reset below)
// ---------------------------------------------------------------------------

export type UpdateQuoteResult =
  | { ok: true }
  | { ok: false; reason: "validation"; fieldErrors: QuoteFieldErrors; itemErrors?: QuoteItemErrors }
  | { ok: false; reason: "rate_limited" }
  | { ok: false; reason: "not_found" }
  | { ok: false; reason: "invalid_target" }
  | { ok: false; reason: "immutable" }
  /**
   * F1.2D.2A — the guarded final write matched zero rows for a reason
   * OTHER than the Quote being genuinely missing: its `updatedAt` no
   * longer equals the caller's `expectedUpdatedAt` (edited, issued,
   * archived, reopened, or approved/declined elsewhere since this page
   * was rendered), or a missing/malformed token was supplied. Distinct
   * from "not_found" (which stays reserved for the earlier, separate
   * `!existing` case) and from "immutable" (a STATUS the early read
   * already recognized as non-editable) — this is specifically "this
   * exact revision is no longer the current one."
   */
  | { ok: false; reason: "conflict" }
  | { ok: false; reason: "duplicate_quote_number" };

/**
 * DRAFT: freely editable. SENT (including derived-expired SENT): editing
 * is allowed, but atomically resets the Quote to DRAFT (clearing sentAt/
 * recipientName/recipientEmail) — editing a document a client has already
 * seen un-issues it, mirroring Invoice's own DRAFT<->SENT "Issue"
 * boundary in spirit. APPROVED: immutable, rejected outright (financial
 * content a client already accepted must never silently change).
 * DECLINED: cannot be edited directly — must go through
 * reopenQuoteAction first (this keeps "what did the client actually see
 * when they declined" unambiguous). A converted Quote (convertedInvoiceId
 * set) is likewise always rejected, regardless of its own stored status.
 *
 * Target changes are only permitted while the resulting Quote is DRAFT
 * (i.e. never on a SENT->stays-SENT path, which can't happen here since
 * any edit to a SENT quote already resets it to DRAFT first) and are
 * always revalidated inside this same transaction — never trusting the
 * parse-layer's format-only result.
 *
 * Line items: replace-all within the transaction (delete existing
 * QuoteItems, recreate normalized items with server-assigned contiguous
 * positions) — the safest MVP approach, matching this phase's own
 * explicit instruction; totals are always recalculated from the fresh
 * input, never merged with the prior persisted values. The destructive
 * delete only ever runs AFTER the guarded Quote `updateMany` below has
 * already matched exactly one row (F1.2D.2A correction — see that
 * updateMany's own comment: the delete used to run first, which meant a
 * revision conflict committed a wiped-out QuoteItem table alongside an
 * otherwise-untouched Quote row, since returning a plain value from
 * inside `prisma.$transaction` commits rather than rolling back).
 *
 * `expectedUpdatedAt` — see this module's own header comment for the
 * full revision-token mechanism (F1.2D.2A).
 */
export async function updateQuoteAction(
  quoteId: string,
  expectedUpdatedAt: string,
  input: QuoteWritableInput,
): Promise<UpdateQuoteResult> {
  if (!isCanonicalIso(expectedUpdatedAt)) {
    return { ok: false, reason: "conflict" };
  }
  const expectedDate = new Date(expectedUpdatedAt);

  const { values, fieldErrors, itemErrors } = parseQuoteInput(input);
  if (hasQuoteFormErrors(fieldErrors, itemErrors) || !values.target) {
    return { ok: false, reason: "validation", fieldErrors, itemErrors };
  }

  const { user, organizationId } = await getCurrentUserOrganization();

  const limitCheck = checkRateLimit(QUOTE_UPDATE_LIMIT, user.id);
  if (limitCheck.limited) {
    return { ok: false, reason: "rate_limited" };
  }

  const calc = calculateQuoteTotals({
    subtotalSource: { mode: "lineItems", lineItems: values.items },
    discount: values.discountType === "NONE" ? { type: "NONE" } : { type: values.discountType, value: values.discountValue ?? "" },
    taxRatePercent: values.taxRatePercent,
  });
  if (!calc.ok) {
    const mapped = mapQuoteCalculationError(calc.error);
    return { ok: false, reason: "validation", fieldErrors: mapped.fieldErrors ?? {}, itemErrors: mapped.itemErrors };
  }

  const target = values.target;

  try {
    const outcome = await prisma.$transaction(async (tx) => {
      const existing = await tx.quote.findFirst({
        where: { id: quoteId, organizationId },
        include: { items: { orderBy: { position: "asc" } } },
      });
      if (!existing) {
        return "not_found" as const;
      }

      if (isQuoteConverted({ convertedInvoiceId: existing.convertedInvoiceId })) {
        return "immutable" as const;
      }
      if (existing.status === "APPROVED" || existing.status === "DECLINED") {
        return "immutable" as const;
      }

      const targetResult = await resolveQuoteTarget(tx, organizationId, target);
      if (!targetResult.ok) {
        return "invalid_target" as const;
      }

      const wasSent = existing.status === "SENT";

      const beforeSnapshot = {
        title: existing.title,
        leadId: existing.leadId,
        clientId: existing.clientId,
        issueDate: existing.issueDate,
        validUntil: existing.validUntil,
        currency: existing.currency,
        notes: existing.notes,
        discountType: existing.discountType,
        discountValue: existing.discountValue,
        taxRatePercent: existing.taxRatePercent,
        taxLabel: existing.taxLabel,
        items: existing.items.map((i) => ({ description: i.description, quantity: i.quantity, unitPrice: i.unitPrice })),
      };
      const afterSnapshot = {
        title: values.title,
        leadId: targetResult.target.leadId,
        clientId: targetResult.target.clientId,
        issueDate: values.issueDate,
        validUntil: values.validUntil,
        currency: values.currency,
        notes: values.notes,
        discountType: values.discountType,
        discountValue: values.discountType === "NONE" ? null : values.discountValue,
        taxRatePercent: values.taxRatePercent,
        taxLabel: values.taxLabel,
        items: calc.lineItems.map((i) => ({ description: i.description, quantity: i.quantity, unitPrice: i.unitPrice })),
      };
      const changedFields = diffQuoteFields(beforeSnapshot, afterSnapshot);
      const nextUpdatedAt = nextRevision(expectedDate);

      // F1.2D.2A — the real, atomic guard: `updatedAt: expectedDate` is
      // what makes this safe against a stale browser tab, a concurrent
      // Save, a concurrent Issue, a concurrent Portal approval/decline,
      // a concurrent Archive, or a concurrent Reopen — every one of
      // those writes this same row and therefore moves its `updatedAt`
      // away from `expectedDate` (see this module's own header comment
      // for the full argument). `status`/`convertedInvoiceId` are
      // included too, defensively, mirroring updateInvoiceAction's own
      // identical precedent, even though a mismatch on either already
      // implies `updatedAt` itself changed. This statement must run, and
      // its `count` must be checked, BEFORE any QuoteItem is touched —
      // a zero count here must leave every persisted QuoteItem exactly
      // as it was (F1.2D.2A correction; see this function's own header
      // comment for the bug this closes).
      //
      // F1.2D.2A follow-up — `archivedAt` is DELIBERATELY NOT part of
      // this guard (independent review raised this explicitly). This is
      // existing, pre-F1.2D.2A policy, not a concurrency gap: the
      // original (pre-this-task) updateQuoteAction never checked
      // archivedAt either, and this model's own schema comment is
      // explicit that "Archive is visibility, not a mutation of business
      // meaning" — an archived DRAFT/SENT Quote has always remained
      // fully editable. Adding an archivedAt restriction here would be
      // inventing a NEW lifecycle rule this task is not authorized to
      // introduce, not closing a concurrency hole. (Contrast
      // sendQuoteAction and convertQuoteToInvoiceAction below, where
      // blocking an archived Quote already WAS pre-existing policy
      // before this task — their own guards restate `archivedAt: null`
      // for exactly that reason, not this one.)
      const result = await tx.quote.updateMany({
        where: {
          id: quoteId,
          organizationId,
          status: { in: ["DRAFT", "SENT"] },
          convertedInvoiceId: null,
          updatedAt: expectedDate,
        },
        data: {
          number: values.number,
          title: values.title,
          leadId: targetResult.target.leadId,
          clientId: targetResult.target.clientId,
          issueDate: values.issueDate,
          validUntil: values.validUntil,
          subtotal: calc.subtotal,
          discountAmount: calc.discountAmount,
          taxAmount: calc.taxAmount,
          total: calc.total,
          discountType: values.discountType,
          discountValue: values.discountType === "NONE" ? null : values.discountValue,
          taxRatePercent: values.taxRatePercent,
          taxLabel: values.taxLabel,
          currency: values.currency,
          notes: values.notes,
          updatedAt: nextUpdatedAt,
          ...(wasSent ? { status: "DRAFT" as const, sentAt: null, recipientName: null, recipientEmail: null } : {}),
        },
      });

      if (result.count === 0) {
        return "conflict" as const;
      }

      // Replace-all: delete existing QuoteItems, recreate below with
      // fresh, contiguous, server-assigned positions — never trusted from
      // caller input. Only reachable now once the guarded update above
      // has already matched exactly one row.
      await tx.quoteItem.deleteMany({ where: { quoteId } });

      await tx.quoteItem.createMany({
        data: calc.lineItems.map((item, index) => ({
          quoteId,
          description: item.description,
          quantity: item.quantity,
          unitPrice: item.unitPrice,
          lineTotal: item.lineTotal,
          position: index,
        })),
      });

      // Content update and the SENT -> DRAFT lifecycle reset are recorded
      // as two separate, small Activity rows — matching this phase's own
      // "record both content update and status reset in the repo's
      // normal compact style" instruction (STATUS_CHANGED is always its
      // own event elsewhere in this app, e.g. Invoice's status-actions.ts;
      // an UPDATED event's own changedFields never lists "status").
      if (changedFields.length > 0) {
        await createActivity(tx, {
          organizationId,
          actorId: user.id,
          entityType: "QUOTE",
          entityId: quoteId,
          action: "UPDATED",
          metadata: buildQuoteActivityMetadata(
            { number: values.number, status: wasSent ? "DRAFT" : existing.status },
            user.name,
            changedFields,
          ),
        });
      }
      if (wasSent) {
        await createActivity(tx, {
          organizationId,
          actorId: user.id,
          entityType: "QUOTE",
          entityId: quoteId,
          action: "STATUS_CHANGED",
          metadata: buildQuoteStatusChangeMetadata("SENT", "DRAFT"),
        });
      }

      return "updated" as const;
    });

    if (outcome === "not_found") return { ok: false, reason: "not_found" };
    if (outcome === "immutable") return { ok: false, reason: "immutable" };
    if (outcome === "invalid_target") return { ok: false, reason: "invalid_target" };
    if (outcome === "conflict") return { ok: false, reason: "conflict" };

    revalidatePath("/quotes");
    return { ok: true };
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002" && mapQuoteWriteError(err) === "QUOTE_NUMBER_CONFLICT") {
      return { ok: false, reason: "duplicate_quote_number" };
    }
    throw err;
  }
}

// ---------------------------------------------------------------------------
// Send (lifecycle transition to SENT only — never sends email)
// ---------------------------------------------------------------------------

export type SendQuoteResult =
  | { ok: true }
  | { ok: false; reason: "rate_limited" }
  | { ok: false; reason: "not_found" }
  | { ok: false; reason: "invalid_transition" };

/**
 * "Send" in this phase means the lifecycle transition to SENT — it never
 * calls Resend or generates a PDF (both explicitly out of this phase's
 * scope). Only a DRAFT, non-archived, non-converted Quote may be sent; a
 * `validUntil` already in the past is rejected (sending a document
 * that's already expired the moment it's issued is never a legitimate
 * transition).
 *
 * Recipient email is NOT required to send. Invoice's own closest analog —
 * Issue (DRAFT -> SENT, src/lib/invoices/pdf/issue-invoice.ts) — does not
 * require a recipient email either; Invoice's email requirement lives
 * entirely in its own separate, dedicated send-email action
 * (sendInvoiceEmailAction, which returns its own distinct
 * NO_RECIPIENT_EMAIL error code rather than blocking Issue itself). Since
 * this phase explicitly does not implement Quote email sending at all,
 * mirroring that same separation is the correct, minimal choice — a
 * later phase's own dedicated send-email action is exactly where an
 * email requirement belongs, not here.
 *
 * `expectedUpdatedAt` (F1.2D.2A) — see this module's own header comment
 * for the full revision-token mechanism. Closes the "stale issuance"
 * gap: issuing a Quote whose on-screen content no longer matches what's
 * persisted (because another employee edited it, archived it, or it was
 * reopened, all while it stayed DRAFT) now fails this same guard,
 * exactly like every other concurrent-edit case, rather than silently
 * sending whatever happens to be currently in the database.
 */
export async function sendQuoteAction(quoteId: string, expectedUpdatedAt: string): Promise<SendQuoteResult> {
  if (!isCanonicalIso(expectedUpdatedAt)) {
    return { ok: false, reason: "invalid_transition" };
  }
  const expectedDate = new Date(expectedUpdatedAt);

  const { user, organizationId } = await getCurrentUserOrganization();

  const limitCheck = checkRateLimit(QUOTE_UPDATE_LIMIT, user.id);
  if (limitCheck.limited) {
    return { ok: false, reason: "rate_limited" };
  }

  // F1.2C — this organization's own timezone; a single read, outside the
  // transaction below (OrganizationProfile.timezone is never written by
  // it) — see transitionPortalQuote's own identical comment. The
  // CALENDAR DATE itself (pre-push hardening §2) is deliberately NOT
  // computed here: doing so would capture "now" before the transaction
  // even starts, and organization-local midnight could pass during
  // transaction acquisition or the Quote fetch below, leaving a stale,
  // too-lenient boundary in place for the actual guard. It is instead
  // computed fresh, inside the transaction, immediately after retrieving
  // `existing` — no extra query (organizationCalendarDate is a pure,
  // in-memory calculation; only the timezone's own I/O stays outside).
  const organizationTimezone = await resolveQuoteOrganizationTimezone(organizationId);

  const outcome = await prisma.$transaction(async (tx) => {
    const existing = await tx.quote.findFirst({
      where: { id: quoteId, organizationId },
      include: {
        client: { select: { name: true, email: true } },
        lead: { select: { name: true, email: true } },
      },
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
    if (existing.status !== "DRAFT") {
      return "invalid_transition" as const;
    }
    // F1.2C — this organization's own current local calendar day; a
    // Quote may still be sent through the end of its own validUntil day
    // (see isQuoteExpired's own identical boundary in
    // src/lib/quotes/status.ts — this is the same rule, re-derived here
    // only because "DRAFT with an already-past validUntil" is a
    // send-time guard, not an expiry question isQuoteExpired itself ever
    // answers for a DRAFT). Evaluated with a fresh `new Date()` at this
    // exact point, immediately before the guard it feeds, never a value
    // captured earlier.
    const organizationToday = organizationCalendarDate(new Date(), organizationTimezone);
    if (isValidUntilPast(existing.validUntil, organizationToday)) {
      return "invalid_transition" as const;
    }

    // Recipient snapshot, never accepted from the caller — derived
    // server-side, Client taking priority over Lead when both are
    // present (an already-converted Lead's own Client is the current
    // identity; see src/lib/quotes/target.ts's own doc comment).
    const recipientName = existing.client?.name ?? existing.lead?.name ?? null;
    const recipientEmail = existing.client?.email ?? existing.lead?.email ?? null;
    const sentAt = new Date();

    // F1.2D.2A — `updatedAt: expectedDate` is the real guard (see this
    // module's own header comment); `archivedAt`/`convertedInvoiceId`
    // are included too, defensively, even though either changing would
    // already have moved `updatedAt` away from `expectedDate`. Residual,
    // explicitly accepted limitation (F1.2D.2A §4): `recipientName`/
    // `recipientEmail` are resolved from the Client/Lead's CURRENT name/
    // email above, inside this same transaction — an edit to the
    // Client/Lead record itself never bumps Quote.updatedAt, so it can
    // never invalidate this token, and deliberately so: the recipient
    // snapshot is meant to reflect the most current contact details at
    // the moment of issuance, not a value frozen at page-render time.
    const result = await tx.quote.updateMany({
      where: { id: quoteId, organizationId, status: "DRAFT", archivedAt: null, convertedInvoiceId: null, updatedAt: expectedDate },
      data: {
        status: "SENT",
        sentAt,
        recipientName,
        recipientEmail,
        updatedAt: nextRevision(expectedDate, sentAt),
      },
    });
    if (result.count === 0) {
      return "invalid_transition" as const;
    }

    await createActivity(tx, {
      organizationId,
      actorId: user.id,
      entityType: "QUOTE",
      entityId: quoteId,
      action: "STATUS_CHANGED",
      metadata: buildQuoteStatusChangeMetadata("DRAFT", "SENT"),
    });

    return "updated" as const;
  });

  if (outcome === "not_found") return { ok: false, reason: "not_found" };
  if (outcome === "invalid_transition") return { ok: false, reason: "invalid_transition" };

  revalidatePath("/quotes");
  return { ok: true };
}

// ---------------------------------------------------------------------------
// Reopen (DECLINED -> DRAFT, or derived-expired SENT -> DRAFT)
// ---------------------------------------------------------------------------

export type ReopenQuoteResult =
  | { ok: true }
  | { ok: false; reason: "rate_limited" }
  | { ok: false; reason: "not_found" }
  | { ok: false; reason: "immutable" }
  | { ok: false; reason: "invalid_transition" };

/**
 * The only two eligible starting states are DECLINED, and SENT that has
 * already expired (validUntil in the past) — a normal, still-open SENT
 * quote must never be reopened this way; editing it already resets it to
 * DRAFT (see updateQuoteAction's own SENT -> DRAFT branch), so a second,
 * overlapping "reopen" path for the same state would just be a redundant
 * way to reach the identical result. APPROVED can never reopen (a
 * genuinely terminal, accepted outcome). A converted Quote can never
 * reopen either, regardless of its own stored status. Creates no new
 * version/revision row of its own — this remains a plain in-place
 * lifecycle reset, exactly like moveLeadStageAction's own "reactivation"
 * (no separate reactivate data model exists for Leads either) — but, as
 * of F1.2D.2A, still participates in the shared Quote.updatedAt
 * revision-token mechanism (this module's own header comment) like
 * every other mutation here, closing the duplicate-Reopen race: two
 * simultaneous Reopen clicks against the same stale page can no longer
 * both succeed and both write a STATUS_CHANGED Activity row.
 */
export async function reopenQuoteAction(quoteId: string, expectedUpdatedAt: string): Promise<ReopenQuoteResult> {
  if (!isCanonicalIso(expectedUpdatedAt)) {
    return { ok: false, reason: "invalid_transition" };
  }
  const expectedDate = new Date(expectedUpdatedAt);

  const { user, organizationId } = await getCurrentUserOrganization();

  const limitCheck = checkRateLimit(QUOTE_UPDATE_LIMIT, user.id);
  if (limitCheck.limited) {
    return { ok: false, reason: "rate_limited" };
  }

  // F1.2C — see sendQuoteAction's own identical comment.
  const organizationTimezone = await resolveQuoteOrganizationTimezone(organizationId);

  const outcome = await prisma.$transaction(async (tx) => {
    const existing = await tx.quote.findFirst({ where: { id: quoteId, organizationId } });
    if (!existing) {
      return "not_found" as const;
    }
    if (isQuoteConverted({ convertedInvoiceId: existing.convertedInvoiceId })) {
      return "immutable" as const;
    }
    if (existing.status === "APPROVED") {
      return "invalid_transition" as const;
    }

    const eligible =
      existing.status === "DECLINED" ||
      (existing.status === "SENT" &&
        isQuoteExpired({ status: existing.status, validUntil: existing.validUntil, organizationTimezone }));
    if (!eligible) {
      return "invalid_transition" as const;
    }

    const fromStatus = existing.status;

    // F1.2D.2A — `updatedAt: expectedDate` closes the duplicate-Reopen
    // race (see this function's own header comment); `status: { in:
    // [...] }` is included defensively, mirroring every other guard in
    // this module, even though a status change away from either eligible
    // value would already have moved `updatedAt` off `expectedDate` too.
    //
    // F1.2D.2A follow-up — `archivedAt` is DELIBERATELY NOT part of this
    // guard either, for the identical reason given in updateQuoteAction's
    // own follow-up comment: the original (pre-F1.2D.2A) reopenQuoteAction
    // never checked it, and the existing Staff UI's own `canReopen` gate
    // (quote-lifecycle-controls.tsx) never conditions on archivedAt —
    // reopening an archived DECLINED/expired-SENT Quote has always been
    // allowed. This task closes concurrency gaps in existing rules; it
    // does not add a new one.
    const result = await tx.quote.updateMany({
      where: {
        id: quoteId,
        organizationId,
        convertedInvoiceId: null,
        status: { in: ["DECLINED", "SENT"] },
        updatedAt: expectedDate,
      },
      data: {
        status: "DRAFT",
        sentAt: null,
        recipientName: null,
        recipientEmail: null,
        declinedAt: null,
        updatedAt: nextRevision(expectedDate),
      },
    });
    if (result.count === 0) {
      return "immutable" as const;
    }

    await createActivity(tx, {
      organizationId,
      actorId: user.id,
      entityType: "QUOTE",
      entityId: quoteId,
      action: "STATUS_CHANGED",
      metadata: buildQuoteStatusChangeMetadata(fromStatus, "DRAFT"),
    });

    return "updated" as const;
  });

  if (outcome === "not_found") return { ok: false, reason: "not_found" };
  if (outcome === "immutable") return { ok: false, reason: "immutable" };
  if (outcome === "invalid_transition") return { ok: false, reason: "invalid_transition" };

  revalidatePath("/quotes");
  return { ok: true };
}

// ---------------------------------------------------------------------------
// Archive / unarchive (soft only — no hard delete in this phase)
// ---------------------------------------------------------------------------

export type ArchiveQuoteResult =
  | { ok: true }
  | { ok: false; reason: "rate_limited" }
  | { ok: false; reason: "not_found" }
  /**
   * F1.2D.2A — a missing/malformed token, or a guarded write that
   * matched zero rows because this Quote's `updatedAt` no longer equals
   * `expectedUpdatedAt` (it changed elsewhere since the page that offered
   * this Archive/Unarchive control was rendered). Distinct from
   * "not_found", which stays reserved for the row genuinely not existing
   * in this organization.
   */
  | { ok: false; reason: "conflict" };

/**
 * Archive is visibility, not a mutation of business meaning — a
 * converted or APPROVED Quote may still be archived (no immutable/
 * converted check here, unlike status-changing actions), and archiving
 * never touches status, convertedInvoiceId, or any other field. Mirrors
 * archiveLeadAction/unarchiveLeadAction exactly, including idempotency
 * (archiving an already-archived Quote is a harmless no-op, not a new
 * Activity event).
 *
 * `expectedUpdatedAt` (F1.2D.2A) — see this module's own header comment.
 * Archive/unarchive is not gated on lifecycle status, but it still needs
 * its own revision check: without one, a stale Archive click could
 * silently win a race against a concurrent edit/issue/Portal decision
 * with no indication anything else had just happened to this Quote.
 */
export async function archiveQuoteAction(quoteId: string, expectedUpdatedAt: string): Promise<ArchiveQuoteResult> {
  if (!isCanonicalIso(expectedUpdatedAt)) {
    return { ok: false, reason: "conflict" };
  }
  const expectedDate = new Date(expectedUpdatedAt);

  const { user, organizationId } = await getCurrentUserOrganization();

  const limitCheck = checkRateLimit(QUOTE_UPDATE_LIMIT, user.id);
  if (limitCheck.limited) {
    return { ok: false, reason: "rate_limited" };
  }

  const outcome = await prisma.$transaction(async (tx) => {
    const existing = await tx.quote.findFirst({ where: { id: quoteId, organizationId } });
    if (!existing) {
      return "not_found" as const;
    }

    const alreadyArchived = existing.archivedAt !== null;

    // F1.2D.2A follow-up — no separate "expected archive state" (e.g.
    // `archivedAt: existing.archivedAt`) condition is needed in this
    // guard's own WHERE, formally: `archivedAt` is a plain column with
    // no FK cascade of its own (unlike `convertedInvoiceId`, which
    // Invoice's own `onDelete: SetNull` can change outside any
    // `@updatedAt`-stamping write — see convertQuoteToInvoiceAction's
    // own identical reasoning), and every write path that changes it
    // (this function, unarchiveQuoteAction) always advances `updatedAt`
    // in the same statement. A matched `updatedAt: expectedDate` below
    // therefore already transitively proves `existing.archivedAt`
    // (read moments earlier, in this same transaction) is still exactly
    // what this write's own `data` uses it for — never stale.
    const result = await tx.quote.updateMany({
      where: { id: quoteId, organizationId, updatedAt: expectedDate },
      data: { archivedAt: existing.archivedAt ?? new Date(), updatedAt: nextRevision(expectedDate) },
    });
    if (result.count === 0) {
      return "conflict" as const;
    }

    if (!alreadyArchived) {
      await createActivity(tx, {
        organizationId,
        actorId: user.id,
        entityType: "QUOTE",
        entityId: quoteId,
        action: "UPDATED",
        metadata: buildQuoteActivityMetadata({ number: existing.number, status: existing.status }, user.name, ["archivedAt"]),
      });
    }

    return "updated" as const;
  });

  if (outcome === "not_found") return { ok: false, reason: "not_found" };
  if (outcome === "conflict") return { ok: false, reason: "conflict" };
  revalidatePath("/quotes");
  return { ok: true };
}

export async function unarchiveQuoteAction(quoteId: string, expectedUpdatedAt: string): Promise<ArchiveQuoteResult> {
  if (!isCanonicalIso(expectedUpdatedAt)) {
    return { ok: false, reason: "conflict" };
  }
  const expectedDate = new Date(expectedUpdatedAt);

  const { user, organizationId } = await getCurrentUserOrganization();

  const limitCheck = checkRateLimit(QUOTE_UPDATE_LIMIT, user.id);
  if (limitCheck.limited) {
    return { ok: false, reason: "rate_limited" };
  }

  const outcome = await prisma.$transaction(async (tx) => {
    const existing = await tx.quote.findFirst({ where: { id: quoteId, organizationId } });
    if (!existing) {
      return "not_found" as const;
    }

    const wasArchived = existing.archivedAt !== null;

    // F1.2D.2A follow-up — see archiveQuoteAction's own identical
    // comment: no separate "expected archive state" condition is needed
    // here either, for the same formal reason.
    const result = await tx.quote.updateMany({
      where: { id: quoteId, organizationId, updatedAt: expectedDate },
      data: { archivedAt: null, updatedAt: nextRevision(expectedDate) },
    });
    if (result.count === 0) {
      return "conflict" as const;
    }

    if (wasArchived) {
      await createActivity(tx, {
        organizationId,
        actorId: user.id,
        entityType: "QUOTE",
        entityId: quoteId,
        action: "UPDATED",
        metadata: buildQuoteActivityMetadata({ number: existing.number, status: existing.status }, user.name, ["archivedAt"]),
      });
    }

    return "updated" as const;
  });

  if (outcome === "not_found") return { ok: false, reason: "not_found" };
  if (outcome === "conflict") return { ok: false, reason: "conflict" };
  revalidatePath("/quotes");
  return { ok: true };
}

// ---------------------------------------------------------------------------
// Convert to Invoice (APPROVED Quote -> a new DRAFT Invoice)
// ---------------------------------------------------------------------------

export type ConvertQuoteToInvoiceResult =
  | { ok: true; invoiceId: string }
  | { ok: false; reason: "validation"; fieldErrors: { invoiceNumber?: string } }
  | { ok: false; reason: "rate_limited" }
  | { ok: false; reason: "not_found" }
  | { ok: false; reason: "already_converted" }
  | { ok: false; reason: "invalid_transition" }
  | { ok: false; reason: "no_client" }
  | { ok: false; reason: "invalid_target" }
  | { ok: false; reason: "duplicate_invoice_number" };

/**
 * Quotes / Estimates Phase 2.3 — the highest-risk new mutation this phase
 * adds. Input is deliberately narrow: `quoteId`, a user-supplied
 * `invoiceNumber` (Invoice numbering stays user-supplied everywhere in
 * this app — never auto-generated), and an OPTIONAL `projectId`. Never
 * `clientId`, `organizationId`, or `convertedInvoiceId` — the Client
 * always comes from the Quote itself (`quote.clientId`), organizationId
 * is always server-resolved, and convertedInvoiceId is only ever written
 * by the guarded update inside this same transaction, never accepted as
 * input.
 *
 * Eligibility (all re-verified from a FRESH read inside the transaction,
 * never trusting a stale pre-transaction read): the Quote must exist in
 * this organization, must not be archived, must have status APPROVED,
 * must not already be converted (convertedInvoiceId null), and must have
 * a real clientId (a Quote still only attached to an unconverted Lead —
 * clientId null — has no Client to invoice yet; converting it here would
 * either violate Invoice.clientId's own NOT NULL contract or require
 * silently inventing one, both of which are refused).
 *
 * Project is optional and, when supplied, re-verified via the exact same
 * resolveInvoiceTarget() every manual Invoice create/edit action already
 * uses — the Project must belong to this organization AND to this exact
 * Client (never auto-created, never silently substituted).
 *
 * Totals/discount/tax/currency are copied byte-for-byte from the Quote's
 * own already-approved, already-shown-to-the-client figures — never
 * recalculated, never re-derived from QuoteItems a second time (the
 * Quote's own total is the figure the client actually approved; silently
 * recomputing it here could theoretically drift from that if this
 * module's own calculation logic ever changed). QuoteItems are copied to
 * InvoiceLineItems the same way, by value, with fresh ids and the same
 * relative order.
 *
 * The guarded `convertedInvoiceId: null` predicate on the final Quote
 * updateMany is what makes concurrent double-conversion safe: exactly
 * one of two simultaneous callers can ever win it (the loser's `count`
 * is 0), and — because the Invoice create, the InvoiceLineItem creates,
 * and this guarded update all happen inside the ONE transaction started
 * below — a losing attempt's own freshly-created Invoice and line items
 * roll back with it, never left behind as an orphan.
 */
export async function convertQuoteToInvoiceAction(
  quoteId: string,
  invoiceNumberRaw: string,
  projectId: string | null | undefined,
  expectedUpdatedAt: string,
): Promise<ConvertQuoteToInvoiceResult> {
  const invoiceNumber = invoiceNumberRaw.trim();
  if (!invoiceNumber) {
    return { ok: false, reason: "validation", fieldErrors: { invoiceNumber: "Invoice number is required." } };
  }
  const targetProjectId = projectId ?? null;

  // F1.2D.2A — see this module's own header comment for the full
  // revision-token mechanism. In practice unreachable through this
  // app's own UI today (updateQuoteAction/reopenQuoteAction both refuse
  // to touch an APPROVED Quote, so nothing can change its content or
  // status out from under a Staff member viewing it — see this
  // function's own header comment on the eligibility re-check below),
  // but still enforced here, atomically, for defense-in-depth and
  // because §10 requires a valid expected revision on every applicable
  // existing-Quote mutation, this one included.
  if (!isCanonicalIso(expectedUpdatedAt)) {
    return { ok: false, reason: "invalid_transition" };
  }
  const expectedDate = new Date(expectedUpdatedAt);

  const { user, organizationId } = await getCurrentUserOrganization();

  // Shares the same bucket as every other Quote lifecycle mutation
  // (edit/send/reopen/archive) — a conversion is exactly that kind of
  // "one more small mutation against a resource already being worked
  // on" event, not a document-creation event like createQuoteAction's
  // own QUOTE_CREATE_LIMIT.
  const limitCheck = checkRateLimit(QUOTE_UPDATE_LIMIT, user.id);
  if (limitCheck.limited) {
    return { ok: false, reason: "rate_limited" };
  }

  try {
    const outcome = await prisma.$transaction(async (tx) => {
      const quote = await tx.quote.findFirst({
        where: { id: quoteId, organizationId },
        include: { items: { orderBy: { position: "asc" } } },
      });
      if (!quote) {
        return { status: "not_found" as const };
      }
      if (quote.archivedAt !== null) {
        return { status: "invalid_transition" as const };
      }
      if (isQuoteConverted({ convertedInvoiceId: quote.convertedInvoiceId })) {
        return { status: "already_converted" as const };
      }
      if (quote.status !== "APPROVED") {
        return { status: "invalid_transition" as const };
      }
      if (quote.clientId === null) {
        return { status: "no_client" as const };
      }

      const targetResult = await resolveInvoiceTarget(tx, organizationId, {
        clientId: quote.clientId,
        projectId: targetProjectId,
      });
      if (!targetResult.ok) {
        return { status: "invalid_target" as const };
      }
      const { target } = targetResult;

      const invoice = await tx.invoice.create({
        data: {
          invoiceNumber,
          status: "DRAFT",
          paidAt: null,
          dueDate: null,
          currency: quote.currency,
          // Copied exactly from the Quote's own already-approved
          // figures — never recalculated from QuoteItems a second time.
          amount: quote.total,
          subtotal: quote.subtotal,
          discountAmount: quote.discountAmount,
          taxAmount: quote.taxAmount,
          discountType: quote.discountType,
          discountValue: quote.discountValue,
          taxRatePercent: quote.taxRatePercent,
          taxLabel: quote.taxLabel,
          notes: quote.notes,
          clientId: target.clientId,
          projectId: target.projectId,
          organizationId,
          lineItems: {
            create: quote.items.map((item, index) => ({
              description: item.description,
              quantity: item.quantity,
              unitPrice: item.unitPrice,
              lineTotal: item.lineTotal,
              position: index,
            })),
          },
        },
      });

      // The guard that makes concurrent double-conversion safe — see
      // this function's own header comment. Never `update()` (single-
      // record, no organizationId in its own filter) — always the
      // org-scoped, guarded `updateMany` form this codebase's own
      // security check requires for every Quote mutation.
      //
      // F1.2D.2A — `updatedAt: expectedDate` added alongside the
      // existing `convertedInvoiceId: null` guard (this module's own
      // header comment). On a zero-count miss, a same-transaction
      // re-read disambiguates WHY: a genuine double-conversion race
      // (convertedInvoiceId is now actually set — the pre-existing,
      // unchanged QuoteConversionRaceError/"already_converted" path) vs.
      // a stale revision for any other reason (convertedInvoiceId still
      // null — a new, distinct QuoteStaleVersionError/
      // "invalid_transition" path) — so the two failures are never
      // conflated into the same, potentially misleading message.
      //
      // F1.2D.2A follow-up — `status: "APPROVED"` and `archivedAt: null`
      // are now restated explicitly too (independent review), mirroring
      // sendQuoteAction's own identical defense-in-depth precedent:
      // formally, this is redundant with `updatedAt: expectedDate` alone
      // — status and archivedAt are plain columns with no FK cascade of
      // their own, and every write path in this file that changes either
      // one also always advances `updatedAt` in the same statement (see
      // this module's own header comment's full argument), so a matched
      // `updatedAt` already transitively proves both are still whatever
      // the earlier `quote` read above saw. `convertedInvoiceId` is
      // different and MUST stay independently guarded on its own merits:
      // Invoice's own `onDelete: SetNull` relation can change it at the
      // Postgres level (a deleted converted Invoice reverting this
      // column to null) without that going through any Prisma
      // `@updatedAt`-stamping application write at all — confirmed by
      // reading Quote's own schema relation, not assumed. Restating
      // status/archivedAt anyway, explicitly, costs nothing and matches
      // this codebase's own established style everywhere else rather
      // than being the one guard that relies on the revision argument
      // silently and alone.
      const guarded = await tx.quote.updateMany({
        where: { id: quoteId, organizationId, status: "APPROVED", archivedAt: null, convertedInvoiceId: null, updatedAt: expectedDate },
        data: { convertedInvoiceId: invoice.id, updatedAt: nextRevision(expectedDate) },
      });
      if (guarded.count !== 1) {
        const reread = await tx.quote.findFirst({ where: { id: quoteId, organizationId }, select: { convertedInvoiceId: true } });
        if (reread && isQuoteConverted({ convertedInvoiceId: reread.convertedInvoiceId })) {
          throw new QuoteConversionRaceError();
        }
        throw new QuoteStaleVersionError();
      }

      await createActivity(tx, {
        organizationId,
        actorId: user.id,
        entityType: "QUOTE",
        entityId: quoteId,
        action: "CONVERTED",
        metadata: buildQuoteConvertedMetadata(quote, invoiceNumber, user.name),
      });

      // Same CREATED event a normal, direct createInvoiceAction call
      // always writes — a converted Invoice is otherwise indistinguishable
      // from a manually-created one in its own Activity history.
      await createActivity(tx, {
        organizationId,
        actorId: user.id,
        entityType: "INVOICE",
        entityId: invoice.id,
        action: "CREATED",
        metadata: buildInvoiceSnapshotMetadata(invoice, quote.items.length, null, user.name),
      });

      return { status: "converted" as const, invoiceId: invoice.id };
    });

    if (outcome.status === "not_found") return { ok: false, reason: "not_found" };
    if (outcome.status === "already_converted") return { ok: false, reason: "already_converted" };
    if (outcome.status === "invalid_transition") return { ok: false, reason: "invalid_transition" };
    if (outcome.status === "no_client") return { ok: false, reason: "no_client" };
    if (outcome.status === "invalid_target") return { ok: false, reason: "invalid_target" };

    revalidatePath("/quotes");
    revalidatePath("/invoices");
    return { ok: true, invoiceId: outcome.invoiceId };
  } catch (err) {
    if (err instanceof QuoteConversionRaceError) {
      // The losing side of a concurrent double-conversion race — the
      // Invoice/InvoiceLineItem rows this same attempt just created roll
      // back with the throw, never left behind as an orphan.
      return { ok: false, reason: "already_converted" };
    }
    if (err instanceof QuoteStaleVersionError) {
      // F1.2D.2A — a stale revision for a reason other than an actual
      // conversion race (see the guarded updateMany's own comment above).
      // The same roll-back guarantee applies: this attempt's own
      // just-created Invoice/InvoiceLineItem rows never persist.
      return { ok: false, reason: "invalid_transition" };
    }
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") {
      if (mapInvoiceWriteError(err) === "INVOICE_NUMBER_CONFLICT") {
        return { ok: false, reason: "duplicate_invoice_number" };
      }
    }
    throw err;
  }
}
