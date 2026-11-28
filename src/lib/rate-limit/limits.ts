import type { RateLimitConfig } from "./types";

const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;

// Staff login — per IP, credential-stuffing/brute-force protection.
export const LOGIN_LIMIT: RateLimitConfig = { scope: "login", limit: 5, windowMs: 15 * MINUTE_MS };

// Portal login — same reasoning, isolated bucket from staff login.
export const PORTAL_LOGIN_LIMIT: RateLimitConfig = {
  scope: "portal-login",
  limit: 5,
  windowMs: 15 * MINUTE_MS,
};

// Staff signup — per IP, mass account creation protection.
export const SIGNUP_LIMIT: RateLimitConfig = { scope: "signup", limit: 5, windowMs: HOUR_MS };

// Portal signup — same reasoning, isolated bucket from staff signup.
export const PORTAL_SIGNUP_LIMIT: RateLimitConfig = {
  scope: "portal-signup",
  limit: 5,
  windowMs: HOUR_MS,
};

// Google OAuth initiation (Continue with Google, staff signup/login) — per
// IP, isolated from both SIGNUP_LIMIT and LOGIN_LIMIT. A deliberately
// generous ceiling: each click here is a real outbound redirect to Google,
// not a guessable credential check, but it still shouldn't be free to
// hammer.
export const GOOGLE_OAUTH_INITIATE_LIMIT: RateLimitConfig = {
  scope: "google-oauth-initiate",
  limit: 10,
  windowMs: 15 * MINUTE_MS,
};

// Sale-Ready Phase B, PR1 (Password Recovery) — per IP, same reasoning and
// same ceiling as LOGIN_LIMIT: this is the one unauthenticated,
// abuse-prone surface in the whole flow (an attacker spamming "forgot
// password" for many emails, or hammering one email's mailbox). The
// confirm/reset steps that follow all require a real, already-issued
// token first, so they don't need their own limiter — matches the
// existing convention of only rate-limiting genuinely unauthenticated
// entry points, not every mutation downstream of one.
export const PASSWORD_RESET_REQUEST_LIMIT: RateLimitConfig = {
  scope: "password-reset-request",
  limit: 5,
  windowMs: 15 * MINUTE_MS,
};

// Portal password reset request — same reasoning, isolated bucket from staff.
export const PORTAL_PASSWORD_RESET_REQUEST_LIMIT: RateLimitConfig = {
  scope: "portal-password-reset-request",
  limit: 5,
  windowMs: 15 * MINUTE_MS,
};

// Invite a team member — per inviting staff user, spam-invite protection.
export const INVITE_MEMBER_LIMIT: RateLimitConfig = {
  scope: "invite-member",
  limit: 10,
  windowMs: HOUR_MS,
};

// Invite a Client Portal user — per inviting staff user.
export const INVITE_PORTAL_USER_LIMIT: RateLimitConfig = {
  scope: "invite-portal-user",
  limit: 10,
  windowMs: HOUR_MS,
};

// Resend a team invitation — per invitation id, not per actor: caps how many
// times any one invitation's email can be re-sent to its recipient.
export const RESEND_MEMBER_INVITE_LIMIT: RateLimitConfig = {
  scope: "resend-member-invite",
  limit: 5,
  windowMs: HOUR_MS,
};

// Resend a Client Portal invitation — same reasoning, isolated bucket.
export const RESEND_PORTAL_INVITE_LIMIT: RateLimitConfig = {
  scope: "resend-portal-invite",
  limit: 5,
  windowMs: HOUR_MS,
};

// Accept a team invitation — per IP (the accepting identity isn't
// established as a member until this succeeds).
export const ACCEPT_MEMBER_INVITE_LIMIT: RateLimitConfig = {
  scope: "accept-member-invite",
  limit: 20,
  windowMs: HOUR_MS,
};

// Accept a Client Portal invitation — same reasoning, isolated bucket.
export const ACCEPT_PORTAL_INVITE_LIMIT: RateLimitConfig = {
  scope: "accept-portal-invite",
  limit: 20,
  windowMs: HOUR_MS,
};

// Attachment upload — per authenticated staff user, shared across
// Client/Project/Invoice attachments (all three call the same
// uploadAttachmentForEntity()).
export const ATTACHMENT_UPLOAD_LIMIT: RateLimitConfig = {
  scope: "attachment-upload",
  limit: 30,
  windowMs: HOUR_MS,
};

