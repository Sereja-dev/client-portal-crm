import { randomUUID } from "node:crypto";
import { test, expect, type BrowserContext, type Page } from "@playwright/test";
import { seedE2EFixtures, cleanupTestData, dbQuery, type TestFixtures } from "./fixtures";
import { injectTestSession } from "../support/e2e-session";
import { testEmail, testSlug } from "../support/run-id";
import { TEST_EMAIL_DOMAIN } from "../support/env";

/**
 * Dashboard "View overdue tasks" visibility. The button is omitted
 * entirely (never disabled/greyed) whenever the current organization has
 * zero overdue tasks, including a brand-new, completely empty one, and
 * shown with its existing destination once it has at least one.
 *
 * Reuses the Dashboard's own existing `analytics.kpis.overdueTasksCount`
 * (dashboard/query.ts) — the exact same
 * `{ status: { not: "DONE" }, dueDate: { lt: now } }` definition the
 * button's own destination filter (tasks/query.ts's `buildTaskWhere`
 * `overdue` condition) uses — so this spec deliberately exercises that
 * shared definition's edges (status exclusion, due-date boundary, tenant
 * isolation) rather than inventing a second one.
 */

let fixtures: TestFixtures;
const createdOrgIds: string[] = [];
const createdUserIds: string[] = [];

type FreshOrg = { orgId: string; owner: { id: string; email: string } };

async function freshOrg(label: string): Promise<FreshOrg> {
  const org = await dbQuery<{ id: string }>("organization", "create", {
    data: { name: `Overdue Vis ${label}`, slug: testSlug(`dash-overdue-${label}`, fixtures.runId) },
  });
  const owner = await dbQuery<{ id: string; email: string }>("user", "create", {
    data: { id: randomUUID(), email: testEmail(`dash-overdue-${label}`, TEST_EMAIL_DOMAIN, fixtures.runId), name: "Owner" },
  });
  await dbQuery("membership", "create", { data: { userId: owner.id, organizationId: org.id, role: "OWNER" } });
  createdOrgIds.push(org.id);
  createdUserIds.push(owner.id);
  return { orgId: org.id, owner };
}

/** A minimal Client + Project under `orgId`, the only two rows a Task needs to exist at all. */
async function freshProject(orgId: string, ownerId: string, label: string): Promise<{ id: string }> {
  const client = await dbQuery<{ id: string }>("client", "create", {
    data: { name: `Overdue Vis ${label} Client`, organizationId: orgId, userId: ownerId },
  });
  return dbQuery<{ id: string }>("project", "create", {
    data: { name: `Overdue Vis ${label} Project`, organizationId: orgId, clientId: client.id, ownerId },
  });
}

async function actAs(context: BrowserContext, baseURL: string, user: { id: string; email: string }, organizationId: string) {
  await context.clearCookies();
  await injectTestSession(context, user, baseURL);
  const domain = new URL(baseURL).hostname;
  await context.addCookies([
    { name: "active_organization_id", value: organizationId, domain, path: "/", httpOnly: true, secure: false, sameSite: "Lax" },
  ]);
}

async function openDashboard(page: Page): Promise<void> {
  await page.goto("/dashboard");
  await expect(page.getByRole("heading", { name: "Dashboard" })).toBeVisible();
}

const overdueLink = (page: Page) => page.getByRole("link", { name: "View overdue tasks" });

async function expectOtherActionsRemain(page: Page): Promise<void> {
  await expect(page.getByRole("link", { name: "Add client" })).toHaveAttribute("href", "/clients/new");
  await expect(page.getByRole("link", { name: "Create invoice" })).toHaveAttribute("href", "/invoices/new");
}

