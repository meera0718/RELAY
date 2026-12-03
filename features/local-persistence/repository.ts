import type { SerializedSnapshotArtifact } from "../state-serialization/types.js";
import { serializeBackendPayloadDeterministically } from "../state-serialization/serializer.js";
import type {
  TabHistoryRecentMetaRecord,
  TabOpeningEventSource,
  TabOpeningRecentEvent,
  TabPageFrequencyRecord,
  TabSessionFrequencyRecord,
} from "../tab-history/types.js";
import {
  createIndexedDbConnectionManager,
  idbRequestToPromise,
  type IndexedDbConnectionManager,
} from "./idb.js";
import {
  DEFAULT_RETENTION_POLICY,
  LocalPersistenceError,
  STORE_CONFLICTS,
  STORE_DEVICE_CACHE,
  STORE_OUTBOX,
  STORE_RECOVERY_EVENTS,
  STORE_RESTORE_HISTORY,
  STORE_RUNTIME_META,
  STORE_SNAPSHOTS,
  STORE_SYNC_META,
  STORE_TAB_HISTORY,
  STORE_TAB_SESSION_STATS,
  type CachedDeviceRecord,
  type LocalConflictRecord,
  type LocalSnapshotStatus,
  type LocalStorageUsageSummary,
  type OutboxErrorCategory,
  type OutboxItemStatus,
  type OutboxQueueItem,
  type OutboxSummary,
  type PersistedSnapshotRecord,
  type RecoveryEventRecord,
  type RecoveryEventStatus,
  type RestoreOperationRecord,
  type RetentionPolicy,
  type RuntimeCheckpointRecord,
  type SnapshotListSummary,
  type SyncMetaRecord,
} from "./types.js";

const MAX_OUTBOX_QUEUE_SIZE = 200;
const BASE_RETRY_DELAY_MS = 60_000;
const MAX_RETRY_DELAY_MS = 30 * 60_000;

async function computePayloadSha256(jsonText: string): Promise<string> {
  const bytes = Uint8Array.from(new TextEncoder().encode(jsonText));
  const digestBuffer = await globalThis.crypto.subtle.digest(
    "SHA-256",
    bytes.buffer,
  );
  const view = new Uint8Array(digestBuffer);
  let hex = "";
  for (let i = 0; i < view.length; i += 1) {
    hex += view[i]!.toString(16).padStart(2, "0");
  }
  return hex;
}

export function computeOutboxBackoffMs(
  retryCount: number,
  jitterFraction: number = Math.random(),
): number {
  const safeRetry = Math.max(1, Math.trunc(retryCount));
  const expMs = Math.min(
    MAX_RETRY_DELAY_MS,
    BASE_RETRY_DELAY_MS * 2 ** (safeRetry - 1),
  );
  const clampedJitter = Math.min(1, Math.max(0, jitterFraction));
  // Add 0%..20% bounded positive jitter so concurrent clients spread retry load.
  return Math.round(expMs + expMs * 0.2 * clampedJitter);
}

function isQueueItemActiveOrPending(status: OutboxItemStatus): boolean {
  return (
    status === "pending" ||
    status === "in_flight" ||
    status === "retry_scheduled" ||
    status === "auth_paused"
  );
}

function toSnapshotSummary(record: PersistedSnapshotRecord): SnapshotListSummary {
  return {
    id: record.id,
    createdAt: record.createdAt,
    trigger: record.trigger,
    windowCount: record.canonical.summary.windowCount,
    tabCount: record.canonical.summary.tabCount,
    primaryDomain: record.canonical.summary.primaryDomain,
    primaryTitle: record.canonical.summary.primaryTitle,
    byteLength: record.canonicalByteLength,
    localStatus: record.localStatus,
    isProtectedRecoveryPoint: record.isProtectedRecoveryPoint,
    cloudSnapshotId: record.cloudSnapshotId,
    ...(record.sourceDeviceId !== undefined
      ? { sourceDeviceId: record.sourceDeviceId }
      : {}),
    ...(record.sourceDeviceLabel !== undefined
      ? { sourceDeviceLabel: record.sourceDeviceLabel }
      : {}),
    ...(record.isRemoteImport !== undefined
      ? { isRemoteImport: record.isRemoteImport }
      : {}),
  };
}

export interface LocalPersistenceStore {
  initialize(): Promise<void>;
  close(): void;

  saveSnapshotLocalFirst(input: {
    artifact: SerializedSnapshotArtifact;
    workspaceId?: string | null;
    sessionId?: string | null;
    sourceDeviceId?: string | null;
    sourceDeviceLabel?: string | null;
    parentSnapshotId?: string | null;
    isProtectedRecoveryPoint?: boolean;
    nowIso?: string;
  }): Promise<PersistedSnapshotRecord>;

  importRemoteSnapshot(input: {
    cloudSnapshotId: string;
    workspaceId: string;
    sessionId: string;
    sourceDeviceId: string | null;
    sourceDeviceLabel: string | null;
    parentSnapshotId: string | null;
    idempotencyKey: string;
    remoteChecksumSha256: string;
    artifact: SerializedSnapshotArtifact;
    createdAt: string;
    nowIso?: string;
  }): Promise<{ record: PersistedSnapshotRecord; imported: boolean }>;

  getSnapshotById(snapshotId: string): Promise<PersistedSnapshotRecord | null>;
  findSnapshotByCloudId(
    cloudSnapshotId: string,
  ): Promise<PersistedSnapshotRecord | null>;
  findSnapshotByIdempotencyKey(
    idempotencyKey: string,
  ): Promise<PersistedSnapshotRecord | null>;
  listSnapshots(limit?: number): Promise<SnapshotListSummary[]>;
  listAllSnapshotRecords(): Promise<PersistedSnapshotRecord[]>;
  updateSnapshotStatus(
    snapshotId: string,
    updates: {
      localStatus?: LocalSnapshotStatus;
      cloudSnapshotId?: string | null;
      isProtectedRecoveryPoint?: boolean;
      nowIso?: string;
    },
  ): Promise<PersistedSnapshotRecord | null>;
  markSnapshotRestoring(snapshotId: string, restoring: boolean): Promise<void>;

  enqueueUpload(input: {
    snapshotId: string;
    idempotencyKey: string;
    sessionId: string;
    apiBaseUrl: string;
    maxRetries?: number;
    nowIso?: string;
  }): Promise<OutboxQueueItem>;

  listOutboxItems(): Promise<OutboxQueueItem[]>;
  getDueOutboxItems(nowIso?: string): Promise<OutboxQueueItem[]>;
  getOutboxSummary(): Promise<OutboxSummary>;
  markOutboxInFlight(queueId: string, nowIso?: string): Promise<OutboxQueueItem | null>;
  recordOutboxAttemptResult(input: {
    queueId: string;
    outcome: "completed" | "retry" | "auth_paused" | "dead_letter";
    errorCategory?: OutboxErrorCategory | null;
    errorMessage?: string | null;
    cloudSnapshotId?: string | null;
    nowMs?: number;
    jitterFraction?: number;
  }): Promise<OutboxQueueItem | null>;
  retryRecoverableQueueItems(
    queueId?: string,
    nowIso?: string,
  ): Promise<number>;
  reassignOutboxSession(
    newSessionId: string,
    nowIso?: string,
  ): Promise<number>;
  resumeInterruptedQueueOnStartup(nowIso?: string): Promise<number>;

