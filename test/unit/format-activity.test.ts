import { describe, expect, it } from "vitest";
import { formatActivity } from "@/lib/activity/format-activity";
import type { ActivityEntityType, ActivityAction } from "@/generated/prisma/enums";
import { FIXED_NOW } from "../support/fixtures";

function activity(
  entityType: ActivityEntityType,
  action: ActivityAction,
  metadata: unknown,
  actor: { name: string; email: string } | null = null,
) {
  return formatActivity({ entityType, action, metadata, actor, createdAt: FIXED_NOW });
}

describe("formatActivity — Client events", () => {
  it("CREATED", () => {
    const result = activity("CLIENT", "CREATED", { name: "Acme Corp", status: "LEAD", actorName: "Jane Doe" });
    expect(result.actionLabel).toBe("created client Acme Corp");
    expect(result.entityLabel).toBe("Acme Corp");
    expect(result.isDeleted).toBe(false);
  });

  it("UPDATED lists humanized changed field names, never their values", () => {
    const result = activity("CLIENT", "UPDATED", {
      name: "Acme Corp",
      status: "ACTIVE",
      changedFields: ["email", "phone"],
      actorName: "Jane Doe",
    });
    expect(result.actionLabel).toBe("updated client Acme Corp");
    expect(result.detailLines).toEqual(["Changed: email, phone"]);
  });

  it("DELETED sets isDeleted", () => {
    const result = activity(
      "CLIENT",
      "DELETED",
      { name: "Acme Corp", status: "ARCHIVED" },
      { name: "Jane Doe", email: "jane@test.local" },
    );
    expect(result.actionLabel).toBe("deleted client Acme Corp");
    expect(result.isDeleted).toBe(true);
  });
});

describe("formatActivity — Lead events (Communication Timeline Phase 1)", () => {
  it("CREATED", () => {
    const result = activity("LEAD", "CREATED", { name: "Acme Corp", stage: "NEW", actorName: "Jane Doe" });
    expect(result.actionLabel).toBe("created lead Acme Corp");
    expect(result.entityLabel).toBe("Acme Corp");
    expect(result.isDeleted).toBe(false);
  });

  it("UPDATED lists humanized changed field names, never their values", () => {
    const result = activity("LEAD", "UPDATED", {
      name: "Acme Corp",
      stage: "CONTACTED",
      changedFields: ["source", "value", "assignedToUserId"],
      actorName: "Jane Doe",
    });
    expect(result.actionLabel).toBe("updated lead Acme Corp");
    expect(result.detailLines).toEqual(["Changed: source, value, assignee"]);
  });

  it("STATUS_CHANGED — current producer shape (name, from, to)", () => {
    const result = activity("LEAD", "STATUS_CHANGED", {
      name: "Acme Corp",
      from: "NEW",
      to: "QUALIFIED",
      actorName: "Jane Doe",
    });
    expect(result.actionLabel).toBe("changed lead Acme Corp status");
    expect(result.detailLines).toEqual(["New → Qualified"]);
  });

  it("STATUS_CHANGED — new producer shape with a different Lead name", () => {
    const result = activity("LEAD", "STATUS_CHANGED", {
      name: "Example Lead",
      from: "NEW",
      to: "QUALIFIED",
      actorName: "Jane Doe",
    });
    expect(result.actionLabel).toBe("changed lead Example Lead status");
    expect(result.actionLabel).not.toBe("Activity recorded");
    expect(result.detailLines).toEqual(["New → Qualified"]);
  });

  it("Lead Timeline Activity formatting fix — STATUS_CHANGED with the exact historical Production shape ({from, to}, no name) renders a meaningful label, not the generic fallback", () => {
    const result = activity("LEAD", "STATUS_CHANGED", { from: "NEW", to: "QUALIFIED" });
    expect(result.actionLabel).toBe("changed lead status");
    expect(result.actionLabel).not.toBe("Activity recorded");
    expect(result.detailLines).toEqual(["New → Qualified"]);
    expect(result.entityLabel).toBeNull();
  });

  it("Lead Timeline Activity formatting fix — CONVERTED with valid metadata renders a meaningful label", () => {
    const result = activity("LEAD", "CONVERTED", { name: "Acme Corp", stage: "WON", actorName: "Jane Doe" });
    expect(result.actionLabel).toBe("converted lead Acme Corp");
    expect(result.entityLabel).toBe("Acme Corp");
    expect(result.actionLabel).not.toBe("Activity recorded");
  });

  it("CONVERTED with malformed metadata (missing name) falls back safely", () => {
    const result = activity("LEAD", "CONVERTED", { stage: "WON" });
    expect(result.actionLabel).toBe("Activity recorded");
  });

  it("Lead Timeline Activity formatting fix — archive/unarchive's own changedFields entry (archivedAt) is humanized, never shown as the raw field name", () => {
    const result = activity("LEAD", "UPDATED", {
      name: "Acme Corp",
      stage: "NEW",
      actorName: "Jane Doe",
      changedFields: ["archivedAt"],
    });
    expect(result.actionLabel).toBe("updated lead Acme Corp");
    expect(result.detailLines).toEqual(["Changed: archive status"]);
    expect(result.detailLines.join(" ")).not.toContain("archivedAt");
  });

  it("malformed metadata (missing name) falls back safely", () => {
    const result = activity("LEAD", "CREATED", { stage: "NEW" });
    expect(result.actionLabel).toBe("Activity recorded");
  });

  it("STATUS_CHANGED missing both from and to falls back safely", () => {
    const result = activity("LEAD", "STATUS_CHANGED", { name: "Acme Corp" });
    expect(result.actionLabel).toBe("Activity recorded");
  });

  it("STATUS_CHANGED missing `to` falls back safely, even with a name present", () => {
    const result = activity("LEAD", "STATUS_CHANGED", { name: "Acme Corp", from: "NEW" });
    expect(result.actionLabel).toBe("Activity recorded");
  });

  it("STATUS_CHANGED missing `to`, historical shape (no name) — still falls back safely, never half-renders", () => {
    const result = activity("LEAD", "STATUS_CHANGED", { from: "NEW" });
    expect(result.actionLabel).toBe("Activity recorded");
  });

  it("STATUS_CHANGED with null metadata falls back safely", () => {
    const result = activity("LEAD", "STATUS_CHANGED", null);
    expect(result.actionLabel).toBe("Activity recorded");
  });

  it("STATUS_CHANGED with malformed (non-object) metadata falls back safely", () => {
    const result = activity("LEAD", "STATUS_CHANGED", "not an object");
    expect(result.actionLabel).toBe("Activity recorded");
  });
});

