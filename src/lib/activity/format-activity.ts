import { formatCurrency, formatStatusLabel } from "@/lib/format";
import { formatInvoiceStatusLabel } from "@/lib/invoices/status-label";
import { formatQuoteStatusLabel } from "@/lib/quotes/status-label";
import type { ActivityAction, ActivityEntityType } from "@/generated/prisma/enums";

export type ActivityDisplayModel = {
  actorLabel: string;
  actionLabel: string;
  entityLabel: string | null;
  detailLines: string[];
  timestamp: Date;
  isDeleted: boolean;
};

export type ActivityFormatInput = {
  entityType: ActivityEntityType;
  action: ActivityAction;
  metadata: unknown;
  actor: { name: string; email: string } | null;
  createdAt: Date;
};

// Only known-safe field names ever get a human label — anything else
// (there shouldn't be anything else, but metadata is never trusted blindly)
// falls back to its raw name rather than being dropped.
const FIELD_LABELS: Record<string, string> = {
  name: "name",
  email: "email",
  phone: "phone",
  company: "company",
  status: "status",
  clientId: "client",
  projectId: "project",
  startDate: "start date",
  endDate: "end date",
  dueDate: "due date",
  title: "title",
  priority: "priority",
  invoiceNumber: "invoice number",
  amount: "amount",
  // Invoice System Slice 2b — labels only, never values (see
  // buildInvoiceUpdatedMetadata's own names-only contract).
  currency: "currency",
  issueDate: "issue date",
  notes: "notes",
  internalNotes: "internal notes",
  discountType: "discount type",
  discountValue: "discount",
  taxRatePercent: "tax rate",
  taxLabel: "tax label",
  lineItems: "line items",
  // Invoice System Official Slice 3, Legacy Archive — a single logical
  // marker, never a real persisted Invoice column name (see
  // buildInvoiceUpdatedMetadata's own names-only contract). Represents the
  // whole retroactive-archival event as one readable Timeline phrase.
  legacyArchive: "legacy PDF archive",
  // Communication Timeline Phase 1 — Lead's own UPDATED-tracked fields not
  // already covered above (see diffLeadFields' own LEAD_TRACKED_FIELDS).
  source: "source",
  value: "value",
  assignedToUserId: "assignee",
  // Lead Timeline Activity formatting fix — archiveLeadAction/
  // unarchiveLeadAction's own changedFields entry; without this it
  // rendered as the raw "archivedAt" column name.
  archivedAt: "archive status",
  // Calendar V1 — CalendarEvent's own UPDATED changedFields entries not
  // already covered above (title/assignedToUserId already are).
  // "target" is the one shared changed-field name for the whole Related-
  // to concept (Client/Lead/Project are mutually exclusive, so a single
  // label covers all three — see service.ts's own updateCalendarEvent,
  // never the raw clientId/leadId/projectId column name, which would
  // wrongly imply only Client could ever have changed). "startsAt"
  // covers any change to the date/time/all-day shape as one readable
  // unit, never a raw timezone-conversion internal.
  description: "description",
  location: "location",
  startsAt: "date/time",
  target: "related record",
};