  enforceRetention(policyOverride?: Partial<RetentionPolicy>): Promise<{
    deletedCount: number;
    freedBytes: number;
  }>;
  getStorageUsage(): Promise<LocalStorageUsageSummary>;

  getRuntimeCheckpoint(): Promise<RuntimeCheckpointRecord | null>;
  saveRuntimeCheckpoint(record: RuntimeCheckpointRecord): Promise<void>;

  saveRecoveryEvent(event: RecoveryEventRecord): Promise<RecoveryEventRecord>;
  listRecoveryEvents(limit?: number): Promise<RecoveryEventRecord[]>;
  getActiveRecoveryEvent(): Promise<RecoveryEventRecord | null>;
  updateRecoveryEventStatus(
    eventId: string,
    status: RecoveryEventStatus,
    resolvedAt?: string | null,
  ): Promise<RecoveryEventRecord | null>;

  saveRestoreOperation(record: RestoreOperationRecord): Promise<void>;
  listRestoreOperations(limit?: number): Promise<RestoreOperationRecord[]>;

  getSyncMeta<T extends SyncMetaRecord>(key: string): Promise<T | null>;
  setSyncMeta<T extends SyncMetaRecord>(record: T): Promise<void>;
  deleteSyncMeta(key: string): Promise<void>;

  upsertConflictRecord(record: LocalConflictRecord): Promise<LocalConflictRecord>;
  listConflictRecords(
    status?: LocalConflictRecord["resolutionStatus"],
  ): Promise<LocalConflictRecord[]>;
  getConflictRecordById(conflictId: string): Promise<LocalConflictRecord | null>;

  saveDeviceCache(devices: CachedDeviceRecord[]): Promise<void>;
  listCachedDevices(): Promise<CachedDeviceRecord[]>;

  recordTabOpening(input: {
    normalizedUrl: string;
    domain: string;
    siteLabel: string;
    title: string;
    source: TabOpeningEventSource;
    browserSessionId: string;
    snapshotSessionId: string | null;
    openedAt: string;
  }): Promise<{
    page: TabPageFrequencyRecord;
    session: TabSessionFrequencyRecord;
  }>;
  getTabHistorySnapshot(
    browserSessionId?: string,
    limit?: number,
  ): Promise<{
    pages: TabPageFrequencyRecord[];
    sessionStats: TabSessionFrequencyRecord[];
    recentActivity: TabOpeningRecentEvent[];
  }>;
  clearTabHistory(): Promise<void>;
  deleteTabHistoryByDomain(domain: string): Promise<number>;
  pruneTabHistoryOlderThan(cutoffIso: string): Promise<number>;
}

