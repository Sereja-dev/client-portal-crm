import { describe, expect, it, vi } from "vitest";
import { lockUserForMembershipProvisioning } from "@/lib/current-user";

/**
 * Google Auth Review Correction 2 — a thin, exact-call-shape test for the
 * one function both createPersonalOrganizationAndMembership
 * (src/lib/current-user.ts) and acceptInvitationAction
 * (src/app/invite/[token]/actions.ts) now share for their per-user
 * advisory lock, instead of each building its own hashtextextended() key
 * string. The whole point of centralizing it is that the two call sites
 * can never silently drift onto different keys — this test pins the
 * exact SQL/key shape down so a future edit to this function is caught
 * here rather than only discovered as a reintroduced race.
 */
describe("lockUserForMembershipProvisioning", () => {
  it("issues exactly one pg_advisory_xact_lock call keyed by this user's id and the fixed 'membership-provisioning' suffix", async () => {
    const calls: unknown[] = [];
    const fakeTx = {
      $executeRaw: vi.fn((..._args: unknown[]) => {
        calls.push(_args);
        return Promise.resolve(1);
      }),
    };

    await lockUserForMembershipProvisioning(fakeTx as never, "user-abc-123");

    expect(fakeTx.$executeRaw).toHaveBeenCalledTimes(1);
    const [strings, ...values] = calls[0] as [TemplateStringsArray, ...unknown[]];
    const sql = strings.join("?");
    expect(sql).toContain("pg_advisory_xact_lock");
    expect(sql).toContain("hashtextextended");
    // The literal key suffix is part of the SQL text itself (string-
    // concatenated with the interpolated userId via `||`), not a
    // separate interpolated value — only userId is.
    expect(sql).toContain("membership-provisioning");
    expect(values).toContain("user-abc-123");
    expect(values).not.toContain("membership-provisioning");
  });

  it("uses a different lock value for a different userId (never a shared/global key)", async () => {
    const calls: unknown[][] = [];
    const fakeTx = {
      $executeRaw: vi.fn((...args: unknown[]) => {
        calls.push(args);
        return Promise.resolve(1);
      }),
    };

    await lockUserForMembershipProvisioning(fakeTx as never, "user-one");
    await lockUserForMembershipProvisioning(fakeTx as never, "user-two");

    const firstValues = (calls[0] as unknown[]).slice(1);
    const secondValues = (calls[1] as unknown[]).slice(1);
    expect(firstValues).toContain("user-one");
    expect(secondValues).toContain("user-two");
    expect(firstValues).not.toContain("user-two");
  });
});