// Attachment download (staff) — lightweight abuse protection, not a hard
// day-to-day limit; per authenticated staff user.
export const ATTACHMENT_DOWNLOAD_LIMIT: RateLimitConfig = {
  scope: "attachment-download",
  limit: 120,
  windowMs: HOUR_MS,
};

// Attachment download (portal) — same reasoning, isolated bucket; per
// authenticated portal user.
export const PORTAL_ATTACHMENT_DOWNLOAD_LIMIT: RateLimitConfig = {
  scope: "portal-attachment-download",
  limit: 120,
  windowMs: HOUR_MS,
};

// Invoice System Official Slice 3, sub-PR 3c — staff signed PDF download.
// Isolated bucket from ATTACHMENT_DOWNLOAD_LIMIT: an Invoice PDF is a
// different resource than a user-uploaded Attachment, and the two must
// never throttle each other. Same shape/ceiling as its sibling — this is
// abuse protection, not a hard day-to-day limit; per authenticated staff
// user id.
export const INVOICE_PDF_DOWNLOAD_LIMIT: RateLimitConfig = {
  scope: "invoice-pdf-download",
  limit: 120,
  windowMs: HOUR_MS,
};

// Invoice System Official Slice 3, Portal Invoice PDF access — isolated
// bucket from INVOICE_PDF_DOWNLOAD_LIMIT (staff) and
// PORTAL_ATTACHMENT_DOWNLOAD_LIMIT (a different Portal resource); a
// portal identity's Invoice-PDF downloads must never throttle or be
// throttled by either. Same shape/ceiling as its siblings; per
// authenticated portal user id. Remains the existing in-memory,
// per-instance store — not distributed across server instances.
export const PORTAL_INVOICE_PDF_DOWNLOAD_LIMIT: RateLimitConfig = {
  scope: "portal-invoice-pdf-download",
  limit: 120,
  windowMs: HOUR_MS,
};

// Quote Document Actions — staff on-demand Quote PDF download. Isolated
// bucket from INVOICE_PDF_DOWNLOAD_LIMIT: a Quote PDF is rendered fresh on
// every request (no archive, no Storage read) rather than redirected to a
// signed URL, so it is its own distinct resource and must never throttle
// or be throttled by Invoice PDF downloads. Same shape/ceiling as its
// Invoice sibling — abuse protection, not a hard day-to-day limit; per
// authenticated staff user id.
export const QUOTE_PDF_DOWNLOAD_LIMIT: RateLimitConfig = {
  scope: "quote-pdf-download",
  limit: 120,
  windowMs: HOUR_MS,
};

// Invoice System Slice 4 — OWNER-only Invoice send/resend. Isolated from
// invitation/notification delivery and keyed by the authenticated staff
// user id before the first Invoice-domain query.
export const INVOICE_EMAIL_SEND_LIMIT: RateLimitConfig = {
  scope: "invoice-email-send",
  limit: 20,
  windowMs: HOUR_MS,
};

// Sale-Ready Phase A.1 (Business Identity), PR4 — per OWNER user id (only
// OWNER can ever call this). A logo is replaced rarely in normal use; this
// ceiling is about abuse (e.g. a compromised OWNER session scripting
// repeated uploads), not legitimate day-to-day usage.
export const LOGO_UPLOAD_LIMIT: RateLimitConfig = { scope: "logo-upload", limit: 20, windowMs: HOUR_MS };

// Cron routes (/api/cron/*) — defense in depth, not the primary barrier
// (CRON_SECRET is). Bucketed per route name (the "identifier" passed to
// checkRateLimit is the route's own fixed name, e.g. "notification-
// delivery"), not per caller — Vercel's own invocations are at most daily
// on this project's plan (see docs/notifications-architecture.md's cron
// section), so a generous per-hour ceiling never blocks a legitimate
// scheduled run, or a few manual re-triggers while debugging, but still
// catches a brute-force secret-guessing script hammering the endpoint.
export const CRON_JOB_LIMIT: RateLimitConfig = { scope: "cron", limit: 20, windowMs: HOUR_MS };

