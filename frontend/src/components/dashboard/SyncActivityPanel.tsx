import {
  ArrowRight,
  CheckCircle2,
  Clock,
  Loader2,
  RefreshCw,
  XCircle,
} from "lucide-react";
import { EmptyState, StatusBadge } from "./StatusPrimitives";
import {
  deriveDashboardUploadQueueCounts,
  type ExtensionBridgeResult,
} from "@/lib/extensionBridge";
import type { ConnectionStatus, SyncActivity } from "./types";

function formatShortUtc(isoString: string | null): string {
  if (!isoString) {
    return "No sync yet";
  }
  const parsed = new Date(isoString);
  if (Number.isNaN(parsed.getTime())) {
    return isoString;
  }
  return `${parsed.toISOString().slice(11, 16)} UTC`;
}

export interface SyncActivityPanelProps {
  activities: SyncActivity[];
  connectionStatus: ConnectionStatus;
  lastSyncAt: string | null;
  extensionBridge?: ExtensionBridgeResult | null;
  isSyncing?: boolean;
  isLiveMode?: boolean;
  maxItems?: number;
  onRetrySync?: (activityId: string) => void;
  onViewSyncActivity: () => void;
}

export function SyncActivityPanel({
  activities,
  connectionStatus,
  lastSyncAt,
  extensionBridge = null,
  isSyncing = false,
  isLiveMode = false,
  maxItems = 4,
  onRetrySync,
  onViewSyncActivity,
}: SyncActivityPanelProps) {
  const queueCounts = deriveDashboardUploadQueueCounts({
    isLiveMode,
    extensionTelemetry: extensionBridge?.connected
      ? extensionBridge.telemetry
      : null,
    activities,
  });
  const syncedCount = queueCounts.syncedCount;
  const pendingCount = queueCounts.pendingCount;
  const failedCount = queueCounts.failedCount;
  const queueUnavailable = queueCounts.source === "extension_disconnected";

  const recentSyncEvents = [...activities]
    .sort((a, b) => Date.parse(b.timestamp) - Date.parse(a.timestamp))
    .slice(0, maxItems);

  const syncSituationLabel = isLiveMode
    ? connectionStatus === "offline"
      ? "Offline — local extension captures remain queued until connectivity returns."
      : queueUnavailable
        ? `Live Supabase connected — extension telemetry unavailable (${syncedCount} synced history event(s)).`
        : failedCount > 0 || pendingCount > 0
          ? `Live Supabase connected — ${pendingCount} pending and ${failedCount} failed extension upload(s).`
          : "Online and synced — live Supabase continuity active."
    : connectionStatus === "offline"
      ? "Simulated offline mode active — queued deltas wait for reconnection."
      : failedCount > 0 || pendingCount > 0
        ? `Online in demo mode — ${pendingCount} pending and ${failedCount} failed operation(s) require attention.`
        : "Online in demo mode — all local checkpoints are marked synchronized.";

  return (
    <section
      aria-labelledby="sync-activity-panel-heading"
      className="flex h-full flex-col rounded-xl border border-border bg-surface p-5 shadow-card"
    >
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2 border-b border-divider pb-3">
        <div className="flex flex-wrap items-center gap-2">
          <h2
            id="sync-activity-panel-heading"
            className="text-base font-semibold text-foreground"
          >
            Sync Activity
          </h2>
          <StatusBadge
            status={connectionStatus}
            label={
              isLiveMode
                ? connectionStatus === "online"
                  ? "Online and synced"
                  : "Offline — saving locally"
                : connectionStatus === "online"
                  ? "Online (Demo)"
                  : "Offline (Demo)"
            }
            size="sm"
          />
        </div>

        <button
          type="button"
          onClick={onViewSyncActivity}
          className="inline-flex min-h-9 items-center gap-1.5 rounded-lg border border-border bg-background-secondary px-3 text-xs font-medium text-foreground-secondary transition-colors hover:border-border-strong hover:bg-surface-hover hover:text-foreground"
        >
          <span>View sync activity</span>
          <ArrowRight size={13} strokeWidth={1.9} aria-hidden="true" />
        </button>
      </div>

      {/* Sync counters summary */}
      <div className="grid grid-cols-3 gap-2.5">
        <div className="rounded-lg border border-divider bg-background-secondary/60 px-3 py-2">
          <div className="flex items-center gap-1.5 text-[11px] text-muted">
            <CheckCircle2
              size={12}
              strokeWidth={2}
              aria-hidden="true"
              className="text-success"
            />
            <span>Synced</span>
          </div>
          <p className="mt-1 font-mono text-lg font-semibold tabular-nums text-foreground">
            {syncedCount}
          </p>
        </div>

        <div className="rounded-lg border border-divider bg-background-secondary/60 px-3 py-2">
          <div className="flex items-center gap-1.5 text-[11px] text-muted">
            <Clock
              size={12}
              strokeWidth={2}
              aria-hidden="true"
              className="text-warning"
            />
            <span>{isLiveMode ? "Pending Queue" : "Pending"}</span>
          </div>
          <p
            className="mt-1 font-mono text-lg font-semibold tabular-nums text-foreground"
            title={queueUnavailable ? "Connect Chrome extension to inspect active upload outbox" : undefined}
          >
            {queueUnavailable ? "—" : pendingCount}
          </p>
          {queueUnavailable ? (
            <span className="text-[10px] text-muted">Ext telemetry unavailable</span>
          ) : null}
        </div>

        <div className="rounded-lg border border-divider bg-background-secondary/60 px-3 py-2">
          <div className="flex items-center gap-1.5 text-[11px] text-muted">
            <XCircle
              size={12}
              strokeWidth={2}
              aria-hidden="true"
              className="text-error"
            />
            <span>Failed</span>
          </div>
          <p className="mt-1 font-mono text-lg font-semibold tabular-nums text-foreground">
            {failedCount}
          </p>
        </div>
      </div>

      <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-divider bg-background-secondary/40 px-3 py-2 text-xs text-muted">
        <span>{syncSituationLabel}</span>
        <span className="shrink-0 font-mono text-[11px] tabular-nums text-foreground-secondary">
          Last: {formatShortUtc(lastSyncAt)}
        </span>
      </div>

      {recentSyncEvents.length === 0 ? (
        <div className="mt-4 flex flex-1 items-center">
          <EmptyState
            compact
            className="w-full"
            title="No synchronization events"
            description={
              isLiveMode
                ? "Capture and sync activity events for this workspace will appear here."
                : "Simulated sync operations for this workspace will appear here."
            }
            icon={<RefreshCw size={19} strokeWidth={1.75} aria-hidden="true" />}
          />
        </div>
      ) : (
        <ul className="mt-4 space-y-2.5">
          {recentSyncEvents.map((activity) => {
            const canRetry =
              Boolean(onRetrySync) &&
              activity.status === "failed" &&
              connectionStatus === "online" &&
              !isSyncing;

            return (
              <li
                key={activity.id}
                className="flex flex-col gap-2 rounded-lg border border-divider bg-background-secondary/45 p-3 sm:flex-row sm:items-center sm:justify-between"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="truncate text-xs font-semibold text-foreground">
                      {activity.title}
                    </span>
                    <StatusBadge status={activity.status} size="sm" />
                  </div>
                  <p className="mt-0.5 truncate text-xs text-muted">
                    {activity.errorMessage ?? activity.description}
                  </p>
                </div>

                <div className="flex shrink-0 items-center justify-between gap-2 sm:justify-end">
                  <time
                    dateTime={activity.timestamp}
                    className="font-mono text-[11px] tabular-nums text-muted"
                  >
                    {formatShortUtc(activity.timestamp)}
                  </time>

                  {activity.status === "failed" && onRetrySync ? (
                    <button
                      type="button"
                      onClick={() => onRetrySync(activity.id)}
                      disabled={!canRetry}
                      title={
                        connectionStatus === "offline"
                          ? "Reconnect simulated online mode to retry"
                          : `Retry ${activity.title}`
                      }
                      className="inline-flex min-h-8 items-center gap-1 rounded-md border border-warning/35 bg-warning/10 px-2.5 text-xs font-medium text-warning transition-colors hover:bg-warning/20 disabled:cursor-not-allowed disabled:opacity-45"
                    >
                      {isSyncing ? (
                        <Loader2
                          size={12}
                          aria-hidden="true"
                          className="animate-spin motion-reduce:animate-none"
                        />
                      ) : (
                        <RefreshCw
                          size={12}
                          strokeWidth={2}
                          aria-hidden="true"
                        />
                      )}
                      <span>Retry</span>
                    </button>
                  ) : null}
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
