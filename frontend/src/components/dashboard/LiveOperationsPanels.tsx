"use client";

import { useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Cpu,
  GitCompare,
  Info,
  Laptop,
  Plug,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  SkipForward,
  X,
} from "lucide-react";
import type {
  RecoveryIntelligenceReport,
  SnapshotComparisonDiff,
} from "../../../../features/time-travel-recovery/types.js";
import type { ExtensionBridgeResult } from "@/lib/extensionBridge";
import type { LiveConflictDto, LiveDeviceDto } from "@/lib/relayApi";
import { resolveActiveConflictId } from "@/lib/relayRealtime";
import {
  resolveTimeTravelCheckpointSelection,
  type TimeTravelRestoreNotice,
} from "@/lib/timeTravelRestore";
import type { Snapshot } from "./types";

export interface TimeTravelDiffPanelProps {
  snapshots: Snapshot[];
  isLiveMode?: boolean;
  isComparing: boolean;
  comparisonDiff: SnapshotComparisonDiff | null;
  comparisonError: string | null;
  restoreNotice?: TimeTravelRestoreNotice | null;
  onDismissRestoreNotice?: () => void;
  onCompare: (olderId: string, newerId: string) => void;
  onRestoreSnapshot: (snapshotId: string) => void;
}

export function TimeTravelDiffPanel({
  snapshots,
  isLiveMode = false,
  isComparing,
  comparisonDiff,
  comparisonError,
  restoreNotice = null,
  onDismissRestoreNotice,
  onCompare,
  onRestoreSnapshot,
}: TimeTravelDiffPanelProps) {
  const orderedNewestFirst = [...snapshots].sort(
    (a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt),
  );
  const [selectedSnapshotId, setSelectedSnapshotId] = useState<string | null>(
    orderedNewestFirst[0]?.id ?? null,
  );
  const [dismissedStaleId, setDismissedStaleId] = useState<string | null>(null);
  const [olderChoiceId, setOlderChoiceId] = useState<string>(
    orderedNewestFirst[1]?.id ?? orderedNewestFirst[0]?.id ?? "",
  );
  const [newerChoiceId, setNewerChoiceId] = useState<string>(
    orderedNewestFirst[0]?.id ?? "",
  );

  if (orderedNewestFirst.length === 0) {
    return null;
  }

  const selection = resolveTimeTravelCheckpointSelection(
    orderedNewestFirst,
    selectedSnapshotId,
  );
  const safeIdx = selection.index >= 0 ? selection.index : 0;
  const activeEntry = selection.activeEntry!;
  const showStaleBanner =
    selection.isStale &&
    selection.previousSelectedId !== null &&
    selection.previousSelectedId !== dismissedStaleId &&
    selection.staleMessage !== null;
  const effectiveOlder =
    orderedNewestFirst.some((s) => s.id === olderChoiceId)
      ? olderChoiceId
      : (orderedNewestFirst[1]?.id ?? orderedNewestFirst[0]!.id);
  const effectiveNewer =
    orderedNewestFirst.some((s) => s.id === newerChoiceId)
      ? newerChoiceId
      : orderedNewestFirst[0]!.id;

  return (
    <section
      aria-labelledby="time-travel-heading"
      className="rounded-xl border border-border bg-surface p-5 shadow-card space-y-4"
    >
      <div className="flex flex-col gap-3 border-b border-divider pb-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-center gap-2">
          <GitCompare size={16} aria-hidden="true" className="text-accent" />
          <div>
            <h2
              id="time-travel-heading"
              className="text-base font-semibold text-foreground"
            >
              Time Travel &amp; Historical Comparison
            </h2>
            <p className="text-xs text-muted">
              Navigate immutable checkpoints and diff structural window/tab changes without altering open tabs
            </p>
          </div>
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => {
              const next = orderedNewestFirst[Math.min(orderedNewestFirst.length - 1, safeIdx + 1)];
              if (next) setSelectedSnapshotId(next.id);
            }}
            disabled={safeIdx >= orderedNewestFirst.length - 1}
            className="inline-flex min-h-9 items-center gap-1 rounded-lg border border-border bg-background-secondary px-2.5 text-xs font-medium text-foreground disabled:opacity-40"
          >
            <ChevronLeft size={13} aria-hidden="true" />
            <span>Earlier</span>
          </button>
          <button
            type="button"
            onClick={() => {
              const next = orderedNewestFirst[Math.max(0, safeIdx - 1)];
              if (next) setSelectedSnapshotId(next.id);
            }}
            disabled={safeIdx <= 0}
            className="inline-flex min-h-9 items-center gap-1 rounded-lg border border-border bg-background-secondary px-2.5 text-xs font-medium text-foreground disabled:opacity-40"
          >
            <span>Newer</span>
            <ChevronRight size={13} aria-hidden="true" />
          </button>
          <button
            type="button"
            onClick={() => {
              const latest = orderedNewestFirst[0];
              if (latest) setSelectedSnapshotId(latest.id);
            }}
            disabled={safeIdx === 0}
            className="inline-flex min-h-9 items-center gap-1 rounded-lg border border-border bg-background-secondary px-2.5 text-xs font-medium text-foreground disabled:opacity-40"
          >
            <SkipForward size={13} aria-hidden="true" />
            <span>Latest</span>
          </button>
        </div>
      </div>

      {/* Selected timeline checkpoint readout */}
      <div className="flex flex-col gap-2 rounded-lg border border-divider bg-background-secondary/50 p-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="min-w-0">
          <p className="text-xs font-semibold text-foreground">
            Selected (#{safeIdx + 1} of {orderedNewestFirst.length}):{" "}
            {activeEntry.name}
          </p>
          <p className="mt-0.5 text-[11px] text-muted">
            {activeEntry.deviceLabel} · {activeEntry.tabCount} tabs · trigger:{" "}
            {activeEntry.trigger} · {activeEntry.createdAt.slice(0, 19).replace("T", " ")} UTC
          </p>
        </div>
        <button
          type="button"
          onClick={() => onRestoreSnapshot(activeEntry.id)}
          className="inline-flex min-h-9 shrink-0 items-center gap-1 rounded-lg bg-accent-solid px-3 text-xs font-medium text-accent-foreground"
        >
          {isLiveMode ? "Preview & Extension Restore" : "Preview & Restore Checkpoint"}
        </button>
      </div>

      {showStaleBanner ? (
        <div
          role="status"
          className="flex items-start justify-between gap-3 rounded-lg border border-warning/35 bg-warning/10 p-3 text-xs text-foreground-secondary"
        >
          <div className="flex items-start gap-2">
            <AlertTriangle size={14} className="mt-0.5 shrink-0 text-warning" aria-hidden="true" />
            <p>{selection.staleMessage}</p>
          </div>
          <button
            type="button"
            onClick={() => setDismissedStaleId(selection.previousSelectedId)}
            aria-label="Dismiss stale checkpoint notice"
            className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded text-muted hover:text-foreground"
          >
            <X size={13} aria-hidden="true" />
          </button>
        </div>
      ) : null}

      {restoreNotice ? (
        <div
          role={restoreNotice.tone === "error" ? "alert" : "status"}
          className={`flex items-start justify-between gap-3 rounded-lg border p-3 text-xs ${
            restoreNotice.tone === "error"
              ? "border-error/35 bg-error/10 text-error"
              : restoreNotice.tone === "success"
                ? "border-success/35 bg-success/10 text-foreground-secondary"
                : "border-accent/35 bg-accent/10 text-foreground-secondary"
          }`}
        >
          <div className="flex items-start gap-2">
            {restoreNotice.tone === "error" ? (
              <AlertTriangle size={15} className="mt-0.5 shrink-0 text-error" aria-hidden="true" />
            ) : restoreNotice.tone === "success" ? (
              <CheckCircle2 size={15} className="mt-0.5 shrink-0 text-success" aria-hidden="true" />
            ) : (
              <Info size={15} className="mt-0.5 shrink-0 text-accent" aria-hidden="true" />
            )}
            <div className="space-y-0.5">
              <p className="font-semibold text-foreground">{restoreNotice.title}</p>
              <p>{restoreNotice.description}</p>
            </div>
          </div>
          {onDismissRestoreNotice ? (
            <button
              type="button"
              onClick={onDismissRestoreNotice}
              aria-label="Dismiss Time Travel restore guidance"
              className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded text-muted hover:text-foreground"
            >
              <X size={13} aria-hidden="true" />
            </button>
          ) : null}
        </div>
      ) : null}

      {/* Compare controls */}
      {orderedNewestFirst.length >= 2 ? (
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
          <label className="text-xs text-muted">
            <span className="mb-1 block">Older checkpoint</span>
            <select
              value={effectiveOlder}
              onChange={(e) => setOlderChoiceId(e.target.value)}
              className="w-full rounded-lg border border-border bg-background-secondary px-2.5 py-2 text-xs text-foreground"
            >
              {orderedNewestFirst.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name} ({s.createdAt.slice(11, 19)})
                </option>
              ))}
            </select>
          </label>
          <label className="text-xs text-muted">
            <span className="mb-1 block">Newer checkpoint</span>
            <select
              value={effectiveNewer}
              onChange={(e) => setNewerChoiceId(e.target.value)}
              className="w-full rounded-lg border border-border bg-background-secondary px-2.5 py-2 text-xs text-foreground"
            >
              {orderedNewestFirst.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name} ({s.createdAt.slice(11, 19)})
                </option>
              ))}
            </select>
          </label>
          <div className="flex items-end">
            <button
              type="button"
              disabled={isComparing || effectiveOlder === effectiveNewer}
              onClick={() => onCompare(effectiveOlder, effectiveNewer)}
              className="inline-flex min-h-9 w-full items-center justify-center gap-1.5 rounded-lg border border-border-strong bg-surface-elevated px-3 text-xs font-medium text-foreground disabled:opacity-45"
            >
              <GitCompare size={13} aria-hidden="true" />
              <span>{isComparing ? "Comparing..." : "Compare Checkpoints"}</span>
            </button>
          </div>
        </div>
      ) : null}

      {comparisonError ? (
        <p className="rounded-lg border border-error/30 bg-error/10 p-2.5 text-xs text-error">
          {comparisonError}
        </p>
      ) : null}

      {comparisonDiff ? (
        <div className="space-y-2 rounded-lg border border-divider bg-background-secondary/40 p-3 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-semibold text-foreground">
              {comparisonDiff.summary}
            </span>
            <span className="font-mono text-[11px] text-muted">
              {comparisonDiff.lineageRelation} · {comparisonDiff.identityBasis}
            </span>
          </div>
          {comparisonDiff.ambiguityNotes.map((note, idx) => (
            <p key={idx} className="text-[11px] text-warning">
              Note: {note}
            </p>
          ))}
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            <div className="rounded border border-divider bg-surface p-2">
              <span className="block text-[11px] text-muted">Added tabs</span>
              <span className="font-mono font-semibold text-success">
                +{comparisonDiff.addedTabs.length}
              </span>
            </div>
            <div className="rounded border border-divider bg-surface p-2">
              <span className="block text-[11px] text-muted">Removed tabs</span>
              <span className="font-mono font-semibold text-error">
                -{comparisonDiff.removedTabs.length}
              </span>
            </div>
            <div className="rounded border border-divider bg-surface p-2">
              <span className="block text-[11px] text-muted">URL changes</span>
              <span className="font-mono font-semibold text-foreground">
                {comparisonDiff.changedUrlTabs.length}
              </span>
            </div>
            <div className="rounded border border-divider bg-surface p-2">
              <span className="block text-[11px] text-muted">Pin/Active shifts</span>
              <span className="font-mono font-semibold text-foreground">
                {comparisonDiff.pinnedTabChanges.length +
                  comparisonDiff.activeTabChanges.length}
              </span>
            </div>
          </div>
        </div>
      ) : null}
    </section>
  );
}