describe("formatActivity — STATUS_CHANGED across entity types", () => {
  it("Project", () => {
    const result = activity("PROJECT", "STATUS_CHANGED", {
      name: "Website",
      clientName: "Acme Corp",
      from: "PLANNING",
      to: "IN_PROGRESS",
      actorName: "Jane Doe",
    });
    expect(result.actionLabel).toBe("changed project Website status");
    expect(result.detailLines).toEqual(["Planning → In Progress"]);
  });

  it("Task", () => {
    const result = activity("TASK", "STATUS_CHANGED", {
      title: "Fix bug",
      projectName: "Website",
      from: "TODO",
      to: "DONE",
      actorName: "Jane Doe",
    });
    expect(result.actionLabel).toBe("changed task Fix bug status");
    expect(result.detailLines).toEqual(["Todo → Done"]);
  });

  it("Invoice", () => {
    const result = activity("INVOICE", "STATUS_CHANGED", {
      invoiceNumber: "INV-1",
      projectName: "Website",
      from: "DRAFT",
      to: "PAID",
      actorName: "Jane Doe",
    });
    expect(result.actionLabel).toBe("changed invoice INV-1 status");
    expect(result.detailLines).toEqual(["Draft → Paid"]);
  });

  it("Invoice — SENT renders as Issued, scoped only to the INVOICE entity type", () => {
    const result = activity("INVOICE", "STATUS_CHANGED", {
      invoiceNumber: "INV-1",
      projectName: "Website",
      from: "SENT",
      to: "PAID",
      actorName: "Jane Doe",
    });
    expect(result.detailLines).toEqual(["Issued → Paid"]);
  });

  it("F1.2D.2 — Quote STATUS_CHANGED renders SENT as Issued, mirroring Invoice's own identical convention, scoped only to the QUOTE entity type", () => {
    const sent = activity("QUOTE", "STATUS_CHANGED", { from: "DRAFT", to: "SENT" });
    expect(sent.detailLines).toEqual(["Draft → Issued"]);
    const fromSent = activity("QUOTE", "STATUS_CHANGED", { from: "SENT", to: "APPROVED" });
    expect(fromSent.detailLines).toEqual(["Issued → Approved"]);
    // A different entityType's own identical from/to pair is unaffected —
    // confirms the Quote override is scoped to QUOTE alone, not global
    // (mirrors the code's own "CLIENT/PROJECT/TASK ... are unaffected"
    // comment, checked directly here for CLIENT).
    const unrelated = activity("CLIENT", "STATUS_CHANGED", { from: "SENT", to: "APPROVED" });
    expect(unrelated.detailLines).toEqual(["Sent → Approved"]);
  });

  it("Invoice UPDATED lists the new field-name labels for Slice 2b's fields, never a value", () => {
    const result = activity("INVOICE", "UPDATED", {
      invoiceNumber: "INV-1",
      changedFields: ["currency", "issueDate", "discountType", "discountValue", "taxRatePercent", "taxLabel", "internalNotes", "notes", "lineItems"],
      actorName: "Jane Doe",
    });
    expect(result.detailLines).toEqual([
      "Changed: currency, issue date, discount type, discount, tax rate, tax label, internal notes, notes, line items",
    ]);
  });

  it("Invoice UPDATED — Legacy Archive's own single logical marker renders as a readable phrase, never a raw column name", () => {
    const result = activity("INVOICE", "UPDATED", {
      invoiceNumber: "INV-1",
      changedFields: ["legacyArchive"],
      actorName: "Jane Doe",
    });
    expect(result.detailLines).toEqual(["Changed: legacy PDF archive"]);
  });

  it("Invoice CREATED shows a formatted currency amount", () => {
    const result = activity("INVOICE", "CREATED", {
      invoiceNumber: "INV-1",
      status: "DRAFT",
      amount: "100",
      currency: "USD",
      projectName: "Website",
      actorName: "Jane Doe",
    });
    expect(result.actionLabel).toBe("created invoice INV-1");
    expect(result.detailLines).toEqual(["$100.00"]);
  });

  // Contracts Phase 2 (Staff UI) — CONTRACT routed through this same
  // generic model (format-activity.ts's own isDataEntity()/entityNoun()).
  // The `actor` key ("staff"/"portal") service.ts's own STATUS_CHANGED
  // metadata always carries is deliberately never asserted on here — it
  // is not read by this shared formatter at all, exactly like every
  // other entity's own extra, formatter-irrelevant metadata keys.
  it("Contract CREATED", () => {
    const result = activity("CONTRACT", "CREATED", { name: "Website Redesign Agreement", actorName: "Jane Doe" });
    expect(result.actionLabel).toBe("created contract Website Redesign Agreement");
  });

  it("Contract STATUS_CHANGED (DRAFT -> SENT)", () => {
    const result = activity("CONTRACT", "STATUS_CHANGED", {
      name: "Website Redesign Agreement",
      from: "DRAFT",
      to: "SENT",
      actorName: "Jane Doe",
    });
    expect(result.actionLabel).toBe("changed contract Website Redesign Agreement status");
    expect(result.detailLines).toEqual(["Draft → Sent"]);
  });

  it("Contract STATUS_CHANGED (SENT -> ACCEPTED, Portal actor)", () => {
    const result = activity("CONTRACT", "STATUS_CHANGED", {
      name: "Website Redesign Agreement",
      from: "SENT",
      to: "ACCEPTED",
      actor: "portal",
    });
    expect(result.detailLines).toEqual(["Sent → Accepted"]);
  });

  // Activity actor label fix — acceptContractByPortal's null actorId
  // falls back to metadata.actorName (formatActivity's own generic
  // fallback chain, same one Portal Quote decisions already rely on).
  // Without it, this event rendered "Unknown user"; a Client name,
  // signatory-snapshot name, or Staff actor must never substitute here.
  it("Contract STATUS_CHANGED (SENT -> ACCEPTED, Portal actor) resolves actorLabel from metadata.actorName, never 'Unknown user'", () => {
    const result = activity("CONTRACT", "STATUS_CHANGED", {
      name: "Website Redesign Agreement",
      from: "SENT",
      to: "ACCEPTED",
      actor: "portal",
      actorName: "Jamie Client",
    });
    expect(result.actorLabel).toBe("Jamie Client");
  });

  // Documents Slice A — CONTRACT routes through the exact same shared
  // buildDataEntityModel() branch every other data-entity type above
  // does, so the generic "missing name"/"missing from or to" fallback
  // behavior already proven earlier in this file (see the Lead/CLIENT
  // cases) applies to CONTRACT by construction, not by any
  // Contract-specific code path. These two cases make that explicit for
  // CONTRACT's own real historical/minimal metadata shapes, rather than
  // leaving it merely implied by the shared-code-path reasoning above.
  it("Contract CREATED with minimal metadata (name only, no actorName) still renders meaningfully", () => {
    const result = activity("CONTRACT", "CREATED", { name: "Website Redesign Agreement" });
    expect(result.actionLabel).toBe("created contract Website Redesign Agreement");
    expect(result.entityLabel).toBe("Website Redesign Agreement");
  });

  it("Contract STATUS_CHANGED with the historical minimal shape (from/to only, no name) still renders meaningfully, never the generic fallback", () => {
    const result = activity("CONTRACT", "STATUS_CHANGED", { from: "ACCEPTED", to: "TERMINATED" });
    expect(result.actionLabel).toBe("changed contract status");
    expect(result.detailLines).toEqual(["Accepted → Terminated"]);
  });

  it("Contract STATUS_CHANGED with genuinely malformed metadata (missing to) falls back safely, never half-renders", () => {
    const result = activity("CONTRACT", "STATUS_CHANGED", { name: "Website Redesign Agreement", from: "SENT" });
    expect(result.actionLabel).toBe("Activity recorded");
  });
});

