"use client";

import { useState } from "react";
import {
  Camera,
  Eye,
  HardDrive,
  Laptop,
  Loader2,
  RotateCcw,
  Search,
  X,
} from "lucide-react";
import type { SnapshotComparisonDiff } from "../../../../features/time-travel-recovery/types.js";
import type { TimeTravelRestoreNotice } from "@/lib/timeTravelRestore";
import { TimeTravelDiffPanel } from "./LiveOperationsPanels";
import { DemoNotice, EmptyState, StatusBadge } from "./StatusPrimitives";
import type {
  Session,
  Snapshot,
  SnapshotStatus,
  SyncStatus,
  Workspace,
} from "./types";

type SnapshotStatusFilter = "all" | SnapshotStatus;
type SnapshotSyncFilter = "all" | SyncStatus;
type SnapshotSortOrder = "newest" | "oldest" | "largest" | "tabs";

function formatTimestampUtc(isoString: string): string {
  const parsed = new Date(isoString);
  if (Number.isNaN(parsed.getTime())) {
    return isoString;
  }
  return `${parsed.toISOString().slice(0, 16).replace("T", " ")} UTC`;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) {
    return `${bytes} B`;
  }
  const kb = bytes / 1024;
  if (kb < 1024) {
    return `${kb.toFixed(1)} KB`;
  }
  return `${(kb / 1024).toFixed(2)} MB`;
}

export interface SnapshotsViewProps {
  workspace: Workspace;
  snapshots: Snapshot[];
  sessions: Session[];
  globalSearchQuery?: string;
  isCapturing?: boolean;
  isLiveMode?: boolean;
  isComparing?: boolean;
  comparisonDiff?: SnapshotComparisonDiff | null;
  comparisonError?: string | null;
  restoreNotice?: TimeTravelRestoreNotice | null;
  onDismissRestoreNotice?: () => void;
  onCompareSnapshots?: (olderId: string, newerId: string) => void;
  onCaptureState: () => void;
  onInspectSnapshot: (snapshotId: string) => void;
  onRestoreSnapshot: (snapshotId: string) => void;
  onClearGlobalSearch?: () => void;
}

