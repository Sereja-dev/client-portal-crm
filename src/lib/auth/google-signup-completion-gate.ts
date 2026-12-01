import "server-only";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { cookies } from "next/headers";
import type { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { Prisma } from "@/generated/prisma/client";

/**
 * Signup-complete provenance correction, security fix — the original
 * version of this gate checked only for the PRESENCE of an httpOnly
 * cookie, never its value. That proves nothing: HttpOnly stops
 * client-side JavaScript from reading or setting a cookie, but it does
 * not stop a client from sending any cookie value it chooses in a
 * manually-crafted request (curl, a modified fetch, devtools "edit and
 * resend") to its own origin. Demonstrated directly against the real
 * Server Action in this review: `Cookie: google_signup_pending=anything`
 * passed the old check for any authenticated, zero-membership session —
 * the server never verified anything about the value, so there was
 * nothing to defeat.
 *
 * Fix: `GoogleSignupMarker` (prisma/schema.prisma) stores an unguessable,
 * server-generated token per user, upserted (one row per userId) by
 * markGoogleSignupPending() immediately before
 * src/app/auth/callback/route.ts's own redirect to /signup/complete. The
 * authoritative check, hasValidGoogleSignupMarker(), takes the CURRENT,
 * already-verified Supabase auth user id as an argument — never reads it
 * from the cookie or trusts a client-supplied id — looks the row up BY
 * THAT id (never by the token alone), and only then compares the stored
 * token against the cookie's value, in constant time.
 *
 * This specific binding (lookup by the verified userId, not by token) is
 * what correctly handles account switching: if user A's browser still
 * carries the marker cookie after A signs out and B signs in within its
 * lifetime, B's lookup is keyed to B's own id, finds no row at all (there
 * is at most one row per userId — see the upsert below), and is
 * rejected — regardless of what the leftover cookie value says. A client
 * cannot manufacture a passing comparison by guessing: the token is 256
 * bits of CSPRNG output, and `expiresAt` is enforced from the stored row
 * on every read, not only relied on via the cookie's own Max-Age (which
 * is a browser-side instruction a client replaying a captured cookie
 * value directly can simply ignore).
 *
 * Still only a structural gate, nothing more: it does not look up
 * invitations by email, and a session with both a valid marker and an
 * unrelated pending invitation is still let through — that product
 * question remains open (see the implementation report).
 *
 * Deliberately NOT deleted on a successful completion: cookies are
 * shared across every tab in the same browser, and the existing,
 * already-tested "two tabs/a resubmit never create a second workspace"
 * guarantee relies on BOTH tabs being able to pass this check. Leaving
 * the row until its short expiresAt passes is safe regardless: once a
 * real completion happens, hasAnyStaffMembership() alone already makes
 * every further attempt a no-op redirect, with or without a live row.
 * Not purged by any retention job — the same accepted, pre-existing
 * tradeoff Invitation rows already have in this codebase.
 */
const COOKIE_NAME = "google_signup_pending";
const COOKIE_MAX_AGE_SECONDS = 10 * 60;
const COOKIE_PATH = "/signup/complete";
const MARKER_LIFETIME_MS = COOKIE_MAX_AGE_SECONDS * 1000;

function cookieOptions() {
  return {
    httpOnly: true,
    sameSite: "lax" as const,
    secure: process.env.NODE_ENV === "production",
    path: COOKIE_PATH,
    maxAge: COOKIE_MAX_AGE_SECONDS,
  };
}

function timingSafeEqualStrings(a: string, b: string): boolean {
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

/**
 * Called only from src/app/auth/callback/route.ts, with the real,
 * already-verified Supabase auth user id for the identity it is about to
 * redirect to /signup/complete, on the real Route Handler Response it's
 * about to return — never from a Server Component or Server Action,
 * neither of which can set a cookie on an arbitrary outgoing redirect the
 * way a Route Handler can.
 *
 * Upserts rather than inserts: a repeat callback for the same user (e.g.
 * they abandoned the completion screen and started over) overwrites the
 * previous token/expiry instead of accumulating rows — at most one live
 * marker per user at a time.
 */
export async function markGoogleSignupPending(response: NextResponse, userId: string): Promise<void> {
  const token = randomBytes(32).toString("base64url");
  const expiresAt = new Date(Date.now() + MARKER_LIFETIME_MS);

  await prisma.googleSignupMarker.upsert({
    where: { userId },
    update: { token, expiresAt },
    create: { userId, token, expiresAt },
  });

  response.cookies.set(COOKIE_NAME, token, cookieOptions());
}

/**
 * Authoritative check, used identically by both page.tsx (the first,
 * advisory check) and actions.ts (the one that actually matters, at the
 * mutation boundary — see completeGoogleSignup's own doc comment).
 * `userId` must be the CURRENT session's own verified id (from
 * getOrCreateUser()), never a value read from the request — the lookup
 * being keyed to that id, not to the cookie's token, is what rejects a
 * marker left over from a different account. Never deletes the row — see
 * this file's own header comment for why that matters for the
 * two-tab/resubmit case.
 */
/**
 * Thrown by hasValidGoogleSignupMarker() for exactly one confirmed
 * condition: the GoogleSignupMarker table itself does not exist yet (a
 * schema-rollout gap — this code deployed before its own additive
 * migration was applied, see README.md's own deployment-ordering
 * warning). Deliberately a distinct, named error rather than a plain
 * `false` return: conflating "the table isn't ready" with "this session
 * genuinely has no marker" would show every visitor the same
 * eligibility-sounding "Nothing to complete here" message for what is
 * actually an infrastructure gap, not anything about who they are. Both
 * callers (page.tsx, actions.ts) catch this specific class and render an
 * honest, generic "temporarily unavailable" state instead — never the
 * form, never a workspace, and never a raw database error.
 */
export class GoogleSignupMarkerSchemaUnavailableError extends Error {
  constructor() {
    super("GoogleSignupMarker table is not available yet.");
    this.name = "GoogleSignupMarkerSchemaUnavailableError";
  }
}

/**
 * Narrow, verified detection of exactly one condition: a Prisma query
 * against the GoogleSignupMarker model failed because that table does
 * not exist in the connected database. Confirmed directly against this
 * installed Prisma version (7.9.1, query-compiler/driver-adapter
 * architecture) by provisioning a disposable local database with every
 * migration applied EXCEPT this feature's own, and inspecting the real
 * thrown error: `PrismaClientKnownRequestError` with `code: "P2021"` and
 * `meta.modelName` set to the exact model name whose table is missing —
 * not merely "some P2021 occurred," which could equally mean a
 * completely different table is missing, or (via a raw query, which this
 * function never issues) a different error code (`P2010`) entirely. The
 * same check against a connectivity failure (nothing listening on the
 * configured port) produced a different code (`P1001`) with no
 * `modelName` at all — confirming the two are never conflated.
 *
 * Checking `meta.modelName` specifically (not just the code) is what
 * keeps this from ever misclassifying a different missing table's P2021
 * as this one — `meta` is deliberately typed as `Record<string, unknown>`
 * by Prisma itself, so the property is read defensively rather than
 * trusted to exist or be a string.
 */
function isMissingGoogleSignupMarkerTableError(err: unknown): boolean {
  if (!(err instanceof Prisma.PrismaClientKnownRequestError) || err.code !== "P2021") return false;
  return err.meta?.modelName === "GoogleSignupMarker";
}

export async function hasValidGoogleSignupMarker(userId: string): Promise<boolean> {
  const cookieStore = await cookies();
  const cookieToken = cookieStore.get(COOKIE_NAME)?.value;
  if (!cookieToken) return false;

  let marker: { token: string; expiresAt: Date } | null;
  try {
    marker = await prisma.googleSignupMarker.findUnique({ where: { userId } });
  } catch (err) {
    if (isMissingGoogleSignupMarkerTableError(err)) {
      throw new GoogleSignupMarkerSchemaUnavailableError();
    }
    // Anything else (connectivity, permissions, an unexpected shape, a
    // different missing table) is never narrowed away here — it
    // propagates exactly as it always has, so it stays visible rather
    // than being silently treated as "no marker."
    throw err;
  }
  if (!marker) return false;
  if (marker.expiresAt.getTime() <= Date.now()) return false;

  return timingSafeEqualStrings(cookieToken, marker.token);
}
