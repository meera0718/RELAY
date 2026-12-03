import type { LucideIcon } from "lucide-react";
import { Camera, Monitor, RefreshCw, ShieldCheck } from "lucide-react";
import { StatusBadge } from "./StatusPrimitives";
import {
  deriveDashboardExtensionStripState,
  resolveDashboardLastSyncError,
  resolveDashboardRemoteSnapshotCount,
  resolveDashboardSavedSnapshotCount,
  type ExtensionBridgeResult,
} from "@/lib/extensionBridge";
import type {
  ConnectionStatus,
  DashboardMetrics,
  DashboardSection,
  StatusBadgeValue,
} from "./types";

function formatShortUtc(isoString: string | null): string {
  if (!isoString) {
    return "No captures recorded";
  }
  const parsed = new Date(isoString);
  if (Number.isNaN(parsed.getTime())) {
    return "Timestamp unavailable";
  }
  return `Latest ${parsed.toISOString().slice(11, 16)} UTC`;
}

export interface StatsGridProps {
  metrics: DashboardMetrics;
  remoteSnapshotTotal?: number;
  connectionStatus: ConnectionStatus;
  extensionBridge?: ExtensionBridgeResult | null;
  browserOnline?: boolean;
  isLiveMode?: boolean;
  lastSyncAt?: string | null;
  lastSyncError?: string | null;
  networkStatusLabel?: string;
  onNavigateSection?: (section: DashboardSection) => void;
}

interface StatCardConfig {
  id: string;
  section: DashboardSection;
  label: string;
  value: string;
  sublabel: string;
  status: StatusBadgeValue;
  statusLabel: string;
  Icon: LucideIcon;
  iconToneClass: string;
  progressPercent?: number;
}

