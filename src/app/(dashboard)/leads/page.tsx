import type { Metadata } from "next";
import Link from "next/link";
import { getCurrentMembership } from "@/lib/current-user";
import { prisma } from "@/lib/prisma";
import { formatStatusLabel } from "@/lib/format";
import { resolveReportsCurrency } from "@/lib/reports/currency";
import { canExportData } from "@/lib/export/authorization";
import { canImportData } from "@/lib/import/authorization";
import { PAGE_SIZE, getOffset, getTotalPages, buildFilterOptionsWithUnavailableValue, type RawSearchParams } from "@/lib/list-params";
import { EmptyState } from "@/components/ui/empty-state";
import { PencilIcon } from "@/components/ui/icons";
import { ACTION_LINK_CLASSES } from "@/components/ui/action-link-classes";
import { SearchFilterBar } from "@/components/list/search-filter-bar";
import { Pagination } from "@/components/list/pagination";
import { LeadStageBadge } from "@/components/leads/lead-stage-badge";
import { LeadPipelineBoard } from "@/components/leads/lead-pipeline-board";
import { buildStatusSelectOptions } from "@/lib/custom-statuses/entity-form";
import {
  Table,
  TableHead,
  TableHeaderCell,
  TableBody,
  TableRow,
  TableCell,
} from "@/components/ui/table";
import {
  RecordCardList,
  RecordCard,
  RecordCardField,
  RecordCardActions,
} from "@/components/ui/record-list";
import { listCustomStatusDefinitions } from "@/lib/custom-statuses/definitions";
import { listTags } from "@/lib/tags/definitions";
import { getTagsForEntities } from "@/lib/tags/list-query";
import { TagChipList } from "@/components/tags/tag-chip-list";
import { parseLeadListParams, buildLeadWhere, buildLeadOrderBy, type LeadListParams } from "./query";
import { formatLeadValue } from "@/lib/leads/format-value";
import { fetchLeadPipelineColumns } from "./pipeline-query";
import { parseLeadView, parseLeadStageView, buildLeadsHref, type LeadView } from "./view-params";

export const metadata: Metadata = {
  title: "Leads — Aqenra",
};

const PRIMARY_LINK_CLASSES =
  "focus-visible:ring-focus-ring rounded-md bg-accent px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-accent-hover focus:outline-none focus-visible:ring-2 focus-visible:ring-offset-2";

// CSV Import/Export Phase 1 — see clients/page.tsx's own identical
// comment; mirrors Button's "secondary" variant tokens for a real
// navigating download link, not a button.
const SECONDARY_LINK_CLASSES =
  "focus-visible:ring-focus-ring border-border-strong bg-surface text-text-primary rounded-md border px-4 py-2 text-sm font-medium transition-colors hover:bg-[var(--hover)] focus:outline-none focus-visible:ring-2 focus-visible:ring-offset-2";

const VIEW_TOGGLE_CLASSES =
  "focus-visible:ring-focus-ring rounded-md px-3 py-1.5 text-sm font-medium transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-offset-2";

const SORT_OPTIONS = [
  { value: "createdAt:desc", label: "Newest first" },
  { value: "createdAt:asc", label: "Oldest first" },
  { value: "name:asc", label: "Name (A–Z)" },
  { value: "name:desc", label: "Name (Z–A)" },
  { value: "value:desc", label: "Value (high–low)" },
];

/** The compatible cross-view params — everything a switch between List and Pipeline preserves. `stage`/`page` are List-only and `stageView` is Pipeline-only, so none of those three round-trip through this. */
function sharedParams(listParams: Pick<LeadListParams, "q" | "assignedToUserId" | "archived" | "sortCombined">) {
  return {
    q: listParams.q,
    assignedToUserId: listParams.assignedToUserId,
    archived: listParams.archived ? "1" : undefined,
    sort: listParams.sortCombined,
  };
}

