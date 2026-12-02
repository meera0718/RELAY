import { describe, expect, it } from "vitest";
import { detectInterruptionAndBuildRecovery } from "../../features/interruption-detection/index.js";
import type { BrowserStateCaptureResult } from "../../features/browser-capture/types.js";
import { createLocalPersistenceStore } from "../../features/local-persistence/index.js";
import { serializeCapturedState } from "../../features/state-serialization/index.js";
import { createMockIndexedDbFactory } from "./mock-idb.js";

function makeTwoTabCapture(): BrowserStateCaptureResult {
  return {
    capturedAt: "2026-11-30T19:30:00.000Z",
    captureMode: "full",
    partialCapture: false,
    partialReasons: [],
    windowCount: 1,
    tabCount: 2,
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
        tabCount: 2,
        tabs: [
          {
            tabId: 10,
            windowId: 1,
            index: 0,
            url: "https://github.com/relay/pulls",
            title: "Pull Requests",
            active: true,
            pinned: false,
            status: "complete",
            discarded: false,
            openerTabId: null,
          },
          {
            tabId: 11,
            windowId: 1,
            index: 1,
            url: "https://docs.relay.dev/recovery",
            title: "Recovery Docs",
            active: false,
            pinned: true,
            status: "complete",
            discarded: false,
            openerTabId: null,
          },
        ],
      },
    ],
  };
}

function makeBrowserApi(
  tabs: Array<{ id: number; url: string; title: string; active: boolean; pinned?: boolean }>,
) {
  return {
    tabs: { async query() { return []; } },
    windows: {
      async getAll() {
        if (tabs.length === 0) return [];
        return [
          {
            id: 1,
            type: "normal",
            focused: true,
            state: "normal",
            tabs: tabs.map((t, index) => ({
              id: t.id,
              windowId: 1,
              index,
              url: t.url,
              title: t.title,
              active: t.active,
              pinned: Boolean(t.pinned),
              status: "complete",
              discarded: false,
            })),
          },
        ] as chrome.windows.Window[];
      },
    },
  };
}

