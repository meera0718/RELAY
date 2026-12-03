import type { NetworkSyncStatusInfo } from "../../../features/automatic-preservation/types.js";
import type { CaptureDiagnostics } from "../../../features/browser-capture/types.js";
import type { TabHistorySummary } from "../../../features/tab-history/types.js";

export type { NetworkSyncStatusInfo, CaptureDiagnostics, TabHistorySummary };

export interface LocalTabHistoryPreferences {
  tabHistoryEnabled: boolean;
  tabHistoryRetentionDays: number;
  excludedDomains: string[];
  syncTabHistoryToCloud: boolean;
  offlineAutoQueueEnabled: boolean;
}

export const DEFAULT_LOCAL_TAB_HISTORY_PREFERENCES: LocalTabHistoryPreferences = {
  tabHistoryEnabled: true,
  tabHistoryRetentionDays: 30,
  excludedDomains: [],
  syncTabHistoryToCloud: false,
  offlineAutoQueueEnabled: true,
};

const TAB_HISTORY_PREFS_KEY = "relay_tab_history_prefs_v1";

export function loadLocalTabHistoryPreferences(): LocalTabHistoryPreferences {
  if (typeof window === "undefined") {
    return { ...DEFAULT_LOCAL_TAB_HISTORY_PREFERENCES };
  }
  try {
    const raw = window.localStorage.getItem(TAB_HISTORY_PREFS_KEY);
    if (!raw) return { ...DEFAULT_LOCAL_TAB_HISTORY_PREFERENCES };
    const parsed = JSON.parse(raw) as Partial<LocalTabHistoryPreferences>;
    return {
      tabHistoryEnabled:
        typeof parsed.tabHistoryEnabled === "boolean"
          ? parsed.tabHistoryEnabled
          : DEFAULT_LOCAL_TAB_HISTORY_PREFERENCES.tabHistoryEnabled,
      tabHistoryRetentionDays:
        typeof parsed.tabHistoryRetentionDays === "number" &&
        Number.isInteger(parsed.tabHistoryRetentionDays) &&
        parsed.tabHistoryRetentionDays >= 1 &&
        parsed.tabHistoryRetentionDays <= 365
          ? parsed.tabHistoryRetentionDays
          : DEFAULT_LOCAL_TAB_HISTORY_PREFERENCES.tabHistoryRetentionDays,
      excludedDomains: Array.isArray(parsed.excludedDomains)
        ? parsed.excludedDomains.filter((d): d is string => typeof d === "string")
        : [],
      syncTabHistoryToCloud:
        typeof parsed.syncTabHistoryToCloud === "boolean"
          ? parsed.syncTabHistoryToCloud
          : DEFAULT_LOCAL_TAB_HISTORY_PREFERENCES.syncTabHistoryToCloud,
      offlineAutoQueueEnabled:
        typeof parsed.offlineAutoQueueEnabled === "boolean"
          ? parsed.offlineAutoQueueEnabled
          : DEFAULT_LOCAL_TAB_HISTORY_PREFERENCES.offlineAutoQueueEnabled,
    };
  } catch {
    return { ...DEFAULT_LOCAL_TAB_HISTORY_PREFERENCES };
  }
}

export function saveLocalTabHistoryPreferences(
  prefs: LocalTabHistoryPreferences,
): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(TAB_HISTORY_PREFS_KEY, JSON.stringify(prefs));
  } catch {
    // Ignore storage quota restrictions cleanly.
  }
}

export interface ExtensionRuntimeTelemetry {
  connectionState: "foundation_local_only" | "cloud_target_configured";
  cloudSyncEnabled: boolean;
  extensionVersion: string;
  lastCaptureAt: string | null;
  lastCapturedTabCount: number;
  lastOmittedTabCount: number;
  lastRedactedUrlCount: number;
  captureDiagnostics?: CaptureDiagnostics | null;
  networkSyncStatus?: NetworkSyncStatusInfo;
  tabHistory?: TabHistorySummary;
  storageUsage: {
    available: boolean;
    snapshotCount: number;
    totalBytes: number;
    health: "healthy" | "warning" | "critical" | "unavailable";
    pendingUploadCount: number;
    failedOrPausedQueueCount: number;
  };
  outbox: {
    pendingCount: number;
    inFlightCount?: number;
    retryScheduledCount: number;
    authPausedCount: number;
    deadLetterCount: number;
    unrecoverableCount?: number;
    completedCount?: number;
    lastErrorMessage?: string | null;
    lastErrorCategory?: string | null;
  };
  sync: {
    lastSyncAt: string | null;
    lastSyncStatus: string;
    lastSyncMessage: string;
  };
  remoteSnapshotCount?: number;
  lastSyncError?: string | null;
  auth?: {
    authenticated: boolean;
    userId: string | null;
    email: string | null;
    apiBaseUrl: string;
    needsReauth: boolean;
  };
  lastInterruptionClassification: string | null;
}

export type ExtensionBridgeFailureReason =
  | "missing_extension_id"
  | "invalid_extension_id"
  | "not_chrome_browser"
  | "not_installed"
  | "permission_denied"
  | "timeout"
  | "offline"
  | "unreachable"
  | "protocol_error";

export type ExtensionBridgeResult =
  | {
      connected: true;
      extensionId: string;
      telemetry: ExtensionRuntimeTelemetry;
      tabHistory?: TabHistorySummary | null;
      tabHistoryError?: string | null;
    }
  | {
      connected: false;
      reason: ExtensionBridgeFailureReason;
      message: string;
      extensionId?: string;
    };

export const CHROME_EXTENSION_ID_REGEX = /^[a-p]{32}$/;
export const DEFAULT_EXTENSION_BRIDGE_TIMEOUT_MS = 4500;