export function createLocalPersistenceStore(options?: {
  connectionManager?: IndexedDbConnectionManager;
  indexedDbFactory?: IDBFactory;
  retentionPolicy?: RetentionPolicy;
}): LocalPersistenceStore {
  const conn =
    options?.connectionManager ??
    createIndexedDbConnectionManager({
      indexedDbFactory: options?.indexedDbFactory,
    });
  const policy = options?.retentionPolicy ?? DEFAULT_RETENTION_POLICY;

  async function verifySnapshotIntegrity(
    record: PersistedSnapshotRecord,
  ): Promise<void> {
    if (record.schemaVersion !== 1 || !record.backendPayload) {
      throw new LocalPersistenceError(
        "INTEGRITY_ERROR",
        "Persisted snapshot schema is invalid or corrupt",
      );
    }
    const deterministicJson = serializeBackendPayloadDeterministically(
      record.backendPayload,
    );
    const recomputedDeterministic = await computePayloadSha256(deterministicJson);
    if (recomputedDeterministic === record.checksumSha256) {
      return;
    }
    const rawJson = JSON.stringify(record.backendPayload);
    if (rawJson !== deterministicJson) {
      const recomputedRaw = await computePayloadSha256(rawJson);
      if (recomputedRaw === record.checksumSha256) {
        return;
      }
    }
    throw new LocalPersistenceError(
      "INTEGRITY_ERROR",
      `Persisted snapshot ${record.id} failed SHA-256 integrity verification`,
    );
  }

  async function runRetentionCleanupInTx(
    tx: IDBTransaction,
    effectivePolicy: RetentionPolicy,
    forceFreeBytes = 0,
  ): Promise<{ deletedCount: number; freedBytes: number }> {
    const snapStore = tx.objectStore(STORE_SNAPSHOTS);
    const outboxStore = tx.objectStore(STORE_OUTBOX);

    const [allSnapshots, allOutbox] = await Promise.all([
      idbRequestToPromise(snapStore.getAll()) as Promise<PersistedSnapshotRecord[]>,
      idbRequestToPromise(outboxStore.getAll()) as Promise<OutboxQueueItem[]>,
    ]);

    const referencedByRecovery = new Set<string>();
    try {
      const recoveryStore = tx.objectStore(STORE_RECOVERY_EVENTS);
      const events = (await idbRequestToPromise(
        recoveryStore.getAll(),
      )) as RecoveryEventRecord[];
      for (const ev of events) {
        if (ev.status === "active" && ev.candidateSnapshotId) {
          referencedByRecovery.add(ev.candidateSnapshotId);
        }
      }
    } catch {
      // Recovery store may not be included by custom callers.
    }

    const referencedByQueue = new Set<string>();
    for (const item of allOutbox) {
      if (item.status !== "completed") {
        referencedByQueue.add(item.snapshotId);
      }
    }

    // Sort newest first so we keep recent checkpoints untouched.
    const sortedNewestFirst = [...allSnapshots].sort((a, b) =>
      b.createdAt.localeCompare(a.createdAt),
    );

    const recentProtectedIds = new Set(
      sortedNewestFirst
        .slice(0, effectivePolicy.preserveRecentCount)
        .map((s) => s.id),
    );

    let totalBytes = sortedNewestFirst.reduce(
      (sum, s) => sum + s.canonicalByteLength,
      0,
    );
    let remainingCount = sortedNewestFirst.length;
    const targetBytes = Math.max(
      0,
      effectivePolicy.maxTotalBytes - forceFreeBytes,
    );

    let deletedCount = 0;
    let freedBytes = 0;

    // Inspect oldest first for eviction while honoring all safety invariants.
    for (let i = sortedNewestFirst.length - 1; i >= 0; i -= 1) {
      if (
        remainingCount <= effectivePolicy.maxSnapshots &&
        totalBytes <= targetBytes
      ) {
        break;
      }

      const candidate = sortedNewestFirst[i]!;
      if (
        candidate.isProtectedRecoveryPoint ||
        candidate.localStatus === "restoring" ||
        candidate.localStatus === "sync_pending" ||
        candidate.localStatus === "sync_failed" ||
        recentProtectedIds.has(candidate.id) ||
        referencedByQueue.has(candidate.id) ||
        referencedByRecovery.has(candidate.id)
      ) {
        continue;
      }

      await idbRequestToPromise(snapStore.delete(candidate.id));
      remainingCount -= 1;
      totalBytes -= candidate.canonicalByteLength;
      deletedCount += 1;
      freedBytes += candidate.canonicalByteLength;
    }

    return { deletedCount, freedBytes };
  }

  return {
    async initialize(): Promise<void> {
      await conn.open();
    },

    close(): void {
      conn.close();
    },

    async saveSnapshotLocalFirst(input): Promise<PersistedSnapshotRecord> {
      const nowIso = input.nowIso ?? new Date().toISOString();
      const { artifact } = input;

      const writeSnapshot = async (
        runRetentionFirst: boolean,
      ): Promise<PersistedSnapshotRecord> =>
        conn.withTransaction(
          [STORE_SNAPSHOTS, STORE_OUTBOX, STORE_RECOVERY_EVENTS],
          "readwrite",
          async (tx) => {
            if (runRetentionFirst) {
              await runRetentionCleanupInTx(
                tx,
                policy,
                artifact.canonicalByteLength,
              );
            }

            const snapStore = tx.objectStore(STORE_SNAPSHOTS);
            const allExisting = (await idbRequestToPromise(
              snapStore.getAll(),
            )) as PersistedSnapshotRecord[];

            const existingByIdem = allExisting.find(
              (s) => s.idempotencyKey === artifact.idempotencyKey,
            );
            if (existingByIdem) {
              return existingByIdem;
            }

            const record: PersistedSnapshotRecord = {
              id: globalThis.crypto.randomUUID(),
              schemaVersion: 1,
              canonical: artifact.canonical,
              backendPayload: artifact.backendPayload,
              canonicalByteLength: artifact.canonicalByteLength,
              backendPayloadByteLength: artifact.backendPayloadByteLength,
              checksumSha256: artifact.checksumSha256,
              stateFingerprint: artifact.stateFingerprint,
              idempotencyKey: artifact.idempotencyKey,
              workspaceId: input.workspaceId ?? null,
              sessionId: input.sessionId ?? null,
              trigger: artifact.canonical.trigger,
              localStatus: "stored",
              isProtectedRecoveryPoint: Boolean(
                input.isProtectedRecoveryPoint,
              ),
              createdAt: artifact.canonical.capturedAt || nowIso,
              updatedAt: nowIso,
              cloudSnapshotId: null,
              sourceDeviceId: input.sourceDeviceId ?? null,
              sourceDeviceLabel: input.sourceDeviceLabel ?? null,
              parentSnapshotId: input.parentSnapshotId ?? null,
              isRemoteImport: false,
            };

            await idbRequestToPromise(snapStore.put(record));
            await runRetentionCleanupInTx(tx, policy, 0);
            return record;
          },
        );

      try {
        return await writeSnapshot(false);
      } catch (err) {
        if (
          err instanceof LocalPersistenceError &&
          err.code === "QUOTA_EXCEEDED"
        ) {
          // Retry once after explicitly freeing oldest unprotected snapshots.
          return writeSnapshot(true);
        }
        throw err;
      }
    },

    async getSnapshotById(
      snapshotId: string,
    ): Promise<PersistedSnapshotRecord | null> {
      const record = await conn.withTransaction(
        [STORE_SNAPSHOTS],
        "readonly",
        async (tx) => {
          const snapStore = tx.objectStore(STORE_SNAPSHOTS);
          const result = (await idbRequestToPromise(
            snapStore.get(snapshotId),
          )) as PersistedSnapshotRecord | undefined;
          return result ?? null;
        },
      );

      if (!record) {
        return null;
      }

      await verifySnapshotIntegrity(record);
      return record;
    },

    async importRemoteSnapshot(input) {
      const nowIso = input.nowIso ?? new Date().toISOString();
      return conn.withTransaction(
        [STORE_SNAPSHOTS, STORE_OUTBOX],
        "readwrite",
        async (tx) => {
          const snapStore = tx.objectStore(STORE_SNAPSHOTS);
          const allExisting = (await idbRequestToPromise(
            snapStore.getAll(),
          )) as PersistedSnapshotRecord[];

          const existingByCloud = allExisting.find(
            (s) => s.cloudSnapshotId === input.cloudSnapshotId,
          );
          const existingByIdem = existingByCloud
            ? undefined
            : allExisting.find(
                (s) =>
                  s.idempotencyKey === input.idempotencyKey &&
                  s.checksumSha256 === input.artifact.checksumSha256,
              );

          const snapRecord = existingByCloud
            ? existingByCloud
            : existingByIdem
              ? {
                  ...existingByIdem,
                  cloudSnapshotId: input.cloudSnapshotId,
                  localStatus: "synced" as const,
                  sourceDeviceId:
                    existingByIdem.sourceDeviceId ?? input.sourceDeviceId,
                  sourceDeviceLabel:
                    existingByIdem.sourceDeviceLabel ?? input.sourceDeviceLabel,
                  parentSnapshotId:
                    existingByIdem.parentSnapshotId ?? input.parentSnapshotId,
                  remoteChecksumSha256: input.remoteChecksumSha256,
                  updatedAt: nowIso,
                }
              : null;

          if (snapRecord) {
            if (existingByIdem) {
              await idbRequestToPromise(snapStore.put(snapRecord));
            }
            const outboxStore = tx.objectStore(STORE_OUTBOX);
            const allOutbox = (await idbRequestToPromise(
              outboxStore.getAll(),
            )) as OutboxQueueItem[];
            for (const q of allOutbox) {
              if (
                q.status !== "completed" &&
                (q.idempotencyKey === input.idempotencyKey ||
                  q.snapshotId === snapRecord.id)
              ) {
                await idbRequestToPromise(
                  outboxStore.put({
                    ...q,
                    status: "completed",
                    lastAttemptAt: nowIso,
                    lastErrorCategory: null,
                    lastErrorMessage: null,
                  }),
                );
              }
            }
            return { record: snapRecord, imported: false };
          }

          const record: PersistedSnapshotRecord = {
            id: globalThis.crypto.randomUUID(),
            schemaVersion: 1,
            canonical: input.artifact.canonical,
            backendPayload: input.artifact.backendPayload,
            canonicalByteLength: input.artifact.canonicalByteLength,
            backendPayloadByteLength: input.artifact.backendPayloadByteLength,
            checksumSha256: input.artifact.checksumSha256,
            stateFingerprint: input.artifact.stateFingerprint,
            idempotencyKey: input.idempotencyKey,
            workspaceId: input.workspaceId,
            sessionId: input.sessionId,
            trigger: input.artifact.canonical.trigger,
            localStatus: "synced",
            isProtectedRecoveryPoint: true,
            createdAt: input.createdAt,
            updatedAt: nowIso,
            cloudSnapshotId: input.cloudSnapshotId,
            sourceDeviceId: input.sourceDeviceId,
            sourceDeviceLabel: input.sourceDeviceLabel,
            parentSnapshotId: input.parentSnapshotId,
            isRemoteImport: true,
            remoteChecksumSha256: input.remoteChecksumSha256,
          };

          await idbRequestToPromise(snapStore.put(record));
          await runRetentionCleanupInTx(tx, policy, 0);
          return { record, imported: true };
        },
      );
    },

    async findSnapshotByCloudId(cloudSnapshotId: string) {
      const all = await conn.withTransaction(
        [STORE_SNAPSHOTS],
        "readonly",
        async (tx) => {
          const snapStore = tx.objectStore(STORE_SNAPSHOTS);
          return (await idbRequestToPromise(
            snapStore.getAll(),
          )) as PersistedSnapshotRecord[];
        },
      );
      const found = all.find((s) => s.cloudSnapshotId === cloudSnapshotId);
      if (!found) {
        return null;
      }
      await verifySnapshotIntegrity(found);
      return found;
    },

    async findSnapshotByIdempotencyKey(idempotencyKey: string) {
      const all = await conn.withTransaction(
        [STORE_SNAPSHOTS],
        "readonly",
        async (tx) => {
          const snapStore = tx.objectStore(STORE_SNAPSHOTS);
          return (await idbRequestToPromise(
            snapStore.getAll(),
          )) as PersistedSnapshotRecord[];
        },
      );
      const found = all.find((s) => s.idempotencyKey === idempotencyKey);
      if (!found) {
        return null;
      }
      await verifySnapshotIntegrity(found);
      return found;
    },

    async listAllSnapshotRecords() {
      const all = await conn.withTransaction(
        [STORE_SNAPSHOTS],
        "readonly",
        async (tx) => {
          const snapStore = tx.objectStore(STORE_SNAPSHOTS);
          return (await idbRequestToPromise(
            snapStore.getAll(),
          )) as PersistedSnapshotRecord[];
        },
      );
      return [...all].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    },

    async listSnapshots(limit = 25): Promise<SnapshotListSummary[]> {
      const safeLimit = Math.max(1, Math.min(200, Math.trunc(limit)));
      const all = await conn.withTransaction(
        [STORE_SNAPSHOTS],
        "readonly",
        async (tx) => {
          const snapStore = tx.objectStore(STORE_SNAPSHOTS);
          return (await idbRequestToPromise(
            snapStore.getAll(),
          )) as PersistedSnapshotRecord[];
        },
      );

      return [...all]
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
        .slice(0, safeLimit)
        .map(toSnapshotSummary);
    },

    async updateSnapshotStatus(snapshotId, updates) {
      const nowIso = updates.nowIso ?? new Date().toISOString();
      return conn.withTransaction(
        updates.localStatus === "synced"
          ? [STORE_SNAPSHOTS, STORE_OUTBOX]
          : [STORE_SNAPSHOTS],
        "readwrite",
        async (tx) => {
          const snapStore = tx.objectStore(STORE_SNAPSHOTS);
          const existing = (await idbRequestToPromise(
            snapStore.get(snapshotId),
          )) as PersistedSnapshotRecord | undefined;
          if (!existing) {
            return null;
          }
          const updated: PersistedSnapshotRecord = {
            ...existing,
            localStatus: updates.localStatus ?? existing.localStatus,
            cloudSnapshotId:
              updates.cloudSnapshotId !== undefined
                ? updates.cloudSnapshotId
                : existing.cloudSnapshotId,
            isProtectedRecoveryPoint:
              updates.isProtectedRecoveryPoint !== undefined
                ? updates.isProtectedRecoveryPoint
                : existing.isProtectedRecoveryPoint,
            updatedAt: nowIso,
          };
          await idbRequestToPromise(snapStore.put(updated));

          if (updates.localStatus === "synced") {
            const outboxStore = tx.objectStore(STORE_OUTBOX);
            const allOutbox = (await idbRequestToPromise(
              outboxStore.getAll(),
            )) as OutboxQueueItem[];
            for (const item of allOutbox) {
              if (item.snapshotId === snapshotId && item.status !== "completed") {
                await idbRequestToPromise(
                  outboxStore.put({
                    ...item,
                    status: "completed",
                    lastAttemptAt: nowIso,
                    lastErrorCategory: null,
                    lastErrorMessage: null,
                  }),
                );
              }
            }
          }
          return updated;
        },
      );
    },

    async markSnapshotRestoring(
      snapshotId: string,
      restoring: boolean,
    ): Promise<void> {
      await conn.withTransaction(
        [STORE_SNAPSHOTS],
        "readwrite",
        async (tx) => {
          const snapStore = tx.objectStore(STORE_SNAPSHOTS);
          const existing = (await idbRequestToPromise(
            snapStore.get(snapshotId),
          )) as PersistedSnapshotRecord | undefined;
          if (!existing) {
            return;
          }
          const nextStatus: LocalSnapshotStatus = restoring
            ? "restoring"
            : existing.cloudSnapshotId !== null
              ? "synced"
              : "stored";
          await idbRequestToPromise(
            snapStore.put({
              ...existing,
              localStatus: nextStatus,
              updatedAt: new Date().toISOString(),
            }),
          );
        },
      );
    },

    async enqueueUpload(input): Promise<OutboxQueueItem> {
      const nowIso = input.nowIso ?? new Date().toISOString();
      return conn.withTransaction(
        [STORE_OUTBOX, STORE_SNAPSHOTS],
        "readwrite",
        async (tx) => {
          const outboxStore = tx.objectStore(STORE_OUTBOX);
          const snapStore = tx.objectStore(STORE_SNAPSHOTS);

          const existingAll = (await idbRequestToPromise(
            outboxStore.getAll(),
          )) as OutboxQueueItem[];

          const duplicate = existingAll.find(
            (item) =>
              item.idempotencyKey === input.idempotencyKey ||
              (item.snapshotId === input.snapshotId &&
                isQueueItemActiveOrPending(item.status)),
          );
          if (duplicate) {
            return duplicate;
          }

          const activeCount = existingAll.filter((item) =>
            isQueueItemActiveOrPending(item.status),
          ).length;
          if (activeCount >= MAX_OUTBOX_QUEUE_SIZE) {
            throw new LocalPersistenceError(
              "QUEUE_LIMIT_REACHED",
              "Offline upload outbox reached maximum capacity",
            );
          }

          const item: OutboxQueueItem = {
            queueId: globalThis.crypto.randomUUID(),
            snapshotId: input.snapshotId,
            idempotencyKey: input.idempotencyKey,
            sessionId: input.sessionId,
            apiBaseUrl: input.apiBaseUrl,
            createdAt: nowIso,
            lastAttemptAt: null,
            retryCount: 0,
            maxRetries: input.maxRetries ?? 5,
            nextRetryAt: nowIso,
            status: "pending",
            lastErrorCategory: null,
            lastErrorMessage: null,
          };

          await idbRequestToPromise(outboxStore.put(item));

          const snap = (await idbRequestToPromise(
            snapStore.get(input.snapshotId),
          )) as PersistedSnapshotRecord | undefined;
          if (snap && snap.localStatus !== "restoring") {
            await idbRequestToPromise(
              snapStore.put({
                ...snap,
                localStatus: "sync_pending",
                updatedAt: nowIso,
              }),
            );
          }

          return item;
        },
      );
    },

    async listOutboxItems(): Promise<OutboxQueueItem[]> {
      const items = await conn.withTransaction(
        [STORE_OUTBOX],
        "readonly",
        async (tx) => {
          const store = tx.objectStore(STORE_OUTBOX);
          return (await idbRequestToPromise(
            store.getAll(),
          )) as OutboxQueueItem[];
        },
      );
      return [...items].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    },

    async getDueOutboxItems(
      nowIso: string = new Date().toISOString(),
    ): Promise<OutboxQueueItem[]> {
      const all = await this.listOutboxItems();
      const nowMs = Date.parse(nowIso);
      return all.filter(
        (item) =>
          (item.status === "pending" || item.status === "retry_scheduled") &&
          Date.parse(item.nextRetryAt) <= nowMs,
      );
    },

    async getOutboxSummary(): Promise<OutboxSummary> {
      const all = await this.listOutboxItems();
      const summary: OutboxSummary = {
        pendingCount: 0,
        inFlightCount: 0,
        retryScheduledCount: 0,
        authPausedCount: 0,
        deadLetterCount: 0,
        unrecoverableCount: 0,
        completedCount: 0,
        lastErrorMessage: null,
        lastErrorCategory: null,
      };
      let latestErrorTime = "";
      let latestFallbackErrorTime = "";
      let fallbackErrorMessage: string | null = null;
      let fallbackErrorCategory: string | null = null;
      for (const item of all) {
        switch (item.status) {
          case "pending":
            summary.pendingCount += 1;
            break;
          case "in_flight":
            summary.inFlightCount += 1;
            break;
          case "retry_scheduled":
            summary.retryScheduledCount += 1;
            break;
          case "auth_paused":
            summary.authPausedCount += 1;
            break;
          case "dead_letter":
            summary.deadLetterCount += 1;
            if (item.lastErrorCategory === "local_snapshot_missing") {
              summary.unrecoverableCount = (summary.unrecoverableCount ?? 0) + 1;
            }
            break;
          case "completed":
            summary.completedCount += 1;
            break;
        }
        if (item.status !== "completed" && item.lastErrorMessage) {
          const errTs = item.lastAttemptAt ?? item.createdAt;
          if (item.lastErrorCategory === "local_snapshot_missing") {
            if (errTs >= latestFallbackErrorTime) {
              latestFallbackErrorTime = errTs;
              fallbackErrorMessage = item.lastErrorMessage;
              fallbackErrorCategory = item.lastErrorCategory;
            }
          } else if (errTs >= latestErrorTime) {
            latestErrorTime = errTs;
            summary.lastErrorMessage = item.lastErrorMessage;
            summary.lastErrorCategory = item.lastErrorCategory;
          }
        }
      }
      if (!summary.lastErrorMessage && fallbackErrorMessage) {
        summary.lastErrorMessage = fallbackErrorMessage;
        summary.lastErrorCategory = fallbackErrorCategory;
      }
      return summary;
    },

    async markOutboxInFlight(queueId, nowIso = new Date().toISOString()) {
      return conn.withTransaction([STORE_OUTBOX], "readwrite", async (tx) => {
        const store = tx.objectStore(STORE_OUTBOX);
        const existing = (await idbRequestToPromise(
          store.get(queueId),
        )) as OutboxQueueItem | undefined;
        if (!existing) {
          return null;
        }
        const updated: OutboxQueueItem = {
          ...existing,
          status: "in_flight",
          lastAttemptAt: nowIso,
        };
        await idbRequestToPromise(store.put(updated));
        return updated;
      });
    },

    async recordOutboxAttemptResult(input) {
      const nowMs = input.nowMs ?? Date.now();
      const nowIso = new Date(nowMs).toISOString();

      return conn.withTransaction(
        [STORE_OUTBOX, STORE_SNAPSHOTS],
        "readwrite",
        async (tx) => {
          const outboxStore = tx.objectStore(STORE_OUTBOX);
          const snapStore = tx.objectStore(STORE_SNAPSHOTS);
          const existing = (await idbRequestToPromise(
            outboxStore.get(input.queueId),
          )) as OutboxQueueItem | undefined;
          if (!existing) {
            return null;
          }

          let nextStatus: OutboxItemStatus;
          let nextRetryCount = existing.retryCount;
          let nextRetryAt = nowIso;

          if (input.outcome === "completed") {
            nextStatus = "completed";
          } else if (input.outcome === "auth_paused") {
            // Do not burn retries while awaiting user sign-in or token refresh.
            nextStatus = "auth_paused";
          } else if (input.outcome === "dead_letter") {
            nextRetryCount = existing.retryCount + 1;
            nextStatus = "dead_letter";
          } else {
            nextRetryCount = existing.retryCount + 1;
            if (nextRetryCount >= existing.maxRetries) {
              nextStatus = "dead_letter";
            } else {
              nextStatus = "retry_scheduled";
              const delayMs = computeOutboxBackoffMs(
                nextRetryCount,
                input.jitterFraction,
              );
              nextRetryAt = new Date(nowMs + delayMs).toISOString();
            }
          }

          const updatedItem: OutboxQueueItem = {
            ...existing,
            status: nextStatus,
            retryCount: nextRetryCount,
            lastAttemptAt: nowIso,
            nextRetryAt,
            lastErrorCategory:
              input.outcome === "completed"
                ? null
                : (input.errorCategory ?? existing.lastErrorCategory),
            lastErrorMessage:
              input.outcome === "completed"
                ? null
                : (input.errorMessage ?? existing.lastErrorMessage),
          };
          await idbRequestToPromise(outboxStore.put(updatedItem));

          const snap = (await idbRequestToPromise(
            snapStore.get(existing.snapshotId),
          )) as PersistedSnapshotRecord | undefined;
          if (snap && snap.localStatus !== "restoring") {
            const snapStatus: LocalSnapshotStatus =
              nextStatus === "completed"
                ? "synced"
                : nextStatus === "dead_letter"
                  ? "sync_failed"
                  : "sync_pending";
            await idbRequestToPromise(
              snapStore.put({
                ...snap,
                localStatus: snapStatus,
                cloudSnapshotId:
                  input.cloudSnapshotId !== undefined
                    ? input.cloudSnapshotId
                    : snap.cloudSnapshotId,
                updatedAt: nowIso,
              }),
            );
          }

          return updatedItem;
        },
      );
    },

    async retryRecoverableQueueItems(
      queueId,
      nowIso = new Date().toISOString(),
    ) {
      return conn.withTransaction([STORE_OUTBOX], "readwrite", async (tx) => {
        const store = tx.objectStore(STORE_OUTBOX);
        const all = (await idbRequestToPromise(
          store.getAll(),
        )) as OutboxQueueItem[];
        let resetCount = 0;

        const nowMs = Date.parse(nowIso);
        for (const item of all) {
          if (queueId !== undefined && item.queueId !== queueId) {
            continue;
          }
          const isStaleInFlight =
            item.status === "in_flight" &&
            (item.lastAttemptAt === null ||
              !Number.isFinite(Date.parse(item.lastAttemptAt)) ||
              (Number.isFinite(nowMs) &&
                nowMs - Date.parse(item.lastAttemptAt) >= 60_000));
          if (
            (item.status === "dead_letter" &&
              item.lastErrorCategory === "local_snapshot_missing" &&
              queueId === undefined)
          ) {
            continue;
          }
          if (
            item.status === "auth_paused" ||
            item.status === "dead_letter" ||
            item.status === "retry_scheduled" ||
            isStaleInFlight
          ) {
            await idbRequestToPromise(
              store.put({
                ...item,
                status: "pending",
                retryCount: item.status === "dead_letter" ? 0 : item.retryCount,
                nextRetryAt: nowIso,
              }),
            );
            resetCount += 1;
          }
        }
        return resetCount;
      });
    },

    async reassignOutboxSession(
      newSessionId: string,
      nowIso = new Date().toISOString(),
    ) {
      return conn.withTransaction([STORE_OUTBOX], "readwrite", async (tx) => {
        const store = tx.objectStore(STORE_OUTBOX);
        const all = (await idbRequestToPromise(
          store.getAll(),
        )) as OutboxQueueItem[];
        let updatedCount = 0;

        for (const item of all) {
          if (item.status === "completed") {
            continue;
          }
          const wasDeviceRevoked = item.lastErrorCategory === "device_revoked";
          if (item.sessionId !== newSessionId || wasDeviceRevoked) {
            await idbRequestToPromise(
              store.put({
                ...item,
                sessionId: newSessionId,
                ...(wasDeviceRevoked
                  ? {
                      status: "pending" as const,
                      retryCount: 0,
                      nextRetryAt: nowIso,
                      lastErrorCategory: null,
                      lastErrorMessage: null,
                    }
                  : {}),
              }),
            );
            updatedCount += 1;
          }
        }
        return updatedCount;
      });
    },

    async resumeInterruptedQueueOnStartup(nowIso = new Date().toISOString()) {
      return conn.withTransaction([STORE_OUTBOX], "readwrite", async (tx) => {
        const store = tx.objectStore(STORE_OUTBOX);
        const all = (await idbRequestToPromise(
          store.getAll(),
        )) as OutboxQueueItem[];
        let resumed = 0;
        for (const item of all) {
          if (item.status === "in_flight") {
            await idbRequestToPromise(
              store.put({
                ...item,
                status: "pending",
                nextRetryAt: nowIso,
              }),
            );
            resumed += 1;
          } else if (
            item.status === "pending" ||
            item.status === "retry_scheduled" ||
            item.status === "auth_paused"
          ) {
            resumed += 1;
          }
        }
        return resumed;
      });
    },

    async enforceRetention(policyOverride) {
      const merged: RetentionPolicy = {
        ...policy,
        ...policyOverride,
      };
      return conn.withTransaction(
        [STORE_SNAPSHOTS, STORE_OUTBOX, STORE_RECOVERY_EVENTS],
        "readwrite",
        async (tx) => runRetentionCleanupInTx(tx, merged, 0),
      );
    },

    async getStorageUsage(): Promise<LocalStorageUsageSummary> {
      try {
        return await conn.withTransaction(
          [STORE_SNAPSHOTS, STORE_OUTBOX],
          "readonly",
          async (tx) => {
            const snapStore = tx.objectStore(STORE_SNAPSHOTS);
            const outboxStore = tx.objectStore(STORE_OUTBOX);
            const [snaps, outbox] = await Promise.all([
              idbRequestToPromise(snapStore.getAll()) as Promise<
                PersistedSnapshotRecord[]
              >,
              idbRequestToPromise(outboxStore.getAll()) as Promise<
                OutboxQueueItem[]
              >,
            ]);

            const totalBytes = snaps.reduce(
              (acc, s) => acc + s.canonicalByteLength,
              0,
            );
            const usagePercent =
              policy.maxTotalBytes > 0
                ? Math.min(
                    100,
                    Math.round((totalBytes / policy.maxTotalBytes) * 100),
                  )
                : 0;
            const health: LocalStorageUsageSummary["health"] =
              usagePercent >= 90
                ? "critical"
                : usagePercent >= 75
                  ? "warning"
                  : "healthy";

            let pendingUploadCount = 0;
            let failedOrPausedQueueCount = 0;
            for (const item of outbox) {
              if (
                item.status === "pending" ||
                item.status === "in_flight" ||
                item.status === "retry_scheduled"
              ) {
                pendingUploadCount += 1;
              } else if (
                item.status === "auth_paused" ||
                item.status === "dead_letter"
              ) {
                failedOrPausedQueueCount += 1;
              }
            }

            return {
              available: true,
              snapshotCount: snaps.length,
              totalBytes,
              quotaLimitBytes: policy.maxTotalBytes,
              usagePercent,
              health,
              pendingUploadCount,
              failedOrPausedQueueCount,
            };
          },
        );
      } catch {
        return {
          available: false,
          snapshotCount: 0,
          totalBytes: 0,
          quotaLimitBytes: policy.maxTotalBytes,
          usagePercent: 0,
          health: "unavailable",
          pendingUploadCount: 0,
          failedOrPausedQueueCount: 0,
        };
      }
    },

    async getRuntimeCheckpoint() {
      return conn.withTransaction(
        [STORE_RUNTIME_META],
        "readonly",
        async (tx) => {
          const store = tx.objectStore(STORE_RUNTIME_META);
          const result = (await idbRequestToPromise(
            store.get("browser_state_checkpoint"),
          )) as RuntimeCheckpointRecord | undefined;
          return result ?? null;
        },
      );
    },

    async saveRuntimeCheckpoint(record) {
      await conn.withTransaction(
        [STORE_RUNTIME_META],
        "readwrite",
        async (tx) => {
          const store = tx.objectStore(STORE_RUNTIME_META);
          await idbRequestToPromise(store.put(record));
        },
      );
    },

    async saveRecoveryEvent(event) {
      return conn.withTransaction(
        [STORE_RECOVERY_EVENTS],
        "readwrite",
        async (tx) => {
          const store = tx.objectStore(STORE_RECOVERY_EVENTS);
          const existingAll = (await idbRequestToPromise(
            store.getAll(),
          )) as RecoveryEventRecord[];

          const duplicate = existingAll.find(
            (e) =>
              e.deduplicationKey === event.deduplicationKey &&
              e.status === "active",
          );
          if (duplicate) {
            return duplicate;
          }

          await idbRequestToPromise(store.put(event));

          // Bound recovery event history cleanly to newest 50 records.
          if (existingAll.length >= 50) {
            const sortedOldestFirst = [...existingAll].sort((a, b) =>
              a.detectedAt.localeCompare(b.detectedAt),
            );
            const excess = existingAll.length - 49;
            for (let i = 0; i < excess; i += 1) {
              const target = sortedOldestFirst[i];
              if (target && target.status !== "active") {
                await idbRequestToPromise(store.delete(target.eventId));
              }
            }
          }

          return event;
        },
      );
    },

    async listRecoveryEvents(limit = 20) {
      const all = await conn.withTransaction(
        [STORE_RECOVERY_EVENTS],
        "readonly",
        async (tx) => {
          const store = tx.objectStore(STORE_RECOVERY_EVENTS);
          return (await idbRequestToPromise(
            store.getAll(),
          )) as RecoveryEventRecord[];
        },
      );
      return [...all]
        .sort((a, b) => b.detectedAt.localeCompare(a.detectedAt))
        .slice(0, limit);
    },

    async getActiveRecoveryEvent() {
      const events = await this.listRecoveryEvents(20);
      return events.find((e) => e.status === "active") ?? null;
    },

    async updateRecoveryEventStatus(eventId, status, resolvedAt = null) {
      return conn.withTransaction(
        [STORE_RECOVERY_EVENTS],
        "readwrite",
        async (tx) => {
          const store = tx.objectStore(STORE_RECOVERY_EVENTS);
          const existing = (await idbRequestToPromise(
            store.get(eventId),
          )) as RecoveryEventRecord | undefined;
          if (!existing) {
            return null;
          }
          const updated: RecoveryEventRecord = {
            ...existing,
            status,
            resolvedAt:
              resolvedAt ??
              (status === "active" ? null : new Date().toISOString()),
          };
          await idbRequestToPromise(store.put(updated));
          return updated;
        },
      );
    },

    async saveRestoreOperation(record) {
      await conn.withTransaction(
        [STORE_RESTORE_HISTORY],
        "readwrite",
        async (tx) => {
          const store = tx.objectStore(STORE_RESTORE_HISTORY);
          await idbRequestToPromise(store.put(record));
        },
      );
    },

    async listRestoreOperations(limit = 20) {
      const all = await conn.withTransaction(
        [STORE_RESTORE_HISTORY],
        "readonly",
        async (tx) => {
          const store = tx.objectStore(STORE_RESTORE_HISTORY);
          return (await idbRequestToPromise(
            store.getAll(),
          )) as RestoreOperationRecord[];
        },
      );
      return [...all]
        .sort((a, b) => b.startedAt.localeCompare(a.startedAt))
        .slice(0, limit);
    },

    async getSyncMeta<T extends SyncMetaRecord>(key: string): Promise<T | null> {
      return conn.withTransaction([STORE_SYNC_META], "readonly", async (tx) => {
        const store = tx.objectStore(STORE_SYNC_META);
        const res = (await idbRequestToPromise(store.get(key))) as T | undefined;
        return res ?? null;
      });
    },

    async setSyncMeta<T extends SyncMetaRecord>(record: T): Promise<void> {
      await conn.withTransaction([STORE_SYNC_META], "readwrite", async (tx) => {
        const store = tx.objectStore(STORE_SYNC_META);
        await idbRequestToPromise(store.put(record));
      });
    },

    async deleteSyncMeta(key: string): Promise<void> {
      await conn.withTransaction([STORE_SYNC_META], "readwrite", async (tx) => {
        const store = tx.objectStore(STORE_SYNC_META);
        await idbRequestToPromise(store.delete(key));
      });
    },

    async upsertConflictRecord(record: LocalConflictRecord): Promise<LocalConflictRecord> {
      return conn.withTransaction([STORE_CONFLICTS], "readwrite", async (tx) => {
        const store = tx.objectStore(STORE_CONFLICTS);
        const existingAll = (await idbRequestToPromise(
          store.getAll(),
        )) as LocalConflictRecord[];
        const duplicate = existingAll.find(
          (c) => c.conflictId === record.conflictId || c.conflictKey === record.conflictKey,
        );
        if (duplicate && duplicate.conflictId !== record.conflictId) {
          const merged: LocalConflictRecord = {
            ...duplicate,
            remoteConflictId: record.remoteConflictId ?? duplicate.remoteConflictId,
            remoteSnapshotId: record.remoteSnapshotId ?? duplicate.remoteSnapshotId,
            updatedAt: record.updatedAt,
          };
          await idbRequestToPromise(store.put(merged));
          return merged;
        }
        await idbRequestToPromise(store.put(record));
        return record;
      });
    },

    async listConflictRecords(status?: LocalConflictRecord["resolutionStatus"]) {
      const all = await conn.withTransaction(
        [STORE_CONFLICTS],
        "readonly",
        async (tx) => {
          const store = tx.objectStore(STORE_CONFLICTS);
          return (await idbRequestToPromise(
            store.getAll(),
          )) as LocalConflictRecord[];
        },
      );
      const filtered = status
        ? all.filter((c) => c.resolutionStatus === status)
        : all;
      return [...filtered].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    },

    async getConflictRecordById(conflictId: string) {
      return conn.withTransaction([STORE_CONFLICTS], "readonly", async (tx) => {
        const store = tx.objectStore(STORE_CONFLICTS);
        const res = (await idbRequestToPromise(
          store.get(conflictId),
        )) as LocalConflictRecord | undefined;
        return res ?? null;
      });
    },

    async saveDeviceCache(devices: CachedDeviceRecord[]) {
      await conn.withTransaction(
        [STORE_DEVICE_CACHE],
        "readwrite",
        async (tx) => {
          const store = tx.objectStore(STORE_DEVICE_CACHE);
          const existing = (await idbRequestToPromise(
            store.getAll(),
          )) as CachedDeviceRecord[];
          const nextIds = new Set(devices.map((d) => d.deviceId));
          for (const oldDev of existing) {
            if (!nextIds.has(oldDev.deviceId)) {
              await idbRequestToPromise(store.delete(oldDev.deviceId));
            }
          }
          for (const device of devices) {
            await idbRequestToPromise(store.put(device));
          }
        },
      );
    },

    async listCachedDevices() {
      const all = await conn.withTransaction(
        [STORE_DEVICE_CACHE],
        "readonly",
        async (tx) => {
          const store = tx.objectStore(STORE_DEVICE_CACHE);
          return (await idbRequestToPromise(
            store.getAll(),
          )) as CachedDeviceRecord[];
        },
      );
      return [...all].sort((a, b) => b.lastSeenAt.localeCompare(a.lastSeenAt));
    },

    async recordTabOpening(input) {
      return conn.withTransaction(
        [STORE_TAB_HISTORY, STORE_TAB_SESSION_STATS, STORE_RUNTIME_META],
        "readwrite",
        async (tx) => {
          const historyStore = tx.objectStore(STORE_TAB_HISTORY);
          const sessionStore = tx.objectStore(STORE_TAB_SESSION_STATS);
          const metaStore = tx.objectStore(STORE_RUNTIME_META);

          const [existingPage, existingSession, existingRecent] = await Promise.all([
            idbRequestToPromise(
              historyStore.get(input.normalizedUrl),
            ) as Promise<TabPageFrequencyRecord | undefined>,
            idbRequestToPromise(
              sessionStore.get(`${input.browserSessionId}::${input.normalizedUrl}`),
            ) as Promise<TabSessionFrequencyRecord | undefined>,
            idbRequestToPromise(
              metaStore.get("tab_history_recent_events"),
            ) as Promise<TabHistoryRecentMetaRecord | undefined>,
          ]);

          const sessionIds = existingPage
            ? existingPage.sessionIds.includes(input.browserSessionId)
              ? existingPage.sessionIds
              : [...existingPage.sessionIds.slice(-99), input.browserSessionId]
            : [input.browserSessionId];

          const page: TabPageFrequencyRecord = {
            normalizedUrl: input.normalizedUrl,
            domain: input.domain,
            siteLabel: input.siteLabel,
            title: input.title || existingPage?.title || input.siteLabel,
            openCount: (existingPage?.openCount ?? 0) + 1,
            firstOpenedAt: existingPage?.firstOpenedAt ?? input.openedAt,
            lastOpenedAt: input.openedAt,
            lastBrowserSessionId: input.browserSessionId,
            sessionIds,
            sessionCount: sessionIds.length,
          };

          const sessionKey = `${input.browserSessionId}::${input.normalizedUrl}`;
          const session: TabSessionFrequencyRecord = {
            id: sessionKey,
            browserSessionId: input.browserSessionId,
            snapshotSessionId:
              input.snapshotSessionId ?? existingSession?.snapshotSessionId ?? null,
            normalizedUrl: input.normalizedUrl,
            domain: input.domain,
            siteLabel: input.siteLabel,
            title: input.title || existingSession?.title || input.siteLabel,
            openCount: (existingSession?.openCount ?? 0) + 1,
            firstOpenedAt: existingSession?.firstOpenedAt ?? input.openedAt,
            lastOpenedAt: input.openedAt,
          };

          const nextEvent: TabOpeningRecentEvent = {
            eventId: globalThis.crypto.randomUUID(),
            normalizedUrl: input.normalizedUrl,
            domain: input.domain,
            siteLabel: input.siteLabel,
            title: page.title,
            source: input.source,
            browserSessionId: input.browserSessionId,
            openedAt: input.openedAt,
          };
          const recentList = Array.isArray(existingRecent?.events)
            ? [nextEvent, ...existingRecent.events].slice(0, 50)
            : [nextEvent];

          await Promise.all([
            idbRequestToPromise(historyStore.put(page)),
            idbRequestToPromise(sessionStore.put(session)),
            idbRequestToPromise(
              metaStore.put({
                key: "tab_history_recent_events",
                events: recentList,
              } satisfies TabHistoryRecentMetaRecord),
            ),
          ]);

          return { page, session };
        },
      );
    },

    async getTabHistorySnapshot(browserSessionId, limit = 50) {
      return conn.withTransaction(
        [STORE_TAB_HISTORY, STORE_TAB_SESSION_STATS, STORE_RUNTIME_META],
        "readonly",
        async (tx) => {
          const historyStore = tx.objectStore(STORE_TAB_HISTORY);
          const sessionStore = tx.objectStore(STORE_TAB_SESSION_STATS);
          const metaStore = tx.objectStore(STORE_RUNTIME_META);

          const [allPages, allSessionStats, recentMeta] = await Promise.all([
            idbRequestToPromise(
              historyStore.getAll(),
            ) as Promise<TabPageFrequencyRecord[]>,
            idbRequestToPromise(
              sessionStore.getAll(),
            ) as Promise<TabSessionFrequencyRecord[]>,
            idbRequestToPromise(
              metaStore.get("tab_history_recent_events"),
            ) as Promise<TabHistoryRecentMetaRecord | undefined>,
          ]);

          const pages = [...allPages]
            .sort(
              (a, b) =>
                b.openCount - a.openCount ||
                b.lastOpenedAt.localeCompare(a.lastOpenedAt),
            )
            .slice(0, limit);

          const filteredSessionStats = browserSessionId
            ? allSessionStats.filter((s) => s.browserSessionId === browserSessionId)
            : allSessionStats;
          const sessionStats = [...filteredSessionStats]
            .sort(
              (a, b) =>
                b.openCount - a.openCount ||
                b.lastOpenedAt.localeCompare(a.lastOpenedAt),
            )
            .slice(0, limit);

          const recentActivity = Array.isArray(recentMeta?.events)
            ? recentMeta.events.slice(0, limit)
            : [];

          return { pages, sessionStats, recentActivity };
        },
      );
    },

    async clearTabHistory() {
      await conn.withTransaction(
        [STORE_TAB_HISTORY, STORE_TAB_SESSION_STATS, STORE_RUNTIME_META],
        "readwrite",
        async (tx) => {
          const historyStore = tx.objectStore(STORE_TAB_HISTORY);
          const sessionStore = tx.objectStore(STORE_TAB_SESSION_STATS);
          const metaStore = tx.objectStore(STORE_RUNTIME_META);

          const [allPages, allSessions] = await Promise.all([
            idbRequestToPromise(
              historyStore.getAll(),
            ) as Promise<TabPageFrequencyRecord[]>,
            idbRequestToPromise(
              sessionStore.getAll(),
            ) as Promise<TabSessionFrequencyRecord[]>,
          ]);

          for (const page of allPages) {
            await idbRequestToPromise(historyStore.delete(page.normalizedUrl));
          }
          for (const sess of allSessions) {
            await idbRequestToPromise(sessionStore.delete(sess.id));
          }
          await idbRequestToPromise(
            metaStore.put({
              key: "tab_history_recent_events",
              events: [],
            } satisfies TabHistoryRecentMetaRecord),
          );
        },
      );
    },

    async deleteTabHistoryByDomain(domain) {
      const normalizedTarget = domain.trim().toLowerCase().replace(/^www\./, "");
      return conn.withTransaction(
        [STORE_TAB_HISTORY, STORE_TAB_SESSION_STATS, STORE_RUNTIME_META],
        "readwrite",
        async (tx) => {
          const historyStore = tx.objectStore(STORE_TAB_HISTORY);
          const sessionStore = tx.objectStore(STORE_TAB_SESSION_STATS);
          const metaStore = tx.objectStore(STORE_RUNTIME_META);

          const [allPages, allSessions, recentMeta] = await Promise.all([
            idbRequestToPromise(
              historyStore.getAll(),
            ) as Promise<TabPageFrequencyRecord[]>,
            idbRequestToPromise(
              sessionStore.getAll(),
            ) as Promise<TabSessionFrequencyRecord[]>,
            idbRequestToPromise(
              metaStore.get("tab_history_recent_events"),
            ) as Promise<TabHistoryRecentMetaRecord | undefined>,
          ]);

          let deleted = 0;
          for (const page of allPages) {
            if (page.domain === normalizedTarget) {
              await idbRequestToPromise(historyStore.delete(page.normalizedUrl));
              deleted += 1;
            }
          }
          for (const sess of allSessions) {
            if (sess.domain === normalizedTarget) {
              await idbRequestToPromise(sessionStore.delete(sess.id));
            }
          }
          if (Array.isArray(recentMeta?.events)) {
            await idbRequestToPromise(
              metaStore.put({
                key: "tab_history_recent_events",
                events: recentMeta.events.filter((e) => e.domain !== normalizedTarget),
              } satisfies TabHistoryRecentMetaRecord),
            );
          }
          return deleted;
        },
      );
    },

    async pruneTabHistoryOlderThan(cutoffIso) {
      return conn.withTransaction(
        [STORE_TAB_HISTORY, STORE_TAB_SESSION_STATS, STORE_RUNTIME_META],
        "readwrite",
        async (tx) => {
          const historyStore = tx.objectStore(STORE_TAB_HISTORY);
          const sessionStore = tx.objectStore(STORE_TAB_SESSION_STATS);
          const metaStore = tx.objectStore(STORE_RUNTIME_META);

          const [allPages, allSessions, recentMeta] = await Promise.all([
            idbRequestToPromise(
              historyStore.getAll(),
            ) as Promise<TabPageFrequencyRecord[]>,
            idbRequestToPromise(
              sessionStore.getAll(),
            ) as Promise<TabSessionFrequencyRecord[]>,
            idbRequestToPromise(
              metaStore.get("tab_history_recent_events"),
            ) as Promise<TabHistoryRecentMetaRecord | undefined>,
          ]);

          let deleted = 0;
          for (const page of allPages) {
            if (page.lastOpenedAt < cutoffIso) {
              await idbRequestToPromise(historyStore.delete(page.normalizedUrl));
              deleted += 1;
            }
          }
          for (const sess of allSessions) {
            if (sess.lastOpenedAt < cutoffIso) {
              await idbRequestToPromise(sessionStore.delete(sess.id));
            }
          }
          if (Array.isArray(recentMeta?.events)) {
            await idbRequestToPromise(
              metaStore.put({
                key: "tab_history_recent_events",
                events: recentMeta.events.filter((e) => e.openedAt >= cutoffIso),
              } satisfies TabHistoryRecentMetaRecord),
            );
          }
          return deleted;
        },
      );
    },
  };
}
