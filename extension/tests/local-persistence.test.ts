import { describe, expect, it } from "vitest";
import {
  createPreservationCoordinator,
  RELAY_OUTBOX_ALARM_NAME,
} from "../../features/automatic-preservation/index.js";
import type { BrowserStateCaptureResult } from "../../features/browser-capture/types.js";
import {
  computeOutboxBackoffMs,
  createLocalPersistenceStore,
  LocalPersistenceError,
  RELAY_IDB_VERSION,
} from "../../features/local-persistence/index.js";
import { serializeCapturedState } from "../../features/state-serialization/index.js";
import { createMockIndexedDbFactory } from "./mock-idb.js";

function makeSampleCapture(
  tabUrl = "https://github.com/relay/main",
  capturedAt = "2026-11-30T18:00:00.000Z",
): BrowserStateCaptureResult {
  return {
    capturedAt,
    captureMode: "full",
    partialCapture: false,
    partialReasons: [],
    windowCount: 1,
    tabCount: 1,
    omittedTabCount: 0,
    redactedUrlCount: 0,
    activeWindowId: 1,
    activeTabId: 10,
    windows: [
      {
        windowId: 1,
        type: "normal",
        focused: true,
        state: "normal",
        activeTabId: 10,
        tabCount: 1,
        tabs: [
          {
            tabId: 10,
            windowId: 1,
            index: 0,
            url: tabUrl,
            title: "Main Tab",
            active: true,
            pinned: false,
            status: "complete",
            discarded: false,
            openerTabId: null,
          },
        ],
      },
    ],
  };
}

function createInMemoryStorage() {
  const map = new Map<string, unknown>();
  return {
    async get(key: string | string[]) {
      const k = Array.isArray(key) ? key[0]! : key;
      return { [k]: map.get(k) };
    },
    async set(items: Record<string, unknown>) {
      for (const [k, v] of Object.entries(items)) {
        map.set(k, structuredClone(v));
      }
    },
  };
}

