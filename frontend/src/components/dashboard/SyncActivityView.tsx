"use client";

import { useState } from "react";
import {
  CheckCircle2,
  Clock,
  Eye,
  Loader2,
  RefreshCw,
  Search,
  Wifi,
  WifiOff,
  X,
  XCircle,
} from "lucide-react";
import {
  deriveDashboardUploadQueueCounts,
  resolveDashboardLastSyncError,
  resolveDashboardRemoteSnapshotCount,
  type ExtensionBridgeResult,
} from "@/lib/extensionBridge";
import type { LiveDeviceDto } from "@/lib/relayApi";
import { ConnectedDevicesPanel } from "./LiveOperationsPanels";
import { DemoNotice, EmptyState, StatusBadge } from "./StatusPrimitives";
import type {
  ActivityEventCategory,
  ConnectionStatus,
  Session,
  Snapshot,
  SyncActivity,
  SyncStatus,
  Workspace,
} from "./types";

type SyncStatusFilter = "all" | SyncStatus;
type CategoryFilter = "all" | ActivityEventCategory;

function formatUtcTimestamp(isoString: string | null): string {
  if (!isoString) {
    return "No sync recorded";
  }
  const parsed = new Date(isoString);
  if (Number.isNaN(parsed.getTime())) {
    return isoString;
  }
  return `${parsed.toISOString().slice(0, 16).replace("T", " ")} UTC`;
}

