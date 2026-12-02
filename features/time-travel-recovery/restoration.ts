import type { LocalPersistenceStore } from "../local-persistence/repository.js";
import type { PersistedSnapshotRecord } from "../local-persistence/types.js";
import { buildRestorePreview, executeSnapshotRestore, type BrowserRestoreApi } from "../session-restoration/restorer.js";
import type {
  HistoricalRestoreError,
  HistoricalRestoreOutcome,
  HistoricalRestoreRequest,
} from "./types.js";

export async function previewOrRestoreHistoricalCheckpoint(
  request: HistoricalRestoreRequest,
  deps: {
    localStore: LocalPersistenceStore;
    browserRestoreApi?: BrowserRestoreApi;
    downloadRemoteSnapshot?: (
      cloudSnapshotId: string,
    ) => Promise<
      | { ok: true; record: PersistedSnapshotRecord; imported: boolean }
      | { ok: false; reason: string }
    >;
    openTabUrls?: string[];
  },
): Promise<HistoricalRestoreOutcome | HistoricalRestoreError> {
  if (request.entry.integrityStatus === "corrupt") {
    return {
      ok: false,
      code: "CORRUPT_SNAPSHOT",
      message: "Snapshot failed SHA-256 integrity verification and cannot be restored.",
    };
  }

  let localId = request.entry.localSnapshotId;
  let importedFromCloud = false;
  let record: PersistedSnapshotRecord | null = null;

  if (localId) {
    try {
      record = await deps.localStore.getSnapshotById(localId);
    } catch {
      return {
        ok: false,
        code: "CORRUPT_SNAPSHOT",
        message: "Local snapshot failed SHA-256 integrity check on read.",
      };
    }
  }

  if (!record && request.entry.cloudSnapshotId && deps.downloadRemoteSnapshot) {
    const dl = await deps.downloadRemoteSnapshot(request.entry.cloudSnapshotId);
    if (!dl.ok) {
      return {
        ok: false,
        code: "REMOTE_UNAVAILABLE",
        message: dl.reason,
      };
    }
    record = dl.record;
    localId = dl.record.id;
    importedFromCloud = dl.imported;
  }

  if (!record || !localId) {
    return {
      ok: false,
      code: "NOT_FOUND",
      message: "Historical snapshot payload is unavailable locally or remotely.",
    };
  }

  const preview = buildRestorePreview(record, request.mode, {
    openTabUrls: deps.openTabUrls,
  });

  if (!request.confirmed) {
    return {
      ok: true,
      importedFromCloud,
      localSnapshotId: localId,
      preview,
    };
  }

  if (!deps.browserRestoreApi) {
    return {
      ok: false,
      code: "RESTORE_FAILED",
      message: "Browser restore API is unavailable in this environment.",
    };
  }

  const restoreRes = await executeSnapshotRestore(
    {
      snapshotId: localId,
      mode: request.mode,
      confirmed: true,
      recoveryEventId: request.recoveryEventId ?? null,
    },
    {
      localStore: deps.localStore,
      browserRestoreApi: deps.browserRestoreApi,
    },
  );

  if (!restoreRes.ok) {
    return {
      ok: false,
      code:
        restoreRes.code === "CONFIRMATION_REQUIRED"
          ? "CONFIRMATION_REQUIRED"
          : restoreRes.code === "SNAPSHOT_CORRUPT"
            ? "CORRUPT_SNAPSHOT"
            : "RESTORE_FAILED",
      message: restoreRes.message,
    };
  }

  return {
    ok: true,
    importedFromCloud,
    localSnapshotId: localId,
    preview,
    report: restoreRes.report,
  };
}
