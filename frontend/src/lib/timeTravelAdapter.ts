import { analyzeRecoveryIntelligence } from "../../../features/time-travel-recovery/intelligence";
import { compareCanonicalSnapshots } from "../../../features/time-travel-recovery/timeline";
import type {
  RecoveryIntelligenceReport,
  SnapshotComparisonDiff,
} from "../../../features/time-travel-recovery/types.js";
import type { CanonicalSerializedSnapshot } from "../../../features/state-serialization/types.js";
import type {
  LocalConflictRecord,
  PersistedSnapshotRecord,
} from "../../../features/local-persistence/types.js";
import type { RemoteSyncSnapshotMetadata } from "../../../features/cloud-sync/types.js";
import type {
  LiveConflictDto,
  LiveSnapshotPayloadDto,
  LiveSyncSnapshotItem,
} from "./relayApi";

function toCanonicalFromPayload(
  payload: LiveSnapshotPayloadDto,
): CanonicalSerializedSnapshot {
  const windowMap = new Map<number, CanonicalSerializedSnapshot["windows"][number]["tabs"]>();
  let tabSeq = 1;
  for (const tab of payload.preservedTabs) {
    const parsedWin = tab.windowId ? Number.parseInt(tab.windowId, 10) : 1;
    const winId = Number.isSafeInteger(parsedWin) && parsedWin > 0 ? parsedWin : 1;
    const list = windowMap.get(winId) ?? [];
    list.push({
      tabId: tabSeq,
      windowId: winId,
      index: list.length,
      url: tab.url,
      title: tab.title,
      active: tab.active,
      pinned: tab.pinned,
      status: "complete",
      discarded: false,
      openerTabId: null,
    });
    tabSeq += 1;
    windowMap.set(winId, list);
  }

  const windows: CanonicalSerializedSnapshot["windows"] = Array.from(
    windowMap.entries(),
  ).map(([windowId, tabs], idx) => {
    const active = tabs.find((t) => t.active) ?? tabs[0] ?? null;
    return {
      windowId,
      type: "normal",
      focused: idx === 0,
      state: "normal",
      activeTabId: active ? active.tabId : null,
      tabCount: tabs.length,
      tabs,
    };
  });

  const first = windows[0]?.tabs[0];
  let primaryDomain = "relay.dev";
  if (first) {
    try {
      primaryDomain = new URL(first.url).host || "relay.dev";
    } catch {
      primaryDomain = "relay.dev";
    }
  }

  return {
    schemaVersion: 1,
    capturedAt: payload.capturedAt,
    trigger: payload.trigger === "auto" ? "periodic" : "manual",
    backendTrigger: payload.trigger === "auto" ? "auto" : "manual",
    captureMode: "full",
    activeWindowId: windows[0]?.windowId ?? null,
    activeTabId: windows[0]?.activeTabId ?? null,
    summary: {
      windowCount: windows.length,
      tabCount: payload.preservedTabs.length,
      omittedTabCount: 0,
      redactedUrlCount: 0,
      primaryDomain,
      primaryTitle: first?.title ?? payload.name,
    },
    windows,
  };
}

export function compareBackendSnapshots(
  older: LiveSnapshotPayloadDto,
  newer: LiveSnapshotPayloadDto,
): SnapshotComparisonDiff {
  return compareCanonicalSnapshots({
    olderSnapshotId: older.snapshotId,
    olderCanonical: toCanonicalFromPayload(older),
    olderParentId: older.parentSnapshotId,
    olderSessionId: older.sessionId,
    newerSnapshotId: newer.snapshotId,
    newerCanonical: toCanonicalFromPayload(newer),
    newerParentId: newer.parentSnapshotId,
    newerSessionId: newer.sessionId,
  });
}

export async function buildLiveRecoveryIntelligence(input: {
  snapshotItems: LiveSyncSnapshotItem[];
  downloadedPayloads: Map<string, LiveSnapshotPayloadDto>;
  conflicts: LiveConflictDto[];
  targetSessionId?: string | null;
}): Promise<RecoveryIntelligenceReport> {
  const localRecords: PersistedSnapshotRecord[] = [];
  const remoteOnly: RemoteSyncSnapshotMetadata[] = [];

  for (const item of input.snapshotItems) {
    const payload = input.downloadedPayloads.get(item.id);
    if (payload) {
      const canonical = toCanonicalFromPayload(payload);
      const backendPayload = {
        name: payload.name,
        description: payload.description,
        trigger: (payload.trigger === "auto" ? "auto" : "manual") as "auto" | "manual",
        preservedTabs: payload.preservedTabs.map((t) => ({
          url: t.url,
          title: t.title,
          active: t.active,
          pinned: t.pinned,
          windowId: t.windowId ?? "1",
        })),
        formDraftCount: payload.formDraftCount,
        scrollPositionSaved: payload.scrollPositionSaved,
      };
      const bytes = new TextEncoder().encode(JSON.stringify(backendPayload));
      const digest = await globalThis.crypto.subtle.digest("SHA-256", bytes.buffer);
      const checksumHex = Array.from(new Uint8Array(digest))
        .map((b) => b.toString(16).padStart(2, "0"))
        .join("");

      localRecords.push({
        id: item.id,
        schemaVersion: 1,
        canonical,
        backendPayload,
        canonicalByteLength: item.sizeBytes,
        backendPayloadByteLength: bytes.byteLength,
        checksumSha256: checksumHex,
        stateFingerprint: item.checksumSha256,
        idempotencyKey: item.idempotencyKey,
        workspaceId: item.workspaceId,
        sessionId: item.sessionId,
        trigger: canonical.trigger,
        localStatus: "synced",
        isProtectedRecoveryPoint: false,
        createdAt: item.createdAt,
        updatedAt: item.createdAt,
        cloudSnapshotId: item.id,
        sourceDeviceId: item.deviceId,
        sourceDeviceLabel: item.deviceLabel,
        parentSnapshotId: item.parentSnapshotId,
      });
    } else {
      remoteOnly.push({
        ...item,
        trigger: item.trigger,
      });
    }
  }

  const localConflicts: LocalConflictRecord[] = input.conflicts.map((c) => ({
    conflictId: c.id,
    remoteConflictId: c.id,
    conflictKey: c.conflictKey,
    workspaceId: c.workspaceId,
    sessionId: c.sessionId,
    classification: c.classification as LocalConflictRecord["classification"],
    localSnapshotId: c.localSnapshotId,
    remoteSnapshotId: c.remoteSnapshotId,
    localDeviceId: c.localDeviceId,
    remoteDeviceId: c.remoteDeviceId,
    localDeviceLabel: "Local Snapshot",
    remoteDeviceLabel: "Remote Snapshot",
    localFingerprint: null,
    remoteFingerprint: null,
    localCapturedAt: c.createdAt,
    remoteCapturedAt: c.updatedAt,
    differenceSummary: c.classification,
    localStats: null,
    remoteStats: null,
    resolutionStatus: c.resolutionStatus,
    resolutionStrategy: c.resolutionStrategy,
    resolvedSnapshotId: c.resolvedSnapshotId,
    resolvedAt: c.resolvedAt,
    version: c.version,
    detectedAt: c.createdAt,
    updatedAt: c.updatedAt,
  }));

  return analyzeRecoveryIntelligence({
    localSnapshots: localRecords,
    remoteSnapshots: remoteOnly,
    conflicts: localConflicts,
    targetSessionId: input.targetSessionId,
  });
}
