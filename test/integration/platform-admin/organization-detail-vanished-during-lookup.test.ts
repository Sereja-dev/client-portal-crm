import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { prisma } from "@/lib/prisma";
import { Prisma } from "@/generated/prisma/client";
import { getOrganizationDetail } from "@/lib/platform-admin/queries/organization-detail";
import { setMockAuthUser, resetAuthMock } from "../../support/auth-mock";

/**
 * P2025 missing-Organization handling (independent review) — confirmed,
 * source-mapped CI root cause: getOrganizationDetail's own early
 * `organization.findUnique` check (its own established "return null,
 * let the page render a real 404" contract) already protects the start
 * of this function, but getCompanyProfile's own internal, separate
 * `organization.findUniqueOrThrow` on this exact row — called later in
 * this same function's own Promise.all — had no equivalent protection,
 * so an Organization vanishing in the gap between those two points
 * threw uncaught (confirmed this is the actual origin of the recurring
 * CI P2025 via source-map resolution of the reported stack trace, not
 * the Quote PDF route this was first, incorrectly, attributed to).
 *
 * Mocked at the Prisma-model level, mirroring
 * organization-detail-members.test.ts's own established precedent in
 * this same directory — never a raw-connection interception, and never
 * a sleep.
 */

const ADMIN_EMAIL = "platform-admin-vanish-test@example.com";
const ORIGINAL_ADMIN_EMAILS = process.env.PLATFORM_ADMIN_EMAILS;

const orgIds: string[] = [];
const userIds: string[] = [];

beforeAll(() => {
  process.env.PLATFORM_ADMIN_EMAILS = ADMIN_EMAIL;
});

afterEach(() => {
  vi.restoreAllMocks();
  resetAuthMock();
});

afterAll(async () => {
  process.env.PLATFORM_ADMIN_EMAILS = ORIGINAL_ADMIN_EMAILS;
  await prisma.organization.deleteMany({ where: { id: { in: orgIds } } });
  await prisma.user.deleteMany({ where: { id: { in: userIds } } });
});

function asPlatformAdmin() {
  setMockAuthUser({ id: randomUUID(), email: ADMIN_EMAIL });
}

async function makeOrgWithOwner(label: string) {
  const org = await prisma.organization.create({ data: { name: `Vanish Detail ${label}`, slug: `vanish-detail-${randomUUID()}` } });
  orgIds.push(org.id);
  const owner = await prisma.user.create({ data: { id: randomUUID(), name: `Vanish Owner ${label}`, email: `vanish-owner-${randomUUID()}@example-members.test` } });
  userIds.push(owner.id);
  await prisma.membership.create({ data: { userId: owner.id, organizationId: org.id, role: "OWNER" } });
  return { org, owner };
}

function p2025(): Prisma.PrismaClientKnownRequestError {
  return new Prisma.PrismaClientKnownRequestError("An operation failed because it depends on one or more records that were required but not found.", {
    code: "P2025",
    clientVersion: "test",
  });
}

describe("getOrganizationDetail — the Organization vanishing between the early check and getCompanyProfile's own later, separate lookup", () => {
  it("a genuine P2025 from getCompanyProfile's own internal lookup is caught and reported as null — the exact same contract as the early organization.findUnique check, never an uncaught exception", async () => {
    const { org } = await makeOrgWithOwner("p2025");
    asPlatformAdmin();

    const orgThrowSpy = vi.spyOn(prisma.organization, "findUniqueOrThrow").mockRejectedValueOnce(p2025());
    try {
      const detail = await getOrganizationDetail(org.id, new Date());
      expect(detail).toBeNull();
    } finally {
      orgThrowSpy.mockRestore();
    }

    // A real, unaffected retry still succeeds — this never left the
    // underlying Organization or any related row in a broken state.
    const retry = await getOrganizationDetail(org.id, new Date());
    expect(retry).not.toBeNull();
    expect(retry!.organization.id).toBe(org.id);
  });

  it("a genuinely unrelated error from inside getCompanyProfile (not a missing-record condition) is never swallowed as a null result — it still propagates", async () => {
    const { org } = await makeOrgWithOwner("unrelated-error");
    asPlatformAdmin();

    const profileSpy = vi.spyOn(prisma.organizationProfile, "findUnique").mockRejectedValueOnce(new Error("ECONNRESET: simulated unrelated connection failure"));
    try {
      let caught: unknown;
      try {
        await getOrganizationDetail(org.id, new Date());
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(Error);
      expect((caught as Error).message).toContain("ECONNRESET");
    } finally {
      profileSpy.mockRestore();
    }
  });
});
