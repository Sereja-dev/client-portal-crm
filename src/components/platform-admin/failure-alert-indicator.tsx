"use client";

import { useRef } from "react";
import Link from "next/link";
import { AlertTriangleIcon } from "@/components/ui/icons";
import { CARD_SURFACE_CLASSES } from "@/components/ui/surface";
import type { FailureAlertStatus } from "@/lib/platform-admin/queries/failure-alert-status";

/**
 * Platform Admin's own in-app equivalent of NotificationBell
 * (src/components/notifications/notification-bell.tsx) — same
 * dependency-free native <details>/<summary> disclosure, same
 * server-resolved-once-per-request data flowing in as a prop from
 * (platform-admin)/layout.tsx, never a client-side fetch or poll of its
 * own. Deliberately placed in the same header position NotificationBell
 * occupies in the regular dashboard header.
 *
 * Three distinct states, never conflated:
 *  - `status.checked === false`: the check itself failed. Rendered as
 *    its own distinct warning-toned state — never silently hidden, and
 *    never shown as "clear".
 *  - `checked: true, hasFailures: true`: danger-toned, with a numeric
 *    badge (same visual language NotificationBell's own unread-count
 *    badge uses).
 *  - `checked: true, hasFailures: false`: a quiet, unbadged "clear"
 *    state — still clickable, still links to the full Observability
 *    page, just without an alarming visual treatment.
 */
export function FailureAlertIndicator({ status }: { status: FailureAlertStatus }) {
  const detailsRef = useRef<HTMLDetailsElement>(null);

  function close() {
    // Same deferred-close reasoning as NotificationBell's own close():
    // letting the clicked <a>'s own navigation handler run before this
    // <details> collapses, rather than racing it in the same tick.
    setTimeout(() => {
      const details = detailsRef.current;
      if (!details) return;
      details.removeAttribute("open");
      details.querySelector("summary")?.focus();
    }, 0);
  }

  const isUnavailable = !status.checked;
  const hasFailures = status.checked && status.hasFailures;
  const totalCount = status.checked ? status.webhookFailureCount + status.invoiceEmailFailureCount : 0;
  const badgeLabel = totalCount > 99 ? "99+" : String(totalCount);

  const ariaLabel = isUnavailable
    ? "Failure monitoring status unavailable — could not check"
    : hasFailures
      ? `Failure monitoring, ${totalCount} issue${totalCount === 1 ? "" : "s"} need attention`
      : "Failure monitoring, no issues detected";

  const iconColorClass = isUnavailable ? "text-warning" : hasFailures ? "text-danger" : "text-text-secondary";

  return (
    <details
      ref={detailsRef}
      className="group relative"
      onKeyDown={(event) => {
        if (event.key === "Escape") close();
      }}
    >
      <summary
        className="text-text-secondary focus-visible:ring-focus-ring relative flex cursor-pointer list-none items-center justify-center rounded-md p-2 transition-colors hover:bg-[var(--hover)] focus:outline-none focus-visible:ring-2 focus-visible:ring-offset-2 [&::-webkit-details-marker]:hidden"
        aria-label={ariaLabel}
      >
        <AlertTriangleIcon className={`h-5 w-5 ${iconColorClass}`} />
        {hasFailures && (
          <span
            aria-hidden="true"
            className="border-surface absolute -top-0.5 -right-0.5 flex h-4 min-w-4 items-center justify-center rounded-full border bg-danger-button px-1 text-[10px] leading-none font-semibold text-white"
          >
            {badgeLabel}
          </span>
        )}
        {isUnavailable && (
          // Unlike the danger badge above, there is no dedicated
          // solid-fill-safe "warning button" color token in this
          // codebase (only --danger-button was built and contrast-
          // checked for white-on-fill text — see NotificationBell's own
          // comment on why that distinction matters). An unfilled ring
          // in the existing --warning color avoids inventing an
          // unverified color combination; the icon's own color change
          // plus the aria-label carry the actual meaning either way.
          <span
            aria-hidden="true"
            className="border-warning absolute -top-0.5 -right-0.5 h-3 w-3 rounded-full border-2 bg-transparent"
          />
        )}
      </summary>
      <div className={`absolute right-0 z-20 mt-2 w-72 max-w-[calc(100vw-2rem)] p-4 shadow-lg ${CARD_SURFACE_CLASSES}`}>
        <FailureAlertSummary status={status} onNavigate={close} />
      </div>
    </details>
  );
}

function FailureAlertSummary({ status, onNavigate }: { status: FailureAlertStatus; onNavigate: () => void }) {
  if (!status.checked) {
    return (
      <div className="space-y-2">
        <p className="text-text-primary text-sm font-semibold">Failure monitoring status unavailable</p>
        <p className="text-text-secondary text-sm">
          The check itself could not run — this does not mean everything is fine, only that it was not confirmed.
          Reload this page, or open Observability directly to check manually.
        </p>
        <ObservabilityLink onNavigate={onNavigate} />
      </div>
    );
  }

  if (!status.hasFailures) {
    return (
      <div className="space-y-2">
        <p className="text-text-primary text-sm font-semibold">No billing webhook or invoice email issues</p>
        <p className="text-text-secondary text-sm">
          Checked at {new Date(status.generatedAt).toLocaleString()}. Covers the last 7 days.
        </p>
        <ObservabilityLink onNavigate={onNavigate} />
      </div>
    );
  }

  return (
    <div className="space-y-2">
      <p className="text-text-primary text-sm font-semibold">Unresolved failures detected</p>
      <ul className="text-text-secondary space-y-1 text-sm">
        {status.webhookFailureCount > 0 && (
          <li>
            <span className="text-text-primary font-medium tabular-nums">{status.webhookFailureCount}</span> billing
            webhook failure{status.webhookFailureCount === 1 ? "" : "s"}
          </li>
        )}
        {status.invoiceEmailFailureCount > 0 && (
          <li>
            <span className="text-text-primary font-medium tabular-nums">{status.invoiceEmailFailureCount}</span>{" "}
            invoice email failure/unknown-outcome event{status.invoiceEmailFailureCount === 1 ? "" : "s"}
          </li>
        )}
      </ul>
      <p className="text-text-muted text-xs">
        Last 7 days, checked at {new Date(status.generatedAt).toLocaleString()}.
      </p>
      <ObservabilityLink onNavigate={onNavigate} emphasize />
    </div>
  );
}

function ObservabilityLink({ onNavigate, emphasize = false }: { onNavigate: () => void; emphasize?: boolean }) {
  return (
    <Link
      href="/platform-admin/observability"
      onClick={onNavigate}
      className={`focus-visible:ring-focus-ring block rounded text-sm font-medium transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-offset-2 ${
        emphasize ? "text-danger hover:text-danger" : "text-text-secondary hover:text-text-primary"
      }`}
    >
      View details in Observability →
    </Link>
  );
}