test.describe("Dashboard overdue-tasks button visibility", () => {
  test.beforeAll(async () => {
    fixtures = await seedE2EFixtures();
  });

  test.afterAll(async () => {
    for (const orgId of createdOrgIds) {
      await dbQuery("task", "deleteMany", { where: { organizationId: orgId } });
      await dbQuery("project", "deleteMany", { where: { organizationId: orgId } });
      await dbQuery("client", "deleteMany", { where: { organizationId: orgId } });
      await dbQuery("organization", "delete", { where: { id: orgId } });
    }
    for (const id of createdUserIds) await dbQuery("user", "delete", { where: { id } });
    await cleanupTestData(fixtures);
  });

  test("brand-new, completely empty organization: button absent, other actions remain", async ({ context, baseURL, page }) => {
    const { orgId, owner } = await freshOrg("empty");
    await actAs(context, baseURL!, owner, orgId);
    await openDashboard(page);
    await expect(overdueLink(page)).toHaveCount(0);
    await expectOtherActionsRemain(page);
  });

  test("tasks exist but none are overdue: button absent", async ({ context, baseURL, page }) => {
    const { orgId, owner } = await freshOrg("none-overdue");
    const project = await freshProject(orgId, owner.id, "none-overdue");
    await dbQuery("task", "create", { data: { title: "Not due yet", projectId: project.id, organizationId: orgId, dueDate: null } });
    await actAs(context, baseURL!, owner, orgId);
    await openDashboard(page);
    await expect(overdueLink(page)).toHaveCount(0);
    await expectOtherActionsRemain(page);
  });

  test("a task due a few minutes in the future (near the lt-now boundary) alone: button absent", async ({ context, baseURL, page }) => {
    const { orgId, owner } = await freshOrg("future-due");
    const project = await freshProject(orgId, owner.id, "future-due");
    await dbQuery("task", "create", {
      data: { title: "Due soon", projectId: project.id, organizationId: orgId, dueDate: new Date(Date.now() + 5 * 60 * 1000) },
    });
    await actAs(context, baseURL!, owner, orgId);
    await openDashboard(page);
    await expect(overdueLink(page)).toHaveCount(0);
    await expectOtherActionsRemain(page);
  });

  test("a task due a few minutes in the past (near the lt-now boundary) alone: button visible with the existing destination", async ({
    context,
    baseURL,
    page,
  }) => {
    const { orgId, owner } = await freshOrg("past-due");
    const project = await freshProject(orgId, owner.id, "past-due");
    await dbQuery("task", "create", {
      data: { title: "Just overdue", projectId: project.id, organizationId: orgId, dueDate: new Date(Date.now() - 5 * 60 * 1000) },
    });
    await actAs(context, baseURL!, owner, orgId);
    await openDashboard(page);
    await expect(overdueLink(page)).toHaveAttribute("href", "/tasks?overdue=true");
    await expectOtherActionsRemain(page);
  });

  test("a completed task with a past due date alone: button absent (DONE is excluded from overdue, same as its destination's filter)", async ({
    context,
    baseURL,
    page,
  }) => {
    const { orgId, owner } = await freshOrg("done-past-due");
    const project = await freshProject(orgId, owner.id, "done-past-due");
    await dbQuery("task", "create", {
      data: {
        title: "Finished late",
        projectId: project.id,
        organizationId: orgId,
        status: "DONE",
        dueDate: new Date("2020-01-01T00:00:00.000Z"),
        completedAt: new Date(),
      },
    });
    await actAs(context, baseURL!, owner, orgId);
    await openDashboard(page);
    await expect(overdueLink(page)).toHaveCount(0);
    await expectOtherActionsRemain(page);
  });

  test("another organization's overdue task does not make the button appear for this organization", async ({ context, baseURL, page }) => {
    const other = await freshOrg("other-org-overdue");
    const otherProject = await freshProject(other.orgId, other.owner.id, "other-org-overdue");
    await dbQuery("task", "create", {
      data: { title: "Overdue elsewhere", projectId: otherProject.id, organizationId: other.orgId, dueDate: new Date("2020-01-01T00:00:00.000Z") },
    });

    const { orgId, owner } = await freshOrg("isolated");
    await actAs(context, baseURL!, owner, orgId);
    await openDashboard(page);
    await expect(overdueLink(page)).toHaveCount(0);
    await expectOtherActionsRemain(page);
  });

  test("one genuinely overdue task: button visible, and becomes absent again once it's marked done", async ({ context, baseURL, page }) => {
    const { orgId, owner } = await freshOrg("toggle");
    const project = await freshProject(orgId, owner.id, "toggle");
    const task = await dbQuery<{ id: string }>("task", "create", {
      data: { title: "Overdue then finished", projectId: project.id, organizationId: orgId, dueDate: new Date("2020-01-01T00:00:00.000Z") },
    });
    await actAs(context, baseURL!, owner, orgId);
    await openDashboard(page);
    await expect(overdueLink(page)).toHaveAttribute("href", "/tasks?overdue=true");

    await dbQuery("task", "update", { where: { id: task.id }, data: { status: "DONE", completedAt: new Date() } });
    await page.reload();
    await expect(overdueLink(page)).toHaveCount(0);
    await expectOtherActionsRemain(page);
  });
});