export function normalizeExtensionIdInput(raw: string): string {
  return raw.trim().toLowerCase();
}

export function isValidChromeExtensionId(raw: string): boolean {
  return CHROME_EXTENSION_ID_REGEX.test(raw.trim());
}

export function validateChromeExtensionId(raw: string):
  | { valid: true; normalizedId: string }
  | {
      valid: false;
      reason: "missing_extension_id" | "invalid_extension_id";
      message: string;
    } {
  const trimmed = raw.trim();
  if (!trimmed) {
    return {
      valid: false,
      reason: "missing_extension_id",
      message:
        "Extension ID is not configured. Open Settings to paste your 32-character RELAY Chrome extension ID from chrome://extensions.",
    };
  }
  const normalized = trimmed.toLowerCase();
  if (!CHROME_EXTENSION_ID_REGEX.test(normalized)) {
    return {
      valid: false,
      reason: "invalid_extension_id",
      message:
        "Invalid Chrome Extension ID format. Expected 32 lowercase letters (a–p), e.g. dbhepchdaadchcnokaogjalfgfoaknop.",
    };
  }
  return { valid: true, normalizedId: normalized };
}

export interface ChromeExternalRuntimeLike {
  runtime?: {
    lastError?: { message?: string };
    sendMessage?: (
      extensionId: string,
      message: unknown,
      callback: (response: unknown) => void,
    ) => void;
  };
}

export interface ChromeEnvironmentHint {
  origin?: string;
  userAgent?: string;
  hasWindowChrome?: boolean;
}

export interface ProbeRelayExtensionOptions {
  runtimeSource?: ChromeExternalRuntimeLike;
  timeoutMs?: number;
  strictIdFormat?: boolean;
  includeTabHistory?: boolean;
  isOnline?: boolean;
  environmentHint?: ChromeEnvironmentHint;
}

export interface AuthoritativeOutboxCounts {
  activePendingCount: number;
  pausedOrFailedCount: number;
  totalActionableCount: number;
  completedCount: number;
}

export function computeAuthoritativeOutboxCounts(
  outbox: ExtensionRuntimeTelemetry["outbox"] | null | undefined,
): AuthoritativeOutboxCounts {
  if (!outbox) {
    return {
      activePendingCount: 0,
      pausedOrFailedCount: 0,
      totalActionableCount: 0,
      completedCount: 0,
    };
  }
  const activePendingCount =
    outbox.pendingCount +
    outbox.retryScheduledCount +
    (outbox.inFlightCount ?? 0);
  const actionableDeadLetter = Math.max(
    0,
    outbox.deadLetterCount - (outbox.unrecoverableCount ?? 0),
  );
  const pausedOrFailedCount = outbox.authPausedCount + actionableDeadLetter;
  return {
    activePendingCount,
    pausedOrFailedCount,
    totalActionableCount: activePendingCount + pausedOrFailedCount,
    completedCount: outbox.completedCount ?? 0,
  };
}

function parseValidNonNegativeCount(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    return null;
  }
  return Math.trunc(value);
}

export function resolveDashboardRemoteSnapshotCount(input: {
  isLiveMode: boolean;
  liveWorkspaceSnapshotCount: number;
  liveWorkspaceTotalCount?: number | null;
  extensionRemoteSnapshotCount?: number | null;
}): number {
  const extCount = parseValidNonNegativeCount(input.extensionRemoteSnapshotCount);

  if (input.isLiveMode) {
    const backendTotal = parseValidNonNegativeCount(input.liveWorkspaceTotalCount);
    const loadedCount = parseValidNonNegativeCount(
      input.liveWorkspaceSnapshotCount,
    );

    // Authoritative backend totalCount wins over extension remote count.
    if (backendTotal !== null) {
      if (loadedCount !== null && loadedCount > backendTotal) {
        return loadedCount;
      }
      return backendTotal;
    }

    // Fall back to loaded workspace snapshots when backend total is unavailable.
    if (loadedCount !== null && loadedCount > 0) {
      return loadedCount;
    }

    // Use extension remote count only when backend counts are unavailable.
    return extCount ?? 0;
  }

  return extCount ?? 0;
}

export interface DashboardUploadQueueCounts {
  source: "extension_outbox" | "extension_disconnected" | "demo_activities";
  connected: boolean;
  pendingCount: number;
  failedCount: number;
  syncedCount: number;
}

export function deriveDashboardUploadQueueCounts(input: {
  isLiveMode: boolean;
  extensionTelemetry?: ExtensionRuntimeTelemetry | null;
  activities: ReadonlyArray<{ status: string }>;
}): DashboardUploadQueueCounts {
  if (input.extensionTelemetry) {
    const outbox = computeAuthoritativeOutboxCounts(input.extensionTelemetry.outbox);
    return {
      source: "extension_outbox",
      connected: true,
      pendingCount: outbox.activePendingCount,
      failedCount: outbox.pausedOrFailedCount,
      syncedCount: outbox.completedCount,
    };
  }

  const syncedFromActivities = input.activities.filter(
    (a) => a.status === "synced",
  ).length;

  if (input.isLiveMode) {
    // Cloud sync_activities rows are historical log records, not active browser outbox uploads.
    return {
      source: "extension_disconnected",
      connected: false,
      pendingCount: 0,
      failedCount: 0,
      syncedCount: syncedFromActivities,
    };
  }

  return {
    source: "demo_activities",
    connected: false,
    pendingCount: input.activities.filter(
      (a) => a.status === "pending" || a.status === "syncing",
    ).length,
    failedCount: input.activities.filter((a) => a.status === "failed").length,
    syncedCount: syncedFromActivities,
  };
}