export function StatsGrid({
  metrics,
  remoteSnapshotTotal,
  connectionStatus,
  extensionBridge = null,
  browserOnline = true,
  isLiveMode = false,
  lastSyncAt = null,
  lastSyncError = null,
  networkStatusLabel,
  onNavigateSection,
}: StatsGridProps) {
  const readinessStatus: StatusBadgeValue =
    metrics.recoveryHealthPercent >= 90
      ? "healthy"
      : metrics.recoveryHealthPercent >= 70
        ? "warning"
        : "critical";

  const extTelemetry = extensionBridge?.connected ? extensionBridge.telemetry : null;
  const authoritativeSavedSnapshots = resolveDashboardSavedSnapshotCount({
    isLiveMode,
    liveWorkspaceSnapshotCount: metrics.savedSnapshotsCount,
    liveWorkspaceTotalCount: remoteSnapshotTotal,
    extensionRemoteSnapshotCount: extTelemetry?.remoteSnapshotCount,
  });
  const extStrip = deriveDashboardExtensionStripState({
    isLiveMode,
    extensionBridge,
    demoSavedSnapshotsCount: metrics.savedSnapshotsCount,
    demoPendingCount: metrics.pendingSyncCount,
    demoFailedCount: metrics.failedSyncCount,
  });

  const cards: StatCardConfig[] = [
    {
      id: "active-sessions",
      section: "sessions",
      label: "Active Sessions",
      value: String(metrics.activeSessionsCount),
      sublabel: `${metrics.recoverableSessionsCount} recoverable · ${metrics.interruptedSessionsCount} interrupted`,
      status: metrics.interruptedSessionsCount > 0 ? "interrupted" : "active",
      statusLabel:
        metrics.interruptedSessionsCount > 0
          ? `${metrics.interruptedSessionsCount} Interrupted`
          : "All Stable",
      Icon: Monitor,
      iconToneClass: "text-accent bg-accent/12 border-accent/25",
    },
    {
      id: "saved-snapshots",
      section: "snapshots",
      label: "Saved Snapshots",
      value: String(authoritativeSavedSnapshots),
      sublabel: formatShortUtc(metrics.latestCaptureAt),
      status: authoritativeSavedSnapshots > 0 ? "available" : "expired",
      statusLabel:
        authoritativeSavedSnapshots > 0 ? "Checkpoints Ready" : "Empty",
      Icon: Camera,
      iconToneClass:
        "text-accent-secondary bg-accent-secondary/12 border-accent-secondary/25",
    },
    {
      id: "pending-sync",
      section: "sync",
      label: "Pending Sync Items",
      value: isLiveMode && !extStrip.pendingQueueAvailable
        ? "—"
        : String(metrics.pendingSyncCount),
      sublabel: isLiveMode
        ? !extStrip.pendingQueueAvailable
          ? extStrip.pendingQueueTooltip
          : metrics.failedSyncCount > 0
            ? `${metrics.failedSyncCount} failed or paused in extension outbox`
            : !browserOnline || connectionStatus === "offline"
              ? "Offline — local captures queued in extension outbox"
              : metrics.pendingSyncCount === 0
                ? "Extension upload queue clear"
                : "Awaiting extension upload"
        : metrics.failedSyncCount > 0
          ? `${metrics.failedSyncCount} failed · retry needed`
          : connectionStatus === "offline"
            ? "Queued in simulated offline mode"
            : metrics.pendingSyncCount === 0
              ? "Queue clear in demo state"
              : "Awaiting local sync flush",
      status: isLiveMode && !extStrip.pendingQueueAvailable
        ? "offline"
        : metrics.failedSyncCount > 0
          ? "failed"
          : metrics.pendingSyncCount > 0
            ? "pending"
            : "synced",
      statusLabel: isLiveMode && !extStrip.pendingQueueAvailable
        ? extStrip.pendingQueueShortStatus
        : metrics.failedSyncCount > 0
          ? `${metrics.failedSyncCount} Failed`
          : metrics.pendingSyncCount > 0
            ? "Queued"
            : "Up to Date",
      Icon: RefreshCw,
      iconToneClass: isLiveMode && !extStrip.pendingQueueAvailable
        ? "text-warning bg-warning/12 border-warning/25"
        : metrics.failedSyncCount > 0
          ? "text-error bg-error/12 border-error/25"
          : metrics.pendingSyncCount > 0
            ? "text-warning bg-warning/12 border-warning/25"
            : "text-success bg-success/12 border-success/25",
    },
    {
      id: "recovery-readiness",
      section: "recovery",
      label: "Recovery Readiness",
      value: `${metrics.recoveryHealthPercent}%`,
      sublabel:
        metrics.interruptedSessionsCount > 0
          ? `${metrics.interruptedSessionsCount} session(s) ready to restore`
          : "All workspace workflows protected",
      status: readinessStatus,
      statusLabel:
        readinessStatus === "healthy"
          ? "Optimal"
          : readinessStatus === "warning"
            ? "Needs Review"
            : "Degraded",
      Icon: ShieldCheck,
      iconToneClass:
        readinessStatus === "healthy"
          ? "text-success bg-success/12 border-success/25"
          : readinessStatus === "warning"
            ? "text-warning bg-warning/12 border-warning/25"
            : "text-error bg-error/12 border-error/25",
      progressPercent: metrics.recoveryHealthPercent,
    },
  ];

  return (
    <section aria-label="Workspace continuity metrics">
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {cards.map((card) => {
          const Icon = card.Icon;
          const cardBody = (
            <>
              <div className="flex items-start justify-between gap-3">
                <span className="text-xs font-medium text-muted">
                  {card.label}
                </span>
                <span
                  aria-hidden="true"
                  className={`inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border ${card.iconToneClass}`}
                >
                  <Icon size={16} strokeWidth={1.85} />
                </span>
              </div>

              <div className="mt-3 flex items-baseline justify-between gap-2">
                <span className="font-mono text-[28px] font-semibold leading-tight tracking-tight tabular-nums text-foreground">
                  {card.value}
                </span>
                <StatusBadge
                  status={card.status}
                  label={card.statusLabel}
                  size="sm"
                />
              </div>

              {typeof card.progressPercent === "number" ? (
                <div
                  role="progressbar"
                  aria-label="Recovery readiness percentage"
                  aria-valuenow={card.progressPercent}
                  aria-valuemin={0}
                  aria-valuemax={100}
                  className="mt-3 h-1.5 w-full overflow-hidden rounded-full bg-background-secondary"
                >
                  <div
                    className={`h-full rounded-full transition-[width] duration-300 motion-reduce:transition-none ${
                      card.status === "healthy"
                        ? "bg-success"
                        : card.status === "warning"
                          ? "bg-warning"
                          : "bg-error"
                    }`}
                    style={{
                      width: `${Math.max(0, Math.min(100, card.progressPercent))}%`,
                    }}
                  />
                </div>
              ) : null}

              <p className="mt-2.5 truncate text-xs text-muted">
                {card.sublabel}
              </p>
            </>
          );

          if (onNavigateSection) {
            return (
              <button
                key={card.id}
                type="button"
                onClick={() => onNavigateSection(card.section)}
                aria-label={`${card.label}: ${card.value}. Open ${card.section} dashboard.`}
                className="flex w-full flex-col justify-between rounded-xl border border-border bg-surface p-5 text-left shadow-card transition-colors duration-150 hover:border-border-strong hover:bg-surface-hover/50 motion-reduce:transition-none"
              >
                {cardBody}
              </button>
            );
          }

          return (
            <div
              key={card.id}
              className="flex flex-col justify-between rounded-xl border border-border bg-surface p-5 shadow-card"
            >
              {cardBody}
            </div>
          );
        })}
      </div>

      {/* Live local-first continuity summary strip (Overview integration) */}
      {(() => {
        const remoteSnapshotsCount = resolveDashboardRemoteSnapshotCount({
          isLiveMode,
          liveWorkspaceSnapshotCount: metrics.savedSnapshotsCount,
          liveWorkspaceTotalCount: remoteSnapshotTotal,
          extensionRemoteSnapshotCount: extTelemetry?.remoteSnapshotCount,
        });
        const totalOpeningsCount = extTelemetry?.tabHistory?.totalOpenings ?? 0;
        const effectiveSyncAt =
          extTelemetry?.sync.lastSyncAt ?? lastSyncAt ?? metrics.latestCaptureAt;
        const effectiveError =
          resolveDashboardLastSyncError({
            liveError: lastSyncError,
            extensionBridge,
          }) ?? null;
        const netLabel =
          networkStatusLabel ??
          extTelemetry?.networkSyncStatus?.label ??
          (!browserOnline || connectionStatus === "offline"
            ? "Offline — saving locally"
            : extStrip.pendingQueueAvailable && Number(extStrip.pendingQueueDisplay) > 0
              ? "Online with pending changes"
              : "Online and synced");

        return (
          <div className="mt-4 grid grid-cols-2 gap-3 rounded-xl border border-border bg-surface p-4 text-xs shadow-card sm:grid-cols-3 lg:grid-cols-6">
            <div>
              <span className="text-muted">Local Snapshots</span>
              <p
                className="mt-0.5 font-mono text-sm font-semibold text-foreground"
                title={!extStrip.localSnapshotsAvailable ? extStrip.pendingQueueTooltip : undefined}
              >
                {extStrip.localSnapshotsDisplay}
              </p>
            </div>
            <div>
              <span className="text-muted">Remote Snapshots</span>
              <p className="mt-0.5 font-mono text-sm font-semibold text-foreground">{remoteSnapshotsCount}</p>
            </div>
            <div>
              <span className="text-muted">Pending Queue</span>
              <p
                className="mt-0.5 font-mono text-sm font-semibold text-warning"
                title={extStrip.pendingQueueTooltip}
              >
                {extStrip.pendingQueueDisplay}
              </p>
            </div>
            <div>
              <span className="text-muted">
                {extTelemetry ? "Extension Last Sync" : isLiveMode ? "Dashboard Refreshed" : "Last Sync"}
              </span>
              <p className="mt-0.5 truncate font-mono text-xs font-medium text-foreground">
                {formatShortUtc(effectiveSyncAt)}
              </p>
            </div>
            <div>
              <span className="text-muted">Last Sync Error</span>
              <p className={`mt-0.5 truncate font-medium ${effectiveError ? "text-error" : "text-muted"}`} title={effectiveError ?? "None"}>
                {effectiveError ?? "None"}
              </p>
            </div>
            <button
              type="button"
              onClick={() => onNavigateSection?.("tab-history")}
              className="text-left hover:underline"
            >
              <span className="text-muted">Network · Openings</span>
              <p className={`mt-0.5 truncate font-medium ${!browserOnline || connectionStatus === "offline" ? "text-warning" : "text-success"}`}>
                {netLabel} ({totalOpeningsCount})
              </p>
            </button>
          </div>
        );
      })()}
    </section>
  );
}
