-- Signup-complete provenance correction (security fix): a review found
-- the original /signup/complete gate checked only for the presence of an
-- httpOnly cookie, never a verified value -- HttpOnly stops client-side
-- JavaScript from reading or setting a cookie, but does not stop a client
-- from sending any cookie value it chooses in a manually-crafted request.
-- This table holds an unguessable, server-verified token per user so the
-- check can be a real comparison instead of a presence check. See
-- GoogleSignupMarker's own schema.prisma doc comment for the full
-- rationale and src/lib/auth/google-signup-completion-gate.ts for how it
-- is read and written.
--
-- Purely additive: one new table, no existing table/column/constraint is
-- touched. Hand-authored for the same reason as the neighbouring
-- migrations (this environment's `prisma migrate diff` cannot compute a
-- diff against the single-instance local PGlite Postgres), matching what
-- Prisma itself generates for a new table, unique constraints, and an
-- index.

-- CreateTable
CREATE TABLE "GoogleSignupMarker" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "token" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "GoogleSignupMarker_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "GoogleSignupMarker_userId_key" ON "GoogleSignupMarker"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "GoogleSignupMarker_token_key" ON "GoogleSignupMarker"("token");

-- CreateIndex
CREATE INDEX "GoogleSignupMarker_expiresAt_idx" ON "GoogleSignupMarker"("expiresAt");