/**
 * F1.2D.2 follow-up — QUOTE was added to isDataEntity()/entityNoun() so
 * its STATUS_CHANGED events (buildQuoteStatusChangeMetadata's own
 * {from, to, actorName?} shape, no `name` key at all) render the
 * SENT -> "Issued" override instead of the generic fallback. QUOTE's
 * other three actions — CREATED/UPDATED (buildQuoteActivityMetadata:
 * {number, status, actorName, changedFields?}) and CONVERTED
 * (buildQuoteConvertedMetadata: {number, invoiceNumber, actorName}) —
 * never carry a `name` key either, and nameField() has no QUOTE case
 * (it defaults to "name"), so `str(metadata.name)` is always null for
 * these three and they fall through to the exact same FALLBACK
 * ("Activity recorded") they always rendered before this entityType was
 * added — isDataEntity's QUOTE membership is, today, behaviorally
 * equivalent to scoping the change to STATUS_CHANGED alone. Every case
 * below uses the real metadata shapes the production builders actually
 * emit, not synthetic ones.
 */
describe("formatActivity — Quote events (F1.2D.2 follow-up)", () => {
  it("STATUS_CHANGED DRAFT -> SENT displays Draft -> Issued", () => {
    const result = activity("QUOTE", "STATUS_CHANGED", { from: "DRAFT", to: "SENT" });
    expect(result.detailLines).toEqual(["Draft → Issued"]);
    expect(result.actionLabel).toBe("changed quote status");
  });

  it("STATUS_CHANGED SENT -> APPROVED displays Issued -> Approved", () => {
    const result = activity("QUOTE", "STATUS_CHANGED", { from: "SENT", to: "APPROVED" });
    expect(result.detailLines).toEqual(["Issued → Approved"]);
  });

  it("STATUS_CHANGED SENT -> DECLINED displays Issued -> Declined", () => {
    const result = activity("QUOTE", "STATUS_CHANGED", { from: "SENT", to: "DECLINED" });
    expect(result.detailLines).toEqual(["Issued → Declined"]);
  });

  it("STATUS_CHANGED SENT -> DECLINED carries a Portal actor's name (actorId is always null for a Portal-driven transition)", () => {
    const result = activity(
      "QUOTE",
      "STATUS_CHANGED",
      { from: "SENT", to: "DECLINED", actorName: "Jane Client" },
      null,
    );
    expect(result.detailLines).toEqual(["Issued → Declined"]);
    expect(result.actorLabel).toBe("Jane Client");
  });

  it("STATUS_CHANGED SENT -> DRAFT (an edit resets a live SENT quote) displays Issued -> Draft", () => {
    const result = activity("QUOTE", "STATUS_CHANGED", { from: "SENT", to: "DRAFT" });
    expect(result.detailLines).toEqual(["Issued → Draft"]);
  });

  it("STATUS_CHANGED DECLINED -> DRAFT (Reopen) displays Declined -> Draft, with no Issued/SENT override misapplied to either side", () => {
    const result = activity("QUOTE", "STATUS_CHANGED", { from: "DECLINED", to: "DRAFT" });
    expect(result.detailLines).toEqual(["Declined → Draft"]);
  });

  it("CREATED (buildQuoteActivityMetadata's real shape: number/status/actorName, no name) falls back safely — unchanged by adding QUOTE to isDataEntity", () => {
    const result = activity("QUOTE", "CREATED", { number: "Q-0001", status: "DRAFT", actorName: "Jane Doe" });
    expect(result.actionLabel).toBe("Activity recorded");
    expect(result.entityLabel).toBeNull();
    expect(result.detailLines).toEqual([]);
  });

  it("UPDATED with changedFields (buildQuoteActivityMetadata's real shape) falls back safely — changed-field detail is not shown without a name", () => {
    const result = activity("QUOTE", "UPDATED", {
      number: "Q-0001",
      status: "DRAFT",
      actorName: "Jane Doe",
      changedFields: ["currency", "validUntil"],
    });
    expect(result.actionLabel).toBe("Activity recorded");
  });

  it("UPDATED archive/unarchive (changedFields: ['archivedAt']) falls back safely, same as any other Quote UPDATED", () => {
    const result = activity("QUOTE", "UPDATED", {
      number: "Q-0001",
      status: "DRAFT",
      actorName: "Jane Doe",
      changedFields: ["archivedAt"],
    });
    expect(result.actionLabel).toBe("Activity recorded");
  });

  it("CONVERTED (buildQuoteConvertedMetadata's real shape: number/invoiceNumber/actorName) falls back safely — never leaks the Invoice id or number through the Quote's own event", () => {
    const result = activity("QUOTE", "CONVERTED", { number: "Q-0001", invoiceNumber: "INV-0042", actorName: "Jane Doe" });
    expect(result.actionLabel).toBe("Activity recorded");
    expect(result.detailLines).toEqual([]);
  });

  it("STATUS_CHANGED missing `to` falls back safely, never half-renders", () => {
    const result = activity("QUOTE", "STATUS_CHANGED", { from: "DRAFT" });
    expect(result.actionLabel).toBe("Activity recorded");
  });

  it("STATUS_CHANGED with null metadata falls back safely", () => {
    const result = activity("QUOTE", "STATUS_CHANGED", null);
    expect(result.actionLabel).toBe("Activity recorded");
  });

  // F1.2D.2 final pre-push verification — a genuinely corrupted/historical
  // Activity row whose from/to happens to collide with an
  // Object.prototype member name must still render a plain string
  // detail line, never a function/object leaking into the UI (see
  // formatQuoteStatusLabel's own "Object.prototype collision safety"
  // tests in quote-status-label.test.ts for the underlying fix).
  it("STATUS_CHANGED with from/to colliding with Object.prototype member names still renders a safe string, never a function or object", () => {
    const result = activity("QUOTE", "STATUS_CHANGED", { from: "constructor", to: "toString" });
    expect(result.detailLines).toHaveLength(1);
    expect(typeof result.detailLines[0]).toBe("string");
    expect(result.detailLines[0]).toBe("Constructor → Tostring");
  });

  it("an unrecognized action within QUOTE falls back safely, never throws", () => {
    // FILE_UPLOADED is a real ActivityAction value, just never one QUOTE
    // actually produces — confirms the shared fallback path (not a
    // QUOTE-specific branch) handles it.
    const result = activity("QUOTE", "FILE_UPLOADED", { number: "Q-0001" });
    expect(result.actionLabel).toBe("Activity recorded");
  });

  it("Invoice's own identical SENT -> Issued override is untouched by the Quote addition — same assertion as above, re-run after QUOTE's own test block to catch any cross-entityType leakage", () => {
    const result = activity("INVOICE", "STATUS_CHANGED", { invoiceNumber: "INV-1", from: "SENT", to: "PAID" });
    expect(result.detailLines).toEqual(["Issued → Paid"]);
  });

  it("Lead's own historical no-name STATUS_CHANGED shape is untouched by the Quote addition (Lead was already in isDataEntity before this follow-up)", () => {
    const result = activity("LEAD", "STATUS_CHANGED", { from: "NEW", to: "CONTACTED" });
    expect(result.detailLines).toEqual(["New → Contacted"]);
  });
});