export function reconcileCaptureActivitiesWithSnapshots<
  TActivity extends {
    category: string;
    status: string;
    snapshotId?: string;
    workspaceId?: string;
    errorMessage?: string;
  },
  TSnapshot extends {
    id: string;
    workspaceId?: string;
    syncStatus: string;
  },
>(
  activities: ReadonlyArray<TActivity>,
  snapshots: ReadonlyArray<TSnapshot>,
): TActivity[] {
  const snapshotsById = new Map<string, TSnapshot>();
  for (const snapshot of snapshots) {
    if (snapshot && typeof snapshot.id === "string" && snapshot.id.length > 0) {
      snapshotsById.set(snapshot.id, snapshot);
    }
  }

  return activities.map((activity) => {
    if (
      activity.category !== "capture" ||
      (activity.status !== "pending" && activity.status !== "syncing") ||
      (typeof activity.errorMessage === "string" &&
        activity.errorMessage.trim().length > 0) ||
      typeof activity.snapshotId !== "string" ||
      activity.snapshotId.length === 0
    ) {
      return { ...activity };
    }

    const matchingSnapshot = snapshotsById.get(activity.snapshotId);
    if (
      !matchingSnapshot ||
      matchingSnapshot.syncStatus !== "synced" ||
      (activity.workspaceId &&
        matchingSnapshot.workspaceId &&
        activity.workspaceId !== matchingSnapshot.workspaceId)
    ) {
      return { ...activity };
    }

    return {
      ...activity,
      status: "synced",
    };
  });
}

export function resolveDashboardSavedSnapshotCount(input: {
  isLiveMode: boolean;
  liveWorkspaceSnapshotCount: number;
  liveWorkspaceTotalCount?: number | null;
  extensionRemoteSnapshotCount?: number | null;
}): number {
  if (!input.isLiveMode) {
    return parseValidNonNegativeCount(input.liveWorkspaceSnapshotCount) ?? 0;
  }
  return resolveDashboardRemoteSnapshotCount(input);
}

export function resolveDashboardNetworkStatusLabel(input: {
  browserOnline: boolean;
  isLiveMode: boolean;
  isSyncing: boolean;
  liveLoading: boolean;
  liveError: string | null;
  extensionBridge: ExtensionBridgeResult | null;
  pendingSyncCount: number;
}): string | undefined {
  if (!input.browserOnline) {
    return "Offline — saving locally";
  }
  if (input.isSyncing || input.liveLoading) {
    return "Synchronizing...";
  }
  if (input.isLiveMode && input.liveError) {
    return "Sync failed";
  }
  if (
    input.extensionBridge?.connected &&
    input.extensionBridge.telemetry.networkSyncStatus
  ) {
    return input.extensionBridge.telemetry.networkSyncStatus.label;
  }
  if (input.isLiveMode) {
    return input.pendingSyncCount > 0
      ? "Online with pending changes"
      : "Online and synced";
  }
  return undefined;
}

export function resolveDashboardLastSyncError(input: {
  liveError?: string | null;
  extensionBridge?: ExtensionBridgeResult | null;
}): string | null {
  if (input.liveError) {
    return input.liveError;
  }
  if (!input.extensionBridge?.connected) {
    return null;
  }
  const telemetry = input.extensionBridge.telemetry;
  if (telemetry.networkSyncStatus?.state === "online_synced") {
    return telemetry.lastSyncError ?? null;
  }
  const candidate =
    telemetry.lastSyncError ?? telemetry.outbox.lastErrorMessage ?? null;
  if (!candidate) {
    return null;
  }
  const actionableOutboxCount =
    computeAuthoritativeOutboxCounts(telemetry.outbox).totalActionableCount;
  if (
    telemetry.outbox.lastErrorCategory === "local_snapshot_missing" ||
    (actionableOutboxCount === 0 &&
      /^Local snapshot (?:no longer present|missing)/i.test(candidate))
  ) {
    return null;
  }
  return candidate;
}

export interface DashboardExtensionStripState {
  localSnapshotsDisplay: string;
  localSnapshotsAvailable: boolean;
  pendingQueueDisplay: string;
  pendingQueueAvailable: boolean;
  pendingQueueTooltip: string;
  pendingQueueShortStatus: string;
}