// Comments & Mentions Stage 3 (docs/comments-architecture.md §8) — per
// authenticated staff user, same shape as every other per-user limiter
// above. No number is given in the design doc; these are a deliberate,
// documented MVP ceiling generous enough for normal use, tight enough to
// stop a single account from flooding a Project/Task or mass-notifying
// via repeated mentions.
export const COMMENT_CREATE_LIMIT: RateLimitConfig = { scope: "comment-create", limit: 60, windowMs: HOUR_MS };
export const COMMENT_EDIT_LIMIT: RateLimitConfig = { scope: "comment-edit", limit: 120, windowMs: HOUR_MS };
export const COMMENT_DELETE_LIMIT: RateLimitConfig = { scope: "comment-delete", limit: 60, windowMs: HOUR_MS };

// Global Search Stage 2 (docs/search-architecture.md §6/§8, and this
// stage's own rate-limit decision) — per authenticated staff user, same
// shape as every other per-user limiter above. 200/15min is generous
// enough for legitimate fast typing at Stage 4's planned ~200-250ms
// debounce (worst case a handful of requests per second for a few
// seconds of continuous typing, never sustained for a full 15-minute
// window), while still bounding a scripted enumeration attempt against
// the search endpoint.
export const SEARCH_LIMIT: RateLimitConfig = { scope: "search", limit: 200, windowMs: 15 * MINUTE_MS };

// Billing & Subscriptions Stage 4 — per OWNER user id. Checkout/portal
// session creation now calls a real adapter (mock today, a real provider
// API in Stage 5+) rather than Stage 3's zero-side-effect placeholder, so
// unlike that stage's own "nothing here is worth abuse-limiting" note,
// this is worth bounding — generous enough for a legitimate owner
// comparing plans or opening the portal repeatedly, tight enough to stop
// a compromised/malicious OWNER session from hammering a real provider's
// API once one is connected.
export const BILLING_CHECKOUT_LIMIT: RateLimitConfig = { scope: "billing-checkout", limit: 20, windowMs: HOUR_MS };
export const BILLING_PORTAL_LIMIT: RateLimitConfig = { scope: "billing-portal", limit: 20, windowMs: HOUR_MS };

// Billing & Subscriptions Stage 4 — the webhook route (src/app/api/billing/
// webhook/route.ts). Defense in depth only, the same reasoning as
// CRON_JOB_LIMIT above: signature verification is the real barrier, not
// this. Bucketed by the route's own fixed name, not by caller (a webhook
// sender has no stable per-caller identity this app could key on anyway).
export const BILLING_WEBHOOK_LIMIT: RateLimitConfig = { scope: "billing-webhook", limit: 120, windowMs: HOUR_MS };

// AI Assistant orchestration + Route Handler batch — per authenticated
// staff user id, same shape as every other per-user limiter above.
// Deliberately tighter than SEARCH_LIMIT (a lightweight typeahead): this
// endpoint will eventually cost real provider tokens/dollars per call
// once a real vendor adapter exists, and each request can run a bounded
// but real chain of provider/tool calls (see orchestration-limits.ts),
// so a single request is materially more expensive than one search
// keystroke. 20/hour is generous enough for genuine exploratory use in
// one sitting, and in the same band as INVITE_MEMBER_LIMIT/
// LOGO_UPLOAD_LIMIT/BILLING_CHECKOUT_LIMIT above.
export const AI_ASSISTANT_LIMIT: RateLimitConfig = { scope: "ai-assistant", limit: 20, windowMs: HOUR_MS };

// Post-Hardening Residual Code Audit (P1) — Task and Invoice creation had
// no rate limit at all, unlike every other mutation-prone surface in this
// file; a single authenticated session (any role) could otherwise script
// unbounded row creation. Per authenticated staff user id, same shape as
// every other per-user limiter above.
//
// Tasks are the highest-frequency legitimate create in this app (bulk
// project setup can reasonably mean dozens of tasks in one sitting) —
// 100/hour stays well above realistic interactive use while still being a
// real ceiling, in the same generous band as SEARCH_LIMIT's own reasoning.
export const TASK_CREATE_LIMIT: RateLimitConfig = { scope: "task-create", limit: 100, windowMs: HOUR_MS };