// Calendar V1 — CALENDAR_EVENT routed through this same generic model
// (format-activity.ts's own isDataEntity()/entityNoun()), exactly like
// CONTRACT above.
describe("formatActivity — CalendarEvent events", () => {
  it("CREATED", () => {
    const result = activity("CALENDAR_EVENT", "CREATED", { name: "Kickoff call", actorName: "Jane Doe" });
    expect(result.actionLabel).toBe("created event Kickoff call");
  });

  it("UPDATED lists humanized changed field names, never their values", () => {
    const result = activity("CALENDAR_EVENT", "UPDATED", {
      name: "Kickoff call",
      changedFields: ["title", "startsAt", "target", "assignedToUserId"],
      actorName: "Jane Doe",
    });
    expect(result.actionLabel).toBe("updated event Kickoff call");
    expect(result.detailLines).toEqual(["Changed: title, date/time, related record, assignee"]);
  });

  it("archive/restore reuse the exact same UPDATED + changedFields:['archivedAt'] convention Lead's own archive/unarchive already established", () => {
    const result = activity("CALENDAR_EVENT", "UPDATED", {
      name: "Kickoff call",
      changedFields: ["archivedAt"],
      actorName: "Jane Doe",
    });
    expect(result.actionLabel).toBe("updated event Kickoff call");
    expect(result.detailLines).toEqual(["Changed: archive status"]);
  });
});

