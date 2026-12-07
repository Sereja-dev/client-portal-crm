import type { MetadataRoute } from "next";

/**
 * Applies to every host this deployment serves (app.aqenra.com,
 * admin.aqenra.com, and any other alias pointed at this same Vercel
 * project) — a Next.js metadata route has no per-host branching here, and
 * none is added, since the approved policy is deliberately the same
 * everywhere this deployment is reached. The separate marketing site
 * (aqenra.com / www.aqenra.com) is a different repository and Vercel
 * project entirely and already serves its own robots.txt; nothing here
 * touches it.
 *
 * A Disallow rule is an advisory instruction to well-behaved crawlers, not
 * an access-control mechanism — it has no bearing on this app's existing
 * authentication/authorization, and it does not remove any URL already
 * indexed by a search engine.
 */
export default function robots(): MetadataRoute.Robots {
  return {
    rules: {
      userAgent: "*",
      disallow: "/",
    },
  };
}
