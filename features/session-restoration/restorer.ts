import {
  sanitizeTabTitle,
  sanitizeTabUrl,
} from "../browser-capture/index.js";
import type {
  LocalPersistenceStore,
  PersistedSnapshotRecord,
  RestoreFailureDetail,
  RestoreMode,
  RestoreOperationRecord,
} from "../local-persistence/index.js";
import type { CanonicalWindowRecord } from "../state-serialization/types.js";
import type {
  RestoreExecutionRequest,
  RestoreOutcome,
  RestorePreview,
  RestorePreviewTab,
} from "./types.js";

export interface BrowserRestoreApi {
  windows: {
    create(
      createData: chrome.windows.CreateData,
    ): Promise<chrome.windows.Window | undefined>;
    update?(
      windowId: number,
      updateInfo: chrome.windows.UpdateInfo,
    ): Promise<chrome.windows.Window | undefined>;
  };
  tabs: {
    create(
      createProperties: chrome.tabs.CreateProperties,
    ): Promise<chrome.tabs.Tab>;
    update?(
      tabId: number,
      updateProperties: chrome.tabs.UpdateProperties,
    ): Promise<chrome.tabs.Tab | undefined>;
    query?(queryInfo: chrome.tabs.QueryInfo): Promise<chrome.tabs.Tab[]>;
  };
}

const VALID_RESTORE_MODES = new Set<RestoreMode>([
  "full_snapshot",
  "selected_windows",
  "selected_tabs",
  "new_window",
  "missing_tabs_only",
]);

function extractSafeHost(url: string): string {
  try {
    return new URL(url).host || "web";
  } catch {
    return "web";
  }
}

export function buildRestorePreview(
  snapshot: PersistedSnapshotRecord,
  mode: RestoreMode,
  options?: {
    selectedWindowIds?: number[];
    selectedTabIds?: number[];
    openTabUrls?: string[];
  },
): RestorePreview {
  if (!VALID_RESTORE_MODES.has(mode)) {
    throw new Error(`Unsupported restore mode: ${String(mode)}`);
  }

  const selectedWindowSet =
    options?.selectedWindowIds !== undefined
      ? new Set(options.selectedWindowIds)
      : null;
  const selectedTabSet =
    options?.selectedTabIds !== undefined
      ? new Set(options.selectedTabIds)
      : null;

  const openNormalizedUrls = new Set<string>();
  if (mode === "missing_tabs_only" && Array.isArray(options?.openTabUrls)) {
    for (const rawUrl of options.openTabUrls) {
      const cleaned = sanitizeTabUrl(rawUrl);
      if (cleaned.accepted) {
        openNormalizedUrls.add(cleaned.url);
      }
    }
  }

  const tabs: RestorePreviewTab[] = [];
  const includedWindowIds = new Set<number>();
  let filteredOutCount = 0;

  for (const win of snapshot.canonical.windows) {
    if (
      mode === "selected_windows" &&
      selectedWindowSet !== null &&
      !selectedWindowSet.has(win.windowId)
    ) {
      filteredOutCount += win.tabs.length;
      continue;
    }

    for (const tab of win.tabs) {
      if (
        mode === "selected_tabs" &&
        selectedTabSet !== null &&
        !selectedTabSet.has(tab.tabId)
      ) {
        filteredOutCount += 1;
        continue;
      }

      const checkedUrl = sanitizeTabUrl(tab.url);
      if (!checkedUrl.accepted) {
        filteredOutCount += 1;
        continue;
      }

      if (
        mode === "missing_tabs_only" &&
        openNormalizedUrls.has(checkedUrl.url)
      ) {
        filteredOutCount += 1;
        continue;
      }

      const cleanTitle = sanitizeTabTitle(tab.title);
      includedWindowIds.add(win.windowId);
      tabs.push({
        tabId: tab.tabId,
        windowId: win.windowId,
        index: tab.index,
        title: cleanTitle,
        host: extractSafeHost(checkedUrl.url),
        url: checkedUrl.url,
        active: tab.active,
        pinned: tab.pinned,
      });
    }
  }

  const effectiveWindowCount =
    tabs.length === 0
      ? 0
      : mode === "new_window" || mode === "missing_tabs_only"
        ? 1
        : includedWindowIds.size;

  const pinnedTabCount = tabs.filter((t) => t.pinned).length;
  const activeTabTitles = tabs.filter((t) => t.active).map((t) => t.title);

  return {
    snapshotId: snapshot.id,
    snapshotCapturedAt: snapshot.createdAt,
    mode,
    windowCount: effectiveWindowCount,
    tabCount: tabs.length,
    pinnedTabCount,
    activeTabTitles,
    filteredOutCount,
    tabs,
  };
}