function formatPayload(bytes?: number): string {
  if (typeof bytes !== "number") {
    return "—";
  }
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

export interface SyncActivityViewProps {
  workspace: Workspace;
  activities: SyncActivity[];
  sessions: Session[];
  snapshots: Snapshot[];
  connectionStatus: ConnectionStatus;
  lastSyncAt: string | null;
  isSyncing?: boolean;
  isLiveMode?: boolean;
  networkStatusLabel?: string;
  lastSyncError?: string | null;
  remoteSnapshotTotal?: number;
  devices?: LiveDeviceDto[];
  extensionBridge?: ExtensionBridgeResult | null;
  globalSearchQuery?: string;
  onToggleConnection: () => void;
  onRetrySync: (activityId: string) => void;
  onFlushPendingSync: () => void;
  onRenameDevice?: (deviceId: string, label: string) => void;
  onRevokeDevice?: (deviceId: string) => void;
  onRefreshExtension?: () => void;
  onInspectSnapshot?: (snapshotId: string) => void;
  onClearGlobalSearch?: () => void;
}

export function SyncActivityView({
  workspace,
  activities,
  sessions,
  snapshots,
  connectionStatus,
  lastSyncAt,
  isSyncing = false,
  isLiveMode = false,
  networkStatusLabel,
  lastSyncError = null,
  remoteSnapshotTotal,
  devices = [],
  extensionBridge = null,
  globalSearchQuery = "",
  onToggleConnection,
  onRetrySync,
  onFlushPendingSync,
  onRenameDevice,
  onRevokeDevice,
  onRefreshExtension,
  onInspectSnapshot,
  onClearGlobalSearch,
}: SyncActivityViewProps) {
  const [localSearch, setLocalSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState<SyncStatusFilter>("all");
  const [categoryFilter, setCategoryFilter] = useState<CategoryFilter>("all");

  const sessionsById = new Map(sessions.map((s) => [s.id, s]));
  const snapshotsById = new Map(snapshots.map((s) => [s.id, s]));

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

  const combinedQuery = (localSearch || globalSearchQuery).trim().toLowerCase();

  const filteredActivities = [...activities]
    .filter((item) => {
      if (statusFilter !== "all" && item.status !== statusFilter) {
        return false;
      }
      if (categoryFilter !== "all" && item.category !== categoryFilter) {
        return false;
      }
      if (!combinedQuery) {
        return true;
      }
      const session = item.sessionId
        ? sessionsById.get(item.sessionId)
        : undefined;
      const snapshot = item.snapshotId
        ? snapshotsById.get(item.snapshotId)
        : undefined;
      const haystack = [
        item.title,
        item.description,
        item.category,
        item.errorMessage ?? "",
        session?.name ?? "",
        snapshot?.name ?? "",
      ]
        .join(" ")
        .toLowerCase();
      return haystack.includes(combinedQuery);
    })
    .sort((a, b) => Date.parse(b.timestamp) - Date.parse(a.timestamp));

  const handleResetFilters = () => {
    setLocalSearch("");
    setStatusFilter("all");
    setCategoryFilter("all");
    if (globalSearchQuery && onClearGlobalSearch) {
      onClearGlobalSearch();
    }
  };

  const overallSyncLabel = isLiveMode
    ? connectionStatus === "offline"
      ? "Offline — backend sync unavailable until connectivity returns."
      : queueUnavailable
        ? `Live Supabase connected — connect Chrome extension to inspect active upload outbox (${syncedCount} synced history operation(s)).`
        : `Live cloud mode active — ${syncedCount} completed, ${pendingCount} pending, ${failedCount} failed.`
    : connectionStatus === "offline"
      ? "Simulated offline mode active — operations remain queued locally."
      : failedCount > 0 || pendingCount > 0
        ? `Online in demo mode — ${pendingCount} pending and ${failedCount} failed operation(s) require attention.`
        : "Online in demo mode — all local operations are marked synchronized.";

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-foreground sm:text-2xl">
            Sync Activity
          </h1>
          <p className="mt-1 text-sm text-muted">
            Monitor queued deltas, connected devices, and extension sync state in{" "}
            <span className="font-medium text-foreground-secondary">
              {workspace.name}
            </span>
            .
          </p>
        </div>

        {!isLiveMode ? <DemoNotice compact /> : null}
      </div>

      {isLiveMode || extensionBridge ? (
        <ConnectedDevicesPanel
          devices={devices}
          extensionBridge={extensionBridge}
          onRenameDevice={onRenameDevice ?? (() => { })}
          onRevokeDevice={onRevokeDevice ?? (() => { })}
          onRefreshExtension={onRefreshExtension ?? (() => { })}
        />
      ) : null}

      {/* Connection & queue controls banner */}
      <section
        aria-label="Synchronization queue controls"
        className="flex flex-col gap-4 rounded-xl border border-border bg-surface p-5 shadow-card lg:flex-row lg:items-center lg:justify-between"
      >
        <div className="space-y-1.5">
          <div className="flex flex-wrap items-center gap-2">
            <StatusBadge
              status={connectionStatus}
              label={
                networkStatusLabel ??
                (isLiveMode
                  ? connectionStatus === "online"
                    ? "Online and synced"
                    : "Offline — saving locally"
                  : connectionStatus === "online"
                    ? "Online (Demo)"
                    : "Offline (Demo)")
              }
            />
            <span className="font-mono text-xs tabular-nums text-muted">
              Last sync: {formatUtcTimestamp(lastSyncAt)}
            </span>
          </div>
          <p className="text-sm text-foreground-secondary">
            {overallSyncLabel}
          </p>
          {lastSyncError ? (
            <p className="text-xs font-medium text-error">
              Last sync error: {lastSyncError}
            </p>
          ) : null}
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {!isLiveMode ? (
            <button
              type="button"
              onClick={onToggleConnection}
              className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-border-strong bg-background-secondary px-3.5 text-xs font-medium text-foreground transition-colors hover:bg-surface-hover lg:min-h-10"
            >
              {connectionStatus === "online" ? (
                <>
                  <WifiOff size={15} aria-hidden="true" className="text-warning" />
                  <span>Simulate Offline</span>
                </>
              ) : (
                <>
                  <Wifi size={15} aria-hidden="true" className="text-success" />
                  <span>Reconnect Online</span>
                </>
              )}
            </button>
          ) : null}

          <button
            type="button"
            onClick={onFlushPendingSync}
            disabled={
              connectionStatus === "offline" ||
              (!isLiveMode && pendingCount === 0) ||
              isSyncing
            }
            aria-busy={isSyncing}
            title={
              connectionStatus === "offline"
                ? "Reconnect online to sync"
                : isLiveMode
                  ? "Synchronize live workspace and refresh extension status"
                  : pendingCount === 0
                    ? "No pending operations in queue"
                    : "Simulate flushing pending operations"
            }
            className="inline-flex min-h-11 items-center gap-2 rounded-lg bg-accent-solid px-4 text-xs font-medium text-accent-foreground transition-colors hover:bg-accent-hover disabled:cursor-not-allowed disabled:opacity-45 lg:min-h-10"
          >
            {isSyncing ? (
              <Loader2
                size={15}
                aria-hidden="true"
                className="animate-spin motion-reduce:animate-none"
              />
            ) : (
              <RefreshCw size={15} aria-hidden="true" />
            )}
            <span>
              {isSyncing
                ? "Syncing..."
                : isLiveMode
                  ? "Sync Now"
                  : `Flush Pending (${pendingCount})`}
            </span>
          </button>
        </div>
      </section>

      {/* Offline-first preservation & extension outbox diagnostics */}
      {extensionBridge?.connected ? (
        <section
          aria-label="Extension offline queue and storage health"
          className="rounded-xl border border-border bg-surface p-5 shadow-card space-y-3"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-semibold text-foreground">
                Extension Offline-First Outbox &amp; Local Storage
              </h2>
              <p className="text-xs text-muted">
                {extensionBridge.telemetry.networkSyncStatus?.detail ??
                  "IndexedDB remains the source of truth; pending uploads automatically resume with exponential backoff when online."}
              </p>
            </div>
            <span className="rounded-full border border-border bg-background-secondary px-2.5 py-0.5 font-mono text-[11px] text-foreground-secondary">
              {extensionBridge.telemetry.networkSyncStatus?.label ?? "Local preservation active"}
            </span>
          </div>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-5 text-xs">
            <div className="rounded-lg border border-divider bg-background-secondary/50 p-3">
              <span className="text-muted">Pending / Retry</span>
              <p className="mt-1 font-mono text-base font-semibold text-warning">
                {extensionBridge.telemetry.outbox.pendingCount +
                  extensionBridge.telemetry.outbox.retryScheduledCount +
                  (extensionBridge.telemetry.outbox.inFlightCount ?? 0)}
              </p>
            </div>
            <div className="rounded-lg border border-divider bg-background-secondary/50 p-3">
              <span className="text-muted">Uploading</span>
              <p className="mt-1 font-mono text-base font-semibold text-accent">
                {extensionBridge.telemetry.outbox.inFlightCount ?? 0}
              </p>
            </div>
            <div className="rounded-lg border border-divider bg-background-secondary/50 p-3">
              <span className="text-muted">Completed Syncs</span>
              <p className="mt-1 font-mono text-base font-semibold text-success">
                {extensionBridge.telemetry.outbox.completedCount ?? 0}
              </p>
            </div>
            <div className="rounded-lg border border-divider bg-background-secondary/50 p-3">
              <span className="text-muted">Failed / Dead-Letter</span>
              <p className="mt-1 font-mono text-base font-semibold text-error">
                {extensionBridge.telemetry.outbox.deadLetterCount}
              </p>
            </div>
            <div className="rounded-lg border border-divider bg-background-secondary/50 p-3">
              <span className="text-muted">Auth Paused</span>
              <p className="mt-1 font-mono text-base font-semibold text-warning">
                {extensionBridge.telemetry.outbox.authPausedCount}
              </p>
            </div>
          </div>
          <p className="text-[11px] text-muted">
            Last extension cloud sync:{" "}
            <span className="font-mono text-foreground-secondary">
              {formatUtcTimestamp(extensionBridge.telemetry.sync.lastSyncAt)}
            </span>{" "}
            · Local: {extensionBridge.telemetry.storageUsage.snapshotCount} · Remote:{" "}
            {resolveDashboardRemoteSnapshotCount({
              isLiveMode,
              liveWorkspaceSnapshotCount: snapshots.length,
              liveWorkspaceTotalCount: remoteSnapshotTotal,
              extensionRemoteSnapshotCount:
                extensionBridge.telemetry.remoteSnapshotCount,
            })}{" "}
            · Error:{" "}
            {(() => {
              const extErr = resolveDashboardLastSyncError({ extensionBridge });
              return (
                <span className={extErr ? "text-error" : ""}>
                  {extErr ?? "None"}
                </span>
              );
            })()}
            {" "}· Local restoration works 100% offline from IndexedDB; remote/cross-device restoration requires internet &amp; authentication.
          </p>
        </section>
      ) : null}

      {/* Breakdown metrics */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <div className="rounded-xl border border-border bg-surface p-4 shadow-card">
          <span className="text-xs text-muted">Total Operations</span>
          <p className="mt-1.5 font-mono text-2xl font-semibold tabular-nums text-foreground">
            {activities.length}
          </p>
        </div>
        <div className="rounded-xl border border-border bg-surface p-4 shadow-card">
          <div className="flex items-center gap-1.5 text-xs text-muted">
            <CheckCircle2 size={13} aria-hidden="true" className="text-success" />
            <span>Synced</span>
          </div>
          <p className="mt-1.5 font-mono text-2xl font-semibold tabular-nums text-success">
            {syncedCount}
          </p>
        </div>
        <div className="rounded-xl border border-border bg-surface p-4 shadow-card">
          <div className="flex items-center gap-1.5 text-xs text-muted">
            <Clock size={13} aria-hidden="true" className="text-warning" />
            <span>Pending Upload Queue</span>
          </div>
          <p className="mt-1.5 font-mono text-2xl font-semibold tabular-nums text-warning">
            {queueUnavailable ? "—" : pendingCount}
          </p>
          {queueUnavailable ? (
            <span className="text-[11px] text-muted">Connect Chrome extension</span>
          ) : null}
        </div>
        <div className="rounded-xl border border-border bg-surface p-4 shadow-card">
          <div className="flex items-center gap-1.5 text-xs text-muted">
            <XCircle size={13} aria-hidden="true" className="text-error" />
            <span>Failed</span>
          </div>
          <p className="mt-1.5 font-mono text-2xl font-semibold tabular-nums text-error">
            {failedCount}
          </p>
        </div>
      </div>

      {/* Search & filters */}
      <div className="flex flex-col gap-3 rounded-xl border border-border bg-surface p-4 shadow-card lg:flex-row lg:items-end lg:justify-between">
        <div className="relative flex-1 lg:max-w-sm">
          <label htmlFor="sync-local-search" className="sr-only">
            Search sync operations by title, error, session, or snapshot
          </label>
          <Search
            size={15}
            strokeWidth={1.8}
            aria-hidden="true"
            className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted"
          />
          <input
            id="sync-local-search"
            type="search"
            value={localSearch}
            onChange={(event) => setLocalSearch(event.target.value)}
            placeholder="Search operations, errors, or sessions..."
            className="min-h-10 w-full rounded-lg border border-border bg-background-secondary pl-9 pr-8 text-base text-foreground placeholder:text-muted md:text-sm"
          />
          {localSearch ? (
            <button
              type="button"
              onClick={() => setLocalSearch("")}
              aria-label="Clear sync search"
              className="absolute right-1.5 top-1/2 inline-flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded text-muted hover:bg-surface-hover hover:text-foreground"
            >
              <X size={14} aria-hidden="true" />
            </button>
          ) : null}
        </div>

        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
          <div>
            <label
              htmlFor="sync-status-filter"
              className="mb-1 block text-[11px] font-medium text-muted"
            >
              Sync status
            </label>
            <select
              id="sync-status-filter"
              value={statusFilter}
              onChange={(event) =>
                setStatusFilter(event.target.value as SyncStatusFilter)
              }
              className="min-h-10 w-full rounded-lg border border-border bg-background-secondary px-3 text-xs font-medium text-foreground"
            >
              <option value="all">All statuses</option>
              <option value="synced">Synced</option>
              <option value="pending">Pending</option>
              <option value="syncing">Syncing</option>
              <option value="failed">Failed</option>
            </select>
          </div>

          <div>
            <label
              htmlFor="sync-category-filter"
              className="mb-1 block text-[11px] font-medium text-muted"
            >
              Category
            </label>
            <select
              id="sync-category-filter"
              value={categoryFilter}
              onChange={(event) =>
                setCategoryFilter(event.target.value as CategoryFilter)
              }
              className="min-h-10 w-full rounded-lg border border-border bg-background-secondary px-3 text-xs font-medium text-foreground"
            >
              <option value="all">All categories</option>
              <option value="capture">Capture</option>
              <option value="sync">Sync</option>
              <option value="restore">Restore</option>
              <option value="recovery">Recovery</option>
              <option value="connection">Connection</option>
              <option value="workspace">Workspace</option>
            </select>
          </div>
        </div>
      </div>

      {/* Operations log */}
      {filteredActivities.length === 0 ? (
        <EmptyState
          title={
            activities.length === 0
              ? "No synchronization activity yet"
              : "No sync events match your filters"
          }
          description={
            activities.length === 0
              ? "State captures and simulated network transitions will log here."
              : "Adjust your status/category filters or clear the search query."
          }
          icon={<RefreshCw size={20} strokeWidth={1.75} aria-hidden="true" />}
          action={
            activities.length > 0 ? (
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
        <>
          {/* Desktop table */}
          <div className="hidden overflow-hidden rounded-xl border border-border bg-surface shadow-card md:block">
            <table className="w-full border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-border bg-background-secondary/70 text-[11px] font-semibold uppercase tracking-wider text-muted">
                  <th scope="col" className="px-4 py-3">
                    Operation
                  </th>
                  <th scope="col" className="px-4 py-3">
                    Context
                  </th>
                  <th scope="col" className="px-4 py-3">
                    Payload
                  </th>
                  <th scope="col" className="px-4 py-3">
                    Status
                  </th>
                  <th scope="col" className="px-4 py-3">
                    Timestamp
                  </th>
                  <th scope="col" className="px-4 py-3 text-right">
                    Actions
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-divider">
                {filteredActivities.map((item) => {
                  const session = item.sessionId
                    ? sessionsById.get(item.sessionId)
                    : undefined;
                  const snapshot = item.snapshotId
                    ? snapshotsById.get(item.snapshotId)
                    : undefined;
                  const canRetry =
                    item.status === "failed" &&
                    connectionStatus === "online" &&
                    !isSyncing;

                  return (
                    <tr
                      key={item.id}
                      className="transition-colors hover:bg-surface-hover/50"
                    >
                      <td className="max-w-sm px-4 py-3.5">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-semibold text-foreground">
                            {item.title}
                          </span>
                          <span className="rounded border border-border bg-background-secondary px-1.5 py-0.5 text-[11px] capitalize text-muted">
                            {item.category}
                          </span>
                        </div>
                        <p className="mt-0.5 text-muted">{item.description}</p>
                        {item.errorMessage ? (
                          <p className="mt-1 text-error">{item.errorMessage}</p>
                        ) : null}
                      </td>
                      <td className="px-4 py-3.5">
                        <p className="font-medium text-foreground-secondary">
                          {session?.name ?? workspace.name}
                        </p>
                        {snapshot ? (
                          <p className="mt-0.5 text-muted">{snapshot.name}</p>
                        ) : null}
                      </td>
                      <td className="px-4 py-3.5 font-mono tabular-nums text-muted">
                        <p>{formatPayload(item.payloadBytes)}</p>
                        {item.retryCount > 0 ? (
                          <p className="mt-0.5 text-[11px]">
                            Retries: {item.retryCount}
                          </p>
                        ) : null}
                      </td>
                      <td className="px-4 py-3.5">
                        <StatusBadge status={item.status} size="sm" />
                      </td>
                      <td className="px-4 py-3.5 font-mono tabular-nums text-muted">
                        {formatUtcTimestamp(item.timestamp)}
                      </td>
                      <td className="px-4 py-3.5 text-right">
                        <div className="inline-flex items-center gap-2">
                          {snapshot && onInspectSnapshot ? (
                            <button
                              type="button"
                              onClick={() => onInspectSnapshot(snapshot.id)}
                              className="inline-flex min-h-8 items-center gap-1 rounded-md border border-border bg-background-secondary px-2.5 text-xs font-medium text-foreground-secondary hover:border-border-strong hover:bg-surface-hover hover:text-foreground"
                            >
                              <Eye size={13} aria-hidden="true" />
                              <span>Inspect</span>
                            </button>
                          ) : null}
                          {item.status === "failed" ? (
                            <button
                              type="button"
                              onClick={() => onRetrySync(item.id)}
                              disabled={!canRetry}
                              title={
                                connectionStatus === "offline"
                                  ? "Reconnect online to retry"
                                  : `Retry ${item.title}`
                              }
                              className="inline-flex min-h-8 items-center gap-1 rounded-md border border-warning/35 bg-warning/10 px-2.5 text-xs font-medium text-warning hover:bg-warning/20 disabled:cursor-not-allowed disabled:opacity-45"
                            >
                              <RefreshCw size={12} aria-hidden="true" />
                              <span>Retry</span>
                            </button>
                          ) : null}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {/* Mobile card layout */}
          <div className="space-y-3 md:hidden">
            {filteredActivities.map((item) => {
              const snapshot = item.snapshotId
                ? snapshotsById.get(item.snapshotId)
                : undefined;
              const canRetry =
                item.status === "failed" &&
                connectionStatus === "online" &&
                !isSyncing;

              return (
                <article
                  key={item.id}
                  className="rounded-xl border border-border bg-surface p-4 shadow-card space-y-2.5"
                >
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0">
                      <h2 className="text-sm font-semibold text-foreground">
                        {item.title}
                      </h2>
                      <span className="mt-0.5 inline-block text-[11px] capitalize text-muted">
                        {item.category} · {formatPayload(item.payloadBytes)}
                      </span>
                    </div>
                    <StatusBadge status={item.status} size="sm" />
                  </div>

                  <p className="text-xs leading-relaxed text-muted">
                    {item.description}
                  </p>
                  {item.errorMessage ? (
                    <p className="rounded-md border border-error/25 bg-error/10 px-2.5 py-1.5 text-xs text-error">
                      {item.errorMessage}
                    </p>
                  ) : null}

                  <div className="flex items-center justify-between gap-2 border-t border-divider pt-2.5">
                    <time
                      dateTime={item.timestamp}
                      className="font-mono text-[11px] tabular-nums text-muted"
                    >
                      {formatUtcTimestamp(item.timestamp)}
                    </time>
                    <div className="flex items-center gap-2">
                      {snapshot && onInspectSnapshot ? (
                        <button
                          type="button"
                          onClick={() => onInspectSnapshot(snapshot.id)}
                          className="inline-flex min-h-9 items-center gap-1 rounded-lg border border-border bg-background-secondary px-2.5 text-xs font-medium text-foreground"
                        >
                          <Eye size={13} aria-hidden="true" />
                          <span>Inspect</span>
                        </button>
                      ) : null}
                      {item.status === "failed" ? (
                        <button
                          type="button"
                          onClick={() => onRetrySync(item.id)}
                          disabled={!canRetry}
                          className="inline-flex min-h-9 items-center gap-1 rounded-lg border border-warning/35 bg-warning/10 px-2.5 text-xs font-medium text-warning disabled:opacity-45"
                        >
                          <RefreshCw size={12} aria-hidden="true" />
                          <span>Retry</span>
                        </button>
                      ) : null}
                    </div>
                  </div>
                </article>
              );
            })}
          </div>
        </>
      )}
    </div>
  );
}
