import { describe, expect, it } from "vitest";
import type { BrowserStateCaptureResult } from "../../features/browser-capture/types.js";
import type { RemoteSyncSnapshotMetadata } from "../../features/cloud-sync/types.js";
import { createLocalPersistenceStore } from "../../features/local-persistence/repository.js";
import { serializeCapturedState } from "../../features/state-serialization/serializer.js";
import {
  analyzeRecoveryIntelligence,
  buildTimelineEntries,
  compareCanonicalSnapshots,
  createTimelineNavigator,
  previewOrRestoreHistoricalCheckpoint,
  queryTimelinePage,
} from "../../features/time-travel-recovery/index.js";
import { createMockIndexedDbFactory } from "./mock-idb.js";

function makeCapture(input: {
  capturedAt: string;
  partial?: boolean;
  tabs: Array<{
    tabId: number;
    windowId?: number;
    url: string;
    title: string;
    active?: boolean;
    pinned?: boolean;
  }>;
}): BrowserStateCaptureResult {
  return {
    capturedAt: input.capturedAt,
    captureMode: input.partial ? "partial" : "full",
    partialCapture: Boolean(input.partial),
    partialReasons: input.partial ? ["window_closed_during_capture"] : [],
    windowCount: 1,
    tabCount: input.tabs.length,
    omittedTabCount: 0,
    redactedUrlCount: 0,
    activeWindowId: 1,
    activeTabId: input.tabs.find((t) => t.active)?.tabId ?? input.tabs[0]?.tabId ?? null,
    windows: [
      {
        windowId: 1,
        type: "normal",
        focused: true,
        state: "normal",
        activeTabId: input.tabs.find((t) => t.active)?.tabId ?? input.tabs[0]?.tabId ?? null,
        tabCount: input.tabs.length,
        tabs: input.tabs.map((t, index) => ({
          tabId: t.tabId,
          windowId: t.windowId ?? 1,
          index,
          url: t.url,
          title: t.title,
          active: Boolean(t.active),
          pinned: Boolean(t.pinned),
          status: "complete",
          discarded: false,
          openerTabId: null,
        })),
      },
    ],
  };
}

