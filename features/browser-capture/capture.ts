import { sanitizeTabTitle, sanitizeTabUrl } from "./sanitizer.js";
import type {
  BrowserTabCapture,
  BrowserWindowCapture,
  CaptureDiagnostics,
  CaptureFailureCode,
  CaptureOmissionDetail,
  CaptureOperationOutcome,
  CapturedTabStatus,
  CapturedWindowState,
  CapturedWindowType,
  PartialCaptureReason,
} from "./types.js";
import { extractYouTubeTabMetadata } from "./youtube.js";

export interface BrowserCaptureApi {
  windows?: {
    getAll(queryOptions: { populate: true }): Promise<chrome.windows.Window[]>;
    getCurrent?: () => Promise<chrome.windows.Window>;
  };
  tabs: {
    query(queryInfo: chrome.tabs.QueryInfo): Promise<chrome.tabs.Tab[]>;
  };
}

export const MAX_CAPTURE_TABS = 100;
const MAX_DIAGNOSTIC_DETAILS = 25;

function normalizeDomainRule(rule: string): string {
  return rule.trim().toLowerCase().replace(/^https?:\/\//, "").split("/")[0]?.split(":")[0] ?? "";
}

function matchesExcludedDomain(url: string, excludedDomains: readonly string[]): string | null {
  if (excludedDomains.length === 0) {
    return null;
  }
  let host = "";
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    return null;
  }
  for (const rawRule of excludedDomains) {
    const rule = normalizeDomainRule(rawRule);
    if (!rule) continue;
    if (host === rule || host.endsWith(`.${rule}`)) {
      return rule;
    }
  }
  return null;
}

function summarizeUnsupportedSource(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol === "chrome-extension:" || parsed.protocol === "moz-extension:") {
      return `${parsed.protocol}//extension-page`;
    }
    if (parsed.protocol === "chrome:" || parsed.protocol === "edge:" || parsed.protocol === "devtools:") {
      return `${parsed.protocol}//${parsed.hostname || "internal"}`;
    }
    if (parsed.protocol === "about:") {
      return rawUrl.trim().slice(0, 32);
    }
    return `${parsed.protocol}//`;
  } catch {
    return "non-http-page";
  }
}

export function formatCaptureDiagnosticsSummary(
  diagnostics: CaptureDiagnostics | undefined,
): string {
  if (!diagnostics) {
    return "";
  }
  const parts: string[] = [];
  if (diagnostics.skippedUnsupportedCount > 0) {
    parts.push(`${diagnostics.skippedUnsupportedCount} unsupported browser/internal`);
  }
  if (diagnostics.excludedPrivacyCount > 0) {
    parts.push(`${diagnostics.excludedPrivacyCount} privacy-excluded`);
  }
  if (diagnostics.skippedClosedOrUnavailableCount > 0) {
    parts.push(`${diagnostics.skippedClosedOrUnavailableCount} closed/unavailable`);
  }
  if (diagnostics.skippedInaccessibleCount > 0) {
    parts.push(`${diagnostics.skippedInaccessibleCount} inaccessible`);
  }
  if (diagnostics.tabLimitOmittedCount > 0) {
    parts.push(`${diagnostics.tabLimitOmittedCount} over tab cap`);
  }
  return parts.length > 0 ? parts.join(", ") : "0 skipped";
}

function normalizeTabStatus(raw: string | undefined): CapturedTabStatus {
  if (raw === "loading" || raw === "complete" || raw === "unloaded") {
    return raw;
  }
  return "unknown";
}

function normalizeWindowType(raw: string | undefined): CapturedWindowType {
  if (
    raw === "normal" ||
    raw === "popup" ||
    raw === "panel" ||
    raw === "app" ||
    raw === "devtools"
  ) {
    return raw;
  }
  return "unknown";
}

function normalizeWindowState(raw: string | undefined): CapturedWindowState {
  if (
    raw === "normal" ||
    raw === "minimized" ||
    raw === "maximized" ||
    raw === "fullscreen" ||
    raw === "locked-fullscreen"
  ) {
    return raw;
  }
  return "unknown";
}

