import { test, expect, type APIResponse } from "@playwright/test";

/**
 * Approved robots.txt policy (src/app/robots.ts) — "User-agent: * /
 * Disallow: /" — applies to every host this one Next.js deployment
 * serves (app.aqenra.com, admin.aqenra.com, and any other alias pointed
 * at this same Vercel project), since a Next.js metadata route has no
 * per-host branching and none was added.
 *
 * The two "Host header" tests below are genuine, live HTTP responses from
 * this repo's own locally-built app (the same webServer every other E2E
 * spec runs against) — not a middleware-only unit test. Confirmed directly
 * (a disposable probe test, not committed) that Playwright's own
 * `context.request.get()` passes a `Host` header override straight through
 * to the real request the local server receives: sending `Host:
 * admin.aqenra.com` to `/` here genuinely returns middleware.ts's real
 * 307 redirect to `http://admin.aqenra.com/login?...`, proving this
 * exercises the actual server, not just a constructed NextRequest in
 * isolation. The unit coverage in test/unit/middleware-admin-host.test.ts
 * is kept alongside this as a second, independent check of the same
 * middleware rule in complete isolation (no webServer, no network) — the
 * two are complementary, not duplicates: the unit test pins the exact
 * routing *logic*, this spec pins the actual bytes a real request gets
 * back.
 *
 * This is purely advisory crawler guidance, not access control: it has no
 * bearing on this app's real auth/authorization, and does not remove any
 * URL a search engine may have already indexed.
 */

function assertApprovedPolicy(body: string): void {
  expect(body).toMatch(/User-agent:\s*\*/i);
  expect(body).toMatch(/Disallow:\s*\//i);
  // Restriction: no broader Allow directive may slip in alongside the
  // approved disallow-everything rule. Matched on its own line (not inside
  // "Disallow:", which also contains the substring "allow") so this can't
  // false-positive on the directive it's meant to coexist-check against.
  expect(body).not.toMatch(/^Allow:/im);
}

async function assertSuccessfulRobotsResponse(response: APIResponse): Promise<string> {
  // No unexpected redirect: with redirects disabled on the request (see
  // callers), landing on anything other than a plain 200 would mean a
  // redirect or error was returned instead of the real robots.txt body.
  expect(response.status()).toBe(200);
  // The exact header value is Next.js's own generated metadata-route
  // output, not hand-formatted here — asserted as a prefix match so an
  // eventual framework-added charset suffix doesn't make this brittle.
  expect(response.headers()["content-type"]).toMatch(/^text\/plain/);
  const body = await response.text();
  assertApprovedPolicy(body);
  return body;
}

test.describe("/robots.txt", () => {
  test("an unauthenticated request on the local host gets 200, a text/plain body, and the approved disallow-everything policy", async ({ context, baseURL }) => {
    await context.clearCookies();
    const response = await context.request.get(new URL("/robots.txt", baseURL).toString(), { maxRedirects: 0 });
    await assertSuccessfulRobotsResponse(response);
  });

  test("app.aqenra.com Host header: the real local server returns the same successful, unredirected policy response", async ({ context, baseURL }) => {
    await context.clearCookies();
    const response = await context.request.get(new URL("/robots.txt", baseURL).toString(), {
      headers: { Host: "app.aqenra.com" },
      maxRedirects: 0,
    });
    await assertSuccessfulRobotsResponse(response);
  });

  test("admin.aqenra.com Host header: the real local server returns the same successful, unredirected policy response, unaffected by the admin-hostname root redirect rule", async ({ context, baseURL }) => {
    await context.clearCookies();
    const response = await context.request.get(new URL("/robots.txt", baseURL).toString(), {
      headers: { Host: "admin.aqenra.com" },
      maxRedirects: 0,
    });
    await assertSuccessfulRobotsResponse(response);
  });
});