interface TargetWindowPlan {
  sourceWindow: CanonicalWindowRecord | null;
  tabs: RestorePreviewTab[];
}

const activeRestoreOperations = new Set<string>();

export async function executeSnapshotRestore(
  request: RestoreExecutionRequest,
  deps: {
    localStore: LocalPersistenceStore;
    browserRestoreApi: BrowserRestoreApi;
    signal?: AbortSignal;
    nowIso?: () => string;
  },
): Promise<RestoreOutcome> {
  const getTime = deps.nowIso ?? (() => new Date().toISOString());

  if (!request.confirmed) {
    return {
      ok: false,
      code: "CONFIRMATION_REQUIRED",
      message: "Explicit user confirmation is required before restoring tabs",
    };
  }

  if (!VALID_RESTORE_MODES.has(request.mode)) {
    return {
      ok: false,
      code: "INVALID_REQUEST",
      message: "Unsupported restoration mode",
    };
  }

  const operationId =
    request.operationId?.trim() || globalThis.crypto.randomUUID();
  if (activeRestoreOperations.has(operationId)) {
    return {
      ok: false,
      code: "DUPLICATE_OPERATION",
      message: "Restoration operation is already in progress",
    };
  }

  const history = await deps.localStore.listRestoreOperations(50);
  const existingCompleted = history.find((r) => r.operationId === operationId);
  if (existingCompleted) {
    return {
      ok: true,
      report: existingCompleted,
    };
  }

  let snapshot: PersistedSnapshotRecord | null = null;
  try {
    snapshot = await deps.localStore.getSnapshotById(request.snapshotId);
  } catch {
    return {
      ok: false,
      code: "SNAPSHOT_CORRUPT",
      message: "Snapshot failed integrity verification and cannot be restored",
    };
  }

  if (!snapshot) {
    return {
      ok: false,
      code: "SNAPSHOT_NOT_FOUND",
      message: "Requested local snapshot was not found",
    };
  }

  activeRestoreOperations.add(operationId);
  const startedAt = getTime();
  await deps.localStore.markSnapshotRestoring(snapshot.id, true);

  let windowsCreated = 0;
  let tabsRestored = 0;
  let tabsSkipped = 0;
  const failures: RestoreFailureDetail[] = [];
  let cancelled = false;

  try {
    let openUrls: string[] = [];
    if (
      request.mode === "missing_tabs_only" &&
      deps.browserRestoreApi.tabs.query
    ) {
      try {
        const liveTabs = await deps.browserRestoreApi.tabs.query({});
        openUrls = liveTabs
          .map((t) => t.url)
          .filter((u): u is string => typeof u === "string");
      } catch {
        openUrls = [];
      }
    }

    const preview = buildRestorePreview(snapshot, request.mode, {
      selectedWindowIds: request.selectedWindowIds,
      selectedTabIds: request.selectedTabIds,
      openTabUrls: openUrls,
    });
    tabsSkipped = preview.filteredOutCount;

    const plans: TargetWindowPlan[] = [];
    if (
      request.mode === "new_window" ||
      request.mode === "missing_tabs_only" ||
      request.mode === "selected_tabs"
    ) {
      if (preview.tabs.length > 0) {
        plans.push({ sourceWindow: null, tabs: preview.tabs });
      }
    } else {
      const grouped = new Map<number, RestorePreviewTab[]>();
      for (const tab of preview.tabs) {
        const list = grouped.get(tab.windowId) ?? [];
        list.push(tab);
        grouped.set(tab.windowId, list);
      }
      for (const win of snapshot.canonical.windows) {
        const winTabs = grouped.get(win.windowId);
        if (winTabs && winTabs.length > 0) {
          plans.push({ sourceWindow: win, tabs: winTabs });
        }
      }
    }

    let windowToFocusId: number | null = null;

    for (const plan of plans) {
      if (deps.signal?.aborted) {
        cancelled = true;
        break;
      }

      const orderedTabs = [...plan.tabs].sort((a, b) => a.index - b.index);
      const firstTab = orderedTabs[0];
      if (!firstTab) {
        continue;
      }

      const winType =
        plan.sourceWindow?.type === "popup" ? "popup" : "normal";
      let createdWin: chrome.windows.Window | undefined;
      try {
        createdWin = await deps.browserRestoreApi.windows.create({
          url: firstTab.url,
          focused: false,
          type: winType,
        });
      } catch (winErr) {
        const reason =
          winErr instanceof Error ? winErr.message : "Window creation failed";
        for (const failedTab of orderedTabs) {
          failures.push({
            urlHost: failedTab.host,
            title: failedTab.title,
            reason,
          });
        }
        continue;
      }

      if (!createdWin || typeof createdWin.id !== "number") {
        for (const failedTab of orderedTabs) {
          failures.push({
            urlHost: failedTab.host,
            title: failedTab.title,
            reason: "Chrome returned no window identifier",
          });
        }
        continue;
      }

      const targetWindowId = createdWin.id;
      windowsCreated += 1;
      tabsRestored += 1;

      if (plan.sourceWindow?.focused) {
        windowToFocusId = targetWindowId;
      } else if (windowToFocusId === null) {
        windowToFocusId = targetWindowId;
      }

      const initialTabId = createdWin.tabs?.[0]?.id;
      let desiredActiveCreatedTabId: number | null = firstTab.active
        ? (initialTabId ?? null)
        : null;

      if (
        typeof initialTabId === "number" &&
        firstTab.pinned &&
        deps.browserRestoreApi.tabs.update
      ) {
        try {
          await deps.browserRestoreApi.tabs.update(initialTabId, {
            pinned: true,
          });
        } catch {
          // Non-fatal: tab still restored even if pin update fails.
        }
      }

      for (let i = 1; i < orderedTabs.length; i += 1) {
        if (deps.signal?.aborted) {
          cancelled = true;
          break;
        }
        const tabSpec = orderedTabs[i]!;
        try {
          const createdTab = await deps.browserRestoreApi.tabs.create({
            windowId: targetWindowId,
            url: tabSpec.url,
            index: i,
            pinned: tabSpec.pinned,
            active: false,
          });
          tabsRestored += 1;
          if (tabSpec.active && typeof createdTab.id === "number") {
            desiredActiveCreatedTabId = createdTab.id;
          }
        } catch (tabErr) {
          failures.push({
            urlHost: tabSpec.host,
            title: tabSpec.title,
            reason:
              tabErr instanceof Error ? tabErr.message : "Tab creation failed",
          });
        }
      }

      if (
        typeof desiredActiveCreatedTabId === "number" &&
        deps.browserRestoreApi.tabs.update
      ) {
        try {
          await deps.browserRestoreApi.tabs.update(desiredActiveCreatedTabId, {
            active: true,
          });
        } catch {
          // Non-fatal
        }
      }

      if (
        plan.sourceWindow &&
        deps.browserRestoreApi.windows.update &&
        (plan.sourceWindow.state === "maximized" ||
          plan.sourceWindow.state === "minimized" ||
          plan.sourceWindow.state === "fullscreen")
      ) {
        try {
          await deps.browserRestoreApi.windows.update(targetWindowId, {
            state: plan.sourceWindow.state,
          });
        } catch {
          // Non-fatal on window manager restrictions
        }
      }
    }

    if (
      windowToFocusId !== null &&
      deps.browserRestoreApi.windows.update &&
      !cancelled
    ) {
      try {
        await deps.browserRestoreApi.windows.update(windowToFocusId, {
          focused: true,
        });
      } catch {
        // Non-fatal
      }
    }

    const status: RestoreOperationRecord["status"] = cancelled
      ? "cancelled"
      : failures.length === 0
        ? tabsRestored > 0 || tabsSkipped > 0
          ? "complete"
          : "failed"
        : tabsRestored > 0
          ? "partial"
          : "failed";

    const completedAt = getTime();
    const report: RestoreOperationRecord = {
      operationId,
      snapshotId: snapshot.id,
      mode: request.mode,
      status,
      windowsCreated,
      tabsRestored,
      tabsSkipped,
      failures,
      startedAt,
      completedAt,
    };

    await deps.localStore.saveRestoreOperation(report);

    if (
      request.recoveryEventId &&
      (status === "complete" || status === "partial")
    ) {
      await deps.localStore.updateRecoveryEventStatus(
        request.recoveryEventId,
        "restored",
        completedAt,
      );
    }

    return { ok: true, report };
  } finally {
    await deps.localStore.markSnapshotRestoring(snapshot.id, false);
    activeRestoreOperations.delete(operationId);
  }
}
