import type { Metadata } from "next";
import Link from "next/link";
import { getCurrentUserOrganization } from "@/lib/current-user";
import { prisma } from "@/lib/prisma";
import { EmptyState } from "@/components/ui/empty-state";
import { formatActivity, type ActivityDisplayModel } from "@/lib/activity/format-activity";
import { encodeActivityCursor } from "@/lib/activity/cursor";
import { ActivityFilterBar } from "@/components/activity/activity-filter-bar";
import { LoadMoreLink } from "@/components/activity/load-more-link";
import {
  ACTIVITY_PAGE_SIZE,
  parseActivityListParams,
  buildActivityWhere,
  dateInputValue,
  computeActivityActiveFilterCount,
} from "./query";
import type { RawSearchParams } from "@/lib/list-params";
import { CARD_SURFACE_CLASSES } from "@/components/ui/surface";

export const metadata: Metadata = {
  title: "Activity — Aqenra",
};

// Matches Button's own primary variant tokens — same constant the other
// migrated list pages (Clients/Invoices/Projects/Tasks) already use for
// their own primary/clear-filters action link.
const PRIMARY_LINK_CLASSES =
  "focus-visible:ring-focus-ring rounded-md bg-accent px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-accent-hover focus:outline-none focus-visible:ring-2 focus-visible:ring-offset-2";

export default async function ActivityPage({
  searchParams,
}: {
  searchParams: Promise<RawSearchParams>;
}) {
  const { organizationId } = await getCurrentUserOrganization();
  const resolvedSearchParams = await searchParams;
  const listParams = parseActivityListParams(resolvedSearchParams);

  const where = buildActivityWhere(organizationId, listParams);

  // The actor dropdown is built only from this organization's own current
  // members — never from an arbitrary/global user list.
  const [rows, memberships] = await Promise.all([
    prisma.activity.findMany({
      where,
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: ACTIVITY_PAGE_SIZE + 1,
      include: { actor: { select: { name: true, email: true } } },
    }),
    prisma.membership.findMany({
      where: { organizationId },
      select: { user: { select: { id: true, name: true, email: true } } },
      orderBy: { user: { name: "asc" } },
    }),
  ]);

  const hasMore = rows.length > ACTIVITY_PAGE_SIZE;
  const pageRows = hasMore ? rows.slice(0, ACTIVITY_PAGE_SIZE) : rows;
  const lastRow = pageRows[pageRows.length - 1];
  const nextCursor =
    hasMore && lastRow
      ? encodeActivityCursor({ createdAt: lastRow.createdAt.toISOString(), id: lastRow.id })
      : null;

  const items: { id: string; display: ActivityDisplayModel }[] = pageRows.map((row) => ({
    id: row.id,
    display: formatActivity({
      entityType: row.entityType,
      action: row.action,
      metadata: row.metadata,
      actor: row.actor,
      createdAt: row.createdAt,
    }),
  }));

  const groups: { label: string; items: typeof items }[] = [];
  for (const item of items) {
    const label = item.display.timestamp.toLocaleDateString(undefined, {
      weekday: "long",
      year: "numeric",
      month: "long",
      day: "numeric",
    });
    const lastGroup = groups[groups.length - 1];
    if (lastGroup && lastGroup.label === label) {
      lastGroup.items.push(item);
    } else {
      groups.push({ label, items: [item] });
    }
  }

  const hasActiveFilters = Boolean(
    listParams.entityType ||
      listParams.actionGroup ||
      listParams.actorId ||
      listParams.dateFrom ||
      listParams.dateTo,
  );
  // Mobile Improvement Slice B2 — see computeActivityActiveFilterCount's
  // own doc comment for the exact approved rule.
  const mobileActiveFilterCount = computeActivityActiveFilterCount(listParams);

  const activeFilterParams: Record<string, string> = {
    ...(listParams.entityType ? { entityType: listParams.entityType } : {}),
    ...(listParams.actionGroup ? { actionGroup: listParams.actionGroup } : {}),
    ...(listParams.actorId ? { actorId: listParams.actorId } : {}),
    ...(listParams.dateFrom ? { dateFrom: dateInputValue(listParams.dateFrom) } : {}),
    ...(listParams.dateTo ? { dateTo: dateInputValue(listParams.dateTo) } : {}),
  };

  return (
    <div>
      <h1 className="text-text-primary text-2xl font-semibold tracking-tight">Activity</h1>
      <p className="text-text-secondary mt-1 text-sm">
        A record of changes across your organization.
      </p>
      <p className="text-text-muted mt-1 text-xs">
        Activity is recorded from the moment this feature was enabled. Earlier changes are
        not available.
      </p>

      <ActivityFilterBar
        entityType={listParams.entityType ?? ""}
        actionGroup={listParams.actionGroup ?? ""}
        actorId={listParams.actorId ?? ""}
        dateFrom={dateInputValue(listParams.dateFrom)}
        dateTo={dateInputValue(listParams.dateTo)}
        members={memberships.map((m) => m.user)}
        hasActiveFilters={hasActiveFilters}
        mobileActiveFilterCount={mobileActiveFilterCount}
      />

      {listParams.cursorInvalid && (
        <p role="alert" className="text-warning mt-4 text-sm">
          Your previous page link expired — showing the latest activity instead.
        </p>
      )}

      {items.length === 0 ? (
        <EmptyState
          title={hasActiveFilters ? "No matching activity" : "No activity yet"}
          description={
            hasActiveFilters
              ? "Try different filters or clear them to see everything."
              : "Actions your team takes will show up here."
          }
          action={
            hasActiveFilters ? (
              <Link href="/activity" className={PRIMARY_LINK_CLASSES}>
                Clear filters
              </Link>
            ) : undefined
          }
        />
      ) : (
        <div className="mt-6 space-y-8">
          {groups.map((group) => (
            <section key={group.label}>
              <h2 className="text-text-muted text-sm font-semibold">{group.label}</h2>
              <ul className={`divide-border-subtle mt-2 divide-y ${CARD_SURFACE_CLASSES}`}>
                {group.items.map((item) => (
                  <li key={item.id} className="p-4">
                    <div className="flex items-start justify-between gap-4">
                      <p className="text-text-primary text-sm">
                        <span className="font-medium">{item.display.actorLabel}</span>{" "}
                        {item.display.actionLabel}
                        {item.display.isDeleted && (
                          <span className="bg-surface-muted text-text-muted ml-2 inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium">
                            Deleted
                          </span>
                        )}
                      </p>
                      <time
                        dateTime={item.display.timestamp.toISOString()}
                        className="text-text-muted shrink-0 text-xs"
                      >
                        {item.display.timestamp.toLocaleTimeString(undefined, {
                          hour: "2-digit",
                          minute: "2-digit",
                        })}
                      </time>
                    </div>
                    {item.display.detailLines.map((line, index) => (
                      <p key={index} className="text-text-muted mt-1 text-xs">
                        {line}
                      </p>
                    ))}
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </div>
      )}

      {nextCursor && (
        <div className="mt-6 flex justify-center">
          <LoadMoreLink basePath="/activity" params={activeFilterParams} cursor={nextCursor} />
        </div>
      )}
    </div>
  );
}