// Invoices are created far less frequently per session than tasks even
// during a busy billing run — 30/hour is in the same band as
// ATTACHMENT_UPLOAD_LIMIT above, generous for a heavy invoicing session
// while still bounding a scripted create loop.
export const INVOICE_CREATE_LIMIT: RateLimitConfig = { scope: "invoice-create", limit: 30, windowMs: HOUR_MS };

// Leads / Sales Pipeline Phase 2. Per authenticated staff user id, same
// shape as every other per-user limiter above — never an env var, never
// derived from anything but the server-resolved user.id.
//
// LEAD_CREATE_LIMIT mirrors TASK_CREATE_LIMIT's own reasoning exactly:
// leads are this feature's highest-frequency legitimate create (an
// agency importing/logging a batch of new prospects in one sitting is
// realistic), so the same 100/hour ceiling applies — generous for real
// use, still a real bound on a scripted create loop.
export const LEAD_CREATE_LIMIT: RateLimitConfig = { scope: "lead-create", limit: 100, windowMs: HOUR_MS };

// One shared bucket for every other Lead mutation (edit, stage move,
// assignment, archive/unarchive, conversion) — deliberately not split
// into a limiter per action the way create/download pairs elsewhere in
// this file are: those stay isolated from each other because they're
// different *resources* (an attachment upload vs. a PDF download), but
// these are all the same resource (one Lead) touched through different
// small mutations in the same working session. A Kanban-style pipeline
// view (a later phase) can mean many quick stage moves in a row, so this
// ceiling is intentionally well above LEAD_CREATE_LIMIT's own —
// generous enough for a genuinely busy pipeline-grooming session, still
// a real bound on a scripted loop.
export const LEAD_UPDATE_LIMIT: RateLimitConfig = { scope: "lead-update", limit: 300, windowMs: HOUR_MS };

// Quotes / Estimates Phase 2. Per authenticated staff user id, same shape
// as every other per-user limiter above.
//
// QUOTE_CREATE_LIMIT mirrors INVOICE_CREATE_LIMIT's own reasoning and
// value exactly: a Quote is the same kind of document-creation event as
// an Invoice (a real, itemized document a Staff member deliberately
// authors), not a high-frequency data-entry action like a Lead — 30/hour
// is generous for a heavy quoting session while still bounding a
// scripted create loop.
export const QUOTE_CREATE_LIMIT: RateLimitConfig = { scope: "quote-create", limit: 30, windowMs: HOUR_MS };

// One shared bucket for every other Quote mutation (edit, send, reopen,
// archive/unarchive, convert-to-invoice) — same "these are all the same
// resource touched through different small mutations in one working
// session" reasoning LEAD_UPDATE_LIMIT's own comment gives, not a
// per-action limiter. Lower than LEAD_UPDATE_LIMIT's own 300/hour: Quotes
// have no Kanban-style rapid-fire pipeline-grooming session the way
// Leads do (this phase adds no Quote UI at all), so a smaller ceiling
// already comfortably covers a genuinely busy quoting/review session
// while bounding a scripted loop more tightly.
export const QUOTE_UPDATE_LIMIT: RateLimitConfig = { scope: "quote-update", limit: 150, windowMs: HOUR_MS };

// Quotes / Estimates Phase 4 (Client Portal approval/decline) — isolated
// bucket from QUOTE_UPDATE_LIMIT (a staff-only limiter, keyed by staff
// User.id; a Portal identity never shares that namespace) and from every
// other Portal limiter above, keyed by the authenticated PortalUser's own
// id. A real client approves or declines a given Quote at most once ever
// (both transitions are one-way and guarded — see the Portal Quote
// actions' own header comment) — 20/hour is generous headroom for a
// legitimate multi-Quote review session while still bounding a scripted
// loop tightly.
export const PORTAL_QUOTE_DECISION_LIMIT: RateLimitConfig = { scope: "portal-quote-decision", limit: 20, windowMs: HOUR_MS };

// Contracts Portal V1 — isolated bucket, same shape and same reasoning as
// PORTAL_QUOTE_DECISION_LIMIT immediately above: keyed by the
// authenticated PortalUser's own id, a real client accepts a given
// Contract at most once ever (the transition is one-way and guarded — see
// acceptContractByPortal in src/lib/contracts/service.ts), so 20/hour is
// the same generous-but-bounded ceiling, not a newly invented value.
export const PORTAL_CONTRACT_ACCEPTANCE_LIMIT: RateLimitConfig = { scope: "portal-contract-acceptance", limit: 20, windowMs: HOUR_MS };

