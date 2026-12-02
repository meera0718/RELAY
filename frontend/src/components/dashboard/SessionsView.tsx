"use client";

import { useState } from "react";
import {
  AlertTriangle,
  Camera,
  Clock,
  Eye,
  Laptop,
  Monitor,
  RotateCcw,
  Search,
  X,
} from "lucide-react";
import { DemoNotice, EmptyState, StatusBadge } from "./StatusPrimitives";
import type { Session, SessionStatus, Snapshot, Workspace } from "./types";

type SessionStatusFilter = "all" | SessionStatus;
type SessionSortOrder = "recent" | "readiness" | "tabs";

const STATUS_FILTERS: readonly { id: SessionStatusFilter; label: string }[] = [
  { id: "all", label: "All" },
  { id: "active", label: "Active" },
  { id: "interrupted", label: "Interrupted" },
  { id: "recoverable", label: "Recoverable" },
  { id: "restored", label: "Restored" },
  { id: "idle", label: "Idle" },
];

function formatUtcTimestamp(isoString: string | null): string {
  if (!isoString) {
    return "Not captured";
  }
  const parsed = new Date(isoString);
  if (Number.isNaN(parsed.getTime())) {
    return isoString;
  }
  return `${parsed.toISOString().slice(11, 16)} UTC`;
}

export interface SessionsViewProps {
  workspace: Workspace;
  sessions: Session[];
  snapshots: Snapshot[];
  isLiveMode?: boolean;
  globalSearchQuery?: string;
  onInspectSession: (sessionId: string) => void;
  onRestoreSession: (sessionId: string, snapshotId?: string) => void;
  onCaptureSession?: (sessionId: string) => void;
  onClearGlobalSearch?: () => void;
}