function ViewToggle({ view, listParams }: { view: LeadView; listParams: LeadListParams }) {
  const shared = sharedParams(listParams);
  // Leads Pipeline V1 (Section 4) — `view: "list"` is now explicit here:
  // Pipeline, not List, is what an omitted `view` param resolves to, so
  // this link must say so itself rather than relying on the old default.
  const listHref = buildLeadsHref({ ...shared, stage: listParams.stage, view: "list" });
  const pipelineHref = buildLeadsHref({ ...shared, view: "pipeline" });

  return (
    <div role="group" aria-label="Leads view" className="border-border-default bg-surface flex gap-1 rounded-lg border p-1">
      <Link
        href={listHref}
        aria-current={view === "list" ? "page" : undefined}
        className={`${VIEW_TOGGLE_CLASSES} ${view === "list" ? "bg-accent text-white" : "text-text-secondary hover:bg-[var(--hover)]"}`}
      >
        List
      </Link>
      <Link
        href={pipelineHref}
        aria-current={view === "pipeline" ? "page" : undefined}
        className={`${VIEW_TOGGLE_CLASSES} ${view === "pipeline" ? "bg-accent text-white" : "text-text-secondary hover:bg-[var(--hover)]"}`}
      >
        Pipeline
      </Link>
    </div>
  );
}

