import type { ExtensionAuthManager } from "../cloud-sync/auth.js";
import type { LocalPersistenceStore } from "../local-persistence/repository.js";
import type { LocalConflictRecord } from "../local-persistence/types.js";
import { executeSnapshotRestore, type BrowserRestoreApi } from "../session-restoration/restorer.js";
import type {
  ConflictResolutionOutcome,
  ConflictResolutionRequest,
} from "./types.js";

export function createConflictResolutionService(deps: {
  localStore: LocalPersistenceStore;
  authManager: ExtensionAuthManager;
  browserRestoreApi?: BrowserRestoreApi;
  fetchFn?: typeof fetch;
  nowMs?: () => number;
}) {
  const fetcher = deps.fetchFn ?? globalThis.fetch;
  const getNowMs = deps.nowMs ?? (() => Date.now());

  return {
    async listConflicts(status?: LocalConflictRecord["resolutionStatus"]) {
      return deps.localStore.listConflictRecords(status);
    },

    async resolveConflict(
      request: ConflictResolutionRequest,
    ): Promise<ConflictResolutionOutcome> {
      const existing = await deps.localStore.getConflictRecordById(request.conflictId);
      if (!existing) {
        return {
          ok: false,
          code: "NOT_FOUND",
          message: "Conflict record was not found",
        };
      }

      if (!request.confirmed && request.strategy !== "dismissed") {
        return {
          ok: false,
          code: "CONFIRMATION_REQUIRED",
          message: "Explicit confirmation is required before resolving a conflict",
        };
      }

      const desiredStatus: LocalConflictRecord["resolutionStatus"] =
        request.strategy === "dismissed" ? "dismissed" : "resolved";

      if (
        existing.resolutionStatus === desiredStatus &&
        existing.resolutionStrategy === request.strategy
      ) {
        return {
          ok: true,
          conflict: existing,
          idempotentReplay: true,
        };
      }

      if (
        request.expectedVersion !== undefined &&
        existing.version !== request.expectedVersion
      ) {
        return {
          ok: false,
          code: "CONCURRENCY_CONFLICT",
          message: "Conflict changed concurrently; refresh conflicts before resolving",
        };
      }

      if (existing.resolutionStatus === "resolved") {
        return {
          ok: false,
          code: "CONCURRENCY_CONFLICT",
          message: "Conflict was already resolved with another strategy",
        };
      }

      let chosenSnapshotId: string | null = null;
      if (request.strategy === "keep_local") {
        chosenSnapshotId = existing.localSnapshotId;
      } else if (
        request.strategy === "keep_remote" ||
        request.strategy === "restore_checkpoint" ||
        request.strategy === "keep_both"
      ) {
        chosenSnapshotId = existing.remoteSnapshotId ?? existing.localSnapshotId;
      }

      let restoreReport;
      if (request.strategy === "restore_checkpoint") {
        if (!chosenSnapshotId || !deps.browserRestoreApi) {
          return {
            ok: false,
            code: "INVALID_OPERATION",
            message: "Target snapshot or browser restore API unavailable",
          };
        }

        const restoreRes = await executeSnapshotRestore(
          {
            snapshotId: chosenSnapshotId,
            mode: request.restoreMode ?? "new_window",
            confirmed: true,
            operationId: `conflict-restore-${existing.conflictId}`,
          },
          {
            localStore: deps.localStore,
            browserRestoreApi: deps.browserRestoreApi,
          },
        );
        if (!restoreRes.ok) {
          return {
            ok: false,
            code: "INVALID_OPERATION",
            message: restoreRes.message,
          };
        }
        restoreReport = restoreRes.report;
      }

      const nowIso = new Date(getNowMs()).toISOString();
      let nextVersion = existing.version + 1;

      if (existing.remoteConflictId) {
        const token = await deps.authManager.getValidAccessToken();
        if (!token) {
          return {
            ok: false,
            code: "UNAUTHORIZED",
            message: "Authentication required to persist conflict resolution to cloud",
          };
        }

        const baseUrl = await deps.authManager.getApiBaseUrl();
        const res = await fetcher(
          `${baseUrl}/api/v1/sync/conflicts/${existing.remoteConflictId}/resolve`,
          {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Authorization: `Bearer ${token}`,
            },
            body: JSON.stringify({
              expectedVersion: existing.version,
              resolutionStatus: desiredStatus,
              resolutionStrategy: request.strategy,
              resolvedSnapshotId: chosenSnapshotId,
              ...(request.note ? { note: request.note } : {}),
              confirmed: request.confirmed,
            }),
          },
        );

        if (res.status === 401 || res.status === 403) {
          return {
            ok: false,
            code: "UNAUTHORIZED",
            message: "Not authorized to resolve this cloud conflict",
          };
        }
        if (res.status === 409) {
          return {
            ok: false,
            code: "CONCURRENCY_CONFLICT",
            message: "Conflict was updated remotely; refresh before applying resolution",
          };
        }
        if (!res.ok) {
          return {
            ok: false,
            code: "INVALID_OPERATION",
            message: `Cloud conflict resolution failed (${res.status})`,
          };
        }

        const remoteJson = (await res.json()) as {
          data?: { version?: number };
        };
        if (typeof remoteJson.data?.version === "number") {
          nextVersion = remoteJson.data.version;
        }
      }

      // Always protect both snapshots so neither competing history is silently destroyed.
      if (existing.localSnapshotId && request.strategy !== "dismissed") {
        await deps.localStore
          .updateSnapshotStatus(existing.localSnapshotId, {
            isProtectedRecoveryPoint: true,
            nowIso,
          })
          .catch(() => null);
      }
      if (existing.remoteSnapshotId && request.strategy !== "dismissed") {
        await deps.localStore
          .updateSnapshotStatus(existing.remoteSnapshotId, {
            isProtectedRecoveryPoint: true,
            nowIso,
          })
          .catch(() => null);
      }

      const updated = await deps.localStore.upsertConflictRecord({
        ...existing,
        resolutionStatus: desiredStatus,
        resolutionStrategy: request.strategy,
        resolvedSnapshotId: chosenSnapshotId,
        resolvedAt: desiredStatus === "dismissed" ? null : nowIso,
        version: nextVersion,
        updatedAt: nowIso,
      });

      return {
        ok: true,
        conflict: updated,
        idempotentReplay: false,
        ...(restoreReport ? { restoreReport } : {}),
      };
    },
  };
}

export type ConflictResolutionService = ReturnType<typeof createConflictResolutionService>;
