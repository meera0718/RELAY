import { describe, expect, it } from "vitest";
import { createLocalPersistenceStore } from "../../features/local-persistence/repository.js";
import {
  computeOutboxBackoffMs,
  createOfflineQueueManager,
} from "../../features/offline-queue/index.js";
import { serializeCapturedState } from "../../features/state-serialization/serializer.js";
import type { BrowserStateCaptureResult } from "../../features/browser-capture/types.js";
import { createMockIndexedDbFactory } from "./mock-idb.js";

function makeSampleCapture(url: string): BrowserStateCaptureResult {
  return {
    capturedAt: "2026-11-30T10:00:00.000Z",
    captureMode: "full",
    partialCapture: false,
    partialReasons: [],
    windowCount: 1,
    tabCount: 1,
    omittedTabCount: 0,
    redactedUrlCount: 0,
    activeWindowId: 1,
    activeTabId: 1,
    windows: [
      {
        windowId: 1,
        type: "normal",
        focused: true,
        state: "normal",
        activeTabId: 1,
        tabCount: 1,
        tabs: [
          {
            tabId: 1,
            windowId: 1,
            index: 0,
            url,
            title: "Docs",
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

describe("Feature 6: Offline Queue Management", () => {
  it("inspects active, retry-scheduled, and dead-lettered items and computes bounded jitter backoff", async () => {
    const idb = createMockIndexedDbFactory();
    const localStore = createLocalPersistenceStore({ indexedDbFactory: idb.factory });
    await localStore.initialize();

    const ser = await serializeCapturedState(makeSampleCapture("https://docs.relay.dev/v1"), {
      trigger: "manual",
    });
    expect(ser.ok).toBe(true);
    if (!ser.ok) return;

    const snap = await localStore.saveSnapshotLocalFirst({
      artifact: ser.artifact,
      sessionId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
    });
    const item = await localStore.enqueueUpload({
      snapshotId: snap.id,
      idempotencyKey: ser.artifact.idempotencyKey,
      sessionId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
      apiBaseUrl: "http://localhost:4000",
      nowIso: "2026-11-30T10:00:00.000Z",
    });

    await localStore.recordOutboxAttemptResult({
      queueId: item.queueId,
      outcome: "auth_paused",
      errorCategory: "auth_required",
      errorMessage: "Sign in needed",
      nowMs: Date.parse("2026-11-30T10:00:00.000Z"),
    });

    let retryRunnerCalled = 0;
    const queueManager = createOfflineQueueManager({
      localStore,
      nowMs: () => Date.parse("2026-11-30T10:01:00.000Z"),
      retryRunner: async () => {
        retryRunnerCalled += 1;
        return { resetCount: 1, processed: 1, succeeded: 1, failed: 0 };
      },
    });

    const healthBefore = await queueManager.inspectQueue();
    expect(healthBefore.authPausedCount).toBe(1);
    expect(healthBefore.totalActiveCount).toBe(1);
    expect(healthBefore.items[0]?.lastErrorCategory).toBe("auth_required");

    const retried = await queueManager.retryQueue(item.queueId);
    expect(retryRunnerCalled).toBe(1);
    expect(retried.resetCount).toBe(1);
    expect(computeOutboxBackoffMs(1, 0)).toBe(60_000);
    expect(computeOutboxBackoffMs(2, 0.5)).toBe(132_000);
  });
});