export interface RecoveryIntelligencePanelProps {
  intelligence: RecoveryIntelligenceReport | null;
  conflicts: LiveConflictDto[];
  isResolvingConflictId: string | null;
  onRestoreRecommended: (snapshotId: string) => void;
  onResolveConflict: (
    conflict: LiveConflictDto,
    strategy: "keep_local" | "keep_remote" | "keep_both" | "dismissed",
  ) => void;
}

export function RecoveryIntelligencePanel({
  intelligence,
  conflicts,
  isResolvingConflictId,
  onRestoreRecommended,
  onResolveConflict,
}: RecoveryIntelligencePanelProps) {
  const openConflicts = conflicts.filter((c) => c.resolutionStatus === "open");
  const recommended = intelligence?.recommendedCandidate ?? null;
  const [selectedConflictId, setSelectedConflictId] = useState<string | null>(null);
  const effectiveSelectedConflictId = resolveActiveConflictId(
    openConflicts,
    selectedConflictId,
  );

  return (
    <div className="space-y-4">
      <section
        aria-labelledby="recovery-intel-heading"
        className="rounded-xl border border-border bg-surface p-5 shadow-card space-y-3"
      >
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-divider pb-3">
          <div className="flex items-center gap-2">
            <Cpu size={16} aria-hidden="true" className="text-accent" />
            <div>
              <h2
                id="recovery-intel-heading"
                className="text-base font-semibold text-foreground"
              >
                Recovery Intelligence Engine
              </h2>
              <p className="text-xs text-muted">
                Deterministic integrity, completeness, lineage, and conflict-aware candidate ranking
              </p>
            </div>
          </div>
          {intelligence ? (
            <span className="rounded-full border border-border bg-background-secondary px-2.5 py-0.5 font-mono text-[11px] text-foreground">
              {intelligence.overallReadiness}
            </span>
          ) : null}
        </div>

        {!recommended ? (
          <p className="text-xs text-muted">
            No verified recoverable candidates are currently available.
          </p>
        ) : (
          <div className="space-y-3">
            <div className="flex flex-col gap-3 rounded-lg border border-success/30 bg-success/5 p-3.5 sm:flex-row sm:items-center sm:justify-between">
              <div className="min-w-0 space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <ShieldCheck size={15} className="text-success" aria-hidden="true" />
                  <span className="text-sm font-semibold text-foreground">
                    Recommended: {recommended.entry.name}
                  </span>
                  <span className="font-mono text-xs font-semibold text-success">
                    Score {recommended.score}/100 ({recommended.confidence} confidence)
                  </span>
                </div>
                <p className="text-xs text-foreground-secondary">
                  {recommended.confidenceMeaning}
                </p>
                <p className="text-[11px] text-muted">
                  Reasons: {recommended.reasons.join(" · ") || "Verified checkpoint"}
                </p>
                {recommended.downgradeReasons.length > 0 ? (
                  <p className="text-[11px] text-warning">
                    Caveats: {recommended.downgradeReasons.join(" · ")}
                  </p>
                ) : null}
              </div>
              <button
                type="button"
                onClick={() => onRestoreRecommended(recommended.candidateId)}
                className="inline-flex min-h-10 shrink-0 items-center justify-center rounded-lg bg-accent-solid px-3.5 text-xs font-medium text-accent-foreground"
              >
                Preview Recommended
              </button>
            </div>

            {intelligence && intelligence.excludedCandidates.length > 0 ? (
              <p className="text-[11px] text-warning">
                Excluded {intelligence.excludedCandidates.length} unrecoverable or corrupt candidate(s).
              </p>
            ) : null}
          </div>
        )}
      </section>

      {openConflicts.length > 0 ? (
        <section
          aria-labelledby="conflicts-heading"
          className="rounded-xl border border-warning/40 bg-surface p-5 shadow-card space-y-3"
        >
          <div className="flex items-center gap-2 border-b border-divider pb-3">
            <ShieldAlert size={16} className="text-warning" aria-hidden="true" />
            <div>
              <h2
                id="conflicts-heading"
                className="text-base font-semibold text-foreground"
              >
                Open Sync Conflicts ({openConflicts.length})
              </h2>
              <p className="text-xs text-muted">
                Both competing snapshots are preserved safely until you choose a resolution strategy
              </p>
            </div>
          </div>

          <ul className="divide-y divide-divider">
            {openConflicts.map((conflict) => {
              const busy = isResolvingConflictId === conflict.id;
              const isSelected = effectiveSelectedConflictId === conflict.id;
              return (
                <li
                  key={conflict.id}
                  onClick={() => setSelectedConflictId(conflict.id)}
                  aria-current={isSelected ? "true" : undefined}
                  className={`flex flex-col gap-2 py-3 first:pt-0 last:pb-0 sm:flex-row sm:items-center sm:justify-between ${
                    isSelected ? "rounded-lg bg-warning/5 px-2 ring-1 ring-warning/40" : ""
                  }`}
                >
                  <div className="min-w-0">
                    <p className="text-xs font-semibold text-foreground">
                      {conflict.classification} (v{conflict.version})
                    </p>
                    <p className="mt-0.5 font-mono text-[11px] text-muted">
                      Key: {conflict.conflictKey} · Local tabs:{" "}
                      {conflict.localSummary?.tabCount ?? "?"} · Remote tabs:{" "}
                      {conflict.remoteSummary?.tabCount ?? "?"}
                    </p>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => onResolveConflict(conflict, "keep_local")}
                      className="rounded-md border border-border bg-background-secondary px-2.5 py-1.5 text-xs font-medium text-foreground disabled:opacity-45"
                    >
                      Keep Local
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => onResolveConflict(conflict, "keep_remote")}
                      className="rounded-md border border-border bg-background-secondary px-2.5 py-1.5 text-xs font-medium text-foreground disabled:opacity-45"
                    >
                      Keep Remote
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => onResolveConflict(conflict, "keep_both")}
                      className="rounded-md bg-accent-solid px-2.5 py-1.5 text-xs font-medium text-accent-foreground disabled:opacity-45"
                    >
                      Keep Both
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => onResolveConflict(conflict, "dismissed")}
                      className="rounded-md border border-border px-2.5 py-1.5 text-xs text-muted disabled:opacity-45"
                    >
                      Dismiss
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
        </section>
      ) : null}
    </div>
  );
}