export function deriveDashboardExtensionStripState(input: {
  isLiveMode: boolean;
  extensionBridge: ExtensionBridgeResult | null;
  demoSavedSnapshotsCount: number;
  demoPendingCount: number;
  demoFailedCount: number;
}): DashboardExtensionStripState {
  if (input.extensionBridge?.connected) {
    const outbox = computeAuthoritativeOutboxCounts(
      input.extensionBridge.telemetry.outbox,
    );
    return {
      localSnapshotsDisplay: String(
        input.extensionBridge.telemetry.storageUsage.snapshotCount,
      ),
      localSnapshotsAvailable: true,
      pendingQueueDisplay: String(outbox.totalActionableCount),
      pendingQueueAvailable: true,
      pendingQueueTooltip: `${outbox.activePendingCount} pending/retry, ${outbox.pausedOrFailedCount} failed/auth-paused`,
      pendingQueueShortStatus:
        outbox.pausedOrFailedCount > 0
          ? `${outbox.pausedOrFailedCount} Failed`
          : outbox.activePendingCount > 0
            ? "Queued"
            : "Queue clear",
    };
  }

  if (!input.isLiveMode) {
    const totalDemoPending = input.demoPendingCount + input.demoFailedCount;
    return {
      localSnapshotsDisplay: String(input.demoSavedSnapshotsCount),
      localSnapshotsAvailable: true,
      pendingQueueDisplay: String(totalDemoPending),
      pendingQueueAvailable: true,
      pendingQueueTooltip: "Demo upload queue in browser memory",
      pendingQueueShortStatus:
        input.demoFailedCount > 0
          ? `${input.demoFailedCount} Failed`
          : input.demoPendingCount > 0
            ? "Queued"
            : "Up to Date",
    };
  }

  const reason = input.extensionBridge?.reason;
  if (reason === "missing_extension_id" || reason === "invalid_extension_id") {
    return {
      localSnapshotsDisplay: "—",
      localSnapshotsAvailable: false,
      pendingQueueDisplay: "— (Ext ID unset)",
      pendingQueueAvailable: false,
      pendingQueueTooltip:
        "Configure the RELAY Chrome Extension ID in Settings to inspect local queue & IndexedDB snapshots.",
      pendingQueueShortStatus: "Set Ext ID",
    };
  }

  if (reason === "not_installed" || reason === "not_chrome_browser") {
    return {
      localSnapshotsDisplay: "—",
      localSnapshotsAvailable: false,
      pendingQueueDisplay: "— (Ext unreachable)",
      pendingQueueAvailable: false,
      pendingQueueTooltip:
        input.extensionBridge?.message ??
        "RELAY Chrome extension was not detected in this browser profile.",
      pendingQueueShortStatus: "Ext unreachable",
    };
  }

  if (reason === "permission_denied") {
    return {
      localSnapshotsDisplay: "—",
      localSnapshotsAvailable: false,
      pendingQueueDisplay: "— (Origin blocked)",
      pendingQueueAvailable: false,
      pendingQueueTooltip:
        input.extensionBridge?.message ??
        "Extension blocked messaging from this dashboard origin.",
      pendingQueueShortStatus: "Origin blocked",
    };
  }

  return {
    localSnapshotsDisplay: "—",
    localSnapshotsAvailable: false,
    pendingQueueDisplay: "— (Ext offline)",
    pendingQueueAvailable: false,
    pendingQueueTooltip:
      input.extensionBridge?.message ??
      "Connect Chrome extension to inspect active upload outbox and local IndexedDB snapshots.",
    pendingQueueShortStatus: "Ext offline",
  };
}

export interface HeroPresentation {
  statusLabel: string;
  showDemoNotice: boolean;
  offlineSummary: string;
  syncTimePrefix: string;
  effectiveSyncAt: string | null;
}

export function resolveHeroPresentation(input: {
  isLiveMode: boolean;
  workspaceName: string;
  connectionStatus: "online" | "offline";
  networkStatusLabel?: string;
  demoLastSyncAt: string | null;
  liveLastRefreshedAt: string | null;
  extensionLastSyncAt?: string | null;
}): HeroPresentation {
  if (input.isLiveMode) {
    const confirmedExtSyncAt =
      typeof input.extensionLastSyncAt === "string" &&
      input.extensionLastSyncAt.trim().length > 0
        ? input.extensionLastSyncAt
        : null;
    return {
      statusLabel:
        input.networkStatusLabel ??
        (input.connectionStatus === "online"
          ? "Online and synced"
          : "Offline — saving locally"),
      showDemoNotice: false,
      offlineSummary: `Offline mode is active in ${input.workspaceName}. Browser captures remain preserved locally until reconnection.`,
      syncTimePrefix: confirmedExtSyncAt
        ? "Last cloud sync:"
        : "Dashboard refreshed:",
      effectiveSyncAt: confirmedExtSyncAt ?? input.liveLastRefreshedAt ?? null,
    };
  }

  return {
    statusLabel:
      input.connectionStatus === "online" ? "Online (Demo)" : "Offline (Demo)",
    showDemoNotice: true,
    offlineSummary: `Simulated offline mode is active in ${input.workspaceName}. Captures are staged in local demo memory until reconnection.`,
    syncTimePrefix: "Last demo sync:",
    effectiveSyncAt: input.demoLastSyncAt,
  };
}

function resolveChromeRuntime(
  runtimeSource?: ChromeExternalRuntimeLike,
): ChromeExternalRuntimeLike | undefined {
  return (
    runtimeSource ??
    (typeof window !== "undefined"
      ? (window as unknown as { chrome?: ChromeExternalRuntimeLike }).chrome
      : undefined)
  );
}

function resolveOnlineFlag(explicitOnline?: boolean): boolean {
  if (typeof explicitOnline === "boolean") {
    return explicitOnline;
  }
  if (typeof navigator !== "undefined" && typeof navigator.onLine === "boolean") {
    return navigator.onLine;
  }
  return true;
}

export const AUTHORIZED_DASHBOARD_ORIGINS = new Set<string>([
  "http://localhost:3000",
  "https://relay-zh6r.vercel.app",
]);

export function classifyChromeRuntimeError(
  rawMessage: string | undefined,
  options?: { errorCode?: string; isOnline?: boolean },
): { reason: ExtensionBridgeFailureReason; message: string } {
  const text = (rawMessage ?? "").trim();
  const code = (options?.errorCode ?? "").trim().toUpperCase();

  if (
    code === "UNAUTHORIZED_SENDER" ||
    code === "FORBIDDEN_EXTERNAL_ACTION" ||
    /unauthorized|not allowed|externally_connectable|permission|origin|denied|blocked/i.test(
      text,
    )
  ) {
    return {
      reason: "permission_denied",
      message:
        "Extension blocked external connection from this page. Verify the dashboard URL is https://relay-zh6r.vercel.app or http://localhost:3000 and reload the RELAY extension in chrome://extensions.",
    };
  }

  if (
    /receiving end does not exist|could not establish connection|specified extension|does not exist/i.test(
      text,
    )
  ) {
    return {
      reason: "not_installed",
      message:
        "No active RELAY extension responded at that ID in this Chrome profile. Ensure the unpacked extension is loaded & enabled in chrome://extensions for this browser profile.",
    };
  }

  if (/timeout|timed out/i.test(text)) {
    return {
      reason: "timeout",
      message:
        "RELAY Chrome extension took too long to respond. Try refreshing or reloading the extension in chrome://extensions.",
    };
  }

  if (options?.isOnline === false) {
    return {
      reason: "offline",
      message:
        "Browser is temporarily offline and the extension did not respond yet. Local IndexedDB tab history works offline once the extension is connected.",
    };
  }

  return {
    reason: "unreachable",
    message:
      text ||
      "RELAY Chrome extension is not responding at that Extension ID.",
  };
}

