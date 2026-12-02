/**
 * Spec-faithful in-memory IndexedDB shim for Vitest unit tests (zero external dependencies).
 * Supports versioned schema upgrades, concurrent open, indexes, transactions, abort/error,
 * unique constraints, and fault injection (QuotaExceededError / unavailable DB).
 */

interface StoreData {
  keyPath: string;
  records: Map<string, unknown>;
  indexes: Map<string, { keyPath: string; unique: boolean }>;
}

interface DatabaseBacking {
  version: number;
  stores: Map<string, StoreData>;
}

export interface MockIndexedDbControls {
  factory: IDBFactory;
  setQuotaExceededNextPut(value: boolean): void;
  setOpenBlockedOrCorrupt(mode: "none" | "corrupt" | "blocked"): void;
  rawSnapshotRecord(id: string): Record<string, unknown> | undefined;
}

export function createMockIndexedDbFactory(): MockIndexedDbControls {
  const databases = new Map<string, DatabaseBacking>();
  let quotaExceededNextPut = false;
  let openMode: "none" | "corrupt" | "blocked" = "none";

  function makeDomError(name: string, message: string): DOMException {
    return new DOMException(message, name);
  }

  const factory = {
    open(name: string, requestedVersion = 1): IDBOpenDBRequest {
      let currentBacking = databases.get(name);
      if (!currentBacking) {
        currentBacking = { version: 0, stores: new Map() };
        databases.set(name, currentBacking);
      }

      const req: Record<string, unknown> = {
        result: null,
        error: null,
        transaction: null,
        onsuccess: null,
        onerror: null,
        onupgradeneeded: null,
        onblocked: null,
        readyState: "pending",
      };

      const dbObj: Record<string, unknown> = {
        name,
        get version() {
          return currentBacking!.version;
        },
        get objectStoreNames() {
          const names = Array.from(currentBacking!.stores.keys());
          return {
            contains: (s: string) => currentBacking!.stores.has(s),
            item: (i: number) => names[i] ?? null,
            get length() {
              return names.length;
            },
            [Symbol.iterator]: () => names[Symbol.iterator](),
          };
        },
        onversionchange: null,
        close() {
          // No-op in mock
        },
        createObjectStore(storeName: string, opts?: { keyPath?: string }) {
          const store: StoreData = {
            keyPath: opts?.keyPath ?? "id",
            records: new Map(),
            indexes: new Map(),
          };
          currentBacking!.stores.set(storeName, store);
          return {
            createIndex(idxName: string, idxKeyPath: string, idxOpts?: { unique?: boolean }) {
              store.indexes.set(idxName, {
                keyPath: idxKeyPath,
                unique: Boolean(idxOpts?.unique),
              });
              return {};
            },
            get indexNames() {
              const names = Array.from(store.indexes.keys());
              return { contains: (n: string) => store.indexes.has(n), length: names.length };
            },
          };
        },
        transaction(storeNames: string | string[], mode: IDBTransactionMode = "readonly") {
          const names = Array.isArray(storeNames) ? storeNames : [storeNames];
          for (const s of names) {
            if (!currentBacking!.stores.has(s)) {
              throw makeDomError("NotFoundError", `Missing objectStore ${s}`);
            }
          }

          let active = true;
          let aborted = false;
          let pendingOps = 0;
          let commitTimer: ReturnType<typeof setTimeout> | null = null;
          const rollbackCopies = new Map<string, Map<string, unknown>>();
          if (mode === "readwrite") {
            for (const s of names) {
              const st = currentBacking!.stores.get(s)!;
              rollbackCopies.set(s, structuredClone(st.records));
            }
          }

          const scheduleCommit = () => {
            if (aborted) return;
            if (commitTimer !== null) {
              clearTimeout(commitTimer);
            }
            commitTimer = setTimeout(() => {
              commitTimer = null;
              if (aborted || pendingOps > 0) return;
              active = false;
              if (typeof txObj["oncomplete"] === "function") {
                (txObj["oncomplete"] as (ev: Event) => void)(new Event("complete"));
              }
            }, 0);
          };

          const txObj: Record<string, unknown> = {
            db: dbObj,
            mode,
            error: null,
            oncomplete: null,
            onerror: null,
            onabort: null,
            abort() {
              if (aborted) return;
              aborted = true;
              active = false;
              if (commitTimer !== null) {
                clearTimeout(commitTimer);
                commitTimer = null;
              }
              if (mode === "readwrite") {
                for (const [s, snap] of rollbackCopies.entries()) {
                  currentBacking!.stores.get(s)!.records = snap;
                }
              }
              queueMicrotask(() => {
                if (typeof txObj["onabort"] === "function") {
                  (txObj["onabort"] as (ev: Event) => void)(new Event("abort"));
                }
              });
            },
            objectStore(storeName: string) {
              if (!names.includes(storeName)) {
                throw makeDomError("NotFoundError", `Store ${storeName} not in tx`);
              }
              const storeData = currentBacking!.stores.get(storeName)!;

              const runOp = <T>(fn: () => T): IDBRequest<T> => {
                if (!active || aborted) {
                  throw makeDomError("TransactionInactiveError", "Transaction inactive");
                }
                if (commitTimer !== null) {
                  clearTimeout(commitTimer);
                  commitTimer = null;
                }
                pendingOps += 1;
                const opReq: Record<string, unknown> = {
                  result: undefined,
                  error: null,
                  onsuccess: null,
                  onerror: null,
                };
                queueMicrotask(() => {
                  pendingOps -= 1;
                  if (aborted) return;
                  try {
                    const res = fn();
                    opReq["result"] = res;
                    if (typeof opReq["onsuccess"] === "function") {
                      (opReq["onsuccess"] as (ev: Event) => void)(new Event("success"));
                    }
                    if (pendingOps === 0) {
                      scheduleCommit();
                    }
                  } catch (err) {
                    const domErr =
                      err instanceof DOMException
                        ? err
                        : makeDomError("UnknownError", String(err));
                    opReq["error"] = domErr;
                    txObj["error"] = domErr;
                    if (typeof opReq["onerror"] === "function") {
                      (opReq["onerror"] as (ev: Event) => void)(new Event("error"));
                    }
                    (txObj["abort"] as () => void)();
                  }
                });
                return opReq as unknown as IDBRequest<T>;
              };

              return {
                get(key: IDBValidKey) {
                  return runOp(() => {
                    const found = storeData.records.get(String(key));
                    return found !== undefined ? structuredClone(found) : undefined;
                  });
                },
                getAll() {
                  return runOp(() =>
                    Array.from(storeData.records.values()).map((r) =>
                      structuredClone(r),
                    ),
                  );
                },
                put(value: Record<string, unknown>) {
                  return runOp(() => {
                    if (mode !== "readwrite") {
                      throw makeDomError("ReadOnlyError", "Readonly transaction");
                    }
                    if (quotaExceededNextPut) {
                      quotaExceededNextPut = false;
                      throw makeDomError("QuotaExceededError", "Mock quota exceeded");
                    }
                    const key = String(value[storeData.keyPath]);
                    for (const idx of storeData.indexes.values()) {
                      if (!idx.unique) continue;
                      const idxVal = value[idx.keyPath];
                      for (const [otherKey, otherRec] of storeData.records.entries()) {
                        if (
                          otherKey !== key &&
                          (otherRec as Record<string, unknown>)[idx.keyPath] === idxVal
                        ) {
                          throw makeDomError(
                            "ConstraintError",
                            `Duplicate unique index ${idx.keyPath}`,
                          );
                        }
                      }
                    }
                    storeData.records.set(key, structuredClone(value));
                    return key;
                  });
                },
                delete(key: IDBValidKey) {
                  return runOp(() => {
                    if (mode !== "readwrite") {
                      throw makeDomError("ReadOnlyError", "Readonly transaction");
                    }
                    storeData.records.delete(String(key));
                    return undefined;
                  });
                },
              };
            },
          };

          return txObj as unknown as IDBTransaction;
        },
      };

      queueMicrotask(() => {
        if (openMode === "corrupt") {
          req["error"] = makeDomError("UnknownError", "Backing store corrupt");
          if (typeof req["onerror"] === "function") {
            (req["onerror"] as (ev: Event) => void)(new Event("error"));
          }
          return;
        }
        if (openMode === "blocked") {
          if (typeof req["onblocked"] === "function") {
            (req["onblocked"] as (ev: Event) => void)(new Event("blocked"));
          }
          return;
        }

        req["result"] = dbObj;
        const oldVersion = currentBacking!.version;
        if (requestedVersion > oldVersion) {
          currentBacking!.version = requestedVersion;
          if (typeof req["onupgradeneeded"] === "function") {
            (req["onupgradeneeded"] as (ev: IDBVersionChangeEvent) => void)({
              oldVersion,
              newVersion: requestedVersion,
            } as IDBVersionChangeEvent);
          }
        }
        if (typeof req["onsuccess"] === "function") {
          (req["onsuccess"] as (ev: Event) => void)(new Event("success"));
        }
      });

      return req as unknown as IDBOpenDBRequest;
    },
  } as unknown as IDBFactory;

  return {
    factory,
    setQuotaExceededNextPut(value: boolean) {
      quotaExceededNextPut = value;
    },
    setOpenBlockedOrCorrupt(mode) {
      openMode = mode;
    },
    rawSnapshotRecord(id: string) {
      for (const db of databases.values()) {
        const snap = db.stores.get("snapshots")?.records.get(id);
        if (snap && typeof snap === "object") {
          return snap as Record<string, unknown>;
        }
      }
      return undefined;
    },
  };
}