export default async function LeadsPage({
  searchParams,
}: {
  searchParams: Promise<RawSearchParams>;
}) {
  const { organizationId, membership } = await getCurrentMembership();
  const resolvedSearchParams = await searchParams;
  const listParams = parseLeadListParams(resolvedSearchParams);
  const view = parseLeadView(resolvedSearchParams);

  // Lead Value Currency Correctness fix — the one organization-level
  // currency every Lead.value display on this page (List desktop/mobile,
  // Pipeline card) is denominated in. Resolved exactly once here, for
  // both the List and Pipeline branches below — never per-row, never per-
  // card, never inside a Client Component. Reuses the exact same
  // already-shipped resolver the Dashboard's own Multi-Currency KPI fix
  // already established (src/lib/reports/currency.ts), rather than a new
  // Lead-specific one. `undefined` — no `?currency=` override exists (or
  // should exist) for Leads, matching Dashboard's own identical "no
  // currency selector" call shape.
  const { selectedCurrency } = await resolveReportsCurrency(organizationId, undefined);

  // CSV Import/Export Phase 1 — the exact same filter params this page's
  // own Pagination (List view, below) already builds, minus `page`: an
  // export always covers every matching row across every page, and the
  // same href is used from either view (Pipeline's own filters are a
  // subset of List's — an unset stage/tag simply never appears in the
  // query string either way).
  const canExport = await canExportData(organizationId, membership.role);
  const canImport = await canImportData(organizationId, membership.role);
  const exportFilterParams = {
    ...(listParams.q ? { q: listParams.q } : {}),
    ...(listParams.stage ? { stage: listParams.stage } : {}),
    ...(listParams.assignedToUserId ? { assignedToUserId: listParams.assignedToUserId } : {}),
    ...(listParams.tagId ? { tag: listParams.tagId } : {}),
    ...(listParams.archived ? { archived: "1" } : {}),
    sort: listParams.sortCombined,
  };
  const exportHref = `/api/leads/export?${new URLSearchParams(exportFilterParams).toString()}`;

  const memberships = await prisma.membership.findMany({
    where: { organizationId },
    orderBy: [{ role: "asc" }, { createdAt: "asc" }],
    include: { user: { select: { id: true, name: true } } },
  });
  const assignees = memberships.map((m) => ({ id: m.user.id, name: m.user.name }));

  const assigneeFilter = {
    name: "assignedToUserId",
    label: "Assignee",
    value: listParams.assignedToUserId ?? "",
    options: [
      { value: "", label: "All assignees" },
      { value: "unassigned", label: "Unassigned" },
      ...assignees.map((a) => ({ value: a.id, label: a.name })),
    ],
  };
  const archivedFilter = {
    name: "archived",
    label: "Status",
    value: listParams.archived ? "1" : "",
    options: [
      { value: "", label: "Active" },
      { value: "1", label: "Archived" },
    ],
  };

  if (view === "pipeline") {
    const columns = await fetchLeadPipelineColumns(organizationId, listParams);
    // Custom Statuses Phase 2B (Section AB) — every active LEAD
    // definition, fetched exactly once for the whole board; every
    // card's own "current" option (including an archived one) is merged
    // in locally from data the board already has, never a per-card
    // database call.
    const statusOptions = await buildStatusSelectOptions(organizationId, "LEAD", null);
    const stageView = parseLeadStageView(resolvedSearchParams);
    const grandTotal = columns.reduce((sum, c) => sum + c.total, 0);
    const hasActiveParams = Boolean(listParams.q || listParams.assignedToUserId || listParams.archived);
    const shared = sharedParams(listParams);

    return (
      <div>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-text-primary text-2xl font-semibold tracking-tight">Leads</h1>
            <p className="text-text-secondary mt-1 text-sm">
              {grandTotal} {grandTotal === 1 ? "lead" : "leads"}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <ViewToggle view={view} listParams={listParams} />
            {canImport && (
              <Link href="/leads/import" className={SECONDARY_LINK_CLASSES}>
                Import CSV
              </Link>
            )}
            {canExport && (
              <a href={exportHref} className={SECONDARY_LINK_CLASSES}>
                Export CSV
              </a>
            )}
            <Link href="/leads/new" className={PRIMARY_LINK_CLASSES}>
              Add lead
            </Link>
          </div>
        </div>

        <SearchFilterBar
          basePath="/leads"
          searchValue={listParams.q}
          searchPlaceholder="Search by name, company, or email"
          // No stage filter here — every stage is already its own column
          // in Pipeline view, so a redundant stage filter would just let
          // a user collapse the board down to one column for no real
          // benefit over simply looking at that column.
          filters={[assigneeFilter, archivedFilter]}
          sort={{ value: listParams.sortCombined, options: SORT_OPTIONS }}
          hasActiveParams={hasActiveParams}
          hiddenFields={[{ name: "view", value: "pipeline" }]}
          clearHref={buildLeadsHref({ view: "pipeline" })}
        />

        {grandTotal === 0 ? (
          hasActiveParams ? (
            <EmptyState
              title="No leads match your filters"
              description="Try a different search term or clear your filters."
              action={
                <Link href={buildLeadsHref({ view: "pipeline" })} className={PRIMARY_LINK_CLASSES}>
                  Clear filters
                </Link>
              }
            />
          ) : (
            <EmptyState
              title="No leads yet"
              description="Leads are prospects working their way toward becoming a client — add your first one to start tracking your pipeline."
              action={
                <Link href="/leads/new" className={PRIMARY_LINK_CLASSES}>
                  Add your first lead
                </Link>
              }
            />
          )
        ) : (
          <LeadPipelineBoard
            columns={columns}
            stageView={stageView}
            preservedParams={shared}
            statusOptions={statusOptions}
            currency={selectedCurrency}
          />
        )}
      </div>
    );
  }

  const where = await buildLeadWhere(organizationId, listParams);
  const orderBy = buildLeadOrderBy(listParams);

  // Custom Statuses Phase 2B (Section P) — see clients/page.tsx's own
  // identical comment; List view's own `?stage=` filter (distinct from
  // Pipeline's `?stageView=`, which stays LeadStage-keyed — Section H/N).
  const allStageDefinitions = await listCustomStatusDefinitions(organizationId, "LEAD", { includeArchived: true });
  const activeStageDefinitions = allStageDefinitions.filter((d) => d.archivedAt === null);
  const selectedArchivedStageDefinition = allStageDefinitions.find(
    (d) => d.archivedAt !== null && d.key === listParams.stage,
  );
  // Stale custom-status filter hardening (List mode only — Pipeline
  // mode never renders a Stage filter control at all, and discards
  // `stage` before querying; see buildLeadWhere's own comment) — see
  // clients/page.tsx's own identical comment for the full "why".
  const stageFilterOptions = buildFilterOptionsWithUnavailableValue(
    [
      { value: "", label: "All stages" },
      ...activeStageDefinitions.map((d) => ({ value: d.key, label: d.label })),
      ...(selectedArchivedStageDefinition
        ? [{ value: selectedArchivedStageDefinition.key, label: `${selectedArchivedStageDefinition.label} (archived)` }]
        : []),
    ],
    listParams.stage,
    "Unavailable stage",
  );

  const [leads, total] = await prisma.$transaction([
    prisma.lead.findMany({
      where,
      orderBy,
      skip: getOffset(listParams.page),
      take: PAGE_SIZE,
      include: {
        assignedTo: { select: { id: true, name: true } },
        statusDefinition: { select: { label: true, color: true } },
      },
    }),
    prisma.lead.count({ where }),
  ]);

  // Tags V2 (Section 4/5) — see clients/page.tsx's own identical comment.
  const allTags = await listTags(organizationId);
  const tagsByLeadId = await getTagsForEntities(organizationId, "LEAD", leads.map((l) => l.id));

  const totalPages = getTotalPages(total);
  const hasActiveParams = Boolean(
    listParams.q || listParams.stage || listParams.assignedToUserId || listParams.tagId || listParams.archived,
  );

  return (
    <div>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-text-primary text-2xl font-semibold tracking-tight">Leads</h1>
          <p className="text-text-secondary mt-1 text-sm">
            {total} {total === 1 ? "lead" : "leads"}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <ViewToggle view={view} listParams={listParams} />
          {canImport && (
            <Link href="/leads/import" className={SECONDARY_LINK_CLASSES}>
              Import CSV
            </Link>
          )}
          {canExport && (
            <a href={exportHref} className={SECONDARY_LINK_CLASSES}>
              Export CSV
            </a>
          )}
          <Link href="/leads/new" className={PRIMARY_LINK_CLASSES}>
            Add lead
          </Link>
        </div>
      </div>

      <SearchFilterBar
        basePath="/leads"
        searchValue={listParams.q}
        searchPlaceholder="Search by name, company, or email"
        filters={[
          {
            name: "stage",
            label: "Stage",
            value: listParams.stage ?? "",
            options: stageFilterOptions,
          },
          assigneeFilter,
          {
            name: "tag",
            label: "Tag",
            value: listParams.tagId ?? "",
            options: [
              { value: "", label: "All tags" },
              ...allTags.map((tag) => ({ value: tag.id, label: tag.name })),
            ],
          },
          archivedFilter,
        ]}
        sort={{ value: listParams.sortCombined, options: SORT_OPTIONS }}
        hasActiveParams={hasActiveParams}
        // Leads Pipeline V1 (Section 4) — Pipeline, not List, is now what
        // an omitted `view` resolves to, so a plain filter/search
        // resubmission (or "Clear filters") must keep saying `view=list`
        // explicitly, exactly mirroring the Pipeline branch's own
        // identical hiddenFields/clearHref pair below — otherwise
        // submitting this form while on List would silently bounce the
        // user over to Pipeline.
        hiddenFields={[{ name: "view", value: "list" }]}
        clearHref={buildLeadsHref({ view: "list" })}
      />

      {total === 0 ? (
        hasActiveParams ? (
          <EmptyState
            title="No leads match your filters"
            description="Try a different search term or clear your filters."
            action={
              <Link href={buildLeadsHref({ view: "list" })} className={PRIMARY_LINK_CLASSES}>
                Clear filters
              </Link>
            }
          />
        ) : (
          <EmptyState
            title="No leads yet"
            description="Leads are prospects working their way toward becoming a client — add your first one to start tracking your pipeline."
            action={
              <Link href="/leads/new" className={PRIMARY_LINK_CLASSES}>
                Add your first lead
              </Link>
            }
          />
        )
      ) : (
        <>
          <div className="hidden xl:block">
            <Table>
              <TableHead>
                <tr>
                  <TableHeaderCell>Name</TableHeaderCell>
                  <TableHeaderCell>Company</TableHeaderCell>
                  <TableHeaderCell>Stage</TableHeaderCell>
                  <TableHeaderCell>Source</TableHeaderCell>
                  <TableHeaderCell>Value</TableHeaderCell>
                  <TableHeaderCell>Assignee</TableHeaderCell>
                  <TableHeaderCell>Tags</TableHeaderCell>
                  <TableHeaderCell>Created</TableHeaderCell>
                  <TableHeaderCell align="right">Actions</TableHeaderCell>
                </tr>
              </TableHead>
              <TableBody>
                {leads.map((lead) => (
                  <TableRow key={lead.id}>
                    <TableCell emphasis>{lead.name}</TableCell>
                    <TableCell>{lead.company ?? "—"}</TableCell>
                    <TableCell>
                      <LeadStageBadge stage={lead.stage} definition={lead.statusDefinition} />
                    </TableCell>
                    <TableCell>{lead.source ? formatStatusLabel(lead.source) : "—"}</TableCell>
                    <TableCell>{formatLeadValue(lead.value, selectedCurrency)}</TableCell>
                    <TableCell>{lead.assignedTo?.name ?? "Unassigned"}</TableCell>
                    <TableCell>
                      <TagChipList tags={tagsByLeadId.get(lead.id) ?? []} />
                    </TableCell>
                    <TableCell>{lead.createdAt.toLocaleDateString()}</TableCell>
                    <TableCell align="right">
                      <Link
                        href={`/leads/${lead.id}/edit`}
                        className={`inline-flex items-center gap-1 ${ACTION_LINK_CLASSES}`}
                      >
                        <PencilIcon className="h-3.5 w-3.5" />
                        Edit
                      </Link>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>

          <RecordCardList>
            {leads.map((lead) => (
              <RecordCard key={lead.id}>
                <RecordCardField label="Name" value={lead.name} emphasis />
                <RecordCardField label="Company" value={lead.company ?? "—"} />
                <RecordCardField label="Stage" value={<LeadStageBadge stage={lead.stage} definition={lead.statusDefinition} />} />
                <RecordCardField label="Source" value={lead.source ? formatStatusLabel(lead.source) : "—"} />
                <RecordCardField label="Value" value={formatLeadValue(lead.value, selectedCurrency)} />
                <RecordCardField label="Assignee" value={lead.assignedTo?.name ?? "Unassigned"} />
                <RecordCardField label="Tags" value={<TagChipList tags={tagsByLeadId.get(lead.id) ?? []} />} />
                <RecordCardField label="Created" value={lead.createdAt.toLocaleDateString()} />
                <RecordCardActions>
                  <Link
                    href={`/leads/${lead.id}/edit`}
                    className={`inline-flex items-center gap-1 ${ACTION_LINK_CLASSES}`}
                  >
                    <PencilIcon className="h-3.5 w-3.5" />
                    Edit
                  </Link>
                </RecordCardActions>
              </RecordCard>
            ))}
          </RecordCardList>

          <Pagination
            basePath="/leads"
            // Leads Pipeline V1 (Section 4) — `view: "list"` added
            // explicitly here only (never onto exportFilterParams itself,
            // which the CSV export href above also uses and has no
            // notion of "view" at all) so a pagination link never
            // silently bounces the user over to the new Pipeline
            // default.
            params={{ ...exportFilterParams, view: "list" }}
            page={listParams.page}
            totalPages={totalPages}
          />
        </>
      )}
    </div>
  );
}
