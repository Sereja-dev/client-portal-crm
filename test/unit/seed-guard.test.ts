import { describe, expect, it } from "vitest";
import {
  assertSeedTargetIsAllowed,
  extractSupabaseProjectRef,
  SeedTargetNotAllowedError,
} from "../../prisma/seed-guard";

describe("extractSupabaseProjectRef", () => {
  it("extracts the project ref from a well-formed Supabase URL", () => {
    expect(extractSupabaseProjectRef("https://abcdefghijklmno.supabase.co")).toBe(
      "abcdefghijklmno",
    );
  });

  it("is case-insensitive and tolerates a trailing slash", () => {
    expect(extractSupabaseProjectRef("https://AbCdEf.supabase.co/")).toBe("abcdef");
  });

  it("returns null for a missing or malformed URL", () => {
    expect(extractSupabaseProjectRef(undefined)).toBeNull();
    expect(extractSupabaseProjectRef("")).toBeNull();
    expect(extractSupabaseProjectRef("not-a-url")).toBeNull();
    expect(extractSupabaseProjectRef("https://example.com")).toBeNull();
  });
});

describe("assertSeedTargetIsAllowed", () => {
  it("refuses to seed when NEXT_PUBLIC_SUPABASE_URL is missing or unrecognized", () => {
    expect(() => assertSeedTargetIsAllowed(undefined, "anything")).toThrow(
      SeedTargetNotAllowedError,
    );
    expect(() => assertSeedTargetIsAllowed("https://example.com", "anything")).toThrow(
      SeedTargetNotAllowedError,
    );
  });

  it("refuses to seed when no allowlist value is configured at all", () => {
    expect(() =>
      assertSeedTargetIsAllowed("https://my-project.supabase.co", undefined),
    ).toThrow(SeedTargetNotAllowedError);
  });

  it("refuses to seed when the allowlist value does not match the actual project", () => {
    expect(() =>
      assertSeedTargetIsAllowed("https://my-project.supabase.co", "some-other-project"),
    ).toThrow(SeedTargetNotAllowedError);
  });

  it("allows seeding when the allowlist value matches exactly", () => {
    expect(() =>
      assertSeedTargetIsAllowed("https://my-project.supabase.co", "my-project"),
    ).not.toThrow();
  });

  it("matches case-insensitively, since Supabase project refs are lowercase but operator-typed env values shouldn't have to be exact-case", () => {
    expect(() =>
      assertSeedTargetIsAllowed("https://my-project.supabase.co", "My-Project"),
    ).not.toThrow();
  });
});