function classifyChromeFailure(err: unknown): {
  code: CaptureFailureCode;
  message: string;
} {
  const msg = err instanceof Error ? err.message.toLowerCase() : "";
  if (msg.includes("context invalidated")) {
    return {
      code: "CONTEXT_INVALIDATED",
      message: "Extension context was invalidated during browser capture",
    };
  }
  if (msg.includes("permission") || msg.includes("denied") || msg.includes("not allowed")) {
    return {
      code: "PERMISSION_DENIED",
      message: "Chrome denied permission to read browser window or tab metadata",
    };
  }
  return {
    code: "CHROME_API_ERROR",
    message: "Failed to query browser tabs or windows",
  };
}

interface RawWindowGroup {
  windowId: number;
  type: CapturedWindowType;
  focused: boolean;
  state: CapturedWindowState;
  rawTabs: chrome.tabs.Tab[];
}

export async function captureBrowserState(
  browserApi: BrowserCaptureApi,
  nowIso: string = new Date().toISOString(),
  options?: {
    youtubeCaptureEnabled?: boolean;
    excludeIncognito?: boolean;
    excludedDomains?: readonly string[];
  },
): Promise<CaptureOperationOutcome> {
  const partialReasons = new Set<PartialCaptureReason>();
  const windowGroups: RawWindowGroup[] = [];
  let currentWindowId: number | null = null;
  const excludeIncognito = options?.excludeIncognito !== false;
  const excludedDomains = options?.excludedDomains ?? [];

  if (browserApi.windows?.getCurrent) {
    try {
      const currentWin = await browserApi.windows.getCurrent();
      if (typeof currentWin.id === "number") {
        currentWindowId = currentWin.id;
      }
    } catch {
      partialReasons.add("window_closed_during_capture");
    }
  }

  let loadedViaWindowsApi = false;
  if (browserApi.windows?.getAll) {
    try {
      const rawWindows = await browserApi.windows.getAll({ populate: true });
      loadedViaWindowsApi = true;
      for (const win of rawWindows) {
        if (typeof win.id !== "number") {
          partialReasons.add("window_closed_during_capture");
          continue;
        }
        windowGroups.push({
          windowId: win.id,
          type: normalizeWindowType(win.type),
          focused: Boolean(win.focused),
          state: normalizeWindowState(win.state),
          rawTabs: Array.isArray(win.tabs) ? win.tabs : [],
        });
      }
    } catch (winErr) {
      const failure = classifyChromeFailure(winErr);
      if (failure.code === "PERMISSION_DENIED" || failure.code === "CONTEXT_INVALIDATED") {
        return { ok: false, code: failure.code, message: failure.message };
      }
      partialReasons.add("window_query_fallback");
    }
  }

  if (!loadedViaWindowsApi) {
    try {
      const queriedTabs = await browserApi.tabs.query({});
      const grouped = new Map<number, chrome.tabs.Tab[]>();
      for (const tab of queriedTabs) {
        const winId = typeof tab.windowId === "number" ? tab.windowId : -1;
        if (winId < 0) {
          partialReasons.add("closed_or_unavailable_tabs_omitted");
          continue;
        }
        const bucket = grouped.get(winId) ?? [];
        bucket.push(tab);
        grouped.set(winId, bucket);
      }
      for (const [windowId, rawTabs] of grouped.entries()) {
        windowGroups.push({
          windowId,
          type: "normal",
          focused: currentWindowId !== null && windowId === currentWindowId,
          state: "unknown",
          rawTabs,
        });
      }
    } catch (tabErr) {
      const failure = classifyChromeFailure(tabErr);
      return { ok: false, code: failure.code, message: failure.message };
    }
  }

  windowGroups.sort((a, b) => a.windowId - b.windowId);

  let enumeratedTabCount = 0;
  let totalCapturedTabs = 0;
  let skippedUnsupportedCount = 0;
  let skippedInaccessibleCount = 0;
  let skippedClosedOrUnavailableCount = 0;
  let excludedPrivacyCount = 0;
  let tabLimitOmittedCount = 0;
  let redactedUrlCount = 0;
  const omissionDetails: CaptureOmissionDetail[] = [];
  const seenTabIds = new Set<number>();
  const capturedWindows: BrowserWindowCapture[] = [];

  const pushDetail = (detail: CaptureOmissionDetail) => {
    if (omissionDetails.length < MAX_DIAGNOSTIC_DETAILS) {
      omissionDetails.push(detail);
    }
  };

  for (const group of windowGroups) {
    const sortedRawTabs = [...group.rawTabs].sort((a, b) => {
      const indexDiff = (a.index ?? 0) - (b.index ?? 0);
      if (indexDiff !== 0) {
        return indexDiff;
      }
      return (a.id ?? 0) - (b.id ?? 0);
    });

    const sanitizedTabs: BrowserTabCapture[] = [];
    const capturedTabIdsInWindow = new Set<number>();
    const rawOpenerPairs = new Map<number, number>();

    for (const rawTab of sortedRawTabs) {
      if (typeof rawTab.id === "number") {
        if (seenTabIds.has(rawTab.id)) {
          continue;
        }
        seenTabIds.add(rawTab.id);
      }

      enumeratedTabCount += 1;

      if (typeof rawTab.id !== "number" || typeof rawTab.windowId !== "number") {
        skippedClosedOrUnavailableCount += 1;
        partialReasons.add("closed_or_unavailable_tabs_omitted");
        pushDetail({
          category: "closed_or_unavailable",
          windowId: group.windowId,
          windowType: group.type,
          sourceSummary: "tab-closing",
          reason: "Tab missing valid id or windowId (closing or unavailable)",
        });
        continue;
      }

      if (excludeIncognito && rawTab.incognito) {
        excludedPrivacyCount += 1;
        pushDetail({
          category: "privacy_excluded",
          windowId: group.windowId,
          windowType: group.type,
          sourceSummary: "private-browsing",
          reason: "Excluded private browsing (incognito) tab",
        });
        continue;
      }

      if (totalCapturedTabs >= MAX_CAPTURE_TABS) {
        tabLimitOmittedCount += 1;
        partialReasons.add("tab_limit_reached");
        pushDetail({
          category: "tab_limit",
          windowId: group.windowId,
          windowType: group.type,
          sourceSummary: "tab-cap",
          reason: `Exceeded ${MAX_CAPTURE_TABS}-tab capture limit`,
        });
        continue;
      }

      const rawCandidateUrl = rawTab.url ?? rawTab.pendingUrl;
      const sanitizedUrl = sanitizeTabUrl(rawCandidateUrl);
      if (!sanitizedUrl.accepted) {
        if (sanitizedUrl.reason === "unsupported_protocol" && rawCandidateUrl) {
          skippedUnsupportedCount += 1;
          pushDetail({
            category: "unsupported",
            windowId: group.windowId,
            windowType: group.type,
            sourceSummary: summarizeUnsupportedSource(rawCandidateUrl),
            reason: "Unsupported browser or internal scheme (non-HTTP/HTTPS)",
          });
        } else if (sanitizedUrl.reason === "too_long") {
          excludedPrivacyCount += 1;
          pushDetail({
            category: "privacy_excluded",
            windowId: group.windowId,
            windowType: group.type,
            sourceSummary: "oversized-url",
            reason: "URL exceeded safe capture length limit",
          });
        } else {
          skippedInaccessibleCount += 1;
          partialReasons.add("inaccessible_tabs_omitted");
          pushDetail({
            category: "inaccessible",
            windowId: group.windowId,
            windowType: group.type,
            sourceSummary: "url-unavailable",
            reason:
              sanitizedUrl.reason === "empty"
                ? "Tab URL is temporarily unavailable"
                : "Tab URL is invalid or inaccessible",
          });
        }
        continue;
      }

      const matchedExcluded = matchesExcludedDomain(sanitizedUrl.url, excludedDomains);
      if (matchedExcluded !== null) {
        excludedPrivacyCount += 1;
        pushDetail({
          category: "privacy_excluded",
          windowId: group.windowId,
          windowType: group.type,
          sourceSummary: `excluded:${matchedExcluded}`,
          reason: "Domain excluded by user privacy settings",
        });
        continue;
      }

      if (sanitizedUrl.redacted) {
        redactedUrlCount += 1;
      }

      capturedTabIdsInWindow.add(rawTab.id);
      if (typeof rawTab.openerTabId === "number") {
        rawOpenerPairs.set(rawTab.id, rawTab.openerTabId);
      }

      const cleanTitle = sanitizeTabTitle(rawTab.title);
      const youtubeMeta =
        options?.youtubeCaptureEnabled !== false
          ? extractYouTubeTabMetadata(sanitizedUrl.url, cleanTitle)
          : undefined;

      sanitizedTabs.push({
        tabId: rawTab.id,
        windowId: group.windowId,
        index: typeof rawTab.index === "number" ? rawTab.index : sanitizedTabs.length,
        url: sanitizedUrl.url,
        title: cleanTitle,
        active: Boolean(rawTab.active),
        pinned: Boolean(rawTab.pinned),
        status: normalizeTabStatus(rawTab.status),
        discarded: Boolean(rawTab.discarded),
        openerTabId: null,
        ...(youtubeMeta ? { youtube: youtubeMeta } : {}),
      });
      totalCapturedTabs += 1;
    }

    // Only keep openerTabId when the opener itself is a captured safe tab in the same window.
    for (const tab of sanitizedTabs) {
      const candidateOpener = rawOpenerPairs.get(tab.tabId);
      if (
        candidateOpener !== undefined &&
        candidateOpener !== tab.tabId &&
        capturedTabIdsInWindow.has(candidateOpener)
      ) {
        tab.openerTabId = candidateOpener;
      }
    }

    if (sanitizedTabs.length === 0) {
      continue;
    }

    const activeTab = sanitizedTabs.find((t) => t.active) ?? null;
    capturedWindows.push({
      windowId: group.windowId,
      type: group.type,
      focused: group.focused,
      state: group.state,
      activeTabId: activeTab ? activeTab.tabId : null,
      tabCount: sanitizedTabs.length,
      tabs: sanitizedTabs,
    });
  }

  if (totalCapturedTabs === 0) {
    return {
      ok: false,
      code: "NO_ACCESSIBLE_TABS",
      message: "No accessible HTTP/HTTPS tabs found to capture",
    };
  }

  const omittedTabCount =
    skippedUnsupportedCount +
    skippedInaccessibleCount +
    skippedClosedOrUnavailableCount +
    excludedPrivacyCount +
    tabLimitOmittedCount;

  const focusedWindow =
    capturedWindows.find((w) => w.focused) ??
    (currentWindowId !== null
      ? capturedWindows.find((w) => w.windowId === currentWindowId)
      : undefined) ??
    capturedWindows[0] ??
    null;

  const activeWindowId = focusedWindow ? focusedWindow.windowId : null;
  const activeTabId = focusedWindow ? focusedWindow.activeTabId : null;
  const reasons = Array.from(partialReasons).sort();
  const partialCapture = reasons.length > 0;

  const diagnostics: CaptureDiagnostics = {
    enumeratedWindowCount: windowGroups.length,
    enumeratedTabCount,
    capturedCount: totalCapturedTabs,
    skippedUnsupportedCount,
    skippedInaccessibleCount,
    skippedClosedOrUnavailableCount,
    excludedPrivacyCount,
    tabLimitOmittedCount,
    omissionDetails,
  };

  return {
    ok: true,
    capture: {
      capturedAt: nowIso,
      captureMode: partialCapture ? "partial" : "full",
      partialCapture,
      partialReasons: reasons,
      windowCount: capturedWindows.length,
      tabCount: totalCapturedTabs,
      omittedTabCount,
      redactedUrlCount,
      activeWindowId,
      activeTabId,
      windows: capturedWindows,
      diagnostics,
    },
  };
}
