import Link from "next/link";

/**
 * Sky-Blue/Grayscale Theme Redesign V1 (correction pass) — this page
 * renders inside the normal root layout (unlike global-error.tsx, which
 * replaces it and deliberately stays dependency-free) but had never
 * adopted the shared semantic tokens, instead hand-rolling Tailwind's
 * cool-tinted "gray" scale directly — found during the owner's own
 * "inventory ALL app-owned light-theme... hardcoded styles" audit.
 *
 * Guest 404 navigation fix — this boundary sits above every route group's
 * own auth-gated layout (see (dashboard)/layout.tsx and
 * portal/(app)/layout.tsx, both of which redirect unauthenticated visitors
 * to login before any page of theirs can throw notFound()), so it is the
 * only 404 a genuinely unauthenticated guest can ever reach, and it used to
 * send every guest to "Go to dashboard" regardless. It also remains the
 * fallback for Client Portal and most of Platform Admin, since neither has
 * (and this task deliberately does not add) its own top-level not-found.
 *
 * An earlier version of this fix resolved a per-identity destination
 * (Dashboard for staff, Portal for a Client Portal contact) by querying
 * Membership/PortalUser here. Reverted to one shared, identity-independent
 * "Go to home" action: that approach required an auth/DB round trip just to
 * choose a link (making this one boundary dynamic and DB-dependent for a
 * decision that doesn't need it), couldn't fully validate the destination
 * it offered (a Membership/PortalUser existence check alone, without the
 * active-organization/suspension context those real routes independently
 * re-verify, could point at a destination that then redirects or denies
 * access anyway), and had one failure path — the auth helper itself
 * throwing — that a lookup try/catch here could never cover, since
 * rendering this file is already inside the one Server Component that
 * failure would have to interrupt. "/" is a safe, always-correct
 * destination for every visitor regardless of identity, requires no lookup
 * of any kind, and keeps this boundary exactly as resilient as it was
 * before — it cannot itself fail to render.
 */
export default function NotFound() {
  return (
    <div className="bg-surface-recessed flex min-h-screen flex-col items-center justify-center px-4 text-center">
      <p className="text-text-muted text-sm font-medium">404</p>
      <h1 className="text-text-primary mt-2 text-2xl font-semibold tracking-tight">
        Page not found
      </h1>
      <p className="text-text-secondary mt-2 max-w-sm text-sm">
        The page you&apos;re looking for doesn&apos;t exist, or may belong to
        a different account.
      </p>
      <Link
        href="/"
        className="bg-accent hover:bg-accent-hover focus-visible:ring-focus-ring mt-6 rounded-md px-4 py-2 text-sm font-medium text-white transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-offset-2"
      >
        Go to home
      </Link>
    </div>
  );
}