// Public Lead Capture Forms, Phase 1 — per IP, the same "genuinely
// unauthenticated entry point" reasoning as SIGNUP_LIMIT/LOGIN_LIMIT
// above (PASSWORD_RESET_REQUEST_LIMIT's own comment). Deliberately
// conservative: this form has no CAPTCHA yet (honeypot + rate limiting
// only — see this phase's own spec), and unlike signup/login this
// endpoint has no account-existence signal to protect, only a write
// (Lead creation) to bound. 10/hour is generous enough for a genuine
// visitor to retry a typo'd submission a few times, tight enough that a
// scripted loop can't meaningfully spam an organization's pipeline.
export const LEAD_CAPTURE_SUBMIT_LIMIT: RateLimitConfig = { scope: "lead-capture-submit", limit: 10, windowMs: HOUR_MS };

// Client Requests / Tickets Phase 2A — Portal request creation, per
// authenticated PortalUser. Same reasoning/ceiling as
// LEAD_CREATE_LIMIT/TASK_CREATE_LIMIT's own identical comment: a real
// client filing support requests one at a time never approaches this,
// a scripted loop is bounded well before it could meaningfully spam an
// organization's queue.
export const CLIENT_REQUEST_CREATE_LIMIT: RateLimitConfig = { scope: "client-request-create", limit: 100, windowMs: HOUR_MS };

// Client Requests / Tickets Phase 2A — adding a message, shared by both
// the Staff and Portal composer actions (each keyed by its own actor's
// user id, so a busy Staff member and a chatty client never share a
// bucket). Same ceiling as COMMENT_CREATE_LIMIT's own identical
// "generous for real back-and-forth, tight against a scripted loop"
// reasoning.
export const CLIENT_REQUEST_MESSAGE_LIMIT: RateLimitConfig = { scope: "client-request-message", limit: 60, windowMs: HOUR_MS };

// CSV Import/Export Phase 1 — bulk data export, per authenticated staff
// user id. Isolated buckets (never share a bucket across entity types,
// same reasoning as every other resource-specific limiter in this file)
// and deliberately much tighter than a read-only per-record download
// like INVOICE_PDF_DOWNLOAD_LIMIT: this is a whole-organization dataset
// leaving the app in one request, not one record — abuse protection
// against a scripted repeated-export loop, not a hard day-to-day limit
// for the OWNER/ADMIN roles this is gated to (see
// src/lib/export/authorization.ts).
export const CLIENT_EXPORT_LIMIT: RateLimitConfig = { scope: "client-export", limit: 20, windowMs: HOUR_MS };
export const LEAD_EXPORT_LIMIT: RateLimitConfig = { scope: "lead-export", limit: 20, windowMs: HOUR_MS };

// Demo Vs Real Workspace Separation — OWNER-only, one-shot (guarded to a
// genuinely empty workspace, see startWithSampleDataAction in
// (dashboard)/actions.ts) sample-data bootstrap action. Per authenticated
// staff user id, same shape as every other per-user limiter above. The
// action's own atomic isDemo-claim + emptiness guard already makes a
// second successful call against the same organization impossible — this
// limiter is pure defense-in-depth against a scripted retry loop, not the
// primary safeguard.
export const START_SAMPLE_DATA_LIMIT: RateLimitConfig = { scope: "start-sample-data", limit: 5, windowMs: HOUR_MS };

// CSV Import Phase 2 — bulk data import, per authenticated staff user id.
// Deliberately its own coarse-grained limit on the EXECUTE step only
// (never reused for LEAD_CREATE_LIMIT/CLIENT_CREATE_LIMIT-style
// per-record limiting — an import batch can legitimately create
// thousands of rows in one execution, which per-record limits were
// never sized for and must never throttle). Tighter than
// CLIENT_EXPORT_LIMIT/LEAD_EXPORT_LIMIT: an import execution can create
// real, permanent data (up to MAX_IMPORT_ROWS rows) rather than only
// reading it out, a meaningfully higher blast radius for the same
// OWNER/ADMIN-gated action.
export const IMPORT_EXECUTE_LIMIT: RateLimitConfig = { scope: "import-execute", limit: 10, windowMs: HOUR_MS };