export function isValidTabHistorySummary(value: unknown): value is TabHistorySummary {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as Partial<TabHistorySummary>;
  return (
    typeof candidate.enabled === "boolean" &&
    typeof candidate.totalOpenings === "number" &&
    Number.isFinite(candidate.totalOpenings) &&
    typeof candidate.uniquePages === "number" &&
    Number.isFinite(candidate.uniquePages) &&
    Array.isArray(candidate.websites) &&
    Array.isArray(candidate.pages) &&
    Array.isArray(candidate.sessionStats) &&
    Array.isArray(candidate.recentActivity)
  );
}

export function describeUnavailableChromeMessaging(
  hint?: ChromeEnvironmentHint,
): string {
  const origin =
    hint?.origin ??
    (typeof window !== "undefined" && window.location?.origin
      ? window.location.origin
      : "");
  const ua =
    hint?.userAgent ??
    (typeof navigator !== "undefined" && typeof navigator.userAgent === "string"
      ? navigator.userAgent
      : "");
  const hasWindowChrome =
    hint?.hasWindowChrome ??
    (typeof window !== "undefined" &&
      typeof (window as unknown as { chrome?: unknown }).chrome === "object" &&
      (window as unknown as { chrome?: unknown }).chrome !== null);

  if (origin && !AUTHORIZED_DASHBOARD_ORIGINS.has(origin)) {
    return `Dashboard opened at ${origin}, but extension externally_connectable only authorizes https://relay-zh6r.vercel.app and http://localhost:3000. Open an authorized dashboard URL in Google Chrome and reload the tab.`;
  }

  if (/Edg\//i.test(ua)) {
    return "Chrome external messaging is unavailable because this tab is open in Microsoft Edge (or without RELAY installed in this browser). Open the dashboard in the Chrome profile where RELAY is loaded.";
  }

  if (hasWindowChrome) {
    return `Chrome did not expose external messaging on ${origin || "this dashboard"} yet. Ensure RELAY is enabled in this Chrome profile (not Incognito unless allowed), click Reload on chrome://extensions, then hard-refresh this tab.`;
  }

  return "Chrome external extension messaging is unavailable in this browser session. Manage local tabs directly inside the RELAY popup.";
}

type ExternalSendResult =
  | { ok: true; response: unknown }
  | { ok: false; reason: ExtensionBridgeFailureReason; message: string };

function sendExternalExtensionMessage(
  extensionId: string,
  payload: unknown,
  options: {
    runtimeSource?: ChromeExternalRuntimeLike;
    timeoutMs: number;
    isOnline: boolean;
    environmentHint?: ChromeEnvironmentHint;
  },
): Promise<ExternalSendResult> {
  const chromeObj = resolveChromeRuntime(options.runtimeSource);
  const sendFn = chromeObj?.runtime?.sendMessage;
  if (typeof sendFn !== "function") {
    return Promise.resolve({
      ok: false,
      reason: "not_chrome_browser",
      message:
        options.runtimeSource !== undefined && options.environmentHint === undefined
          ? "Chrome external extension messaging is unavailable in this browser session. Manage local tabs directly inside the RELAY popup."
          : describeUnavailableChromeMessaging(options.environmentHint),
    });
  }

  return new Promise((resolve) => {
    let settled = false;
    const finish = (res: ExternalSendResult) => {
      if (settled) return;
      settled = true;
      if (timerId !== null) {
        clearTimeout(timerId);
      }
      resolve(res);
    };

    const timerId =
      options.timeoutMs > 0
        ? setTimeout(() => {
            finish({
              ok: false,
              reason: "timeout",
              message: `RELAY Chrome extension did not respond within ${Math.round(options.timeoutMs / 1000)}s.`,
            });
          }, options.timeoutMs)
        : null;

    try {
      sendFn(extensionId, payload, (response: unknown) => {
        const runtimeErr = chromeObj?.runtime?.lastError;
        if (runtimeErr) {
          const classified = classifyChromeRuntimeError(runtimeErr.message, {
            isOnline: options.isOnline,
          });
          finish({
            ok: false,
            reason: classified.reason,
            message: classified.message,
          });
          return;
        }
        finish({ ok: true, response });
      });
    } catch (err) {
      const classified = classifyChromeRuntimeError(
        err instanceof Error ? err.message : undefined,
        { isOnline: options.isOnline },
      );
      finish({
        ok: false,
        reason: classified.reason,
        message:
          classified.reason === "unreachable"
            ? "Failed to invoke chrome.runtime.sendMessage for RELAY extension."
            : classified.message,
      });
    }
  });
}

