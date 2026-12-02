"use client";

import { useState } from "react";
import {
  AlertTriangle,
  Clock,
  Eye,
  History,
  RotateCcw,
  Search,
  ShieldCheck,
  X,
} from "lucide-react";
import type { RecoveryIntelligenceReport } from "../../../../features/time-travel-recovery/types.js";
import type { LiveConflictDto } from "@/lib/relayApi";
import { RecoveryIntelligencePanel } from "./LiveOperationsPanels";
import { DemoNotice, EmptyState, StatusBadge } from "./StatusPrimitives";
import type {
  DashboardMetrics,
  RecoveryPoint,
  RecoveryPriority,
  Session,
  Snapshot,
  StatusBadgeValue,
  SyncActivity,
  Workspace,
} from "./types";

type PriorityFilter = "all" | RecoveryPriority;

const PRIORITY_FILTERS: readonly { id: PriorityFilter; label: string }[] = [
  { id: "all", label: "All priorities" },
  { id: "critical", label: "Critical" },
  { id: "warning", label: "Attention" },
  { id: "healthy", label: "Healthy" },
  { id: "informational", label: "Info" },
];

const PRIORITY_RANK: Record<RecoveryPriority, number> = {
  critical: 0,
  warning: 1,
  healthy: 2,
  informational: 3,
};

function formatUtcTimestamp(isoString: string): string {
  const parsed = new Date(isoString);
  if (Number.isNaN(parsed.getTime())) {
    return isoString;
  }
  return `${parsed.toISOString().slice(0, 16).replace("T", " ")} UTC`;
}

export interface RecoveryViewProps {
  workspace: Workspace;
  metrics: DashboardMetrics;
  recoveryPoints: RecoveryPoint[];
  sessions: Session[];
  snapshots: Snapshot[];
  activities: SyncActivity[];
  globalSearchQuery?: string;
  isLiveMode?: boolean;
  intelligence?: RecoveryIntelligenceReport | null;
  conflicts?: LiveConflictDto[];
  isResolvingConflictId?: string | null;
  onResolveConflict?: (
    conflict: LiveConflictDto,
    strategy: "keep_local" | "keep_remote" | "keep_both" | "dismissed",
  ) => void;
  onInspectRecoveryPoint: (recoveryPoint: RecoveryPoint) => void;
  onRestoreRecoveryPoint: (recoveryPoint: RecoveryPoint) => void;
  onInspectSession: (sessionId: string) => void;
  onRestoreSession: (sessionId: string, snapshotId?: string) => void;
  onClearGlobalSearch?: () => void;
}