export function SessionsView({
  workspace,
  sessions,
  snapshots,
  isLiveMode = false,
  globalSearchQuery = "",
  onInspectSession,
  onRestoreSession,
  onCaptureSession,
  onClearGlobalSearch,
}: SessionsViewProps) {
  const [localSearch, setLocalSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState<SessionStatusFilter>("all");
  const [sortOrder, setSortOrder] = useState<SessionSortOrder>("recent");

  const activeCount = sessions.filter((s) => s.status === "active").length;
  const interruptedCount = sessions.filter(
    (s) => s.status === "interrupted",
  ).length;
  const recoverableCount = sessions.filter((s) => s.isRecoverable).length;
  const idleOrRestoredCount = sessions.filter(
    (s) => s.status === "idle" || s.status === "restored",
  ).length;

  const combinedQuery = (localSearch || globalSearchQuery).trim().toLowerCase();

  const filteredSessions = [...sessions]
    .filter((session) => {
      if (statusFilter !== "all" && session.status !== statusFilter) {
        return false;
      }
      if (!combinedQuery) {
        return true;
      }
      const haystack = [
        session.name,
        session.applicationLabel,
        session.domainLabel,
        session.category,
        session.deviceLabel,
        session.browserLabel,
        session.interruptionReason ?? "",
      ]
        .join(" ")
        .toLowerCase();
      return haystack.includes(combinedQuery);
    })
    .sort((a, b) => {
      if (sortOrder === "readiness") {
        return b.recoveryReadinessPercent - a.recoveryReadinessPercent;
      }
      if (sortOrder === "tabs") {
        return b.tabCount - a.tabCount;
      }
      return Date.parse(b.lastActivityAt) - Date.parse(a.lastActivityAt);
    });

  const handleResetFilters = () => {
    setLocalSearch("");
    setStatusFilter("all");
    setSortOrder("recent");
    if (globalSearchQuery && onClearGlobalSearch) {
      onClearGlobalSearch();
    }
  };

  return (
    <div className="space-y-6">
      {/* Screen Header */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-foreground sm:text-2xl">
            Sessions
          </h1>
          <p className="mt-1 text-sm text-muted">
            Monitor active, idle, and interrupted browser workflows in{" "}
            <span className="font-medium text-foreground-secondary">
              {workspace.name}
            </span>
            .
          </p>
        </div>
        {!isLiveMode ? <DemoNotice compact /> : null}
      </div>

      {/* Session summary metrics */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <div className="rounded-xl border border-border bg-surface p-4 shadow-card">
          <span className="text-xs text-muted">Active</span>
          <p className="mt-1.5 font-mono text-2xl font-semibold tabular-nums text-foreground">
            {activeCount}
          </p>
        </div>
        <div className="rounded-xl border border-border bg-surface p-4 shadow-card">
          <span className="text-xs text-muted">Interrupted</span>
          <p className="mt-1.5 font-mono text-2xl font-semibold tabular-nums text-error">
            {interruptedCount}
          </p>
        </div>
        <div className="rounded-xl border border-border bg-surface p-4 shadow-card">
          <span className="text-xs text-muted">Recoverable</span>
          <p className="mt-1.5 font-mono text-2xl font-semibold tabular-nums text-foreground">
            {recoverableCount}
          </p>
        </div>
        <div className="rounded-xl border border-border bg-surface p-4 shadow-card">
          <span className="text-xs text-muted">Idle &amp; Restored</span>
          <p className="mt-1.5 font-mono text-2xl font-semibold tabular-nums text-foreground">
            {idleOrRestoredCount}
          </p>
        </div>
      </div>

      {/* Filter & search toolbar */}
      <div className="flex flex-col gap-3 rounded-xl border border-border bg-surface p-4 shadow-card">
        <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
          <div className="relative flex-1 lg:max-w-sm">
            <label htmlFor="sessions-local-search" className="sr-only">
              Filter sessions by name, app, domain, or device
            </label>
            <Search
              size={15}
              strokeWidth={1.8}
              aria-hidden="true"
              className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted"
            />
            <input
              id="sessions-local-search"
              type="search"
              value={localSearch}
              onChange={(event) => setLocalSearch(event.target.value)}
              placeholder="Filter sessions by app, domain, or device..."
              className="min-h-10 w-full rounded-lg border border-border bg-background-secondary pl-9 pr-8 text-base text-foreground placeholder:text-muted md:text-sm"
            />
            {localSearch ? (
              <button
                type="button"
                onClick={() => setLocalSearch("")}
                aria-label="Clear session filter"
                className="absolute right-1.5 top-1/2 inline-flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded text-muted hover:bg-surface-hover hover:text-foreground"
              >
                <X size={14} strokeWidth={2} aria-hidden="true" />
              </button>
            ) : null}
          </div>

          <div className="flex items-center gap-2">
            <label
              htmlFor="sessions-sort-select"
              className="shrink-0 text-xs font-medium text-muted"
            >
              Sort by
            </label>
            <select
              id="sessions-sort-select"
              value={sortOrder}
              onChange={(event) =>
                setSortOrder(event.target.value as SessionSortOrder)
              }
              className="min-h-10 rounded-lg border border-border bg-background-secondary px-3 text-xs font-medium text-foreground"
            >
              <option value="recent">Most recent activity</option>
              <option value="readiness">Highest readiness</option>
              <option value="tabs">Most open tabs</option>
            </select>
          </div>
        </div>

        <div
          role="group"
          aria-label="Filter sessions by status"
          className="flex flex-wrap gap-2"
        >
          {STATUS_FILTERS.map((filter) => {
            const active = statusFilter === filter.id;
            const count =
              filter.id === "all"
                ? sessions.length
                : sessions.filter((s) => s.status === filter.id).length;
            return (
              <button
                key={filter.id}
                type="button"
                onClick={() => setStatusFilter(filter.id)}
                aria-pressed={active}
                className={`inline-flex min-h-9 items-center gap-1.5 rounded-lg border px-3 text-xs font-medium transition-colors ${
                  active
                    ? "border-accent/40 bg-accent/12 text-foreground"
                    : "border-border bg-background-secondary text-muted hover:bg-surface-hover hover:text-foreground"
                }`}
              >
                <span>{filter.label}</span>
                <span className="font-mono text-[11px] tabular-nums opacity-80">
                  {count}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Sessions list */}
      {filteredSessions.length === 0 ? (
        <EmptyState
          title={
            sessions.length === 0
              ? "No sessions in this workspace"
              : "No sessions match your filters"
          }
          description={
            sessions.length === 0
              ? "Sessions captured in this workspace will appear here."
              : "Try adjusting the status filter or clearing your search query."
          }
          icon={<Monitor size={20} strokeWidth={1.75} aria-hidden="true" />}
          action={
            sessions.length > 0 ? (
              <button
                type="button"
                onClick={handleResetFilters}
                className="inline-flex min-h-10 items-center rounded-lg border border-border-strong bg-surface px-3.5 text-xs font-medium text-foreground hover:bg-surface-hover"
              >
                Reset filters
              </button>
            ) : null
          }
        />
      ) : (
        <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
          {filteredSessions.map((session) => {
            const sessionSnapshots = snapshots.filter(
              (snap) => snap.sessionId === session.id,
            );
            const canRecover =
              session.isRecoverable && Boolean(session.latestSnapshotId);

            return (
              <article
                key={session.id}
                className={`flex flex-col justify-between rounded-xl border bg-surface p-5 shadow-card transition-colors ${
                  session.status === "interrupted"
                    ? "border-error/35"
                    : "border-border hover:border-border-strong"
                }`}
              >
                <div className="space-y-3">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <h2 className="truncate text-base font-semibold text-foreground">
                          {session.name}
                        </h2>
                        <span className="rounded border border-border bg-background-secondary px-1.5 py-0.5 text-[11px] font-medium capitalize text-muted">
                          {session.category}
                        </span>
                      </div>
                      <p className="mt-0.5 truncate text-xs text-muted">
                        {session.applicationLabel} ·{" "}
                        <span className="font-mono">{session.domainLabel}</span>
                      </p>
                    </div>

                    <StatusBadge status={session.status} />
                  </div>

                  {session.interruptionReason ? (
                    <div className="flex items-start gap-2 rounded-lg border border-error/25 bg-error/10 p-3 text-xs text-error">
                      <AlertTriangle
                        size={15}
                        strokeWidth={2}
                        aria-hidden="true"
                        className="mt-0.5 shrink-0"
                      />
                      <p>{session.interruptionReason}</p>
                    </div>
                  ) : null}

                  <dl className="grid grid-cols-2 gap-3 rounded-lg border border-divider bg-background-secondary/50 p-3 text-xs sm:grid-cols-3">
                    <div>
                      <dt className="text-muted">Device &amp; Browser</dt>
                      <dd className="mt-0.5 flex items-center gap-1 font-medium text-foreground">
                        <Laptop
                          size={12}
                          strokeWidth={1.8}
                          aria-hidden="true"
                          className="shrink-0 text-muted"
                        />
                        <span className="truncate">{session.deviceLabel}</span>
                      </dd>
                    </div>
                    <div>
                      <dt className="text-muted">Context Scope</dt>
                      <dd className="mt-0.5 font-mono tabular-nums text-foreground">
                        {session.tabCount} tabs · {session.formDraftCount} drafts
                      </dd>
                    </div>
                    <div>
                      <dt className="text-muted">Readiness</dt>
                      <dd className="mt-0.5 font-mono tabular-nums text-foreground">
                        {session.recoveryReadinessPercent}% ·{" "}
                        {sessionSnapshots.length} snapshots
                      </dd>
                    </div>
                    <div>
                      <dt className="text-muted">Last Activity</dt>
                      <dd className="mt-0.5 flex items-center gap-1 font-mono tabular-nums text-foreground-secondary">
                        <Clock size={12} strokeWidth={1.8} aria-hidden="true" />
                        <span>{formatUtcTimestamp(session.lastActivityAt)}</span>
                      </dd>
                    </div>
                    <div>
                      <dt className="text-muted">Last Capture</dt>
                      <dd className="mt-0.5 font-mono tabular-nums text-foreground-secondary">
                        {formatUtcTimestamp(session.capturedAt)}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-muted">Scroll State</dt>
                      <dd className="mt-0.5 text-foreground-secondary">
                        {session.scrollRestorable ? "Preserved" : "Not saved"}
                      </dd>
                    </div>
                  </dl>
                </div>

                <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-divider pt-3">
                  <span className="font-mono text-[11px] text-muted">
                    {session.browserLabel}
                  </span>

                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => onInspectSession(session.id)}
                      className="inline-flex min-h-10 items-center gap-1.5 rounded-lg border border-border bg-background-secondary px-3 text-xs font-medium text-foreground-secondary transition-colors hover:border-border-strong hover:bg-surface-hover hover:text-foreground lg:min-h-9"
                    >
                      <Eye size={13} strokeWidth={1.85} aria-hidden="true" />
                      <span>Inspect</span>
                    </button>

                    {onCaptureSession ? (
                      <button
                        type="button"
                        onClick={() => onCaptureSession(session.id)}
                        className="inline-flex min-h-10 items-center gap-1.5 rounded-lg border border-border-strong bg-surface px-3 text-xs font-medium text-foreground transition-colors hover:bg-surface-hover lg:min-h-9"
                      >
                        <Camera
                          size={13}
                          strokeWidth={1.85}
                          aria-hidden="true"
                        />
                        <span>Capture</span>
                      </button>
                    ) : null}

                    <button
                      type="button"
                      onClick={() =>
                        onRestoreSession(session.id, session.latestSnapshotId)
                      }
                      disabled={!canRecover}
                      title={
                        canRecover
                          ? `Recover ${session.name} in demo state`
                          : "No recoverable checkpoint available"
                      }
                      className="inline-flex min-h-10 items-center gap-1.5 rounded-lg bg-accent-solid px-3 text-xs font-medium text-accent-foreground transition-colors hover:bg-accent-hover disabled:cursor-not-allowed disabled:opacity-45 lg:min-h-9"
                    >
                      <RotateCcw
                        size={13}
                        strokeWidth={1.9}
                        aria-hidden="true"
                      />
                      <span>
                        {session.status === "interrupted"
                          ? "Recover Session"
                          : "Restore"}
                      </span>
                    </button>
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
}
