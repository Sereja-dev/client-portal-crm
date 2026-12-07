import type { Metadata } from "next";
import Link from "next/link";
import { getCurrentMembership } from "@/lib/current-user";
import { prisma } from "@/lib/prisma";
import { TimeEntryForm } from "@/components/time-entries/time-entry-form";
import { isPrivilegedRole } from "@/lib/time-entries/permissions";
import { EmptyState } from "@/components/ui/empty-state";
import { ACTION_LINK_CLASSES } from "@/components/ui/action-link-classes";
import { CARD_SURFACE_CLASSES } from "@/components/ui/surface";
import { parseSearchParam, type RawSearchParams } from "@/lib/list-params";
import { isUuid } from "@/lib/validation/time-entry";
import { createTimeEntryAction } from "../actions";

export const metadata: Metadata = {
  title: "Log time — Aqenra",
};

const PRIMARY_LINK_CLASSES =
  "focus-visible:ring-focus-ring rounded-md bg-accent px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-accent-hover focus:outline-none focus-visible:ring-2 focus-visible:ring-offset-2";

/**
 * Time Tracking Phase 2A — "Log time". A MEMBER never sees a member
 * selector at all (TimeEntryForm's own canSelectMember=false path) —
 * the Server Action still independently re-verifies this regardless of
 * what's rendered.
 *
 * Work Hub V1 — Project Hub's own Time tab links here with `?projectId=`
 * to prefill the form (read-only audit §9/§14). Format-validated only
 * (isUuid); the <select> still lists every one of this org's own
 * Projects, and createTimeEntryAction still independently re-verifies
 * whatever projectId is actually submitted.
 */
export default async function NewTimeEntryPage({
  searchParams,
}: {
  searchParams: Promise<RawSearchParams>;
}) {
  const { user, organizationId, membership } = await getCurrentMembership();
  const resolvedSearchParams = await searchParams;
  const rawProjectId = parseSearchParam(resolvedSearchParams.projectId);
  const prefillProjectId = isUuid(rawProjectId) ? rawProjectId : undefined;
  const canSelectMember = isPrivilegedRole(membership.role);

  const [members, projects, tasks] = await Promise.all([
    canSelectMember
      ? prisma.membership
          .findMany({
            where: { organizationId },
            orderBy: [{ role: "asc" }, { createdAt: "asc" }],
            include: { user: { select: { id: true, name: true } } },
          })
          .then((rows) => rows.map((m) => ({ id: m.user.id, name: m.user.name })))
      : Promise.resolve([]),
    prisma.project.findMany({ where: { organizationId }, orderBy: { name: "asc" }, select: { id: true, name: true } }),
    // Scoped via the required `project: { organizationId }` relation, not
    // `Task.organizationId` directly — same proven historical-data gap
    // already fixed identically in time/[id]/page.tsx, profile-query.ts,
    // and createTimeEntry (see that page's own doc comment for the full
    // mechanism). Without this, a historical same-org Task would be
    // silently absent from this page's own Task options too.
    prisma.task.findMany({
      where: { project: { organizationId } },
      orderBy: { title: "asc" },
      select: { id: true, title: true, projectId: true },
    }),
  ]);

  return (
    <div className="mx-auto max-w-xl">
      <div className="mb-6 flex items-center justify-between">
        <h1 className="text-text-primary text-2xl font-semibold tracking-tight">Log time</h1>
        <Link href="/time" className={ACTION_LINK_CLASSES}>
          Cancel
        </Link>
      </div>
      {projects.length === 0 ? (
        <EmptyState
          title="You need a project first"
          description="Time entries must belong to a project. Add one before logging time."
          action={
            <Link href="/projects/new" className={PRIMARY_LINK_CLASSES}>
              Add project
            </Link>
          }
        />
      ) : (
        <div className={`p-6 ${CARD_SURFACE_CLASSES}`}>
          <TimeEntryForm
            action={createTimeEntryAction}
            actorId={user.id}
            canSelectMember={canSelectMember}
            members={members}
            projects={projects}
            tasks={tasks}
            defaultValues={prefillProjectId ? { projectId: prefillProjectId } : undefined}
            submitLabel="Log time"
            pendingLabel="Logging…"
          />
        </div>
      )}
    </div>
  );
}