export function RecoveryView({
  workspace,
  metrics,
  recoveryPoints,
  sessions,
  snapshots,
  activities,
  globalSearchQuery = "",
  isLiveMode = false,
  intelligence = null,
  conflicts = [],
  isResolvingConflictId = null,
  onResolveConflict,
  onInspectRecoveryPoint,
  onRestoreRecoveryPoint,
  onInspectSession,
  onRestoreSession,
  onClearGlobalSearch,
}: RecoveryViewProps) {
  const [localSearch, setLocalSearch] = useState("");
  const [priorityFilter, setPriorityFilter] = useState<PriorityFilter>("all");

  const sessionsById = new Map(sessions.map((item) => [item.id, item]));
  const snapshotsById = new Map(snapshots.map((item) => [item.id, item]));

  const readinessStatus: StatusBadgeValue =
    metrics.recoveryHealthPercent >= 90
      ? "healthy"
      : metrics.recoveryHealthPercent >= 70
        ? "warning"
        : "critical";

  const urgentSessions = sessions.filter(
    (s) => s.status === "interrupted" || s.status === "recoverable",
  );

  const combinedQuery = (localSearch || globalSearchQuery).trim().toLowerCase();

  const filteredRecoveryPoints = [...recoveryPoints]
    .filter((point) => {
      if (priorityFilter !== "all" && point.priority !== priorityFilter) {
        return false;
      }
      if (!combinedQuery) {
        return true;
      }
      const session = sessionsById.get(point.sessionId);
      const snapshot = snapshotsById.get(point.snapshotId);
      const haystack = [
        point.title,
        point.description,
        point.priority,
        session?.name ?? "",
        snapshot?.name ?? "",
        snapshot?.checksum ?? "",
      ]
        .join(" ")
        .toLowerCase();
      return haystack.includes(combinedQuery);
    })
    .sort((a, b) => {
      const rankDiff = PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority];
      if (rankDiff !== 0) {
        return rankDiff;
      }
      return Date.parse(b.createdAt) - Date.parse(a.createdAt);
    });

  const auditHistory = [...activities]
    .filter(
      (item) => item.category === "restore" || item.category === "recovery",
    )
    .sort((a, b) => Date.parse(b.timestamp) - Date.parse(a.timestamp));

  const handleResetFilters = () => {
    setLocalSearch("");
    setPriorityFilter("all");
    if (globalSearchQuery && onClearGlobalSearch) {
      onClearGlobalSearch();
    }
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-foreground sm:text-2xl">
            Recovery Centre
          </h1>
          <p className="mt-1 text-sm text-muted">
            Triage interrupted workflows, verify restore points, and inspect
            recovery history in{" "}
            <span className="font-medium text-foreground-secondary">
              {workspace.name}
            </span>
            .
          </p>
        </div>
        {!isLiveMode ? <DemoNotice compact /> : null}
      </div>

      {intelligence || conflicts.length > 0 ? (
        <RecoveryIntelligencePanel
          intelligence={intelligence}
          conflicts={conflicts}
          isResolvingConflictId={isResolvingConflictId}
          onRestoreRecommended={(snapshotId) => {
            onInspectRecoveryPoint({
              id: `intel-${snapshotId}`,
              workspaceId: workspace.id,
              sessionId: sessions[0]?.id ?? "",
              snapshotId,
              title: "Recommended Recovery Point",
              description: "",
              createdAt: new Date().toISOString(),
              priority: "healthy",
              readinessPercent: intelligence?.recommendedCandidate?.readinessPercent ?? 100,
              status: "available",
              isRecommended: true,
            });
          }}
          onResolveConflict={
            onResolveConflict ?? (() => {})
          }
        />
      ) : null}

      {/* Readiness & priority overview */}
      <section
        aria-label="Recovery readiness overview"
        className="rounded-xl border border-border bg-surface p-5 shadow-card"
      >
        <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
          <div className="flex items-start gap-3">
            <span
              aria-hidden="true"
              className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-border bg-background-secondary text-accent"
            >
              <ShieldCheck size={22} strokeWidth={1.85} />
            </span>
            <div>
              <div className="flex flex-wrap items-center gap-2.5">
                <span className="font-mono text-2xl font-semibold tabular-nums text-foreground">
                  {metrics.recoveryHealthPercent}%
                </span>
                <StatusBadge
                  status={readinessStatus}
                  label={
                    readinessStatus === "healthy"
                      ? "Workspace Recoverable"
                      : readinessStatus === "warning"
                        ? "Attention Required"
                        : "Recovery Degraded"
                  }
                />
              </div>
              <p className="mt-1 text-xs text-muted">
                {urgentSessions.length > 0
                  ? `${urgentSessions.length} session(s) need recovery review across ${recoveryPoints.length} available restore point(s).`
                  : `All ${recoveryPoints.length} restore point(s) verified in local demo memory.`}
              </p>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            {(["critical", "warning", "healthy", "informational"] as const).map(
              (priority) => {
                const count = recoveryPoints.filter(
                  (rp) => rp.priority === priority,
                ).length;
                return (
                  <div
                    key={priority}
                    className="rounded-lg border border-divider bg-background-secondary/60 px-3 py-2"
                  >
                    <StatusBadge status={priority} size="sm" />
                    <p className="mt-1 font-mono text-lg font-semibold tabular-nums text-foreground">
                      {count}
                    </p>
                  </div>
                );
              },
            )}
          </div>
        </div>

        <div
          role="progressbar"
          aria-label="Workspace recovery readiness"
          aria-valuenow={metrics.recoveryHealthPercent}
          aria-valuemin={0}
          aria-valuemax={100}
          className="mt-4 h-2 w-full overflow-hidden rounded-full bg-background-secondary"
        >
          <div
            className={`h-full rounded-full transition-[width] duration-300 motion-reduce:transition-none ${
              readinessStatus === "healthy"
                ? "bg-success"
                : readinessStatus === "warning"
                  ? "bg-warning"
                  : "bg-error"
            }`}
            style={{
              width: `${Math.max(0, Math.min(100, metrics.recoveryHealthPercent))}%`,
            }}
          />
        </div>
      </section>

      {/* Interrupted workflows triage queue */}
      <section aria-labelledby="interrupted-triage-heading" className="space-y-3">
        <div className="flex items-center justify-between">
          <h2
            id="interrupted-triage-heading"
            className="text-base font-semibold text-foreground"
          >
            Interrupted &amp; Recoverable Workflows
          </h2>
          <span className="font-mono text-xs text-muted">
            {urgentSessions.length} flagged
          </span>
        </div>

        {urgentSessions.length === 0 ? (
          <EmptyState
            compact
            title="No interrupted workflows"
            description="All sessions in this workspace are running normally with no pending crash or timeout triage."
            icon={
              <ShieldCheck size={19} strokeWidth={1.75} aria-hidden="true" />
            }
          />
        ) : (
          <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
            {urgentSessions.map((session) => {
              const linkedSnapshot = session.latestSnapshotId
                ? snapshotsById.get(session.latestSnapshotId)
                : undefined;

              return (
                <article
                  key={session.id}
                  className="flex flex-col justify-between rounded-xl border border-error/30 bg-surface p-4 shadow-card"
                >
                  <div className="space-y-2">
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div>
                        <h3 className="text-sm font-semibold text-foreground">
                          {session.name}
                        </h3>
                        <p className="text-xs text-muted">
                          {session.applicationLabel} · {session.deviceLabel}
                        </p>
                      </div>
                      <StatusBadge status={session.status} size="sm" />
                    </div>

                    {session.interruptionReason ? (
                      <div className="flex items-start gap-2 rounded-lg border border-error/25 bg-error/10 p-2.5 text-xs text-error">
                        <AlertTriangle
                          size={14}
                          aria-hidden="true"
                          className="mt-0.5 shrink-0"
                        />
                        <span>{session.interruptionReason}</span>
                      </div>
                    ) : null}

                    <p className="text-xs text-muted">
                      {linkedSnapshot
                        ? `Latest restore point: ${linkedSnapshot.name} (${linkedSnapshot.tabCount} tabs, ${linkedSnapshot.formDraftCount} form drafts)`
                        : "No linked snapshot found for this session."}
                    </p>
                  </div>

                  <div className="mt-3 flex flex-wrap items-center justify-end gap-2 border-t border-divider pt-3">
                    <button
                      type="button"
                      onClick={() => onInspectSession(session.id)}
                      className="inline-flex min-h-9 items-center gap-1.5 rounded-lg border border-border bg-background-secondary px-3 text-xs font-medium text-foreground-secondary hover:border-border-strong hover:bg-surface-hover hover:text-foreground"
                    >
                      <Eye size={13} aria-hidden="true" />
                      <span>Inspect Session</span>
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        onRestoreSession(session.id, session.latestSnapshotId)
                      }
                      disabled={!linkedSnapshot}
                      className="inline-flex min-h-9 items-center gap-1.5 rounded-lg bg-accent-solid px-3 text-xs font-medium text-accent-foreground hover:bg-accent-hover disabled:opacity-45"
                    >
                      <RotateCcw size={13} aria-hidden="true" />
                      <span>Recover Workflow</span>
                    </button>
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </section>

      {/* Full restore-point catalog */}
      <section aria-labelledby="restore-catalog-heading" className="space-y-3">
        <div className="flex flex-col gap-3 rounded-xl border border-border bg-surface p-4 shadow-card">
          <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
            <div>
              <h2
                id="restore-catalog-heading"
                className="text-base font-semibold text-foreground"
              >
                Restore Point Catalog
              </h2>
              <p className="text-xs text-muted">
                All workspace recovery points ordered by operational priority
              </p>
            </div>

            <div className="relative w-full lg:max-w-xs">
              <label htmlFor="recovery-local-search" className="sr-only">
                Search restore points by title, session, or checksum
              </label>
              <Search
                size={15}
                strokeWidth={1.8}
                aria-hidden="true"
                className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted"
              />
              <input
                id="recovery-local-search"
                type="search"
                value={localSearch}
                onChange={(event) => setLocalSearch(event.target.value)}
                placeholder="Search restore points..."
                className="min-h-10 w-full rounded-lg border border-border bg-background-secondary pl-9 pr-8 text-base text-foreground placeholder:text-muted md:text-sm"
              />
              {localSearch ? (
                <button
                  type="button"
                  onClick={() => setLocalSearch("")}
                  aria-label="Clear restore point search"
                  className="absolute right-1.5 top-1/2 inline-flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded text-muted hover:bg-surface-hover hover:text-foreground"
                >
                  <X size={14} aria-hidden="true" />
                </button>
              ) : null}
            </div>
          </div>

          <div
            role="group"
            aria-label="Filter restore points by priority"
            className="flex flex-wrap gap-2"
          >
            {PRIORITY_FILTERS.map((filter) => {
              const active = priorityFilter === filter.id;
              return (
                <button
                  key={filter.id}
                  type="button"
                  onClick={() => setPriorityFilter(filter.id)}
                  aria-pressed={active}
                  className={`inline-flex min-h-9 items-center rounded-lg border px-3 text-xs font-medium transition-colors ${
                    active
                      ? "border-accent/40 bg-accent/12 text-foreground"
                      : "border-border bg-background-secondary text-muted hover:bg-surface-hover hover:text-foreground"
                  }`}
                >
                  {filter.label}
                </button>
              );
            })}
          </div>
        </div>

        {filteredRecoveryPoints.length === 0 ? (
          <EmptyState
            title={
              recoveryPoints.length === 0
                ? "No recovery points in this workspace"
                : "No recovery points match your filters"
            }
            description={
              recoveryPoints.length === 0
                ? "Capture a snapshot to generate a verified restore point."
                : "Reset priority filters or search terms to browse all restore points."
            }
            icon={<RotateCcw size={20} strokeWidth={1.75} aria-hidden="true" />}
            action={
              recoveryPoints.length > 0 ? (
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
          <ul className="space-y-3">
            {filteredRecoveryPoints.map((point) => {
              const session = sessionsById.get(point.sessionId);
              const snapshot = snapshotsById.get(point.snapshotId);
              const canRestore = point.status !== "expired";

              return (
                <li
                  key={point.id}
                  className="flex flex-col gap-3 rounded-xl border border-border bg-surface p-4 shadow-card lg:flex-row lg:items-center lg:justify-between"
                >
                  <div className="min-w-0 flex-1 space-y-1.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-semibold text-foreground">
                        {point.title}
                      </span>
                      <StatusBadge status={point.priority} size="sm" />
                      <StatusBadge status={point.status} size="sm" />
                      {point.isRecommended ? (
                        <span className="rounded-full border border-accent/30 bg-accent/10 px-2 py-0.5 text-[11px] font-medium text-accent">
                          Recommended
                        </span>
                      ) : null}
                    </div>

                    <p className="text-xs leading-relaxed text-muted">
                      {point.description}
                    </p>

                    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-muted">
                      <span>
                        Session:{" "}
                        <span className="font-medium text-foreground-secondary">
                          {session?.name ?? point.sessionId}
                        </span>
                      </span>
                      <span>
                        Snapshot:{" "}
                        <span className="font-medium text-foreground-secondary">
                          {snapshot?.name ?? point.snapshotId}
                        </span>
                      </span>
                      <span className="inline-flex items-center gap-1 font-mono tabular-nums">
                        <Clock size={11} aria-hidden="true" />
                        <span>{formatUtcTimestamp(point.createdAt)}</span>
                      </span>
                      <span className="font-mono tabular-nums text-foreground-secondary">
                        {point.readinessPercent}% intact
                      </span>
                    </div>
                  </div>

                  <div className="flex shrink-0 items-center gap-2">
                    <button
                      type="button"
                      onClick={() => onInspectRecoveryPoint(point)}
                      className="inline-flex min-h-10 items-center gap-1.5 rounded-lg border border-border bg-background-secondary px-3 text-xs font-medium text-foreground-secondary hover:border-border-strong hover:bg-surface-hover hover:text-foreground lg:min-h-9"
                    >
                      <Eye size={13} aria-hidden="true" />
                      <span>Inspect</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => onRestoreRecoveryPoint(point)}
                      disabled={!canRestore}
                      className="inline-flex min-h-10 items-center gap-1.5 rounded-lg bg-accent-solid px-3 text-xs font-medium text-accent-foreground hover:bg-accent-hover disabled:opacity-45 lg:min-h-9"
                    >
                      <RotateCcw size={13} aria-hidden="true" />
                      <span>Restore</span>
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      {/* Recovery & restore audit history */}
      <section
        aria-labelledby="recovery-audit-heading"
        className="rounded-xl border border-border bg-surface p-5 shadow-card"
      >
        <div className="mb-3 flex items-center justify-between border-b border-divider pb-3">
          <div>
            <h2
              id="recovery-audit-heading"
              className="text-base font-semibold text-foreground"
            >
              Recovery &amp; Restore History
            </h2>
            <p className="text-xs text-muted">
              Recorded recovery guardrails and simulated restorations in this
              workspace
            </p>
          </div>
          <History size={16} aria-hidden="true" className="text-muted" />
        </div>

        {auditHistory.length === 0 ? (
          <EmptyState
            compact
            title="No recovery history yet"
            description="Restorations and pre-crash guard events for this workspace will appear here."
            icon={<History size={18} strokeWidth={1.75} aria-hidden="true" />}
          />
        ) : (
          <ul className="divide-y divide-divider">
            {auditHistory.map((entry) => {
              const session = entry.sessionId
                ? sessionsById.get(entry.sessionId)
                : undefined;
              return (
                <li
                  key={entry.id}
                  className="flex flex-col gap-2 py-3 first:pt-0 last:pb-0 sm:flex-row sm:items-center sm:justify-between"
                >
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-xs font-semibold text-foreground">
                        {entry.title}
                      </span>
                      <StatusBadge status={entry.status} size="sm" />
                      {session ? (
                        <span className="text-[11px] text-muted">
                          {session.name}
                        </span>
                      ) : null}
                    </div>
                    <p className="mt-0.5 text-xs text-muted">
                      {entry.description}
                    </p>
                  </div>

                  <time
                    dateTime={entry.timestamp}
                    className="shrink-0 font-mono text-[11px] tabular-nums text-muted"
                  >
                    {formatUtcTimestamp(entry.timestamp)}
                  </time>
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </div>
  );
}