// Phone Recovery, Slice B2 — per authenticated staff user id. Unlike
// every limiter above, a send here triggers a real, Twilio-billed SMS —
// this is explicitly NOT the primary cost barrier (Twilio Verify's own
// per-project/per-number rate limiting and per-verification pricing are;
// see twilio-verify.ts's own header comment), only defense-in-depth
// against a single authenticated session scripting repeated sends. 5/hour
// is generous for genuine retry (a mistyped number corrected via
// Replace, a first SMS that never arrived) while still bounding a
// scripted loop well short of Twilio's own project-level ceiling.
export const RECOVERY_PHONE_SEND_CODE_LIMIT: RateLimitConfig = {
  scope: "recovery-phone-send-code",
  limit: 5,
  windowMs: HOUR_MS,
};

// Phone Recovery, Slice B2 — per authenticated staff user id, isolated
// bucket from the send limit above (a different action, a different
// abuse shape: brute-forcing a code already sent, not spamming new
// sends). Twilio Verify's own `max_attempts_reached` status is the real,
// load-bearing guard against code brute-forcing — this is app-side
// defense-in-depth only. 10/hour is generous for a few genuine typos
// across more than one legitimately-requested code.
export const RECOVERY_PHONE_VERIFY_CODE_LIMIT: RateLimitConfig = {
  scope: "recovery-phone-verify-code",
  limit: 10,
  windowMs: HOUR_MS,
};

// Pre-Auth Support Widget V1, Slice B — per IP, the same "genuinely
// unauthenticated entry point, no CAPTCHA yet, honeypot + rate limiting
// only" reasoning as LEAD_CAPTURE_SUBMIT_LIMIT's own identical comment
// (that sibling public form is the closest precedent this app has: an
// unauthenticated write with no account-existence signal to protect,
// only a cost — there a Lead row, here an outbound email send — to
// bound). 10/hour is that exact same ceiling, not a new value invented
// for this feature.
//
// Residual risk, documented rather than silently accepted: this reuses
// the repo's existing in-memory, per-serverless-instance limiter (see
// src/lib/rate-limit/store.ts's own documented tradeoff) — it does NOT
// provide an authoritative global ceiling across concurrent Vercel
// instances or across cold starts. A sufficiently distributed or
// persistent abuser can exceed the nominal 10/hour by landing on
// different instances. This is the exact same residual risk every other
// public-facing limiter in this app already carries (login, signup,
// password-reset-request, lead-capture) — not a new or hidden one — and
// is accepted at the same bar for V1, per this feature's own completed
// audit. No CAPTCHA, honeypot-alternative, or distributed rate-limit
// vendor is introduced here; doing so would need separate Product Owner
// approval (a new external vendor), not a decision this limiter's own
// definition should make unilaterally.
export const SUPPORT_MESSAGE_SUBMIT_LIMIT: RateLimitConfig = {
  scope: "support-message-submit",
  limit: 10,
  windowMs: HOUR_MS,
};

// Authenticated Staff Feedback Widget (support + bug reports). Both endpoints
// send a real email on behalf of a signed-in Staff member, so the cost to
// bound is an outbound email, not an account-existence signal. Keyed by the
// server-resolved user id (never a client-supplied value); a second, larger
// per-organization ceiling stops one workspace from fanning a burst out across
// many users. Same documented residual as every in-memory limiter here (see
// SUPPORT_MESSAGE_SUBMIT_LIMIT): per serverless instance, not globally
// authoritative.
export const STAFF_SUPPORT_SUBMIT_LIMIT: RateLimitConfig = {
  scope: "staff-support-submit",
  limit: 5,
  windowMs: HOUR_MS,
};

export const STAFF_BUG_REPORT_SUBMIT_LIMIT: RateLimitConfig = {
  scope: "staff-bug-report-submit",
  limit: 10,
  windowMs: HOUR_MS,
};

export const STAFF_FEEDBACK_ORGANIZATION_LIMIT: RateLimitConfig = {
  scope: "staff-feedback-organization",
  limit: 30,
  windowMs: HOUR_MS,
};