export async function notifyExtensionRemoteUpdate(
  extensionId: string,
  options?: {
    timeoutMs?: number;
    runtimeSource?: ChromeExternalRuntimeLike;
    isOnline?: boolean;
  },
): Promise<boolean> {
  const trimmedId = extensionId.trim();
  const idCheck = validateChromeExtensionId(trimmedId);
  if (!idCheck.valid) {
    return false;
  }
  const res = await sendExternalExtensionMessage(
    idCheck.normalizedId,
    {
      protocolVersion: 1,
      type: "relay:notify-remote-update",
    },
    {
      timeoutMs: options?.timeoutMs ?? 2000,
      runtimeSource: options?.runtimeSource,
      isOnline: resolveOnlineFlag(options?.isOnline),
    },
  );
  if (!res.ok) {
    return false;
  }
  const body = res.response as { ok?: unknown } | null;
  return Boolean(body && body.ok === true);
}

export async function fetchExtensionTabHistory(
  extensionId: string,
  options?: {
    limit?: number;
    timeoutMs?: number;
    runtimeSource?: ChromeExternalRuntimeLike;
    strictIdFormat?: boolean;
    isOnline?: boolean;
  },
): Promise<
  | { ok: true; summary: TabHistorySummary }
  | { ok: false; reason: ExtensionBridgeFailureReason; message: string }
> {
  const trimmedId = extensionId.trim();
  const isOnline = resolveOnlineFlag(options?.isOnline);
  const timeoutMs = options?.timeoutMs ?? DEFAULT_EXTENSION_BRIDGE_TIMEOUT_MS;

  if (!trimmedId) {
    return {
      ok: false,
      reason: "missing_extension_id",
      message:
        "Extension ID is not configured. Open Settings to enter the RELAY Chrome extension ID.",
    };
  }

  if (options?.strictIdFormat) {
    const idCheck = validateChromeExtensionId(trimmedId);
    if (!idCheck.valid) {
      return {
        ok: false,
        reason: idCheck.reason,
        message: idCheck.message,
      };
    }
  }

  const normalizedId = options?.strictIdFormat
    ? normalizeExtensionIdInput(trimmedId)
    : trimmedId;

  const sent = await sendExternalExtensionMessage(
    normalizedId,
    {
      protocolVersion: 1,
      type: "relay:get-tab-history",
      ...(typeof options?.limit === "number" ? { limit: options.limit } : {}),
    },
    {
      runtimeSource: options?.runtimeSource,
      timeoutMs,
      isOnline,
    },
  );

  if (!sent.ok) {
    return sent;
  }

  const obj = sent.response as {
    ok?: boolean;
    data?: unknown;
    error?: { code?: string; message?: string };
  } | null;

  if (!obj || obj.ok !== true) {
    if (obj?.error?.code) {
      const classified = classifyChromeRuntimeError(obj.error.message, {
        errorCode: obj.error.code,
        isOnline,
      });
      if (classified.reason === "permission_denied") {
        return {
          ok: false,
          reason: "permission_denied",
          message: obj.error.message || classified.message,
        };
      }
    }
    return {
      ok: false,
      reason: "protocol_error",
      message:
        obj?.error?.message ??
        "Extension returned an invalid response while loading Tab History.",
    };
  }

  if (!isValidTabHistorySummary(obj.data)) {
    return {
      ok: false,
      reason: "protocol_error",
      message:
        "Extension returned an unrecognized Tab History summary structure.",
    };
  }

  return {
    ok: true,
    summary: obj.data,
  };
}

function isProbeOptionsObject(
  value: ChromeExternalRuntimeLike | ProbeRelayExtensionOptions | undefined,
): value is ProbeRelayExtensionOptions {
  if (!value || typeof value !== "object") return false;
    return (
      "runtimeSource" in value ||
      "timeoutMs" in value ||
      "strictIdFormat" in value ||
      "includeTabHistory" in value ||
      "isOnline" in value ||
      "environmentHint" in value
    );
}

export async function probeRelayExtension(
  extensionId: string,
  runtimeSourceOrOptions?: ChromeExternalRuntimeLike | ProbeRelayExtensionOptions,
): Promise<ExtensionBridgeResult> {
  const opts: ProbeRelayExtensionOptions = isProbeOptionsObject(
    runtimeSourceOrOptions,
  )
    ? runtimeSourceOrOptions
    : { runtimeSource: runtimeSourceOrOptions };

  const isOnline = resolveOnlineFlag(opts.isOnline);
  const timeoutMs = opts.timeoutMs ?? DEFAULT_EXTENSION_BRIDGE_TIMEOUT_MS;
  const trimmedId = extensionId.trim();

  if (!trimmedId) {
    return {
      connected: false,
      reason: "missing_extension_id",
      message:
        "Extension ID is not configured. Open Settings to enter the RELAY Chrome extension ID.",
    };
  }

  if (opts.strictIdFormat) {
    const idCheck = validateChromeExtensionId(trimmedId);
    if (!idCheck.valid) {
      return {
        connected: false,
        reason: idCheck.reason,
        message: idCheck.message,
        extensionId: trimmedId,
      };
    }
  }

  const normalizedId = opts.strictIdFormat
    ? normalizeExtensionIdInput(trimmedId)
    : trimmedId;

  const sent = await sendExternalExtensionMessage(
    normalizedId,
    { protocolVersion: 1, type: "relay:get-status" },
    {
      runtimeSource: opts.runtimeSource,
      timeoutMs,
      isOnline,
      environmentHint: opts.environmentHint,
    },
  );

  if (!sent.ok) {
    return {
      connected: false,
      reason: sent.reason,
      message: sent.message,
      extensionId: normalizedId,
    };
  }

  const obj = sent.response as {
    ok?: boolean;
    data?: ExtensionRuntimeTelemetry;
    error?: { code?: string; message?: string };
  } | null;

  if (!obj || obj.ok !== true || !obj.data) {
    if (obj?.error?.code === "UNAUTHORIZED_SENDER") {
      return {
        connected: false,
        reason: "permission_denied",
        message:
          obj.error.message ??
          "Sender origin is not authorized for RELAY extension messaging.",
        extensionId: normalizedId,
      };
    }
    return {
      connected: false,
      reason: "protocol_error",
      message:
        obj?.error?.message ??
        "Extension returned an unrecognized status payload.",
      extensionId: normalizedId,
    };
  }

  let tabHistory: TabHistorySummary | null = isValidTabHistorySummary(
    obj.data.tabHistory,
  )
    ? obj.data.tabHistory
    : null;
  let tabHistoryError: string | null = null;

  if (opts.includeTabHistory) {
    const historyRes = await fetchExtensionTabHistory(normalizedId, {
      limit: 50,
      timeoutMs,
      runtimeSource: opts.runtimeSource,
      strictIdFormat: opts.strictIdFormat,
      isOnline,
    });
    if (historyRes.ok) {
      tabHistory = historyRes.summary;
      tabHistoryError = null;
    } else if (
      historyRes.reason === "timeout" ||
      historyRes.reason === "not_installed" ||
      historyRes.reason === "permission_denied"
    ) {
      return {
        connected: false,
        reason: historyRes.reason,
        message: historyRes.message,
        extensionId: normalizedId,
      };
    } else {
      tabHistory = null;
      tabHistoryError = historyRes.message;
    }
  }

  return {
    connected: true,
    extensionId: normalizedId,
    telemetry: obj.data,
    tabHistory,
    tabHistoryError,
  };
}

