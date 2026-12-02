import type { Snapshot } from "../components/dashboard/types";

export interface TimeTravelRestoreNotice {
  tone: "info" | "success" | "error";
  title: string;
  description: string;
  snapshotId?: string;
}

export type RestoreSnapshotResolution =
  | {
      ok: false;
      reason: "already_in_progress" | "missing_or_expired";
      title: string;
      message: string;
    }
  | {
      ok: true;
      mode: "live_extension_required" | "demo_simulated";
      snapshot: Snapshot;
      title: string;
      message: string;
    };

export interface TimeTravelSelectionResolution {
  activeEntry: Snapshot | null;
  index: number;
  isStale: boolean;
  previousSelectedId: string | null;
  staleMessage: string | null;
}

export function getToastDurationMs(
  type: "success" | "warning" | "error" | "info",
  overrideMs?: number,
): number {
  if (typeof overrideMs === "number" && Number.isFinite(overrideMs) && overrideMs > 0) {
    return overrideMs;
  }
  return type === "success" ? 5500 : 9000;
}

export function resolveRestoreSnapshotRequest(input: {
  snapshotId: string;
  snapshots: readonly Snapshot[];
  isLiveMode: boolean;
  isRestoring: boolean;
}): RestoreSnapshotResolution {
  if (input.isRestoring) {
    return {
      ok: false,
      reason: "already_in_progress",
      title: "Restore already in progress",
      message: "Please wait for the active checkpoint action to finish.",
    };
  }

  const target = input.snapshots.find((s) => s.id === input.snapshotId);
  if (!target || target.status === "expired") {
    return {
      ok: false,
      reason: "missing_or_expired",
      title: "Restore unavailable",
      message: "Selected checkpoint is missing or expired and cannot be restored.",
    };
  }

  if (input.isLiveMode) {
    return {
      ok: true,
      mode: "live_extension_required",
      snapshot: target,
      title: "Restore via RELAY Chrome Extension",
      message:
        `Checkpoint "${target.name}" is preserved in the cloud. Web dashboards cannot open Chrome windows or tabs directly—open the RELAY Chrome Extension popup -> Connected Devices or Session Restoration, select this checkpoint, and confirm restoration there.`,
    };
  }

  return {
    ok: true,
    mode: "demo_simulated",
    snapshot: target,
    title: "Snapshot restored (Demo)",
    message:
      `Updated local demo workspace state from "${target.name}". (Demo mode only; no live Chrome tabs were modified.)`,
  };
}

export function resolveTimeTravelCheckpointSelection(
  orderedNewestFirst: readonly Snapshot[],
  selectedSnapshotId: string | null,
): TimeTravelSelectionResolution {
  if (orderedNewestFirst.length === 0) {
    return {
      activeEntry: null,
      index: -1,
      isStale: false,
      previousSelectedId: null,
      staleMessage: null,
    };
  }

  if (!selectedSnapshotId) {
    return {
      activeEntry: orderedNewestFirst[0]!,
      index: 0,
      isStale: false,
      previousSelectedId: null,
      staleMessage: null,
    };
  }

  const matchedIndex = orderedNewestFirst.findIndex((s) => s.id === selectedSnapshotId);
  if (matchedIndex >= 0) {
    return {
      activeEntry: orderedNewestFirst[matchedIndex]!,
      index: matchedIndex,
      isStale: false,
      previousSelectedId: null,
      staleMessage: null,
    };
  }

  return {
    activeEntry: orderedNewestFirst[0]!,
    index: 0,
    isStale: true,
    previousSelectedId: selectedSnapshotId,
    staleMessage:
      `Previously selected checkpoint is no longer in the loaded ${orderedNewestFirst.length}-checkpoint window (newer captures arrived or the checkpoint expired). Showing Latest ("${orderedNewestFirst[0]!.name}") instead.`,
  };
}
