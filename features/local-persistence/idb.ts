import {
  LocalPersistenceError,
  RELAY_IDB_NAME,
  RELAY_IDB_VERSION,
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
} from "./types.js";

export interface IndexedDbConnectionManager {
  open(): Promise<IDBDatabase>;
  close(): void;
  withTransaction<T>(
    storeNames: string[],
    mode: IDBTransactionMode,
    executor: (tx: IDBTransaction) => Promise<T>,
  ): Promise<T>;
}

export function classifyIdbError(
  err: unknown,
  fallbackMessage: string,
): LocalPersistenceError {
  if (err instanceof LocalPersistenceError) {
    return err;
  }

  const name =
    typeof err === "object" && err !== null && "name" in err
      ? String((err as { name: unknown }).name)
      : "";
  const msg = err instanceof Error ? err.message : "";

  if (
    name === "QuotaExceededError" ||
    msg.toLowerCase().includes("quota")
  ) {
    return new LocalPersistenceError(
      "QUOTA_EXCEEDED",
      "IndexedDB storage quota exceeded",
    );
  }
  if (name === "AbortError" || name === "TransactionInactiveError") {
    return new LocalPersistenceError(
      "TRANSACTION_ABORTED",
      fallbackMessage,
    );
  }
  if (name === "ConstraintError") {
    return new LocalPersistenceError(
      "INVALID_OPERATION",
      "IndexedDB uniqueness constraint violation",
    );
  }
  if (
    name === "VersionError" ||
    name === "InvalidStateError" ||
    name === "UnknownError"
  ) {
    return new LocalPersistenceError(
      "DB_UNAVAILABLE",
      "IndexedDB database is unavailable or corrupt",
    );
  }

  return new LocalPersistenceError("DB_UNAVAILABLE", fallbackMessage);
}

export function idbRequestToPromise<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () =>
      reject(
        classifyIdbError(
          request.error,
          "IndexedDB request failed",
        ),
      );
  });
}

export function applyRelayIdbSchemaMigration(
  db: IDBDatabase,
  oldVersion: number,
  _newVersion: number | null,
  tx: IDBTransaction | null,
): void {
  if (oldVersion < 1) {
    if (!db.objectStoreNames.contains(STORE_SNAPSHOTS)) {
      const snapStore = db.createObjectStore(STORE_SNAPSHOTS, {
        keyPath: "id",
      });
      snapStore.createIndex("by_created_at", "createdAt", { unique: false });
      snapStore.createIndex("by_fingerprint", "stateFingerprint", {
        unique: false,
      });
      snapStore.createIndex("by_status", "localStatus", { unique: false });
      snapStore.createIndex("by_protected", "isProtectedRecoveryPoint", {
        unique: false,
      });
    } else if (tx) {
      const snapStore = tx.objectStore(STORE_SNAPSHOTS);
      if (!snapStore.indexNames.contains("by_created_at")) {
        snapStore.createIndex("by_created_at", "createdAt", { unique: false });
      }
    }

    if (!db.objectStoreNames.contains(STORE_OUTBOX)) {
      const outboxStore = db.createObjectStore(STORE_OUTBOX, {
        keyPath: "queueId",
      });
      outboxStore.createIndex("by_snapshot_id", "snapshotId", {
        unique: false,
      });
      outboxStore.createIndex("by_status", "status", { unique: false });
      outboxStore.createIndex("by_next_retry_at", "nextRetryAt", {
        unique: false,
      });
      outboxStore.createIndex("by_idempotency_key", "idempotencyKey", {
        unique: true,
      });
    }

    if (!db.objectStoreNames.contains(STORE_RECOVERY_EVENTS)) {
      const recoveryStore = db.createObjectStore(STORE_RECOVERY_EVENTS, {
        keyPath: "eventId",
      });
      recoveryStore.createIndex("by_created_at", "detectedAt", {
        unique: false,
      });
      recoveryStore.createIndex("by_snapshot_id", "candidateSnapshotId", {
        unique: false,
      });
      recoveryStore.createIndex("by_status", "status", { unique: false });
      recoveryStore.createIndex("by_dedup_key", "deduplicationKey", {
        unique: false,
      });
    }

    if (!db.objectStoreNames.contains(STORE_RESTORE_HISTORY)) {
      const restoreStore = db.createObjectStore(STORE_RESTORE_HISTORY, {
        keyPath: "operationId",
      });
      restoreStore.createIndex("by_created_at", "startedAt", {
        unique: false,
      });
      restoreStore.createIndex("by_snapshot_id", "snapshotId", {
        unique: false,
      });
    }

    if (!db.objectStoreNames.contains(STORE_RUNTIME_META)) {
      db.createObjectStore(STORE_RUNTIME_META, { keyPath: "key" });
    }
  }

  if (oldVersion < 2) {
    if (!db.objectStoreNames.contains(STORE_SYNC_META)) {
      db.createObjectStore(STORE_SYNC_META, { keyPath: "key" });
    }
    if (!db.objectStoreNames.contains(STORE_CONFLICTS)) {
      const conflictStore = db.createObjectStore(STORE_CONFLICTS, {
        keyPath: "conflictId",
      });
      conflictStore.createIndex("by_status", "resolutionStatus", { unique: false });
      conflictStore.createIndex("by_conflict_key", "conflictKey", { unique: false });
      conflictStore.createIndex("by_session_id", "sessionId", { unique: false });
    }
    if (!db.objectStoreNames.contains(STORE_DEVICE_CACHE)) {
      db.createObjectStore(STORE_DEVICE_CACHE, { keyPath: "deviceId" });
    }
  }

  if (oldVersion < 3) {
    if (!db.objectStoreNames.contains(STORE_TAB_HISTORY)) {
      const historyStore = db.createObjectStore(STORE_TAB_HISTORY, {
        keyPath: "normalizedUrl",
      });
      historyStore.createIndex("by_domain", "domain", { unique: false });
      historyStore.createIndex("by_open_count", "openCount", { unique: false });
      historyStore.createIndex("by_last_opened_at", "lastOpenedAt", { unique: false });
    }
    if (!db.objectStoreNames.contains(STORE_TAB_SESSION_STATS)) {
      const sessionStore = db.createObjectStore(STORE_TAB_SESSION_STATS, {
        keyPath: "id",
      });
      sessionStore.createIndex("by_session_id", "browserSessionId", { unique: false });
      sessionStore.createIndex("by_last_opened_at", "lastOpenedAt", { unique: false });
    }
  }
}