describe("formatActivity — Invitation events", () => {
  it("INVITATION_SENT", () => {
    const result = activity("INVITATION", "INVITATION_SENT", {
      email: "a@test.local",
      role: "MEMBER",
      actorName: "Jane Doe",
    });
    expect(result.actionLabel).toBe("invited a@test.local as Member");
    expect(result.entityLabel).toBe("a@test.local");
  });

  it("INVITATION_RESENT", () => {
    const result = activity("INVITATION", "INVITATION_RESENT", { email: "a@test.local", role: "MEMBER", actorName: "Jane" });
    expect(result.actionLabel).toBe("resent an invitation to a@test.local");
  });

  it("INVITATION_CANCELED", () => {
    const result = activity("INVITATION", "INVITATION_CANCELED", { email: "a@test.local", role: "MEMBER", actorName: "Jane" });
    expect(result.actionLabel).toBe("canceled the invitation for a@test.local");
  });

  it("INVITATION_ACCEPTED", () => {
    const result = activity("INVITATION", "INVITATION_ACCEPTED", {
      email: "a@test.local",
      role: "ADMIN",
      memberName: "a",
      actorName: "a",
    });
    expect(result.actionLabel).toBe("accepted an invitation as Admin");
  });
});

describe("formatActivity — Membership events", () => {
  it("ROLE_CHANGED", () => {
    const result = activity("MEMBERSHIP", "ROLE_CHANGED", {
      memberName: "Bob",
      memberEmail: "bob@test.local",
      from: "MEMBER",
      to: "ADMIN",
      actorName: "Jane Doe",
    });
    expect(result.actionLabel).toBe("changed Bob's role");
    expect(result.detailLines).toEqual(["Member → Admin"]);
  });

  it("OWNERSHIP_TRANSFERRED", () => {
    const result = activity("MEMBERSHIP", "OWNERSHIP_TRANSFERRED", {
      previousOwnerName: "Jane Doe",
      newOwnerName: "Bob",
      actorName: "Jane Doe",
    });
    expect(result.actionLabel).toBe("transferred ownership");
    expect(result.detailLines).toEqual(["Jane Doe → Bob"]);
    expect(result.entityLabel).toBe("Bob");
  });

  it("MEMBER_REMOVED", () => {
    const result = activity("MEMBERSHIP", "MEMBER_REMOVED", {
      memberName: "Bob",
      memberEmail: "bob@test.local",
      role: "MEMBER",
      actorName: "Jane Doe",
    });
    expect(result.actionLabel).toBe("removed Bob from the organization");
  });

  it("MEMBER_LEFT is self-referential", () => {
    const result = activity("MEMBERSHIP", "MEMBER_LEFT", {
      memberName: "Jane Doe",
      memberEmail: "jane@test.local",
      role: "OWNER",
      actorName: "Jane Doe",
    });
    expect(result.actionLabel).toBe("left the organization");
    expect(result.entityLabel).toBe("Jane Doe");
  });
});

