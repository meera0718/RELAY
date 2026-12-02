import type { ExtensionAuthManager } from "../cloud-sync/auth.js";
import type {
  RemoteSyncSnapshotMetadata,
  SyncReconciliationPlan,
} from "../cloud-sync/types.js";
import type { LocalPersistenceStore } from "../local-persistence/repository.js";
import type {
  LocalConflictRecord,
  PersistedSnapshotRecord,
} from "../local-persistence/types.js";

function summarizeSnapshot(record: PersistedSnapshotRecord | null) {
  if (!record) {
    return null;
  }
  const allTabs = record.canonical.windows.flatMap((w) => w.tabs);
  return {
    windowCount: record.canonical.summary.windowCount,
    tabCount: record.canonical.summary.tabCount,
    pinnedCount: allTabs.filter((t) => t.pinned).length,
    activeTitles: allTabs
      .filter((t) => t.active)
      .map((t) => t.title)
      .slice(0, 4),
  };
}

export function isGenuineConflictPair(
  local: PersistedSnapshotRecord,
  remote: RemoteSyncSnapshotMetadata,
): boolean {
  if (local.cloudSnapshotId === remote.id) {
    return false;
  }
  if (
    local.idempotencyKey === remote.idempotencyKey &&
    (local.remoteChecksumSha256 === remote.checksumSha256 ||
      local.checksumSha256 === remote.checksumSha256)
  ) {
    return false;
  }
  if (local.stateFingerprint && remote.id && local.cloudSnapshotId === remote.id) {
    return false;
  }
  return true;
}

export function buildDeterministicConflictKey(
  localSnapshotId: string,
  remoteSnapshotId: string,
): string {
  return `conflict:${localSnapshotId}:${remoteSnapshotId}`.slice(0, 150);
}

export async function detectAndRecordConflicts(deps: {
  localStore: LocalPersistenceStore;
  authManager: ExtensionAuthManager;
  fetchFn?: typeof fetch;
  reconciliation: SyncReconciliationPlan;
  importedSnapshots: Map<string, PersistedSnapshotRecord>;
  localDeviceId: string | null;
  localDeviceLabel: string;
  nowMs?: () => number;
}): Promise<LocalConflictRecord[]> {
  const fetcher = deps.fetchFn ?? globalThis.fetch;
  const nowIso = new Date((deps.nowMs ?? (() => Date.now()))()).toISOString();
  const recorded: LocalConflictRecord[] = [];

  for (const pair of deps.reconciliation.conflictPairs) {
    const local = await deps.localStore
      .getSnapshotById(pair.localSnapshotId)
      .catch(() => null);
    if (!local || !isGenuineConflictPair(local, pair.remoteSnapshot)) {
      continue;
    }

    const importedRemote = deps.importedSnapshots.get(pair.remoteSnapshot.id) ?? null;
    if (importedRemote && local.stateFingerprint === importedRemote.stateFingerprint) {
      // Exact duplicate browser content across devices is not a conflict.
      continue;
    }

    const localStats = summarizeSnapshot(local);
    const remoteStats = importedRemote
      ? summarizeSnapshot(importedRemote)
      : {
          windowCount: 1,
          tabCount: pair.remoteSnapshot.tabCount,
          pinnedCount: 0,
          activeTitles: [pair.remoteSnapshot.name],
        };

    const conflictKey = buildDeterministicConflictKey(
      local.id,
      pair.remoteSnapshot.id,
    );

    const diffSummary = `${deps.localDeviceLabel} (${localStats?.tabCount ?? 0} tabs) vs ${pair.remoteSnapshot.deviceLabel} (${remoteStats?.tabCount ?? pair.remoteSnapshot.tabCount} tabs)`;

    let remoteConflictId: string | null = null;
    let version = 1;

    const token = await deps.authManager.getValidAccessToken();
    const workspaceId = pair.remoteSnapshot.workspaceId;
    const sessionId = pair.remoteSnapshot.sessionId;

    if (token && workspaceId && sessionId) {
      try {
        const baseUrl = await deps.authManager.getApiBaseUrl();
        const res = await fetcher(`${baseUrl}/api/v1/sync/conflicts`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({
            workspaceId,
            sessionId,
            conflictKey,
            classification: pair.classification,
            localSnapshotId: local.id,
            remoteSnapshotId: pair.remoteSnapshot.id,
            localDeviceId: deps.localDeviceId,
            remoteDeviceId: pair.remoteSnapshot.deviceId,
            localFingerprint: local.stateFingerprint,
            remoteFingerprint: importedRemote?.stateFingerprint ?? pair.remoteSnapshot.checksumSha256,
            localSummary: localStats ?? {},
            remoteSummary: remoteStats ?? {},
          }),
        });
        if (res.ok) {
          const json = (await res.json()) as {
            data?: { id?: string; version?: number };
          };
          remoteConflictId = json.data?.id ?? null;
          version = json.data?.version ?? 1;
        }
      } catch {
        // Persist conflict locally even if remote audit write encounters offline blip.
      }
    }

    const saved = await deps.localStore.upsertConflictRecord({
      conflictId: globalThis.crypto.randomUUID(),
      remoteConflictId,
      conflictKey,
      workspaceId,
      sessionId,
      classification: pair.classification,
      localSnapshotId: local.id,
      remoteSnapshotId: importedRemote?.id ?? pair.remoteSnapshot.id,
      localDeviceId: deps.localDeviceId,
      remoteDeviceId: pair.remoteSnapshot.deviceId,
      localDeviceLabel: deps.localDeviceLabel,
      remoteDeviceLabel: pair.remoteSnapshot.deviceLabel,
      localFingerprint: local.stateFingerprint,
      remoteFingerprint: importedRemote?.stateFingerprint ?? pair.remoteSnapshot.checksumSha256,
      localCapturedAt: local.createdAt,
      remoteCapturedAt: pair.remoteSnapshot.createdAt,
      differenceSummary: diffSummary,
      localStats,
      remoteStats,
      resolutionStatus: "open",
      resolutionStrategy: null,
      resolvedSnapshotId: null,
      resolvedAt: null,
      version,
      detectedAt: nowIso,
      updatedAt: nowIso,
    });
    recorded.push(saved);
  }

  return recorded;
}