describe("Stage 22: Crash, Interruption & Recovery Detection", () => {
  it("distinguishes routine MV3 service-worker wakeup from browser interruption (no false crash alerts)", async () => {
    const idb = createMockIndexedDbFactory();
    const store = createLocalPersistenceStore({ indexedDbFactory: idb.factory });
    await store.initialize();

    const ser = await serializeCapturedState(makeTwoTabCapture(), {
      trigger: "periodic",
      idempotencyNonce: "wake1",
    });
    if (!ser.ok) throw new Error("serialize failed");
    const saved = await store.saveSnapshotLocalFirst({ artifact: ser.artifact });

    await store.saveRuntimeCheckpoint({
      key: "browser_state_checkpoint",
      lastHeartbeatAt: "2026-11-30T19:31:00.000Z",
      lastCleanShutdown: false,
      captureInProgress: false,
      lastCaptureTrigger: "periodic",
      lastKnownWindowCount: 1,
      lastKnownTabCount: 2,
      lastKnownFingerprint: ser.artifact.stateFingerprint,
      lastKnownSnapshotId: saved.id,
      lastStartupMarker: "boot-1",
    });

    // Routine SW wakeup (isColdStartup: false) even with different tab counts MUST NOT false-positive as a crash
    const result = await detectInterruptionAndBuildRecovery({
      localStore: store,
      browserApi: makeBrowserApi([]),
      isColdStartup: false,
    });

    expect(result.classification).toBe("normal_startup");
    expect(result.actionRequired).toBe(false);
    expect(result.recoveryEvent).toBeNull();
  });

  it("detects possible unexpected interruption when cold startup loses prior tabs and skips corrupted candidates", async () => {
    const idb = createMockIndexedDbFactory();
    const store = createLocalPersistenceStore({ indexedDbFactory: idb.factory });
    await store.initialize();

    const validSer = await serializeCapturedState(makeTwoTabCapture(), {
      trigger: "periodic",
      idempotencyNonce: "valid1",
    });
    const corruptSer = await serializeCapturedState(makeTwoTabCapture(), {
      trigger: "manual",
      idempotencyNonce: "corrupt2",
    });
    if (!validSer.ok || !corruptSer.ok) throw new Error("serialize failed");

    const validRec = await store.saveSnapshotLocalFirst({
      artifact: validSer.artifact,
      nowIso: "2026-11-30T19:20:00.000Z",
    });
    const corruptRec = await store.saveSnapshotLocalFirst({
      artifact: corruptSer.artifact,
      nowIso: "2026-11-30T19:25:00.000Z",
    });
    // Corrupt newest snapshot -> detector must exclude it and pick older integrity-verified snapshot!
    idb.rawSnapshotRecord(corruptRec.id)!["checksumSha256"] = "0".repeat(64);

    // Cold startup opens empty/1 chrome://newtab -> 0 accessible HTTP tabs
    const result = await detectInterruptionAndBuildRecovery({
      localStore: store,
      browserApi: makeBrowserApi([]),
      sessionsApi: {
        async getRecentlyClosed() {
          return [{ lastModified: 1 } as chrome.sessions.Session];
        },
      },
      isColdStartup: true,
      startupMarker: "boot-crash-1",
    });

    expect(result.classification).toBe("possible_unexpected_interruption");
    expect(result.confidence).toBe("high");
    expect(result.actionRequired).toBe(true);
    expect(result.candidateSnapshot?.id).toBe(validRec.id);
    expect(result.recoveryEvent?.candidateTabCount).toBe(2);

    // Repeated startup detection with same marker deduplicates cleanly!
    const repeat = await detectInterruptionAndBuildRecovery({
      localStore: store,
      browserApi: makeBrowserApi([]),
      isColdStartup: true,
      startupMarker: "boot-crash-1",
    });
    expect(repeat.recoveryEvent?.eventId).toBe(result.recoveryEvent?.eventId);
    expect(await store.listRecoveryEvents()).toHaveLength(1);
  });

  it("classifies interrupted capture, pending queue resumption, clean restart, and missing chrome.sessions gracefully", async () => {
    const idb = createMockIndexedDbFactory();
    const store = createLocalPersistenceStore({ indexedDbFactory: idb.factory });
    await store.initialize();

    // 1. No prior state -> no_recoverable_state
    const emptyRes = await detectInterruptionAndBuildRecovery({
      localStore: store,
      browserApi: makeBrowserApi([]),
      isColdStartup: true,
    });
    expect(emptyRes.classification).toBe("no_recoverable_state");

    // 2. Capture in progress interrupted mid-flight -> capture_interrupted even when chrome.sessions throws
    const ser = await serializeCapturedState(makeTwoTabCapture(), {
      trigger: "tab_updated",
      idempotencyNonce: "midcap1",
    });
    if (!ser.ok) throw new Error("serialize failed");
    const snap = await store.saveSnapshotLocalFirst({
      artifact: ser.artifact,
    });
    await store.saveRuntimeCheckpoint({
      key: "browser_state_checkpoint",
      lastHeartbeatAt: "2026-11-30T19:40:00.000Z",
      lastCleanShutdown: false,
      captureInProgress: true,
      lastCaptureTrigger: "tab_updated",
      lastKnownWindowCount: 1,
      lastKnownTabCount: 2,
      lastKnownFingerprint: null,
      lastKnownSnapshotId: snap.id,
      lastStartupMarker: null,
    });

    const interruptedCapture = await detectInterruptionAndBuildRecovery({
      localStore: store,
      browserApi: makeBrowserApi([
        { id: 1, url: "https://example.com", title: "New page", active: true },
      ]),
      sessionsApi: {
        async getRecentlyClosed() {
          throw new Error("Sessions permission restricted");
        },
      },
      isColdStartup: true,
      startupMarker: "boot-midcap",
    });
    expect(interruptedCapture.classification).toBe("capture_interrupted");
    expect(interruptedCapture.sessionRestoreCount).toBe(0);
    expect(interruptedCapture.actionRequired).toBe(true);

    // Dismissing event stops future re-prompts for the same startup marker
    await store.updateRecoveryEventStatus(
      interruptedCapture.recoveryEvent!.eventId,
      "dismissed",
    );
    const afterDismiss = await detectInterruptionAndBuildRecovery({
      localStore: store,
      browserApi: makeBrowserApi([
        { id: 1, url: "https://example.com", title: "New page", active: true },
      ]),
      isColdStartup: true,
      startupMarker: "boot-midcap",
    });
    expect(afterDismiss.actionRequired).toBe(false);
    expect(afterDismiss.recoveryEvent).toBeNull();

    // 3. Matching live tabs + resumed outbox work -> pending_cloud_work_resumed
    const matchedRes = await detectInterruptionAndBuildRecovery({
      localStore: store,
      browserApi: makeBrowserApi([
        { id: 10, url: "https://github.com/relay/pulls", title: "Pull Requests", active: true },
        { id: 11, url: "https://docs.relay.dev/recovery", title: "Recovery Docs", active: false, pinned: true },
      ]),
      isColdStartup: true,
      startupMarker: "boot-ok",
      pendingOutboxResumedCount: 2,
    });
    expect(matchedRes.classification).toBe("pending_cloud_work_resumed");
    expect(matchedRes.actionRequired).toBe(false);
  });
});