describe("formatActivity — Roles / Permissions events (ROLE_PERMISSION / UPDATED)", () => {
  it("an Admin permission change renders a human label, never the raw internal key", () => {
    const result = activity("ROLE_PERMISSION", "UPDATED", {
      targetRole: "ADMIN",
      actorName: "Jane Doe",
      changes: [
        { permissionKey: "ANALYTICS_VIEW", permissionLabel: "Analytics", previousEffectiveValue: true, newEffectiveValue: false },
      ],
    });
    expect(result.actionLabel).toBe("updated Admin permissions");
    expect(result.entityLabel).toBe("Admin");
    expect(result.detailLines).toEqual(["Analytics: disabled"]);
  });

  it("a Member permission change", () => {
    const result = activity("ROLE_PERMISSION", "UPDATED", {
      targetRole: "MEMBER",
      actorName: "Jane Doe",
      changes: [
        { permissionKey: "TAGS_MANAGE", permissionLabel: "Tags", previousEffectiveValue: false, newEffectiveValue: true },
      ],
    });
    expect(result.actionLabel).toBe("updated Member permissions");
    expect(result.entityLabel).toBe("Member");
    expect(result.detailLines).toEqual(["Tags: enabled"]);
  });

  it("multiple changes in one save render one detail line per change, in order", () => {
    const result = activity("ROLE_PERMISSION", "UPDATED", {
      targetRole: "ADMIN",
      actorName: "Jane Doe",
      changes: [
        { permissionKey: "ANALYTICS_VIEW", permissionLabel: "Analytics", previousEffectiveValue: true, newEffectiveValue: false },
        { permissionKey: "REPORTS_VIEW", permissionLabel: "Reports", previousEffectiveValue: false, newEffectiveValue: true },
      ],
    });
    expect(result.actionLabel).toBe("updated Admin permissions");
    expect(result.detailLines).toEqual(["Analytics: disabled", "Reports: enabled"]);
  });

  it("falls back to the neutral line for malformed/legacy metadata (missing targetRole)", () => {
    const result = activity("ROLE_PERMISSION", "UPDATED", { changes: [] });
    expect(result.actionLabel).toBe("Activity recorded");
    expect(result.detailLines).toEqual([]);
  });

  it("falls back to the neutral line when changes is empty or every entry is malformed", () => {
    const empty = activity("ROLE_PERMISSION", "UPDATED", { targetRole: "ADMIN", actorName: "Jane Doe", changes: [] });
    expect(empty.actionLabel).toBe("Activity recorded");

    const malformed = activity("ROLE_PERMISSION", "UPDATED", {
      targetRole: "ADMIN",
      actorName: "Jane Doe",
      changes: [{ permissionKey: "ANALYTICS_VIEW" /* missing permissionLabel/newEffectiveValue */ }],
    });
    expect(malformed.actionLabel).toBe("Activity recorded");
  });

  it("an action other than UPDATED falls back (ROLE_PERMISSION only ever writes UPDATED)", () => {
    const result = activity("ROLE_PERMISSION", "CREATED", { targetRole: "ADMIN", actorName: "Jane Doe", changes: [] });
    expect(result.actionLabel).toBe("Activity recorded");
  });
});

