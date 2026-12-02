import { describe, expect, it } from "vitest";
import type { BrowserStateCaptureResult } from "../../features/browser-capture/types.js";
import { createLocalPersistenceStore } from "../../features/local-persistence/index.js";
import {
  buildRestorePreview,
  executeSnapshotRestore,
  type BrowserRestoreApi,
} from "../../features/session-restoration/index.js";
import { serializeCapturedState } from "../../features/state-serialization/index.js";
import { createMockIndexedDbFactory } from "./mock-idb.js";

function makeMultiWindowCapture(): BrowserStateCaptureResult {
  return {
    capturedAt: "2026-11-30T20:00:00.000Z",
    captureMode: "full",
    partialCapture: false,
    partialReasons: [],
    windowCount: 2,
    tabCount: 3,
    omittedTabCount: 0,
    redactedUrlCount: 0,
    activeWindowId: 2,
    activeTabId: 201,
    windows: [
      {
        windowId: 1,
        type: "normal",
        focused: false,
        state: "maximized",
        activeTabId: 102,
        tabCount: 2,
        tabs: [
          {
            tabId: 101,
            windowId: 1,
            index: 0,
            url: "https://github.com/relay",
            title: "GitHub",
            active: false,
            pinned: true,
            status: "complete",
            discarded: false,
            openerTabId: null,
          },
          {
            tabId: 102,
            windowId: 1,
            index: 1,
            url: "https://docs.relay.dev/architecture",
            title: "Architecture",
            active: true,
            pinned: false,
            status: "complete",
            discarded: false,
            openerTabId: 101,
          },
        ],
      },
      {
        windowId: 2,
        type: "popup",
        focused: true,
        state: "normal",
        activeTabId: 201,
        tabCount: 1,
        tabs: [
          {
            tabId: 201,
            windowId: 2,
            index: 0,
            url: "https://linear.app/relay/issue/1",
            title: "Issue #1",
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

function createMockChromeRestoreApi(options?: {
  failUrlSubstring?: string;
  openUrls?: string[];
}): {
  api: BrowserRestoreApi;
  createdWindows: Array<{ id: number; firstUrl: string; type?: string }>;
  createdTabs: Array<{ windowId: number; url: string; pinned?: boolean; index?: number }>;
  updatedTabs: Array<{ tabId: number; active?: boolean; pinned?: boolean }>;
  focusedWindows: number[];
} {
  let nextWinId = 500;
  let nextTabId = 900;
  const createdWindows: Array<{ id: number; firstUrl: string; type?: string }> = [];
  const createdTabs: Array<{ windowId: number; url: string; pinned?: boolean; index?: number }> = [];
  const updatedTabs: Array<{ tabId: number; active?: boolean; pinned?: boolean }> = [];
  const focusedWindows: number[] = [];

  const api: BrowserRestoreApi = {
    windows: {
      async create(createData) {
        const firstUrl = Array.isArray(createData.url)
          ? createData.url[0]!
          : String(createData.url);
        if (options?.failUrlSubstring && firstUrl.includes(options.failUrlSubstring)) {
          throw new Error("Blocked creating window");
        }
        const winId = nextWinId;
        nextWinId += 1;
        const tabId = nextTabId;
        nextTabId += 1;
        createdWindows.push({ id: winId, firstUrl, type: createData.type });
        return {
          id: winId,
          tabs: [{ id: tabId, url: firstUrl } as chrome.tabs.Tab],
        } as chrome.windows.Window;
      },
      async update(windowId, info) {
        if (info.focused) {
          focusedWindows.push(windowId);
        }
        return { id: windowId } as chrome.windows.Window;
      },
    },
    tabs: {
      async create(props) {
        if (
          options?.failUrlSubstring &&
          String(props.url).includes(options.failUrlSubstring)
        ) {
          throw new Error("Tab creation rejected");
        }
        const tabId = nextTabId;
        nextTabId += 1;
        createdTabs.push({
          windowId: props.windowId!,
          url: props.url!,
          pinned: props.pinned,
          index: props.index,
        });
        return { id: tabId, url: props.url } as chrome.tabs.Tab;
      },
      async update(tabId, props) {
        updatedTabs.push({ tabId, active: props.active, pinned: props.pinned });
        return { id: tabId } as chrome.tabs.Tab;
      },
      async query() {
        return (options?.openUrls ?? []).map(
          (u, idx) => ({ id: idx + 1, url: u }) as chrome.tabs.Tab,
        );
      },
    },
  };

  return { api, createdWindows, createdTabs, updatedTabs, focusedWindows };
}

describe("Stage 23: Session & Snapshot Restoration Engine", () => {
  it("requires explicit confirmation, builds sanitized previews, and restores full multi-window snapshots cleanly", async () => {
    const idb = createMockIndexedDbFactory();
    const store = createLocalPersistenceStore({ indexedDbFactory: idb.factory });
    await store.initialize();

    const ser = await serializeCapturedState(makeMultiWindowCapture(), {
      trigger: "manual",
      idempotencyNonce: "rest001",
    });
    if (!ser.ok) throw new Error("serialize failed");
    const saved = await store.saveSnapshotLocalFirst({ artifact: ser.artifact });

    const preview = buildRestorePreview(saved, "full_snapshot");
    expect(preview.windowCount).toBe(2);
    expect(preview.tabCount).toBe(3);
    expect(preview.pinnedTabCount).toBe(1);
    expect(preview.activeTabTitles).toEqual(["Architecture", "Issue #1"]);

    const mockChrome = createMockChromeRestoreApi();
    const unconfirmed = await executeSnapshotRestore(
      { snapshotId: saved.id, mode: "full_snapshot", confirmed: false },
      { localStore: store, browserRestoreApi: mockChrome.api },
    );
    expect(unconfirmed).toMatchObject({
      ok: false,
      code: "CONFIRMATION_REQUIRED",
    });

    const outcome = await executeSnapshotRestore(
      {
        snapshotId: saved.id,
        mode: "full_snapshot",
        confirmed: true,
        operationId: "op-full-1",
      },
      { localStore: store, browserRestoreApi: mockChrome.api },
    );

    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.report).toMatchObject({
      operationId: "op-full-1",
      status: "complete",
      windowsCreated: 2,
      tabsRestored: 3,
      tabsSkipped: 0,
      failures: [],
    });
    expect(mockChrome.createdWindows).toEqual([
      { id: 500, firstUrl: "https://github.com/relay", type: "normal" },
      { id: 501, firstUrl: "https://linear.app/relay/issue/1", type: "popup" },
    ]);
    expect(mockChrome.createdTabs).toEqual([
      {
        windowId: 500,
        url: "https://docs.relay.dev/architecture",
        pinned: false,
        index: 1,
      },
    ]);
    expect(mockChrome.updatedTabs).toContainEqual({ tabId: 900, pinned: true });
    expect(mockChrome.updatedTabs).toContainEqual({ tabId: 901, active: true });
    expect(mockChrome.focusedWindows.at(-1)).toBe(501);

    // Duplicate operationId replays safely without creating duplicate Chrome windows
    const duplicate = await executeSnapshotRestore(
      {
        snapshotId: saved.id,
        mode: "full_snapshot",
        confirmed: true,
        operationId: "op-full-1",
      },
      { localStore: store, browserRestoreApi: mockChrome.api },
    );
    expect(duplicate.ok).toBe(true);
    expect(mockChrome.createdWindows).toHaveLength(2);
  });

  it("supports new_window, selected_tabs, and missing_tabs_only while filtering restricted URLs", async () => {
    const idb = createMockIndexedDbFactory();
    const store = createLocalPersistenceStore({ indexedDbFactory: idb.factory });
    await store.initialize();

    const ser = await serializeCapturedState(makeMultiWindowCapture(), {
      trigger: "manual",
      idempotencyNonce: "modes01",
    });
    if (!ser.ok) throw new Error("serialize failed");
    const saved = await store.saveSnapshotLocalFirst({ artifact: ser.artifact });

    // Inject restricted chrome:// URL directly and update valid checksum? Better verify buildRestorePreview filters invalid URLs cleanly even on legacy data!
    const mutatedClone = structuredClone(saved);
    mutatedClone.canonical.windows[0]!.tabs[1]!.url = "chrome://settings";
    const filteredPreview = buildRestorePreview(mutatedClone, "new_window");
    expect(filteredPreview.windowCount).toBe(1);
    expect(filteredPreview.tabCount).toBe(2);
    expect(filteredPreview.filteredOutCount).toBe(1);

    // missing_tabs_only skips already open GitHub tab
    const mockMissing = createMockChromeRestoreApi({
      openUrls: ["https://github.com/relay"],
    });
    const missingOutcome = await executeSnapshotRestore(
      { snapshotId: saved.id, mode: "missing_tabs_only", confirmed: true },
      { localStore: store, browserRestoreApi: mockMissing.api },
    );
    expect(missingOutcome.ok).toBe(true);
    if (missingOutcome.ok) {
      expect(missingOutcome.report.windowsCreated).toBe(1);
      expect(missingOutcome.report.tabsRestored).toBe(2);
      expect(missingOutcome.report.tabsSkipped).toBe(1);
    }

    // selected_tabs restores only selected tab ID 201
    const mockSel = createMockChromeRestoreApi();
    const selOutcome = await executeSnapshotRestore(
      {
        snapshotId: saved.id,
        mode: "selected_tabs",
        selectedTabIds: [201],
        confirmed: true,
      },
      { localStore: store, browserRestoreApi: mockSel.api },
    );
    expect(selOutcome.ok).toBe(true);
    if (selOutcome.ok) {
      expect(selOutcome.report.tabsRestored).toBe(1);
      expect(mockSel.createdWindows[0]?.firstUrl).toBe(
        "https://linear.app/relay/issue/1",
      );
    }
  });

  it("reports partial failures honestly, handles cancellation, rejects corrupt snapshots, and marks recovery event restored", async () => {
    const idb = createMockIndexedDbFactory();
    const store = createLocalPersistenceStore({ indexedDbFactory: idb.factory });
    await store.initialize();

    const ser = await serializeCapturedState(makeMultiWindowCapture(), {
      trigger: "periodic",
      idempotencyNonce: "part001",
    });
    if (!ser.ok) throw new Error("serialize failed");
    const saved = await store.saveSnapshotLocalFirst({ artifact: ser.artifact });

    await store.saveRecoveryEvent({
      eventId: "rec-ev-1",
      deduplicationKey: `${saved.id}:boot-1`,
      classification: "possible_unexpected_interruption",
      confidence: "high",
      summary: "Interrupted",
      detectedAt: "2026-11-30T20:05:00.000Z",
      candidateSnapshotId: saved.id,
      candidateTabCount: 3,
      candidateWindowCount: 2,
      currentTabCount: 0,
      currentWindowCount: 0,
      pendingOutboxResumedCount: 0,
      sessionRestoreCount: 1,
      actionRequired: true,
      status: "active",
      resolvedAt: null,
    });

    // Fail the second tab in window 1 while keeping rest healthy -> must report "partial"!
    const mockPartial = createMockChromeRestoreApi({
      failUrlSubstring: "docs.relay.dev",
    });
    const partialRes = await executeSnapshotRestore(
      {
        snapshotId: saved.id,
        mode: "full_snapshot",
        confirmed: true,
        recoveryEventId: "rec-ev-1",
      },
      { localStore: store, browserRestoreApi: mockPartial.api },
    );
    expect(partialRes.ok).toBe(true);
    if (partialRes.ok) {
      expect(partialRes.report.status).toBe("partial");
      expect(partialRes.report.tabsRestored).toBe(2);
      expect(partialRes.report.failures).toHaveLength(1);
      expect(partialRes.report.failures[0]?.urlHost).toBe("docs.relay.dev");
    }

    // Recovery event marked restored so user won't be re-prompted!
    expect(await store.getActiveRecoveryEvent()).toBeNull();

    // Cancelled restore
    const controller = new AbortController();
    controller.abort();
    const cancelledRes = await executeSnapshotRestore(
      { snapshotId: saved.id, mode: "full_snapshot", confirmed: true },
      {
        localStore: store,
        browserRestoreApi: createMockChromeRestoreApi().api,
        signal: controller.signal,
      },
    );
    expect(cancelledRes.ok).toBe(true);
    if (cancelledRes.ok) {
      expect(cancelledRes.report.status).toBe("cancelled");
      expect(cancelledRes.report.tabsRestored).toBe(0);
    }

    // Corrupt snapshot rejected safely
    idb.rawSnapshotRecord(saved.id)!["checksumSha256"] = "f".repeat(64);
    const corruptRes = await executeSnapshotRestore(
      { snapshotId: saved.id, mode: "full_snapshot", confirmed: true },
      { localStore: store, browserRestoreApi: createMockChromeRestoreApi().api },
    );
    expect(corruptRes).toMatchObject({ ok: false, code: "SNAPSHOT_CORRUPT" });
  });
});
