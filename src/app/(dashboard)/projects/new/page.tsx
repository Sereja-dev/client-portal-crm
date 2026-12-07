import type { Metadata } from "next";
import Link from "next/link";
import { getCurrentUserOrganization } from "@/lib/current-user";
import { prisma } from "@/lib/prisma";
import { getActiveCustomFieldFormDefinitions } from "@/lib/custom-fields/entity-form";
import { buildStatusSelectOptions } from "@/lib/custom-statuses/entity-form";
import { resolveClientPrefill } from "@/lib/clients/resolve-prefill";
import { parseSearchParam, type RawSearchParams } from "@/lib/list-params";
import { ProjectForm } from "@/components/projects/project-form";
import { EmptyState } from "@/components/ui/empty-state";
import { ACTION_LINK_CLASSES } from "@/components/ui/action-link-classes";
import { CARD_SURFACE_CLASSES } from "@/components/ui/surface";
import { createProjectAction } from "./actions";

export const metadata: Metadata = {
  title: "New project — Aqenra",
};

// Matches Button's own primary variant tokens — same constant used by
// the Clients/Invoices/Projects/Tasks list pages' own primary action.
const PRIMARY_LINK_CLASSES =
  "focus-visible:ring-focus-ring rounded-md bg-accent px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-accent-hover focus:outline-none focus-visible:ring-2 focus-visible:ring-offset-2";

export default async function NewProjectPage({
  searchParams,
}: {
  searchParams: Promise<RawSearchParams>;
}) {
  const { organizationId } = await getCurrentUserOrganization();
  const resolvedSearchParams = await searchParams;
  const clients = await prisma.client.findMany({
    where: { organizationId },
    orderBy: { name: "asc" },
    select: { id: true, name: true },
  });
  // Custom Fields Phase 2B (Section B) — active PROJECT definitions only.
  const customFieldDefinitions = await getActiveCustomFieldFormDefinitions(organizationId, "PROJECT");
  // Custom Statuses Phase 2B (Section O) — every active PROJECT status definition.
  const statusOptions = await buildStatusSelectOptions(organizationId, "PROJECT", null);
  // Leads Pipeline V1 (Section 19) — an optional post-conversion
  // ?clientId= prefill. Absent param, or an invalid/foreign-org one,
  // both resolve to null and leave this page's own existing behavior
  // completely unchanged (never leaks which case it was).
  const prefillClient = await resolveClientPrefill(organizationId, parseSearchParam(resolvedSearchParams.clientId));

  return (
    <div className="mx-auto max-w-xl">
      <div className="mb-6 flex items-center justify-between">
        <h1 className="text-text-primary text-2xl font-semibold tracking-tight">
          Add project
        </h1>
        <Link href="/projects" className={ACTION_LINK_CLASSES}>
          Cancel
        </Link>
      </div>

      {clients.length === 0 ? (
        <EmptyState
          title="You need a client first"
          description="Projects must belong to a client. Add one before creating a project."
          action={
            <Link href="/clients/new" className={PRIMARY_LINK_CLASSES}>
              Add client
            </Link>
          }
        />
      ) : (
        <div className={`p-6 ${CARD_SURFACE_CLASSES}`}>
          <ProjectForm
            action={createProjectAction}
            clients={clients}
            statusOptions={statusOptions}
            customFieldDefinitions={customFieldDefinitions}
            defaultValues={prefillClient ? { clientId: prefillClient.id } : undefined}
          />
        </div>
      )}
    </div>
  );
}