function humanizeFieldName(field: string): string {
  return FIELD_LABELS[field] ?? field;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function str(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function strList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((v): v is string => typeof v === "string");
}

function numeric(value: unknown): number | null {
  if (typeof value !== "string" && typeof value !== "number") return null;
  const n = Number(value);
  return Number.isNaN(n) ? null : n;
}

type PartialModel = Pick<ActivityDisplayModel, "actionLabel" | "entityLabel" | "detailLines">;

const FALLBACK: PartialModel = {
  actionLabel: "Activity recorded",
  entityLabel: null,
  detailLines: [],
};

function isDataEntity(entityType: ActivityEntityType): boolean {
  return (
    entityType === "CLIENT" ||
    entityType === "PROJECT" ||
    entityType === "TASK" ||
    entityType === "INVOICE" ||
    // Communication Timeline Phase 1 — LEAD's own CREATED/UPDATED/
    // STATUS_CHANGED metadata (src/lib/activity/lead-metadata.ts) is
    // already byte-for-byte the same shape this shared builder already
    // handles for CLIENT/PROJECT/TASK ({name, changedFields?} /
    // {from, to}) — no new formatter, no new ActivityAction, just one
    // more entityType routed through the existing one.
    entityType === "LEAD" ||
    // Contracts Phase 2 (Staff UI) — CONTRACT's own CREATED/STATUS_CHANGED
    // metadata (src/lib/contracts/service.ts) was deliberately written in
    // this exact same generic shape from Phase 1 onward ({name: title} /
    // {from, to, name, actor?}) specifically so it could be routed
    // through this already-proven, safe generic model rather than a new
    // bespoke formatter (locked architecture §30: "do not create a new
    // bespoke Contract timeline system"). The extra `actor` key
    // (STATUS_CHANGED metadata's own "staff" | "portal" marker) is simply
    // never read by buildDataEntityModel below — harmless, not a shape
    // mismatch.
    entityType === "CONTRACT" ||
    // F1.2D.2 — QUOTE's own STATUS_CHANGED metadata
    // (buildQuoteStatusChangeMetadata, {from, to, actorName?}) is already
    // the same shape this shared builder already handles for LEAD
    // (no `name` key at all — the same graceful "missing name" fallback
    // that comment above already documents applies here too). Quote's
    // own CREATED/UPDATED/DELETED/CONVERTED metadata uses `number`, not
    // `name` — nameField() below has no QUOTE case, so those actions
    // still fall through to the neutral FALLBACK exactly as they did
    // before this entityType was added here; only STATUS_CHANGED (the
    // one action this task's own SENT->"Issued" terminology fix
    // actually touches) newly renders with real detail.
    entityType === "QUOTE" ||
    // Calendar V1 — CalendarEvent's own CREATED/UPDATED metadata
    // (src/lib/calendar-events/service.ts) is deliberately written in
    // this exact same generic shape ({name: title} / {changedFields}),
    // and archive/restore reuse the exact same UPDATED +
    // changedFields:["archivedAt"] convention archiveLeadAction/
    // unarchiveLeadAction already established — see this model's own
    // prisma.schema.prisma doc comment.
    entityType === "CALENDAR_EVENT"
  );
}

function entityNoun(entityType: ActivityEntityType): string {
  switch (entityType) {
    case "CLIENT":
      return "client";
    case "PROJECT":
      return "project";
    case "TASK":
      return "task";
    case "INVOICE":
      return "invoice";
    case "LEAD":
      return "lead";
    case "CONTRACT":
      return "contract";
    case "QUOTE":
      return "quote";
    case "CALENDAR_EVENT":
      return "event";
    default:
      return "";
  }
}

function nameField(entityType: ActivityEntityType): string {
  if (entityType === "TASK") return "title";
  if (entityType === "INVOICE") return "invoiceNumber";
  return "name";
}

function buildDataEntityModel(
  entityType: ActivityEntityType,
  action: ActivityAction,
  metadata: Record<string, unknown>,
): PartialModel {
  const noun = entityNoun(entityType);

  // STATUS_CHANGED is handled before the shared name requirement below —
  // Lead Timeline Activity formatting fix. Every existing, immutable
  // Production LEAD STATUS_CHANGED row (moveLeadStageAction/
  // markLeadLostAction, before this fix) carries only { from, to }, no
  // entity name — see lead-metadata.ts's own doc comment. `from`/`to`
  // alone are already enough to render a meaningful label, so a missing
  // name here falls back to a shorter, still-human-readable phrasing
  // instead of the fully generic "Activity recorded". A producer that
  // does supply name (the fixed Lead producer, and Project/Task, which
  // always have) gets the fuller phrasing naming the entity. Genuinely
  // malformed metadata (missing from/to) still falls back exactly as
  // before — this only relaxes the name requirement, nothing else.
  if (action === "STATUS_CHANGED") {
    const from = str(metadata.from);
    const to = str(metadata.to);
    if (!from || !to) return FALLBACK;
    const name = str(metadata[nameField(entityType)]);
    // INVOICE's and QUOTE's own SENT enum values each render as "Issued"
    // in their own staff UI (docs/invoicing-architecture.md §3.1 for
    // Invoice; F1.2D.2 for Quote — neither currently sends an email when
    // marked SENT, so "Sent" implied a communication that never
    // happened) — scoped to these two entityTypes so CLIENT/PROJECT/TASK
    // STATUS_CHANGED events (which share this same code path) are
    // unaffected.
    const label =
      entityType === "INVOICE" ? formatInvoiceStatusLabel : entityType === "QUOTE" ? formatQuoteStatusLabel : formatStatusLabel;
    return {
      actionLabel: name ? `changed ${noun} ${name} status` : `changed ${noun} status`,
      entityLabel: name,
      detailLines: [`${label(from)} → ${label(to)}`],
    };
  }

  const name = str(metadata[nameField(entityType)]);
  if (!name) return FALLBACK;

  if (action === "CREATED" || action === "DELETED" || action === "CONVERTED") {
    // Lead Timeline Activity formatting fix — CONVERTED is a real action
    // convertLeadToClientAction produces (metadata always includes name,
    // exactly like CREATED/DELETED), previously unrecognized here and
    // always falling back regardless of metadata quality.
    const verb = action === "CREATED" ? "created" : action === "DELETED" ? "deleted" : "converted";
    const detailLines: string[] = [];
    if (entityType === "INVOICE") {
      const amount = numeric(metadata.amount);
      const currency = str(metadata.currency) ?? "USD";
      if (amount !== null) detailLines.push(formatCurrency(amount, currency));
    }
    return { actionLabel: `${verb} ${noun} ${name}`, entityLabel: name, detailLines };
  }

  if (action === "UPDATED") {
    const changedFields = strList(metadata.changedFields);
    const detailLines =
      changedFields.length > 0
        ? [`Changed: ${changedFields.map(humanizeFieldName).join(", ")}`]
        : [];
    return { actionLabel: `updated ${noun} ${name}`, entityLabel: name, detailLines };
  }

  return FALLBACK;
}

function buildInvitationModel(
  action: ActivityAction,
  metadata: Record<string, unknown>,
): PartialModel {
  const email = str(metadata.email);
  if (!email) return FALLBACK;
  const role = str(metadata.role);
  const roleLabel = formatStatusLabel(role ?? "MEMBER");

  switch (action) {
    case "INVITATION_SENT":
      return { actionLabel: `invited ${email} as ${roleLabel}`, entityLabel: email, detailLines: [] };
    case "INVITATION_RESENT":
      return {
        actionLabel: `resent an invitation to ${email}`,
        entityLabel: email,
        detailLines: [],
      };
    case "INVITATION_CANCELED":
      return {
        actionLabel: `canceled the invitation for ${email}`,
        entityLabel: email,
        detailLines: [],
      };
    case "INVITATION_ACCEPTED":
      return {
        actionLabel: `accepted an invitation as ${roleLabel}`,
        entityLabel: email,
        detailLines: [],
      };
    default:
      return FALLBACK;
  }
}

function buildMembershipModel(
  action: ActivityAction,
  metadata: Record<string, unknown>,
): PartialModel {
  if (action === "ROLE_CHANGED") {
    const memberName = str(metadata.memberName);
    const from = str(metadata.from);
    const to = str(metadata.to);
    if (!memberName || !from || !to) return FALLBACK;
    return {
      actionLabel: `changed ${memberName}'s role`,
      entityLabel: memberName,
      detailLines: [`${formatStatusLabel(from)} → ${formatStatusLabel(to)}`],
    };
  }

  if (action === "OWNERSHIP_TRANSFERRED") {
    const previousOwnerName = str(metadata.previousOwnerName);
    const newOwnerName = str(metadata.newOwnerName);
    if (!previousOwnerName || !newOwnerName) return FALLBACK;
    return {
      actionLabel: "transferred ownership",
      entityLabel: newOwnerName,
      detailLines: [`${previousOwnerName} → ${newOwnerName}`],
    };
  }

  if (action === "MEMBER_REMOVED") {
    const memberName = str(metadata.memberName);
    if (!memberName) return FALLBACK;
    return {
      actionLabel: `removed ${memberName} from the organization`,
      entityLabel: memberName,
      detailLines: [],
    };
  }

  if (action === "MEMBER_LEFT") {
    // Self-referential — actorLabel already names this same person.
    return { actionLabel: "left the organization", entityLabel: str(metadata.memberName), detailLines: [] };
  }

  return FALLBACK;
}

// The only parent entity types Attachment metadata is ever written for
// (see AttachmentEntityType) — anything else in parentEntityType is
// treated as malformed metadata, not rendered.
const ATTACHMENT_PARENT_NOUNS: Record<string, string> = {
  CLIENT: "client",
  PROJECT: "project",
  INVOICE: "invoice",
};

/**
 * FILE_UPLOADED / FILE_DELETED — metadata is always
 * { fileName, parentEntityType, parentEntityLabel, actorName }, never a
 * storagePath, signed URL, mime type, or a link to the Attachment/parent
 * (this formatter never renders one, matching every other case above).
 */
function buildAttachmentModel(
  action: ActivityAction,
  metadata: Record<string, unknown>,
): PartialModel {
  const fileName = str(metadata.fileName);
  const parentEntityLabel = str(metadata.parentEntityLabel);
  const parentNoun = ATTACHMENT_PARENT_NOUNS[str(metadata.parentEntityType) ?? ""];
  if (!fileName || !parentEntityLabel || !parentNoun) return FALLBACK;

  if (action === "FILE_UPLOADED") {
    return {
      actionLabel: `uploaded ${fileName} to ${parentNoun} ${parentEntityLabel}`,
      entityLabel: fileName,
      detailLines: [],
    };
  }

  if (action === "FILE_DELETED") {
    return {
      actionLabel: `deleted ${fileName} from ${parentNoun} ${parentEntityLabel}`,
      entityLabel: fileName,
      detailLines: [],
    };
  }

  return FALLBACK;
}

/**
 * PORTAL_USER covers both the ClientInvitation lifecycle (SENT/RESENT/
 * CANCELED/ACCEPTED) and PortalUser removal — metadata is always
 * { email | portalUserName, clientName, actorName }, never a token, URL,
 * or the PortalUser/ClientInvitation id itself.
 */
function buildPortalUserModel(
  action: ActivityAction,
  metadata: Record<string, unknown>,
): PartialModel {
  const clientName = str(metadata.clientName);
  if (!clientName) return FALLBACK;

  switch (action) {
    case "PORTAL_INVITATION_SENT": {
      const email = str(metadata.email);
      if (!email) return FALLBACK;
      return {
        actionLabel: `invited ${email} to client portal for ${clientName}`,
        entityLabel: email,
        detailLines: [],
      };
    }
    case "PORTAL_INVITATION_RESENT": {
      const email = str(metadata.email);
      if (!email) return FALLBACK;
      return {
        actionLabel: `resent a client portal invitation to ${email} for ${clientName}`,
        entityLabel: email,
        detailLines: [],
      };
    }
    case "PORTAL_INVITATION_CANCELED": {
      const email = str(metadata.email);
      if (!email) return FALLBACK;
      return {
        actionLabel: `canceled the client portal invitation for ${email} at ${clientName}`,
        entityLabel: email,
        detailLines: [],
      };
    }
    case "PORTAL_INVITATION_ACCEPTED":
      return {
        actionLabel: `accepted client portal access for ${clientName}`,
        entityLabel: clientName,
        detailLines: [],
      };
    case "PORTAL_USER_REMOVED": {
      const portalUserName = str(metadata.portalUserName);
      if (!portalUserName) return FALLBACK;
      return {
        actionLabel: `removed ${portalUserName}'s client portal access for ${clientName}`,
        entityLabel: portalUserName,
        detailLines: [],
      };
    }
    default:
      return FALLBACK;
  }
}

// The only parent entity types Comment metadata is ever written for (see
// CommentEntityType) — anything else in parentEntityType is treated as
// malformed metadata, not rendered. Same discipline as
// ATTACHMENT_PARENT_NOUNS above, kept as its own map since Comment's set
// of valid parents (PROJECT, TASK) differs from Attachment's (CLIENT,
// PROJECT, INVOICE).
const COMMENT_PARENT_NOUNS: Record<string, string> = {
  PROJECT: "project",
  TASK: "task",
};

/**
 * CREATED/UPDATED/DELETED — metadata never carries the full comment body
 * (only a bounded preview), a raw mention token, or any id (see
 * src/lib/activity/comment-metadata.ts). The DELETED case renders the same
 * phrasing whether the actor deleted their own comment or an OWNER/ADMIN
 * moderation-deleted someone else's — `moderated` is recorded in metadata
 * for audit purposes but doesn't change the displayed sentence.
 */
function buildCommentModel(action: ActivityAction, metadata: Record<string, unknown>): PartialModel {
  const parentNoun = COMMENT_PARENT_NOUNS[str(metadata.parentEntityType) ?? ""];
  const parentEntityLabel = str(metadata.parentEntityLabel);
  if (!parentNoun || !parentEntityLabel) return FALLBACK;

  if (action === "CREATED") {
    const commentPreview = str(metadata.commentPreview);
    return {
      actionLabel: `commented on ${parentNoun} ${parentEntityLabel}`,
      entityLabel: parentEntityLabel,
      detailLines: commentPreview ? [commentPreview] : [],
    };
  }

  if (action === "UPDATED") {
    const commentPreview = str(metadata.commentPreview);
    return {
      actionLabel: `updated a comment on ${parentNoun} ${parentEntityLabel}`,
      entityLabel: parentEntityLabel,
      detailLines: commentPreview ? [commentPreview] : [],
    };
  }

  if (action === "DELETED") {
    return {
      actionLabel: `deleted a comment from ${parentNoun} ${parentEntityLabel}`,
      entityLabel: parentEntityLabel,
      detailLines: [],
    };
  }

  return FALLBACK;
}

/**
 * Roles / Permissions V1 — ROLE_PERMISSION / UPDATED. metadata is always
 * { targetRole, actorName, changes: [{ permissionKey, permissionLabel,
 * previousEffectiveValue, newEffectiveValue }] } (see
 * src/lib/activity/role-permission-metadata.ts) — never a raw internal
 * permission key alone (permissionLabel, the human-readable name
 * snapshotted at write time, is what's ever shown). A change entry
 * missing a usable label/boolean is skipped rather than rendered
 * malformed; if that empties the list entirely, this falls back like
 * every other builder here.
 */
function buildRolePermissionModel(action: ActivityAction, metadata: Record<string, unknown>): PartialModel {
  if (action !== "UPDATED") return FALLBACK;

  const targetRole = str(metadata.targetRole);
  if (!targetRole) return FALLBACK;
  const roleLabel = formatStatusLabel(targetRole);

  const rawChanges = Array.isArray(metadata.changes) ? metadata.changes : [];
  const detailLines = rawChanges
    .map((entry): string | null => {
      if (!isRecord(entry)) return null;
      const label = str(entry.permissionLabel);
      const newValue = entry.newEffectiveValue;
      if (!label || typeof newValue !== "boolean") return null;
      return `${label}: ${newValue ? "enabled" : "disabled"}`;
    })
    .filter((line): line is string => line !== null);

  if (detailLines.length === 0) return FALLBACK;

  return {
    actionLabel: `updated ${roleLabel} permissions`,
    entityLabel: roleLabel,
    detailLines,
  };
}

/**
 * Integrations V1 (Slack Incoming Webhook only). metadata is always
 * { provider, actorName, from?, to? } (see src/lib/activity/
 * integration-connection-metadata.ts) — never the raw webhook URL,
 * encrypted credential, or key version. CREATED/UPDATED never carry
 * from/to; STATUS_CHANGED always does — a STATUS_CHANGED row missing
 * either falls back like every other malformed-metadata case here.
 */
const INTEGRATION_PROVIDER_LABELS: Record<string, string> = {
  SLACK_INCOMING_WEBHOOK: "Slack",
};

function buildIntegrationConnectionModel(action: ActivityAction, metadata: Record<string, unknown>): PartialModel {
  const providerRaw = str(metadata.provider);
  if (!providerRaw) return FALLBACK;
  const providerLabel = INTEGRATION_PROVIDER_LABELS[providerRaw] ?? providerRaw;

  if (action === "CREATED") {
    return { actionLabel: `connected ${providerLabel}`, entityLabel: providerLabel, detailLines: [] };
  }
  if (action === "UPDATED") {
    return { actionLabel: `updated the ${providerLabel} integration`, entityLabel: providerLabel, detailLines: [] };
  }
  if (action === "STATUS_CHANGED") {
    const from = str(metadata.from);
    const to = str(metadata.to);
    if (!from || !to) return FALLBACK;
    return {
      actionLabel: `${providerLabel} integration changed from ${formatStatusLabel(from)} to ${formatStatusLabel(to)}`,
      entityLabel: providerLabel,
      detailLines: [],
    };
  }
  return FALLBACK;
}

function buildModel(
  entityType: ActivityEntityType,
  action: ActivityAction,
  metadata: Record<string, unknown>,
): PartialModel {
  if (isDataEntity(entityType)) return buildDataEntityModel(entityType, action, metadata);
  if (entityType === "INVITATION") return buildInvitationModel(action, metadata);
  if (entityType === "MEMBERSHIP") return buildMembershipModel(action, metadata);
  if (entityType === "ATTACHMENT") return buildAttachmentModel(action, metadata);
  if (entityType === "PORTAL_USER") return buildPortalUserModel(action, metadata);
  if (entityType === "COMMENT") return buildCommentModel(action, metadata);
  if (entityType === "ROLE_PERMISSION") return buildRolePermissionModel(action, metadata);
  if (entityType === "INTEGRATION_CONNECTION") return buildIntegrationConnectionModel(action, metadata);
  return FALLBACK;
}

/**
 * Converts a raw Activity row into a safe display model. Never throws and
 * never renders metadata directly — every field is read defensively, and
 * anything missing/malformed falls back to a neutral "Activity recorded"
 * line rather than crashing the page.
 */
export function formatActivity(input: ActivityFormatInput): ActivityDisplayModel {
  const metadata = isRecord(input.metadata) ? input.metadata : {};
  const actorLabel = input.actor?.name || str(metadata.actorName) || "Unknown user";
  const isDeleted = input.action === "DELETED" || input.action === "FILE_DELETED";

  let partial: PartialModel;
  try {
    partial = buildModel(input.entityType, input.action, metadata);
  } catch {
    partial = FALLBACK;
  }

  return { ...partial, actorLabel, timestamp: input.createdAt, isDeleted };
}