export interface ConnectedDevicesPanelProps {
  devices: LiveDeviceDto[];
  extensionBridge: ExtensionBridgeResult | null;
  onRenameDevice: (deviceId: string, label: string) => void;
  onRevokeDevice: (deviceId: string) => void;
  onRefreshExtension: () => void;
}

export function ConnectedDevicesPanel({
  devices,
  extensionBridge,
  onRenameDevice,
  onRevokeDevice,
  onRefreshExtension,
}: ConnectedDevicesPanelProps) {
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draftLabel, setDraftLabel] = useState("");

  return (
    <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
      <section
        aria-labelledby="devices-panel-heading"
        className="rounded-xl border border-border bg-surface p-5 shadow-card space-y-3"
      >
        <div className="flex items-center gap-2 border-b border-divider pb-3">
          <Laptop size={16} className="text-accent" aria-hidden="true" />
          <div>
            <h2
              id="devices-panel-heading"
              className="text-base font-semibold text-foreground"
            >
              Connected Devices ({devices.length})
            </h2>
            <p className="text-xs text-muted">
              Manage authenticated browsers linked to your RELAY account
            </p>
          </div>
        </div>

        {devices.length === 0 ? (
          <p className="text-xs text-muted">
            No registered cloud devices found yet. Sign in inside the RELAY Chrome extension to register a workstation.
          </p>
        ) : (
          <ul className="divide-y divide-divider">
            {devices.map((device) => (
              <li key={device.id} className="space-y-2 py-2.5 first:pt-0 last:pb-0">
                <div className="flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <p className="truncate text-xs font-semibold text-foreground">
                      {device.deviceLabel}
                    </p>
                    <p className="font-mono text-[11px] text-muted">
                      {device.status} · {device.syncStatus} · {device.snapshotCount ?? 0} snapshots
                    </p>
                  </div>
                  {device.status === "active" ? (
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => {
                          setEditingId(device.id);
                          setDraftLabel(device.deviceLabel);
                        }}
                        className="rounded border border-border px-2 py-1 text-[11px] text-foreground"
                      >
                        Rename
                      </button>
                      <button
                        type="button"
                        onClick={() => onRevokeDevice(device.id)}
                        className="rounded border border-error/30 bg-error/10 px-2 py-1 text-[11px] text-error"
                      >
                        Revoke
                      </button>
                    </div>
                  ) : null}
                </div>
                {editingId === device.id ? (
                  <div className="flex items-center gap-1.5">
                    <input
                      type="text"
                      value={draftLabel}
                      onChange={(e) => setDraftLabel(e.target.value)}
                      className="flex-1 rounded border border-border bg-background-secondary px-2 py-1 text-xs text-foreground"
                    />
                    <button
                      type="button"
                      onClick={() => {
                        if (draftLabel.trim()) {
                          onRenameDevice(device.id, draftLabel.trim());
                        }
                        setEditingId(null);
                      }}
                      className="rounded bg-accent-solid px-2.5 py-1 text-xs text-accent-foreground"
                    >
                      Save
                    </button>
                  </div>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </section>

      <section
        aria-labelledby="ext-bridge-heading"
        className="rounded-xl border border-border bg-surface p-5 shadow-card space-y-3"
      >
        <div className="flex items-center justify-between gap-2 border-b border-divider pb-3">
          <div className="flex items-center gap-2">
            <Plug size={16} className="text-accent-secondary" aria-hidden="true" />
            <div>
              <h2
                id="ext-bridge-heading"
                className="text-base font-semibold text-foreground"
              >
                Chrome Extension Bridge
              </h2>
              <p className="text-xs text-muted">
                Redacted local storage &amp; outbox health from RELAY MV3 worker
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onRefreshExtension}
            className="inline-flex items-center gap-1 rounded-lg border border-border bg-background-secondary px-2.5 py-1.5 text-xs text-foreground"
          >
            <RefreshCw size={12} aria-hidden="true" />
            <span>Probe</span>
          </button>
        </div>

        {extensionBridge?.connected ? (
          <dl className="grid grid-cols-2 gap-2 text-xs">
            <div className="rounded border border-divider bg-background-secondary/50 p-2">
              <dt className="text-muted">Local IDB Snapshots</dt>
              <dd className="font-mono font-semibold text-foreground">
                {extensionBridge.telemetry.storageUsage.snapshotCount}
              </dd>
            </div>
            <div className="rounded border border-divider bg-background-secondary/50 p-2">
              <dt className="text-muted">Pending Outbox</dt>
              <dd className="font-mono font-semibold text-foreground">
                {extensionBridge.telemetry.outbox.pendingCount +
                  extensionBridge.telemetry.outbox.retryScheduledCount}
              </dd>
            </div>
            <div className="rounded border border-divider bg-background-secondary/50 p-2">
              <dt className="text-muted">Sync Status</dt>
              <dd className="font-mono font-semibold text-foreground">
                {extensionBridge.telemetry.sync.lastSyncStatus}
              </dd>
            </div>
            <div className="rounded border border-divider bg-background-secondary/50 p-2">
              <dt className="text-muted">Storage Health</dt>
              <dd className="font-mono font-semibold text-foreground">
                {extensionBridge.telemetry.storageUsage.health}
              </dd>
            </div>
          </dl>
        ) : (
          <div className="flex items-start gap-2 rounded-lg border border-divider bg-background-secondary/50 p-3 text-xs text-muted">
            <AlertTriangle size={14} className="mt-0.5 shrink-0 text-warning" aria-hidden="true" />
            <p>
              {extensionBridge?.message ??
                "Chrome extension runtime is not connected. Configure your RELAY Extension ID in Settings when running inside Chrome."}
            </p>
          </div>
        )}
      </section>
    </div>
  );
}
