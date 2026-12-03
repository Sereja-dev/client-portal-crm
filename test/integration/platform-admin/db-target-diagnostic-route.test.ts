import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/platform-admin/db-target-diagnostic", () => ({
  getDbTargetDiagnosticResult: vi.fn(),
}));

const { GET } = await import("@/app/api/platform-admin/db-target-diagnostic/route");
const { getDbTargetDiagnosticResult } = await import("@/lib/platform-admin/db-target-diagnostic");

describe("GET /api/platform-admin/db-target-diagnostic", () => {
  afterEach(() => {
    vi.mocked(getDbTargetDiagnosticResult).mockReset();
  });

  it("returns the underlying 404 with a no-store header, never cached", async () => {
    vi.mocked(getDbTargetDiagnosticResult).mockResolvedValue({ ok: false, status: 404 });

    const response = await GET();
    expect(response.status).toBe(404);
    expect(response.headers.get("Cache-Control")).toBe("no-store, must-revalidate");
    expect(await response.json()).toEqual({ error: "Not found." });
  });

  it("returns the diagnostic data with a no-store header on success", async () => {
    const data = {
      directUrlConfig: { ok: true as const, ref: "sentinelfakerefabc123", dbName: "postgres", shape: "direct" as const },
      databaseUrlConfig: { ok: true as const, ref: "sentinelfakerefabc123", dbName: "postgres", shape: "pooler" as const },
      deployment: { environment: "production", commitSha: "abc123", commitShaShort: "abc123", deploymentUrl: "example-deploy.vercel.app" },
    };
    vi.mocked(getDbTargetDiagnosticResult).mockResolvedValue({ ok: true, data });

    const response = await GET();
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("no-store, must-revalidate");
    expect(await response.json()).toEqual(data);
  });

  it("fails closed with a generic 500 and no-store on an unexpected error, never the real error's own message", async () => {
    vi.mocked(getDbTargetDiagnosticResult).mockRejectedValue(new Error("a sensitive internal detail that must never reach the response"));

    const response = await GET();
    expect(response.status).toBe(500);
    expect(response.headers.get("Cache-Control")).toBe("no-store, must-revalidate");
    const body = await response.json();
    expect(body).toEqual({ error: "Internal error." });
    expect(JSON.stringify(body)).not.toContain("sensitive internal detail");
  });
});