export function createIndexedDbConnectionManager(options?: {
  indexedDbFactory?: IDBFactory;
  dbName?: string;
  version?: number;
}): IndexedDbConnectionManager {
  const factory =
    options?.indexedDbFactory ??
    (typeof globalThis.indexedDB !== "undefined"
      ? globalThis.indexedDB
      : undefined);
  const dbName = options?.dbName ?? RELAY_IDB_NAME;
  const version = options?.version ?? RELAY_IDB_VERSION;

  let cachedDb: IDBDatabase | null = null;
  let pendingOpen: Promise<IDBDatabase> | null = null;

  function open(): Promise<IDBDatabase> {
    if (cachedDb !== null) {
      return Promise.resolve(cachedDb);
    }
    if (pendingOpen !== null) {
      return pendingOpen;
    }

    if (!factory) {
      return Promise.reject(
        new LocalPersistenceError(
          "DB_UNAVAILABLE",
          "IndexedDB API is unavailable in this environment",
        ),
      );
    }

    pendingOpen = new Promise<IDBDatabase>((resolve, reject) => {
      let req: IDBOpenDBRequest;
      try {
        req = factory.open(dbName, version);
      } catch (err) {
        pendingOpen = null;
        reject(
          classifyIdbError(err, "Failed to open RELAY IndexedDB database"),
        );
        return;
      }

      req.onupgradeneeded = (event) => {
        try {
          applyRelayIdbSchemaMigration(
            req.result,
            event.oldVersion,
            event.newVersion,
            req.transaction,
          );
        } catch (migrationErr) {
          pendingOpen = null;
          reject(
            classifyIdbError(
              migrationErr,
              "IndexedDB schema upgrade failed",
            ),
          );
        }
      };

      req.onblocked = () => {
        pendingOpen = null;
        reject(
          new LocalPersistenceError(
            "DB_UNAVAILABLE",
            "IndexedDB upgrade blocked by another open extension context",
          ),
        );
      };

      req.onerror = () => {
        pendingOpen = null;
        reject(
          classifyIdbError(req.error, "IndexedDB open request failed"),
        );
      };

      req.onsuccess = () => {
        const db = req.result;
        cachedDb = db;
        pendingOpen = null;
        db.onversionchange = () => {
          db.close();
          if (cachedDb === db) {
            cachedDb = null;
          }
        };
        resolve(db);
      };
    });

    return pendingOpen;
  }

  function close(): void {
    if (cachedDb !== null) {
      cachedDb.close();
      cachedDb = null;
    }
    pendingOpen = null;
  }

  async function withTransaction<T>(
    storeNames: string[],
    mode: IDBTransactionMode,
    executor: (tx: IDBTransaction) => Promise<T>,
  ): Promise<T> {
    const db = await open();
    return new Promise<T>((resolve, reject) => {
      let tx: IDBTransaction;
      try {
        tx = db.transaction(storeNames, mode);
      } catch (err) {
        if (
          typeof err === "object" &&
          err !== null &&
          (err as { name?: unknown }).name === "InvalidStateError"
        ) {
          cachedDb = null;
        }
        reject(
          classifyIdbError(err, "Failed to initiate IndexedDB transaction"),
        );
        return;
      }

      let settled = false;
      let completed = false;
      let resultValue: T;
      let hasResult = false;

      tx.oncomplete = () => {
        completed = true;
        if (!settled && hasResult) {
          settled = true;
          resolve(resultValue);
        }
      };

      tx.onerror = () => {
        if (!settled) {
          settled = true;
          reject(
            classifyIdbError(tx.error, "IndexedDB transaction failed"),
          );
        }
      };

      tx.onabort = () => {
        if (!settled) {
          settled = true;
          reject(
            classifyIdbError(tx.error, "IndexedDB transaction aborted"),
          );
        }
      };

      void executor(tx).then(
        (res) => {
          resultValue = res;
          hasResult = true;
          if (!settled && completed) {
            settled = true;
            resolve(res);
          }
        },
        (execErr) => {
          if (!settled) {
            settled = true;
            try {
              tx.abort();
            } catch {
              // Ignore if already inactive.
            }
            reject(classifyIdbError(execErr, "IndexedDB operation failed"));
          }
        },
      );
    });
  }

  return {
    open,
    close,
    withTransaction,
  };
}