export function SnapshotsView({
  workspace,
  snapshots,
  sessions,
  globalSearchQuery = "",
  isCapturing = false,
  isLiveMode = false,
  isComparing = false,
  comparisonDiff = null,
  comparisonError = null,
  restoreNotice = null,
  onDismissRestoreNotice,
  onCompareSnapshots,
  onCaptureState,
  onInspectSnapshot,
  onRestoreSnapshot,
  onClearGlobalSearch,
}: SnapshotsViewProps) {
  const [localSearch, setLocalSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState<SnapshotStatusFilter>("all");
  const [syncFilter, setSyncFilter] = useState<SnapshotSyncFilter>("all");
  const [sortOrder, setSortOrder] = useState<SnapshotSortOrder>("newest");

  const sessionsById = new Map(sessions.map((s) => [s.id, s]));

  const availableCount = snapshots.filter((s) => s.status === "available").length;
  const syncedCount = snapshots.filter((s) => s.syncStatus === "synced").length;
  const attentionSyncCount = snapshots.filter(
    (s) => s.syncStatus === "pending" || s.syncStatus === "failed",
  ).length;
  const totalBytes = snapshots.reduce((sum, item) => sum + item.sizeBytes, 0);

  const combinedQuery = (localSearch || globalSearchQuery).trim().toLowerCase();

  const filteredSnapshots = [...snapshots]
    .filter((snapshot) => {
      if (statusFilter !== "all" && snapshot.status !== statusFilter) {
        return false;
      }
      if (syncFilter !== "all" && snapshot.syncStatus !== syncFilter) {
        return false;
      }
      if (!combinedQuery) {
        return true;
      }
      const linkedSession = sessionsById.get(snapshot.sessionId);
      const haystack = [
        snapshot.name,
        snapshot.description,
        snapshot.checksum,
        snapshot.deviceLabel,
        snapshot.browserLabel,
        snapshot.trigger,
        linkedSession?.name ?? "",
      ]
        .join(" ")
        .toLowerCase();
      return haystack.includes(combinedQuery);
    })
    .sort((a, b) => {
      if (sortOrder === "oldest") {
        return Date.parse(a.createdAt) - Date.parse(b.createdAt);
      }
      if (sortOrder === "largest") {
        return b.sizeBytes - a.sizeBytes;
      }
      if (sortOrder === "tabs") {
        return b.tabCount - a.tabCount;
      }
      return Date.parse(b.createdAt) - Date.parse(a.createdAt);
    });

  const handleResetFilters = () => {
    setLocalSearch("");
    setStatusFilter("all");
    setSyncFilter("all");
    setSortOrder("newest");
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
            Snapshots
          </h1>
          <p className="mt-1 text-sm text-muted">
            Saved state library and checkpoint inventory for{" "}
            <span className="font-medium text-foreground-secondary">
              {workspace.name}
            </span>
            .
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {!isLiveMode ? <DemoNotice compact /> : null}
          <button
            type="button"
            onClick={onCaptureState}
            disabled={isCapturing}
            aria-busy={isCapturing}
            className="inline-flex min-h-11 items-center gap-2 rounded-lg bg-accent-solid px-4 text-sm font-medium text-accent-foreground transition-colors hover:bg-accent-hover disabled:opacity-60 lg:min-h-10"
          >
            {isCapturing ? (
              <Loader2
                size={15}
                aria-hidden="true"
                className="animate-spin motion-reduce:animate-none"
              />
            ) : (
              <Camera size={15} strokeWidth={1.9} aria-hidden="true" />
            )}
            <span>{isCapturing ? "Capturing..." : "Capture Snapshot"}</span>
          </button>
        </div>
      </div>

      {/* Summary metrics */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <div className="rounded-xl border border-border bg-surface p-4 shadow-card">
          <span className="text-xs text-muted">Total Snapshots</span>
          <p className="mt-1.5 font-mono text-2xl font-semibold tabular-nums text-foreground">
            {snapshots.length}
          </p>
        </div>
        <div className="rounded-xl border border-border bg-surface p-4 shadow-card">
          <span className="text-xs text-muted">Available to Restore</span>
          <p className="mt-1.5 font-mono text-2xl font-semibold tabular-nums text-foreground">
            {availableCount}
          </p>
        </div>
        <div className="rounded-xl border border-border bg-surface p-4 shadow-card">
          <span className="text-xs text-muted">Synced Checkpoints</span>
          <p className="mt-1.5 font-mono text-2xl font-semibold tabular-nums text-success">
            {syncedCount}
          </p>
        </div>
        <div className="rounded-xl border border-border bg-surface p-4 shadow-card">
          <span className="text-xs text-muted">Pending / Failed Sync</span>
          <div className="mt-1.5 flex items-baseline justify-between gap-2">
            <p className="font-mono text-2xl font-semibold tabular-nums text-warning">
              {attentionSyncCount}
            </p>
            <span className="font-mono text-xs text-muted">
              {formatBytes(totalBytes)}
            </span>
          </div>
        </div>
      </div>

      {/* Search, filter & sort controls */}
      <div className="flex flex-col gap-3 rounded-xl border border-border bg-surface p-4 shadow-card lg:flex-row lg:items-end lg:justify-between">
        <div className="relative flex-1 lg:max-w-sm">
          <label htmlFor="snapshots-local-search" className="sr-only">
            Search snapshots by title, checksum, device, or session
          </label>
          <Search
            size={15}
            strokeWidth={1.8}
            aria-hidden="true"
            className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted"
          />
          <input
            id="snapshots-local-search"
            type="search"
            value={localSearch}
            onChange={(event) => setLocalSearch(event.target.value)}
            placeholder="Search by label, checksum, or session..."
            className="min-h-10 w-full rounded-lg border border-border bg-background-secondary pl-9 pr-8 text-base text-foreground placeholder:text-muted md:text-sm"
          />
          {localSearch ? (
            <button
              type="button"
              onClick={() => setLocalSearch("")}
              aria-label="Clear snapshot search"
              className="absolute right-1.5 top-1/2 inline-flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded text-muted hover:bg-surface-hover hover:text-foreground"
            >
              <X size={14} strokeWidth={2} aria-hidden="true" />
            </button>
          ) : null}
        </div>

        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
          <div>
            <label
              htmlFor="snapshots-status-filter"
              className="mb-1 block text-[11px] font-medium text-muted"
            >
              Snapshot status
            </label>
            <select
              id="snapshots-status-filter"
              value={statusFilter}
              onChange={(event) =>
                setStatusFilter(event.target.value as SnapshotStatusFilter)
              }
              className="min-h-10 w-full rounded-lg border border-border bg-background-secondary px-3 text-xs font-medium text-foreground"
            >
              <option value="all">All statuses</option>
              <option value="available">Available</option>
              <option value="restored">Restored</option>
              <option value="restoring">Restoring</option>
              <option value="expired">Expired</option>
            </select>
          </div>

          <div>
            <label
              htmlFor="snapshots-sync-filter"
              className="mb-1 block text-[11px] font-medium text-muted"
            >
              Sync status
            </label>
            <select
              id="snapshots-sync-filter"
              value={syncFilter}
              onChange={(event) =>
                setSyncFilter(event.target.value as SnapshotSyncFilter)
              }
              className="min-h-10 w-full rounded-lg border border-border bg-background-secondary px-3 text-xs font-medium text-foreground"
            >
              <option value="all">All sync states</option>
              <option value="synced">Synced</option>
              <option value="pending">Pending</option>
              <option value="syncing">Syncing</option>
              <option value="failed">Failed</option>
            </select>
          </div>

          <div>
            <label
              htmlFor="snapshots-sort-order"
              className="mb-1 block text-[11px] font-medium text-muted"
            >
              Sort order
            </label>
            <select
              id="snapshots-sort-order"
              value={sortOrder}
              onChange={(event) =>
                setSortOrder(event.target.value as SnapshotSortOrder)
              }
              className="min-h-10 w-full rounded-lg border border-border bg-background-secondary px-3 text-xs font-medium text-foreground"
            >
              <option value="newest">Newest first</option>
              <option value="oldest">Oldest first</option>
              <option value="largest">Largest payload</option>
              <option value="tabs">Most tabs</option>
            </select>
          </div>
        </div>
      </div>

      {/* Snapshot inventory */}
      {filteredSnapshots.length === 0 ? (
        <EmptyState
          title={
            snapshots.length === 0
              ? "No snapshots saved yet"
              : "No snapshots match your filters"
          }
          description={
            snapshots.length === 0
              ? "Capture a workspace snapshot to populate the local state library."
              : "Adjust your status filters or clear the search query to see saved states."
          }
          icon={<Camera size={20} strokeWidth={1.75} aria-hidden="true" />}
          action={
            snapshots.length > 0 ? (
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
          {/* Desktop semantic table */}
          <div className="hidden overflow-hidden rounded-xl border border-border bg-surface shadow-card md:block">
            <table className="w-full border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-border bg-background-secondary/70 text-[11px] font-semibold uppercase tracking-wider text-muted">
                  <th scope="col" className="px-4 py-3">
                    Snapshot
                  </th>
                  <th scope="col" className="px-4 py-3">
                    Session &amp; Device
                  </th>
                  <th scope="col" className="px-4 py-3">
                    Scope
                  </th>
                  <th scope="col" className="px-4 py-3">
                    Status
                  </th>
                  <th scope="col" className="px-4 py-3">
                    Captured
                  </th>
                  <th scope="col" className="px-4 py-3 text-right">
                    Actions
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-divider">
                {filteredSnapshots.map((snapshot) => {
                  const session = sessionsById.get(snapshot.sessionId);
                  const canRestore = snapshot.status !== "expired";

                  return (
                    <tr
                      key={snapshot.id}
                      className="transition-colors hover:bg-surface-hover/50"
                    >
                      <td className="max-w-xs px-4 py-3.5">
                        <p className="font-semibold text-foreground">
                          {snapshot.name}
                        </p>
                        <p className="mt-0.5 truncate text-muted">
                          {snapshot.description}
                        </p>
                        <span className="mt-1 inline-block font-mono text-[11px] text-muted">
                          {snapshot.checksum} · {snapshot.trigger}
                        </span>
                      </td>
                      <td className="px-4 py-3.5">
                        <p className="font-medium text-foreground-secondary">
                          {session?.name ?? snapshot.sessionId}
                        </p>
                        <p className="mt-0.5 text-muted">
                          {snapshot.deviceLabel} · {snapshot.browserLabel}
                        </p>
                      </td>
                      <td className="px-4 py-3.5 font-mono tabular-nums text-foreground-secondary">
                        <p>{snapshot.tabCount} tabs</p>
                        <p className="mt-0.5 text-muted">
                          {formatBytes(snapshot.sizeBytes)}
                        </p>
                      </td>
                      <td className="px-4 py-3.5">
                        <div className="flex flex-wrap gap-1.5">
                          <StatusBadge status={snapshot.status} size="sm" />
                          <StatusBadge status={snapshot.syncStatus} size="sm" />
                        </div>
                      </td>
                      <td className="px-4 py-3.5 font-mono tabular-nums text-muted">
                        {formatTimestampUtc(snapshot.createdAt)}
                      </td>
                      <td className="px-4 py-3.5 text-right">
                        <div className="inline-flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => onInspectSnapshot(snapshot.id)}
                            className="inline-flex min-h-8 items-center gap-1 rounded-md border border-border bg-background-secondary px-2.5 text-xs font-medium text-foreground-secondary hover:border-border-strong hover:bg-surface-hover hover:text-foreground"
                          >
                            <Eye size={13} strokeWidth={1.85} aria-hidden="true" />
                            <span>Inspect</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => onRestoreSnapshot(snapshot.id)}
                            disabled={!canRestore}
                            className="inline-flex min-h-8 items-center gap-1 rounded-md bg-accent-solid px-2.5 text-xs font-medium text-accent-foreground hover:bg-accent-hover disabled:cursor-not-allowed disabled:opacity-45"
                          >
                            <RotateCcw
                              size={13}
                              strokeWidth={1.9}
                              aria-hidden="true"
                            />
                            <span>Restore</span>
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {/* Mobile card layout (zero horizontal overflow) */}
          <div className="space-y-3 md:hidden">
            {filteredSnapshots.map((snapshot) => {
              const session = sessionsById.get(snapshot.sessionId);
              const canRestore = snapshot.status !== "expired";

              return (
                <article
                  key={snapshot.id}
                  className="rounded-xl border border-border bg-surface p-4 shadow-card space-y-3"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <h2 className="text-sm font-semibold text-foreground">
                        {snapshot.name}
                      </h2>
                      <p className="mt-0.5 text-xs text-muted">
                        {session?.name ?? snapshot.sessionId}
                      </p>
                    </div>
                    <span className="shrink-0 font-mono text-[11px] text-muted">
                      {snapshot.trigger}
                    </span>
                  </div>

                  <p className="text-xs leading-relaxed text-muted">
                    {snapshot.description}
                  </p>

                  <div className="flex flex-wrap gap-1.5">
                    <StatusBadge status={snapshot.status} size="sm" />
                    <StatusBadge status={snapshot.syncStatus} size="sm" />
                  </div>

                  <div className="grid grid-cols-2 gap-2 rounded-lg border border-divider bg-background-secondary/50 p-2.5 text-xs">
                    <div className="flex items-center gap-1 text-foreground-secondary">
                      <Laptop size={12} aria-hidden="true" className="text-muted" />
                      <span className="truncate">{snapshot.deviceLabel}</span>
                    </div>
                    <div className="flex items-center gap-1 font-mono tabular-nums text-foreground-secondary">
                      <HardDrive size={12} aria-hidden="true" className="text-muted" />
                      <span>
                        {snapshot.tabCount} tabs · {formatBytes(snapshot.sizeBytes)}
                      </span>
                    </div>
                  </div>

                  <div className="flex items-center justify-between gap-2 border-t border-divider pt-3">
                    <span className="font-mono text-[11px] tabular-nums text-muted">
                      {formatTimestampUtc(snapshot.createdAt)}
                    </span>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => onInspectSnapshot(snapshot.id)}
                        className="inline-flex min-h-10 items-center gap-1 rounded-lg border border-border bg-background-secondary px-3 text-xs font-medium text-foreground"
                      >
                        <Eye size={13} aria-hidden="true" />
                        <span>Inspect</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => onRestoreSnapshot(snapshot.id)}
                        disabled={!canRestore}
                        className="inline-flex min-h-10 items-center gap-1 rounded-lg bg-accent-solid px-3 text-xs font-medium text-accent-foreground disabled:opacity-45"
                      >
                        <RotateCcw size={13} aria-hidden="true" />
                        <span>Restore</span>
                      </button>
                    </div>
                  </div>
                </article>
              );
            })}
          </div>
        </>
      )}

      {onCompareSnapshots ? (
        <TimeTravelDiffPanel
          snapshots={snapshots}
          isLiveMode={isLiveMode}
          isComparing={isComparing}
          comparisonDiff={comparisonDiff}
          comparisonError={comparisonError}
          restoreNotice={restoreNotice}
          onDismissRestoreNotice={onDismissRestoreNotice}
          onCompare={onCompareSnapshots}
          onRestoreSnapshot={onRestoreSnapshot}
        />
      ) : null}
    </div>
  );
}