describe("formatActivity — Integrations events (INTEGRATION_CONNECTION)", () => {
  it("CREATED renders a friendly connect line", () => {
    const result = activity("INTEGRATION_CONNECTION", "CREATED", {
      provider: "SLACK_INCOMING_WEBHOOK",
      actorName: "Jane Doe",
    });
    expect(result.actionLabel).toBe("connected Slack");
    expect(result.entityLabel).toBe("Slack");
    expect(result.detailLines).toEqual([]);
  });

  it("UPDATED renders a friendly credential-replaced line", () => {
    const result = activity("INTEGRATION_CONNECTION", "UPDATED", {
      provider: "SLACK_INCOMING_WEBHOOK",
      actorName: "Jane Doe",
    });
    expect(result.actionLabel).toBe("updated the Slack integration");
  });

  it("STATUS_CHANGED renders the from/to transition", () => {
    const result = activity("INTEGRATION_CONNECTION", "STATUS_CHANGED", {
      provider: "SLACK_INCOMING_WEBHOOK",
      actorName: "Jane Doe",
      from: "CONNECTED",
      to: "DISCONNECTED",
    });
    expect(result.actionLabel).toBe("Slack integration changed from Connected to Disconnected");
  });

  it("STATUS_CHANGED from ERROR to CONNECTED (a recovered connection)", () => {
    const result = activity("INTEGRATION_CONNECTION", "STATUS_CHANGED", {
      provider: "SLACK_INCOMING_WEBHOOK",
      actorName: "Aqenra",
      from: "ERROR",
      to: "CONNECTED",
    });
    expect(result.actionLabel).toBe("Slack integration changed from Error to Connected");
  });

  it("never renders the webhook URL, encrypted credential, or key version even if accidentally present in metadata", () => {
    const result = activity("INTEGRATION_CONNECTION", "CREATED", {
      provider: "SLACK_INCOMING_WEBHOOK",
      actorName: "Jane Doe",
      encryptedCredential: "v1.should.never.appear",
      credentialKeyVersion: 1,
    } as unknown);
    expect(result.actionLabel).not.toContain("v1.should.never.appear");
    expect(JSON.stringify(result)).not.toContain("v1.should.never.appear");
  });

  it("falls back to the neutral line when provider is missing (malformed metadata)", () => {
    const result = activity("INTEGRATION_CONNECTION", "CREATED", { actorName: "Jane Doe" });
    expect(result.actionLabel).toBe("Activity recorded");
  });

  it("STATUS_CHANGED falls back when from/to is missing", () => {
    const result = activity("INTEGRATION_CONNECTION", "STATUS_CHANGED", {
      provider: "SLACK_INCOMING_WEBHOOK",
      actorName: "Jane Doe",
    });
    expect(result.actionLabel).toBe("Activity recorded");
  });

  it("an unrecognized provider value still renders (falls back to the raw string, never throws)", () => {
    const result = activity("INTEGRATION_CONNECTION", "CREATED", {
      provider: "SOME_FUTURE_PROVIDER",
      actorName: "Jane Doe",
    });
    expect(result.actionLabel).toBe("connected SOME_FUTURE_PROVIDER");
  });
});

describe("formatActivity — Attachment events", () => {
  it("FILE_UPLOADED", () => {
    const result = activity("ATTACHMENT", "FILE_UPLOADED", {
      fileName: "report.pdf",
      parentEntityType: "CLIENT",
      parentEntityLabel: "Acme Corp",
      actorName: "Jane Doe",
    });
    expect(result.actionLabel).toBe("uploaded report.pdf to client Acme Corp");
    expect(result.isDeleted).toBe(false);
  });

  it("FILE_DELETED sets isDeleted", () => {
    const result = activity("ATTACHMENT", "FILE_DELETED", {
      fileName: "report.pdf",
      parentEntityType: "CLIENT",
      parentEntityLabel: "Acme Corp",
      actorName: "Jane Doe",
    });
    expect(result.actionLabel).toBe("deleted report.pdf from client Acme Corp");
    expect(result.isDeleted).toBe(true);
  });
});

describe("formatActivity — Portal (Client Portal) events", () => {
  it("PORTAL_INVITATION_SENT", () => {
    const result = activity("PORTAL_USER", "PORTAL_INVITATION_SENT", {
      email: "a@test.local",
      clientName: "Acme Corp",
      actorName: "Jane Doe",
    });
    expect(result.actionLabel).toBe("invited a@test.local to client portal for Acme Corp");
  });

  it("PORTAL_INVITATION_ACCEPTED (self-referential, actor is always null)", () => {
    const result = activity(
      "PORTAL_USER",
      "PORTAL_INVITATION_ACCEPTED",
      { portalUserName: "Alex Portal", clientName: "Acme Corp", actorName: "Alex Portal" },
      null,
    );
    expect(result.actionLabel).toBe("accepted client portal access for Acme Corp");
    expect(result.entityLabel).toBe("Acme Corp");
    expect(result.actorLabel).toBe("Alex Portal");
  });

  it("PORTAL_USER_REMOVED", () => {
    const result = activity("PORTAL_USER", "PORTAL_USER_REMOVED", {
      portalUserName: "Bob Portal",
      clientName: "Acme Corp",
      actorName: "Jane Doe",
    });
    expect(result.actionLabel).toBe("removed Bob Portal's client portal access for Acme Corp");
  });

  it("PORTAL_INVITATION_RESENT/CANCELED fall back safely when email is missing", () => {
    const resent = activity("PORTAL_USER", "PORTAL_INVITATION_RESENT", { clientName: "Acme Corp" });
    const canceled = activity("PORTAL_USER", "PORTAL_INVITATION_CANCELED", { clientName: "Acme Corp" });
    expect(resent.actionLabel).toBe("Activity recorded");
    expect(canceled.actionLabel).toBe("Activity recorded");
  });
});

