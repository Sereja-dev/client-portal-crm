import "server-only";
import type { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";
import type { ParsedQuoteTarget } from "@/lib/validation/quote";

/**
 * Quotes / Estimates Phase 2 — target resolution (the approved Phase 1
 * ownership rule, applied server-side). Never trusts that a submitted
 * leadId/clientId actually belongs to the caller's own organization just
 * because it passed format validation in src/lib/validation/quote.ts —
 * every lookup here is the real authorization boundary, scoped by
 * organizationId, exactly like verifyAssigneeInOrganization does for
 * Lead's own assignedToUserId.
 *
 * A foreign or nonexistent id produces the exact same "invalid_target"
 * result either way — never a distinguishable "exists in another org" vs
 * "doesn't exist at all" response, so this can never be used as an
 * existence oracle.
 */

export type ResolvedQuoteTarget = { leadId: string | null; clientId: string | null };

export type ResolveQuoteTargetResult =
  | { ok: true; target: ResolvedQuoteTarget }
  | { ok: false; reason: "invalid_target" };

/**
 * Accepts either the top-level `prisma` client or an open
 * Prisma.TransactionClient. For a `"client"` target this distinction
 * never matters (a Client is never "converted" into something else
 * later, so there is nothing to coordinate against). For a `"lead"`
 * target it matters a great deal — see the `FOR UPDATE` lock below's own
 * doc comment — and every caller resolving a Lead target MUST now do so
 * from inside its own open transaction (passing `tx`, never the bare
 * `prisma` client) for that lock to provide any actual protection: a
 * `SELECT ... FOR UPDATE` issued outside an explicit transaction is
 * syntactically valid but acquires and immediately releases the lock
 * within Postgres's own implicit single-statement transaction, providing
 * no protection across the separate statement that later writes the
 * Quote itself. (This technical possibility is exactly the pre-fix defect
 * createQuoteAction had — see that function's own corrected comment.)
 */
export async function resolveQuoteTarget(
  client: Prisma.TransactionClient | typeof prisma,
  organizationId: string,
  target: ParsedQuoteTarget,
): Promise<ResolveQuoteTargetResult> {
  if (target.kind === "client") {
    const clientRow = await client.client.findFirst({
      where: { id: target.clientId, organizationId },
      select: { id: true },
    });
    if (!clientRow) {
      return { ok: false, reason: "invalid_target" };
    }
    return { ok: true, target: { leadId: null, clientId: clientRow.id } };
  }

  // F1.2D.2A follow-up — `SELECT ... FOR UPDATE` (independent review):
  // the real coordination point between a Quote establishing, or
  // re-establishing, a Lead-only association and that SAME Lead's own
  // conversion to a Client. convertLeadToClientAction's own guarded
  // `tx.lead.updateMany({where:{id, organizationId, convertedClientId:
  // null}, ...})` already takes an equivalent row-level lock on this
  // exact row as an ordinary, automatic side effect of being an UPDATE —
  // nothing changes on that side. Whichever transaction reaches this
  // Lead row first (here, or that `updateMany`) holds the lock until its
  // own commit or rollback; the other side's own attempt to read or
  // write that same row blocks until then, and — critically — Postgres
  // re-evaluates any WHERE clause referencing this row's columns against
  // its latest committed state once the lock is actually acquired,
  // never against a snapshot taken before the wait began. This closes a
  // genuinely reachable race (confirmed by source, not sub-millisecond):
  // without it, a Quote could be created, or re-targeted to this Lead,
  // using a `convertedClientId` value read moments before a concurrent
  // conversion committed and ran its own reconciliation sweep — a sweep
  // that only ever matches rows already present in the database at the
  // exact instant it executes, so a Quote that did not yet exist (or
  // did not yet carry this leadId) at that instant is never caught by
  // it, and nothing revisits the question afterward.
  //
  // Organization-scoped and `archivedAt IS NULL`-gated identically to
  // the pre-existing `findFirst` this replaces — only the locking
  // mechanism is new, not the eligibility rule itself.
  const [lead] = await client.$queryRaw<{ id: string; convertedClientId: string | null }[]>`
    SELECT "id", "convertedClientId" FROM "Lead"
    WHERE "id" = ${target.leadId}::uuid AND "organizationId" = ${organizationId}::uuid AND "archivedAt" IS NULL
    FOR UPDATE
  `;
  if (!lead) {
    return { ok: false, reason: "invalid_target" };
  }

  // Already-converted Lead: carry both ids (lineage + current Client) —
  // never regress to leadId-only. This is the durable invariant approved
  // in Phase 1 (see Quote's own schema comment): once a Lead has
  // converted, every Quote attached to it — including a brand-new one
  // created after the fact — should reflect the Client that already
  // exists, not pretend the Lead is still unconverted.
  return {
    ok: true,
    target: { leadId: lead.id, clientId: lead.convertedClientId },
  };
}