describe("Stage 21: Local Persistence, Offline Outbox & Retention", () => {
  it("initializes schema idempotently across concurrent opens and verifies snapshot SHA-256 integrity", async () => {
    const idb = createMockIndexedDbFactory();
    const store = createLocalPersistenceStore({ indexedDbFactory: idb.factory });

    // Concurrent initialization must share one safe upgrade/open cleanly.
    await Promise.all([store.initialize(), store.initialize()]);
    expect(RELAY_IDB_VERSION).toBe(3);

    const ser = await serializeCapturedState(makeSampleCapture(), {
      trigger: "manual",
      idempotencyNonce: "idem0001",
    });
    expect(ser.ok).toBe(true);
    if (!ser.ok) return;

    const saved = await store.saveSnapshotLocalFirst({
      artifact: ser.artifact,
      workspaceId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      sessionId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
    });
    expect(saved.localStatus).toBe("stored");

    // Duplicate idempotency write returns existing record without creating a duplicate.
    const dup = await store.saveSnapshotLocalFirst({ artifact: ser.artifact });
    expect(dup.id).toBe(saved.id);
    expect(await store.listSnapshots()).toHaveLength(1);

    const retrieved = await store.getSnapshotById(saved.id);
    expect(retrieved?.checksumSha256).toBe(ser.artifact.checksumSha256);

    // Simulate tampered payload in IndexedDB -> must throw INTEGRITY_ERROR on read!
    const raw = idb.rawSnapshotRecord(saved.id)!;
    (raw["backendPayload"] as Record<string, unknown>)["name"] = "Tampered Name";
    await expect(store.getSnapshotById(saved.id)).rejects.toMatchObject({
      code: "INTEGRITY_ERROR",
    });
  });

  it("enqueues outbox items without duplicates, computes backoff with jitter, and handles auth_paused vs dead_letter", async () => {
    const idb = createMockIndexedDbFactory();
    const store = createLocalPersistenceStore({ indexedDbFactory: idb.factory });
    await store.initialize();

    const ser = await serializeCapturedState(makeSampleCapture(), {
      trigger: "periodic",
      idempotencyNonce: "queue001",
    });
    expect(ser.ok).toBe(true);
    if (!ser.ok) return;

    const saved = await store.saveSnapshotLocalFirst({
      artifact: ser.artifact,
      sessionId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
    });

    const q1 = await store.enqueueUpload({
      snapshotId: saved.id,
      idempotencyKey: ser.artifact.idempotencyKey,
      sessionId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
      apiBaseUrl: "http://localhost:4000",
      maxRetries: 2,
      nowIso: "2026-11-30T18:00:00.000Z",
    });
    const qDup = await store.enqueueUpload({
      snapshotId: saved.id,
      idempotencyKey: ser.artifact.idempotencyKey,
      sessionId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
      apiBaseUrl: "http://localhost:4000",
    });
    expect(qDup.queueId).toBe(q1.queueId);

    // Backoff math: retry 1 = 60s..72s, retry 2 = 120s..144s
    expect(computeOutboxBackoffMs(1, 0)).toBe(60_000);
    expect(computeOutboxBackoffMs(1, 1)).toBe(72_000);
    expect(computeOutboxBackoffMs(2, 0.5)).toBe(132_000);

    // 1. Auth paused does NOT increment retryCount or burn retries
    const paused = await store.recordOutboxAttemptResult({
      queueId: q1.queueId,
      outcome: "auth_paused",
      errorCategory: "auth_required",
      errorMessage: "Login required",
      nowMs: Date.parse("2026-11-30T18:01:00.000Z"),
    });
    expect(paused?.status).toBe("auth_paused");
    expect(paused?.retryCount).toBe(0);

    // 2. Manual/user retry resets paused item to pending
    const resetCount = await store.retryRecoverableQueueItems(
      undefined,
      "2026-11-30T18:02:00.000Z",
    );
    expect(resetCount).toBe(1);

    // 3. Failure #1 schedules exponential retry
    const retry1 = await store.recordOutboxAttemptResult({
      queueId: q1.queueId,
      outcome: "retry",
      errorCategory: "offline",
      nowMs: Date.parse("2026-11-30T18:02:00.000Z"),
      jitterFraction: 0,
    });
    expect(retry1?.status).toBe("retry_scheduled");
    expect(retry1?.retryCount).toBe(1);
    expect(retry1?.nextRetryAt).toBe("2026-11-30T18:03:00.000Z");

    // 4. Failure #2 hits maxRetries (2) -> dead_letter and marks snapshot sync_failed
    const dead = await store.recordOutboxAttemptResult({
      queueId: q1.queueId,
      outcome: "retry",
      errorCategory: "backend_unavailable",
      nowMs: Date.parse("2026-11-30T18:03:00.000Z"),
    });
    expect(dead?.status).toBe("dead_letter");
    expect((await store.getSnapshotById(saved.id))?.localStatus).toBe(
      "sync_failed",
    );
  });

  it("protects recovery points, queued snapshots, restoring snapshots, and newest items during retention & QuotaExceededError", async () => {
    const idb = createMockIndexedDbFactory();
    const store = createLocalPersistenceStore({
      indexedDbFactory: idb.factory,
      retentionPolicy: {
        maxSnapshots: 3,
        maxTotalBytes: 100_000,
        preserveRecentCount: 1,
      },
    });
    await store.initialize();

    const createdIds: string[] = [];
    for (let i = 1; i <= 5; i += 1) {
      const ser = await serializeCapturedState(
        makeSampleCapture(
          `https://relay.dev/p/${i}`,
          `2026-11-30T18:0${i}:00.000Z`,
        ),
        { trigger: "periodic", idempotencyNonce: `ret${i}` },
      );
      if (!ser.ok) throw new Error("serialize failed");
      const rec = await store.saveSnapshotLocalFirst({
        artifact: ser.artifact,
        isProtectedRecoveryPoint: i === 1, // snapshot #1 is protected!
        nowIso: `2026-11-30T18:0${i}:00.000Z`,
      });
      createdIds.push(rec.id);
    }

    // Protect snapshot #2 via active outbox item and snapshot #3 via restoring status BEFORE retention enforcement:
    // Actually re-run with higher cap first, mark #2 queued and #3 restoring, then enforce maxSnapshots: 3!
    const ser2 = await serializeCapturedState(
      makeSampleCapture("https://relay.dev/keep-queue", "2026-11-30T18:06:00.000Z"),
      { trigger: "manual", idempotencyNonce: "keepq1" },
    );
    const ser3 = await serializeCapturedState(
      makeSampleCapture("https://relay.dev/keep-restore", "2026-11-30T18:07:00.000Z"),
      { trigger: "manual", idempotencyNonce: "keepr1" },
    );
    if (!ser2.ok || !ser3.ok) throw new Error("serialize failed");

    const queuedSnap = await store.saveSnapshotLocalFirst({
      artifact: ser2.artifact,
      nowIso: "2026-11-30T18:06:00.000Z",
    });
    await store.enqueueUpload({
      snapshotId: queuedSnap.id,
      idempotencyKey: ser2.artifact.idempotencyKey,
      sessionId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
      apiBaseUrl: "http://localhost:4000",
      nowIso: "2026-11-30T18:06:00.000Z",
    });

    const restoringSnap = await store.saveSnapshotLocalFirst({
      artifact: ser3.artifact,
      nowIso: "2026-11-30T18:07:00.000Z",
    });
    await store.markSnapshotRestoring(restoringSnap.id, true);

    await store.enforceRetention({
      maxSnapshots: 3,
      maxTotalBytes: 100_000,
      preserveRecentCount: 1,
    });

    const remainingIds = new Set((await store.listSnapshots(20)).map((s) => s.id));
    expect(remainingIds.has(createdIds[0]!)).toBe(true); // protected recovery point
    expect(remainingIds.has(queuedSnap.id)).toBe(true); // needed by pending queue
    expect(remainingIds.has(restoringSnap.id)).toBe(true); // currently restoring

    // QuotaExceededError on next write triggers automatic cleanup retry cleanly
    idb.setQuotaExceededNextPut(true);
    const ser4 = await serializeCapturedState(
      makeSampleCapture("https://relay.dev/quota-ok", "2026-11-30T18:09:00.000Z"),
      { trigger: "manual", idempotencyNonce: "quota1" },
    );
    if (!ser4.ok) throw new Error("serialize failed");
    const afterQuota = await store.saveSnapshotLocalFirst({
      artifact: ser4.artifact,
      nowIso: "2026-11-30T18:09:00.000Z",
    });
    expect(afterQuota.id).toBeTruthy();

    const usage = await store.getStorageUsage();
    expect(usage.available).toBe(true);
    expect(usage.pendingUploadCount).toBe(1);
  });

  it("persists local capture while offline and automatically drains queue after SW restart & reconnect", async () => {
    let clock = Date.parse("2026-11-30T19:00:00.000Z");
    let online = false;
    const idb = createMockIndexedDbFactory();
    const chromeStorage = createInMemoryStorage();
    const localStore1 = createLocalPersistenceStore({ indexedDbFactory: idb.factory });

    const coordinator1 = createPreservationCoordinator({
      browserApi: {
        tabs: { async query() { return []; } },
        windows: {
          async getAll() {
            return [
              {
                id: 1,
                type: "normal",
                focused: true,
                state: "normal",
                tabs: [
                  {
                    id: 10,
                    windowId: 1,
                    index: 0,
                    url: "https://relay.dev/offline-work",
                    title: "Offline Draft",
                    active: true,
                    pinned: false,
                  },
                ],
              },
            ] as chrome.windows.Window[];
          },
        },
      },
      storage: chromeStorage,
      localStore: localStore1,
      isOnline: () => online,
      getAccessToken: async () => "user-jwt",
      nowMs: () => clock,
    });

    await coordinator1.initialize();
    await coordinator1.updateCloudTarget({
      enabled: true,
      apiBaseUrl: "http://localhost:4000",
      sessionId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
    });

    // Offline capture -> saved locally in IndexedDB, queued in outbox, truthfully reports cloud_failed (offline)
    const offlineResult = await coordinator1.triggerManualCapture();
    expect(offlineResult.status).toBe("cloud_failed");
    expect(offlineResult.cloudOutcome).toBe("offline");
    expect(offlineResult.localSnapshotId).not.toBeNull();
    expect(offlineResult.state.lastSuccessfulCloudSyncAt).toBeNull();
    expect((await localStore1.getOutboxSummary()).retryScheduledCount).toBe(1);

    // Simulate Service Worker restart (brand new store & coordinator over persistent IDB + chrome.storage)
    localStore1.close();
    online = true;
    clock += 120_000; // past first backoff window (60s..72s)

    const localStore2 = createLocalPersistenceStore({ indexedDbFactory: idb.factory });
    let uploadedPayloadName = "";
    const coordinator2 = createPreservationCoordinator({
      browserApi: { tabs: { async query() { return []; } } },
      storage: chromeStorage,
      localStore: localStore2,
      isOnline: () => online,
      getAccessToken: async () => "user-jwt",
      nowMs: () => clock,
      fetchFn: async (_url, init) => {
        uploadedPayloadName = JSON.parse(String(init?.body)).name;
        return new Response(
          JSON.stringify({ data: { id: "99999999-9999-4999-8999-999999999999" } }),
          { status: 201 },
        );
      },
    });

    await coordinator2.initialize();
    await coordinator2.handleAlarm(RELAY_OUTBOX_ALARM_NAME);

    expect(uploadedPayloadName).toContain("Offline Draft");
    expect((await localStore2.getOutboxSummary()).completedCount).toBe(1);
    expect((await localStore2.getOutboxSummary()).retryScheduledCount).toBe(0);
    const syncedSnap = await localStore2.getSnapshotById(
      offlineResult.localSnapshotId!,
    );
    expect(syncedSnap?.localStatus).toBe("synced");
    expect(syncedSnap?.cloudSnapshotId).toBe(
      "99999999-9999-4999-8999-999999999999",
    );
  });

  it("handles corrupt or unavailable IndexedDB cleanly without crashing", async () => {
    const idb = createMockIndexedDbFactory();
    idb.setOpenBlockedOrCorrupt("corrupt");

    const store = createLocalPersistenceStore({ indexedDbFactory: idb.factory });
    await expect(store.initialize()).rejects.toBeInstanceOf(
      LocalPersistenceError,
    );

    const usage = await store.getStorageUsage();
    expect(usage).toMatchObject({
      available: false,
      health: "unavailable",
    });
  });
});