describe("formatActivity — actor label fallback chain", () => {
  it("prefers actor.name over metadata.actorName when both are present", () => {
    const result = activity(
      "CLIENT",
      "CREATED",
      { name: "Acme Corp", status: "LEAD", actorName: "Metadata Name" },
      { name: "Actor Name", email: "actor@test.local" },
    );
    expect(result.actorLabel).toBe("Actor Name");
  });

  it("falls back to metadata.actorName when actor is null", () => {
    const result = activity("CLIENT", "CREATED", { name: "Acme Corp", status: "LEAD", actorName: "Metadata Name" }, null);
    expect(result.actorLabel).toBe("Metadata Name");
  });

  it("falls back to 'Unknown user' when neither is present", () => {
    const result = activity("CLIENT", "CREATED", { name: "Acme Corp", status: "LEAD" }, null);
    expect(result.actorLabel).toBe("Unknown user");
  });
});

describe("formatActivity — malformed metadata never crashes", () => {
  it("metadata: null", () => {
    const result = activity("CLIENT", "CREATED", null, { name: "Jane Doe", email: "jane@test.local" });
    expect(result.actionLabel).toBe("Activity recorded");
    expect(result.entityLabel).toBeNull();
    expect(result.detailLines).toEqual([]);
  });

  it("metadata: a plain string", () => {
    const result = activity("CLIENT", "CREATED", "not an object", { name: "Jane Doe", email: "jane@test.local" });
    expect(result.actionLabel).toBe("Activity recorded");
  });

  it("metadata: missing the required name field", () => {
    const result = activity("CLIENT", "CREATED", { status: "LEAD" });
    expect(result.actionLabel).toBe("Activity recorded");
  });

  it("metadata: wrong field types (a number where a string is expected)", () => {
    const result = activity("CLIENT", "CREATED", { name: 12345, status: "LEAD" });
    expect(result.actionLabel).toBe("Activity recorded");
  });

  it("metadata: changedFields is not an array", () => {
    const result = activity("CLIENT", "UPDATED", { name: "Acme Corp", status: "LEAD", changedFields: "email" });
    expect(result.actionLabel).toBe("updated client Acme Corp");
    expect(result.detailLines).toEqual([]);
  });

  it("an unrecognized action within a known entityType falls back safely", () => {
    const result = activity("CLIENT", "PORTAL_USER_REMOVED" as ActivityAction, { name: "Acme Corp", status: "LEAD" });
    expect(result.actionLabel).toBe("Activity recorded");
  });

  it("a hypothetical future entityType falls back safely rather than throwing", () => {
    const result = activity(
      "FUTURE_ENTITY_TYPE" as ActivityEntityType,
      "CREATED" as ActivityAction,
      { name: "Whatever" },
    );
    expect(result.actionLabel).toBe("Activity recorded");
    expect(result.entityLabel).toBeNull();
  });

  it("an unrecognized action falls back safely for every non-data entityType", () => {
    const bogusAction = "SOME_FUTURE_ACTION" as ActivityAction;
    expect(activity("INVITATION", bogusAction, { email: "a@test.local", role: "MEMBER" }).actionLabel).toBe(
      "Activity recorded",
    );
    expect(activity("MEMBERSHIP", bogusAction, { memberName: "Bob" }).actionLabel).toBe("Activity recorded");
    expect(
      activity("ATTACHMENT", bogusAction, {
        fileName: "x.pdf",
        parentEntityType: "CLIENT",
        parentEntityLabel: "Acme Corp",
      }).actionLabel,
    ).toBe("Activity recorded");
    expect(activity("PORTAL_USER", bogusAction, { clientName: "Acme Corp" }).actionLabel).toBe(
      "Activity recorded",
    );
  });

  it("catches a metadata object that throws on property access, rather than crashing the page", () => {
    const hostileMetadata: Record<string, unknown> = {};
    Object.defineProperty(hostileMetadata, "name", {
      enumerable: true,
      get(): never {
        throw new Error("boom");
      },
    });
    const result = activity("CLIENT", "CREATED", hostileMetadata);
    expect(result.actionLabel).toBe("Activity recorded");
  });
});

describe("formatActivity — never leaks raw/unexpected metadata into the display model", () => {
  it("a stray secret-looking field never appears in any rendered string", () => {
    const result = activity("CLIENT", "CREATED", {
      name: "Acme Corp",
      status: "LEAD",
      actorName: "Jane Doe",
      token: "super-secret-token-value",
      storagePath: "organizations/x/y/z",
    });
    const rendered = JSON.stringify(result);
    expect(rendered).not.toContain("super-secret-token-value");
    expect(rendered).not.toContain("storagePath");
  });
});