describe("Stage 27 & Stage 28: Time Travel & Recovery Intelligence", () => {
  it("builds paginated local+remote timeline, navigates history immutably, compares diffs, and executes confirmed restoration", async () => {
    const idb = createMockIndexedDbFactory();
    const localStore = createLocalPersistenceStore({ indexedDbFactory: idb.factory });
    await localStore.initialize();

    const s1 = await serializeCapturedState(
      makeCapture({
        capturedAt: "2026-11-30T10:00:00.000Z",
        tabs: [
          { tabId: 1, url: "https://relay.dev/docs", title: "Docs", active: true, pinned: false },
          { tabId: 2, url: "https://github.com/relay/app", title: "Repo" },
        ],
      }),
      { trigger: "manual" },
    );
    const s2 = await serializeCapturedState(
      makeCapture({
        capturedAt: "2026-11-30T10:30:00.000Z",
        tabs: [
          { tabId: 2, url: "https://github.com/relay/app", title: "Repo", pinned: true },
          { tabId: 1, url: "https://relay.dev/docs/v2", title: "Docs" },
          { tabId: 3, url: "https://linear.app/relay", title: "Linear", active: true },
        ],
      }),
      { trigger: "periodic" },
    );
    expect(s1.ok && s2.ok).toBe(true);
    if (!s1.ok || !s2.ok) return;

    const r1 = await localStore.saveSnapshotLocalFirst({
      artifact: s1.artifact,
      sourceDeviceId: "dev-1",
      sourceDeviceLabel: "Laptop A",
      sessionId: "sess-1",
    });
    const r2 = await localStore.saveSnapshotLocalFirst({
      artifact: s2.artifact,
      sourceDeviceId: "dev-1",
      sourceDeviceLabel: "Laptop A",
      sessionId: "sess-1",
      parentSnapshotId: r1.id,
    });

    const remoteOnly: RemoteSyncSnapshotMetadata = {
      id: "cloud-remote-99",
      workspaceId: "ws-1",
      sessionId: "sess-1",
      userId: "u-1",
      deviceId: "dev-2",
      deviceLabel: "Studio B",
      parentSnapshotId: null,
      name: "Remote Studio State",
      description: "",
      status: "available",
      syncStatus: "synced",
      trigger: "manual",
      tabCount: 4,
      formDraftCount: 0,
      scrollPositionSaved: false,
      sizeBytes: 420,
      checksumSha256: "a".repeat(64),
      idempotencyKey: "remote-only-idem-99",
      createdAt: "2026-11-30T11:00:00.000Z",
    };

    const allLocal = await localStore.listAllSnapshotRecords();
    const timeline = await buildTimelineEntries({
      localSnapshots: allLocal,
      remoteSnapshots: [remoteOnly],
    });
    expect(timeline).toHaveLength(3);
    expect(timeline[0]?.source).toBe("cloud");

    // Pagination & filtering
    const page1 = queryTimelinePage(timeline, { limit: 2, offset: 0 });
    expect(page1.entries).toHaveLength(2);
    expect(page1.hasMore).toBe(true);

    const localOnlyFilter = queryTimelinePage(timeline, { source: "local" });
    expect(localOnlyFilter.total).toBe(2);

    // Navigator backward / forward / latest
    const nav = createTimelineNavigator(timeline);
    expect(nav.getState().isLatest).toBe(true);
    expect(nav.stepBackward().selectedEntry?.localSnapshotId).toBe(r2.id);
    expect(nav.stepBackward().selectedEntry?.localSnapshotId).toBe(r1.id);
    expect(nav.stepForward().selectedEntry?.localSnapshotId).toBe(r2.id);
    expect(nav.jumpToLatest().isLatest).toBe(true);

    // Deep comparison (same device -> uses stable_tab_id -> catches URL change, added tab, reorder, pin & active shifts)
    const diff = compareCanonicalSnapshots({
      olderSnapshotId: r1.id,
      olderCanonical: r1.canonical,
      olderDeviceId: r1.sourceDeviceId,
      olderSessionId: r1.sessionId,
      newerSnapshotId: r2.id,
      newerCanonical: r2.canonical,
      newerParentId: r2.parentSnapshotId,
      newerDeviceId: r2.sourceDeviceId,
      newerSessionId: r2.sessionId,
    });
    expect(diff.identityBasis).toBe("stable_tab_id");
    expect(diff.lineageRelation).toBe("direct_parent");
    expect(diff.addedTabs.map((t) => t.title)).toEqual(["Linear"]);
    expect(diff.changedUrlTabs.map((t) => t.url)).toEqual(["https://relay.dev/docs/v2"]);
    expect(diff.reorderedTabs.map((t) => t.title)).toEqual(["Repo"]);
    expect(diff.pinnedTabChanges).toHaveLength(1);
    expect(diff.activeTabChanges).toHaveLength(1);

    // Unconfirmed historical restore returns preview only without opening tabs
    const openedUrls: string[] = [];
    const previewOutcome = await previewOrRestoreHistoricalCheckpoint(
      { entry: timeline[2]!, mode: "new_window", confirmed: false },
      { localStore },
    );
    expect(previewOutcome.ok).toBe(true);
    if (previewOutcome.ok) {
      expect(previewOutcome.preview.tabCount).toBe(2);
    }

    // Confirmed restore opens tabs cleanly while keeping historical snapshots untouched
    const restoreOutcome = await previewOrRestoreHistoricalCheckpoint(
      { entry: timeline[2]!, mode: "new_window", confirmed: true },
      {
        localStore,
        browserRestoreApi: {
          windows: {
            async create(d) {
              if (typeof d.url === "string") openedUrls.push(d.url);
              return { id: 400, focused: true, type: "normal", state: "normal", tabs: [{ id: 1 }] } as chrome.windows.Window;
            },
          },
          tabs: {
            async create(p) {
              if (p.url) openedUrls.push(p.url);
              return { id: 2 } as chrome.tabs.Tab;
            },
            async update() { return undefined; },
          },
        },
      },
    );
    expect(restoreOutcome.ok).toBe(true);
    expect(openedUrls).toEqual(["https://relay.dev/docs", "https://github.com/relay/app"]);
    expect(await localStore.getSnapshotById(r1.id)).not.toBeNull();
  });

  it("ranks recovery candidates deterministically, excludes corrupt snapshots, prefers verified full local over newer partial/corrupt, and finds missing tabs", async () => {
    const goodComplete = await serializeCapturedState(
      makeCapture({
        capturedAt: "2026-11-30T11:45:00.000Z",
        tabs: [
          { tabId: 1, url: "https://app.relay.dev/board", title: "Board", active: true, pinned: true },
          { tabId: 2, url: "https://docs.relay.dev/runbook", title: "Runbook" },
        ],
      }),
      { trigger: "manual" },
    );
    const newerCorrupt = await serializeCapturedState(
      makeCapture({
        capturedAt: "2026-11-30T11:58:00.000Z",
        tabs: [{ tabId: 9, url: "https://corrupt.relay.dev", title: "Bad" }],
      }),
      { trigger: "periodic" },
    );
    expect(goodComplete.ok && newerCorrupt.ok).toBe(true);
    if (!goodComplete.ok || !newerCorrupt.ok) return;

    const idb = createMockIndexedDbFactory();
    const localStore = createLocalPersistenceStore({ indexedDbFactory: idb.factory });
    await localStore.initialize();

    const goodRec = await localStore.saveSnapshotLocalFirst({
      artifact: goodComplete.artifact,
      sessionId: "sess-ops",
      isProtectedRecoveryPoint: true,
    });
    const corruptRecRaw = await localStore.saveSnapshotLocalFirst({
      artifact: newerCorrupt.artifact,
      sessionId: "sess-ops",
    });

    // Tamper checksum in memory so the newer record fails verification
    const corruptRec = {
      ...corruptRecRaw,
      checksumSha256: "0".repeat(64),
    };

    const report = await analyzeRecoveryIntelligence({
      localSnapshots: [corruptRec, goodRec],
      targetSessionId: "sess-ops",
      nowMs: Date.parse("2026-11-30T12:00:00.000Z"),
      currentLiveTabs: [{ url: "https://app.relay.dev/board", title: "Board" }],
    });

    expect(report.overallReadiness).toBe("fully_recoverable");
    expect(report.recommendedCandidate?.candidateId).toBe(goodRec.id);
    expect(report.recommendedCandidate?.confidence).toBe("high");
    expect(report.excludedCandidates).toHaveLength(1);
    expect(report.excludedCandidates[0]?.candidateId).toBe(corruptRec.id);
    expect(report.excludedCandidates[0]?.readinessState).toBe("unrecoverable_corrupt");
    expect(report.workflowAnalysis?.potentiallyMissingTabs).toHaveLength(1);
    expect(report.workflowAnalysis?.potentiallyMissingTabs[0]?.title).toBe("Runbook");
  });
});