export type TabHistoryConnectionState =
  | "not_configured"
  | "not_installed"
  | "unavailable"
  | "permission_denied"
  | "testing"
  | "connected_empty"
  | "connected_populated"
  | "offline"
  | "timeout"
  | "data_error";

export interface DerivedTabHistoryViewState {
  state: TabHistoryConnectionState;
  badgeLabel: string;
  badgeTone: "success" | "warning" | "error" | "neutral";
  hasVerifiedSummary: boolean;
  summary: TabHistorySummary | null;
  title: string;
  description: string;
  hint: string;
}

export function deriveTabHistoryViewState(input: {
  extensionId: string;
  extensionBridge: ExtensionBridgeResult | null;
  historyOverride?: TabHistorySummary | null;
  isTesting?: boolean;
  isOnline?: boolean;
  trackingEnabled: boolean;
}): DerivedTabHistoryViewState {
  if (input.historyOverride) {
    const hasRecords = input.historyOverride.pages.length > 0;
    return {
      state: hasRecords ? "connected_populated" : "connected_empty",
      badgeLabel: hasRecords ? "Connected • Live IDB" : "Connected • Verified Empty",
      badgeTone: "success",
      hasVerifiedSummary: true,
      summary: input.historyOverride,
      title: hasRecords
        ? "Connected with Recorded Tab History"
        : input.historyOverride.enabled
          ? "No Tab Opening History Recorded Yet"
          : "Tab Opening Tracking Is Disabled",
      description: hasRecords
        ? "Reading local IndexedDB tab frequency directly from the extension."
        : input.historyOverride.enabled
          ? "RELAY only tracks tabs opened or navigated after installation. Open websites in Chrome to see counts appear here automatically."
          : "Enable Tab History Tracking in Settings (or the RELAY extension popup) to automatically record sanitized page visits going forward.",
      hint: "Local IndexedDB data remains private to this browser profile.",
    };
  }

  if (input.isTesting) {
    return {
      state: "testing",
      badgeLabel: "Testing Connection",
      badgeTone: "neutral",
      hasVerifiedSummary: false,
      summary: null,
      title: "Testing Chrome Extension Connection…",
      description:
        "Sending a direct verification check to the configured RELAY Chrome extension ID.",
      hint: "If the extension service worker was sleeping, Chrome wakes it automatically within a couple of seconds.",
    };
  }

  const trimmedId = input.extensionId.trim();
  const isOnline = input.isOnline ?? true;
  const bridge = input.extensionBridge;

  if (
    !trimmedId ||
    (bridge &&
      !bridge.connected &&
      (bridge.reason === "missing_extension_id" ||
        bridge.reason === "invalid_extension_id"))
  ) {
    const isInvalid = bridge && !bridge.connected && bridge.reason === "invalid_extension_id";
    return {
      state: "not_configured",
      badgeLabel: isInvalid ? "Invalid Extension ID" : "Not Configured",
      badgeTone: "warning",
      hasVerifiedSummary: false,
      summary: null,
      title: isInvalid
        ? "Chrome Extension ID Format Invalid"
        : "Chrome Extension Not Configured",
      description:
        bridge && !bridge.connected
          ? bridge.message
          : "Configure your unpacked RELAY Chrome Extension ID in Settings so the dashboard can read local IndexedDB tab frequency safely.",
      hint: "Open chrome://extensions in this Chrome profile, copy the 32-character RELAY ID, and save it in Settings.",
    };
  }

  if (!bridge) {
    if (!isOnline) {
      return {
        state: "offline",
        badgeLabel: "Temporarily Offline",
        badgeTone: "warning",
        hasVerifiedSummary: false,
        summary: null,
        title: "Temporarily Offline — Extension Not Yet Connected",
        description:
          "Your browser reports offline status and the extension bridge has not responded yet.",
        hint: "Local IndexedDB tab history does not need internet access, but the RELAY extension must be loaded in this Chrome profile.",
      };
    }
    return {
      state: "testing",
      badgeLabel: "Checking Connection",
      badgeTone: "neutral",
      hasVerifiedSummary: false,
      summary: null,
      title: "Checking Chrome Extension Connection…",
      description:
        "Connecting to your configured RELAY Chrome extension to load local IndexedDB Tab History.",
      hint: "Waiting for chrome.runtime external messaging response.",
    };
  }

  if (!bridge.connected) {
    if (!isOnline && bridge.reason !== "not_installed" && bridge.reason !== "permission_denied") {
      return {
        state: "offline",
        badgeLabel: "Temporarily Offline",
        badgeTone: "warning",
        hasVerifiedSummary: false,
        summary: null,
        title: "Temporarily Offline",
        description: bridge.message,
        hint: "Local Tab History reads from Chrome IndexedDB and can reconnect without internet once the extension responds.",
      };
    }

    switch (bridge.reason) {
      case "not_installed":
      case "not_chrome_browser":
        return {
          state: "not_installed",
          badgeLabel:
            bridge.reason === "not_chrome_browser"
              ? "Chrome Required"
              : "Not Installed / Wrong Profile",
          badgeTone: "warning",
          hasVerifiedSummary: false,
          summary: null,
          title:
            bridge.reason === "not_chrome_browser"
              ? "Chrome Extension Bridge Unavailable in This Browser"
              : "RELAY Extension Not Found in This Chrome Profile",
          description: bridge.message,
          hint: "Check chrome://extensions in THIS Chrome profile: make sure RELAY is installed & enabled, and verify its 32-character ID matches Settings.",
        };
      case "permission_denied":
        return {
          state: "permission_denied",
          badgeLabel: "Permission Denied",
          badgeTone: "error",
          hasVerifiedSummary: false,
          summary: null,
          title: "Extension Permission or Origin Denied",
          description: bridge.message,
          hint: "Ensure you opened the dashboard at http://localhost:3000 (not 127.0.0.1) and reload the unpacked extension in chrome://extensions.",
        };
      case "timeout":
        return {
          state: "timeout",
          badgeLabel: "Timed Out",
          badgeTone: "warning",
          hasVerifiedSummary: false,
          summary: null,
          title: "Chrome Extension Request Timed Out",
          description: bridge.message,
          hint: "Try clicking Retry Connection, or inspect/reload the RELAY service worker in chrome://extensions.",
        };
      case "offline":
        return {
          state: "offline",
          badgeLabel: "Temporarily Offline",
          badgeTone: "warning",
          hasVerifiedSummary: false,
          summary: null,
          title: "Temporarily Offline",
          description: bridge.message,
          hint: "Local IndexedDB Tab History stays preserved in Chrome and will display automatically once extension messaging succeeds.",
        };
      case "protocol_error":
        return {
          state: "data_error",
          badgeLabel: "Data Error",
          badgeTone: "error",
          hasVerifiedSummary: false,
          summary: null,
          title: "Failed to Retrieve Extension Telemetry",
          description: bridge.message,
          hint: "Rebuild or reload the unpacked RELAY extension in chrome://extensions so its protocol matches the dashboard.",
        };
      case "unreachable":
      default:
        return {
          state: "unavailable",
          badgeLabel: "Extension Unavailable",
          badgeTone: "error",
          hasVerifiedSummary: false,
          summary: null,
          title: "RELAY Extension Unavailable",
          description: bridge.message,
          hint: "Verify the extension is enabled in chrome://extensions and click Retry Connection.",
        };
    }
  }

  // Extension responded to relay:get-status; verify Tab History summary payload explicitly.
  const resolvedSummary =
    bridge.tabHistory !== undefined
      ? bridge.tabHistory
      : isValidTabHistorySummary(bridge.telemetry.tabHistory)
        ? bridge.telemetry.tabHistory
        : null;

  if (!resolvedSummary) {
    return {
      state: "data_error",
      badgeLabel: "Tab History Fetch Failed",
      badgeTone: "error",
      hasVerifiedSummary: false,
      summary: null,
      title: "Failed to Load Local IndexedDB Tab History",
      description:
        bridge.tabHistoryError ??
        "The extension is reachable, but Tab History data could not be retrieved cleanly.",
      hint: "Click Refresh from Extension or reload the unpacked RELAY extension in chrome://extensions.",
    };
  }

  const effectiveTrackingEnabled = resolvedSummary.enabled ?? input.trackingEnabled;
  if (resolvedSummary.totalOpenings === 0 && resolvedSummary.pages.length === 0) {
    return {
      state: "connected_empty",
      badgeLabel: !isOnline
        ? "Offline • Connected (Empty)"
        : effectiveTrackingEnabled
          ? "Connected • Verified Empty"
          : "Connected • Tracking Paused",
      badgeTone: effectiveTrackingEnabled ? "success" : "warning",
      hasVerifiedSummary: true,
      summary: resolvedSummary,
      title: !effectiveTrackingEnabled
        ? "Tab Opening Tracking Is Disabled"
        : "Connected — No Recorded Tab History Yet",
      description: !effectiveTrackingEnabled
        ? "Extension is connected, but Tab History Tracking is disabled. Enable it in Settings or the RELAY popup to record sanitized visits going forward."
        : "Connected to the RELAY extension. RELAY only records standard http/https pages opened or navigated while active (chrome:// and incognito tabs are excluded).",
      hint: "Open any website in a new tab in this Chrome profile, then click Refresh from Extension.",
    };
  }

  return {
    state: "connected_populated",
    badgeLabel: !isOnline ? "Offline • Local IDB Active" : "Connected • Local IDB Active",
    badgeTone: "success",
    hasVerifiedSummary: true,
    summary: resolvedSummary,
    title: "Connected with Recorded Tab History",
    description: !isOnline
      ? "Browser is offline. Showing verified local IndexedDB tab history directly from Chrome."
      : "Showing verified local IndexedDB tab frequency from your connected RELAY Chrome extension.",
    hint: "Incognito tabs and sensitive URL tokens are never recorded or displayed.",
  };
}
