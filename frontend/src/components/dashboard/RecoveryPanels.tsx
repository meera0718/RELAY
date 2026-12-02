import {
  ArrowRight,
  Clock,
  Eye,
  RotateCcw,
  ShieldCheck,
} from "lucide-react";
import { EmptyState, StatusBadge } from "./StatusPrimitives";
import type {
  DashboardMetrics,
  RecoveryPoint,
  RecoveryPriority,
  Session,
  StatusBadgeValue,
} from "./types";

const PRIORITY_RANK: Record<RecoveryPriority, number> = {
  critical: 0,
  warning: 1,
  healthy: 2,
  informational: 3,
};

function formatShortUtc(isoString: string): string {
  const parsed = new Date(isoString);
  if (Number.isNaN(parsed.getTime())) {
    return isoString;
  }
  return `${parsed.toISOString().slice(11, 16)} UTC`;
}

export interface RecoveryPanelsProps {
  metrics: DashboardMetrics;
  recoveryPoints: RecoveryPoint[];
  sessions: Session[];
  onInspectRecoveryPoint: (recoveryPoint: RecoveryPoint) => void;
  onRestoreRecoveryPoint: (recoveryPoint: RecoveryPoint) => void;
  onOpenRecoveryCenter: () => void;
}

export function RecoveryPanels({
  metrics,
  recoveryPoints,
  sessions,
  onInspectRecoveryPoint,
  onRestoreRecoveryPoint,
  onOpenRecoveryCenter,
}: RecoveryPanelsProps) {
  const sessionsById = new Map(sessions.map((item) => [item.id, item]));

  const readinessStatus: StatusBadgeValue =
    metrics.recoveryHealthPercent >= 90
      ? "healthy"
      : metrics.recoveryHealthPercent >= 70
        ? "warning"
        : "critical";

  const readinessBarColor =
    readinessStatus === "healthy"
      ? "bg-success"
      : readinessStatus === "warning"
        ? "bg-warning"
        : "bg-error";

  const topRecoveryPoints = [...recoveryPoints]
    .sort((a, b) => {
      const rankDiff = PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority];
      if (rankDiff !== 0) {
        return rankDiff;
      }
      return Date.parse(b.createdAt) - Date.parse(a.createdAt);
    })
    .slice(0, 3);

  const readinessMessage =
    metrics.interruptedSessionsCount > 0
      ? `${metrics.interruptedSessionsCount} interrupted session(s) have verified restore points ready.`
      : recoveryPoints.length > 0
        ? `${recoveryPoints.length} verified restore point(s) available across this workspace.`
        : "Capture a workspace snapshot to establish your first restore point.";

  return (
    <section
      aria-labelledby="recovery-summary-heading"
      className="flex h-full flex-col rounded-xl border border-border bg-surface p-5 shadow-card"
    >
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2 border-b border-divider pb-3">
        <div>
          <h2
            id="recovery-summary-heading"
            className="text-base font-semibold text-foreground"
          >
            Recovery Readiness
          </h2>
          <p className="mt-0.5 text-xs text-muted">
            At-a-glance workflow recoverability and priority restore points
          </p>
        </div>

        <button
          type="button"
          onClick={onOpenRecoveryCenter}
          className="inline-flex min-h-9 items-center gap-1.5 rounded-lg border border-border bg-background-secondary px-3 text-xs font-medium text-foreground-secondary transition-colors hover:border-border-strong hover:bg-surface-hover hover:text-foreground"
        >
          <span>Open recovery centre</span>
          <ArrowRight size={13} strokeWidth={1.9} aria-hidden="true" />
        </button>
      </div>

      {/* Readiness summary strip */}
      <div className="rounded-xl border border-divider bg-background-secondary/60 p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <span
              aria-hidden="true"
              className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-border bg-surface text-accent"
            >
              <ShieldCheck size={19} strokeWidth={1.85} />
            </span>
            <div>
              <div className="flex items-center gap-2">
                <span className="font-mono text-2xl font-semibold tabular-nums text-foreground">
                  {metrics.recoveryHealthPercent}%
                </span>
                <StatusBadge
                  status={readinessStatus}
                  label={
                    readinessStatus === "healthy"
                      ? "Ready"
                      : readinessStatus === "warning"
                        ? "Attention Needed"
                        : "At Risk"
                  }
                  size="sm"
                />
              </div>
              <p className="mt-0.5 text-xs text-muted">{readinessMessage}</p>
            </div>
          </div>

          <div className="flex items-center gap-4 text-xs">
            <div>
              <span className="text-muted">Restore points</span>
              <p className="font-mono font-semibold tabular-nums text-foreground">
                {recoveryPoints.length}
              </p>
            </div>
            <div>
              <span className="text-muted">Interrupted</span>
              <p className="font-mono font-semibold tabular-nums text-foreground">
                {metrics.interruptedSessionsCount}
              </p>
            </div>
          </div>
        </div>

        <div
          role="progressbar"
          aria-label="Workspace recovery readiness"
          aria-valuenow={metrics.recoveryHealthPercent}
          aria-valuemin={0}
          aria-valuemax={100}
          className="mt-3 h-2 w-full overflow-hidden rounded-full bg-surface"
        >
          <div
            className={`h-full rounded-full transition-[width] duration-300 motion-reduce:transition-none ${readinessBarColor}`}
            style={{
              width: `${Math.max(0, Math.min(100, metrics.recoveryHealthPercent))}%`,
            }}
          />
        </div>
      </div>

      {/* Top 3 priority restore points */}
      <div className="mt-4 flex flex-1 flex-col">
        <div className="mb-2.5 flex items-center justify-between">
          <h3 className="text-xs font-semibold uppercase tracking-wider text-muted">
            Priority Restore Points
          </h3>
          <span className="font-mono text-[11px] text-muted">
            Top {topRecoveryPoints.length}
          </span>
        </div>

        {topRecoveryPoints.length === 0 ? (
          <div className="flex flex-1 items-center">
            <EmptyState
              compact
              className="w-full"
              title="No restore points available"
              description="Snapshots captured in this workspace will populate priority recovery options here."
              icon={
                <RotateCcw size={19} strokeWidth={1.75} aria-hidden="true" />
              }
            />
          </div>
        ) : (
          <ul className="space-y-2.5">
            {topRecoveryPoints.map((point) => {
              const session = sessionsById.get(point.sessionId);
              const canRestore = point.status !== "expired";

              return (
                <li
                  key={point.id}
                  className="flex flex-col gap-3 rounded-xl border border-divider bg-background-secondary/45 p-3.5 transition-colors hover:border-border hover:bg-surface-hover/50 sm:flex-row sm:items-center sm:justify-between"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="truncate text-sm font-medium text-foreground">
                        {point.title}
                      </span>
                      <StatusBadge status={point.priority} size="sm" />
                    </div>
                    <p className="mt-0.5 truncate text-xs text-muted">
                      {point.description}
                    </p>
                    <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-muted">
                      <span>
                        Session:{" "}
                        <span className="text-foreground-secondary">
                          {session?.name ?? point.sessionId}
                        </span>
                      </span>
                      <span className="inline-flex items-center gap-1 font-mono tabular-nums">
                        <Clock size={11} strokeWidth={1.8} aria-hidden="true" />
                        <span>{formatShortUtc(point.createdAt)}</span>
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
                      className="inline-flex min-h-9 items-center gap-1.5 rounded-lg border border-border bg-surface px-2.5 text-xs font-medium text-foreground-secondary transition-colors hover:border-border-strong hover:bg-surface-hover hover:text-foreground"
                    >
                      <Eye size={13} strokeWidth={1.85} aria-hidden="true" />
                      <span>Inspect</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => onRestoreRecoveryPoint(point)}
                      disabled={!canRestore}
                      className="inline-flex min-h-9 items-center gap-1.5 rounded-lg bg-accent-solid px-3 text-xs font-medium text-accent-foreground transition-colors hover:bg-accent-hover disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      <RotateCcw
                        size={13}
                        strokeWidth={1.9}
                        aria-hidden="true"
                      />
                      <span>Restore</span>
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </section>
  );
}
