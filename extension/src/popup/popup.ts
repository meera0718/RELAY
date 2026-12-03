import type {
  NetworkSyncStatusInfo,
  PreservationRuntimeState,
} from "../../../features/automatic-preservation/types.js";
import { formatCaptureDiagnosticsSummary } from "../../../features/browser-capture/capture.js";
import type {
  BrowserStateCaptureResult,
  CaptureDiagnostics,
} from "../../../features/browser-capture/types.js";
import type {
  CloudAuthStateSummary,
  RemoteSyncSnapshotMetadata,
  SyncCursorState,
} from "../../../features/cloud-sync/types.js";
import type { ConflictResolutionStrategy } from "../../../features/conflict-resolution/types.js";
import type {
  LocalDeviceIdentity,
  RemoteDeviceSummary,
} from "../../../features/device-continuity/types.js";
import type {
  LocalConflictRecord,
  LocalStorageUsageSummary,
  OutboxSummary,
  RecoveryEventRecord,
  RestoreMode,
  RestoreOperationRecord,
  SnapshotListSummary,
} from "../../../features/local-persistence/types.js";
import type { RestorePreview } from "../../../features/session-restoration/types.js";
import type { TabHistorySummary } from "../../../features/tab-history/types.js";
import {
  PROTOCOL_VERSION,
  type CaptureActionResponseData,
  type FoundationRuntimeStatus,
  type RelayMessageRequest,
  type RelayMessageResponse,
} from "../shared/types.js";

export const PRODUCTION_API_URL = "https://relay-backend-onmf.onrender.com";
export const LOCAL_API_URL = "http://localhost:4000";
export const PRODUCTION_DASHBOARD_URL = "https://relay-zh6r.vercel.app";
export const LOCAL_DASHBOARD_URL = "http://localhost:3000";
const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

export function resolveEnvironmentPreset(
  apiBaseUrl: string,
): "production" | "local" | "custom" {
  const normalized = apiBaseUrl.trim().replace(/\/+$/, "").toLowerCase();
  if (normalized === PRODUCTION_API_URL) {
    return "production";
  }
  if (normalized === LOCAL_API_URL) {
    return "local";
  }
  return "custom";
}

export function resolveDashboardUrlForBackend(
  apiBaseUrl: string | null | undefined,
): string {
  const raw = (apiBaseUrl ?? "").trim();
  if (!raw) {
    return PRODUCTION_DASHBOARD_URL;
  }
  try {
    const parsed = new URL(raw);
    if (LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase())) {
      return LOCAL_DASHBOARD_URL;
    }
    return PRODUCTION_DASHBOARD_URL;
  } catch {
    return PRODUCTION_DASHBOARD_URL;
  }
}

function sendRuntimeMessage(
  payload: RelayMessageRequest,
): Promise<RelayMessageResponse> {
  return new Promise((resolve, reject) => {
    chrome.runtime.sendMessage(payload, (response: RelayMessageResponse) => {
      const runtimeError = chrome.runtime.lastError;
      if (runtimeError) {
        reject(new Error(runtimeError.message ?? "Extension worker unavailable"));
        return;
      }
      if (!response || typeof response !== "object") {
        reject(new Error("Extension background worker did not return a response"));
        return;
      }
      resolve(response);
    });
  });
}

function getRequiredElement<T extends HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) {
    throw new Error(`Missing required popup element #${id}`);
  }
  return el as T;
}

function showError(message: string): void {
  const banner = getRequiredElement<HTMLDivElement>("error-banner");
  getRequiredElement<HTMLSpanElement>("error-message").textContent = message;
  banner.hidden = false;
  if (typeof banner.scrollIntoView === "function") {
    banner.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }
}

function clearError(): void {
  getRequiredElement<HTMLDivElement>("error-banner").hidden = true;
}

function showRecoveryFeedback(message: string, isError = false): void {
  const feedback = document.getElementById("recovery-feedback") as HTMLParagraphElement | null;
  if (!feedback) {
    return;
  }
  feedback.textContent = message;
  feedback.dataset["state"] = isError ? "error" : "info";
  feedback.hidden = false;
}

function clearRecoveryFeedback(): void {
  const feedback = document.getElementById("recovery-feedback") as HTMLParagraphElement | null;
  if (feedback) {
    feedback.hidden = true;
    feedback.textContent = "";
  }
}

function hideRecoveryInlinePreview(): void {
  const inlinePanel = document.getElementById("recovery-inline-preview") as HTMLDivElement | null;
  if (inlinePanel) {
    inlinePanel.hidden = true;
  }
}

function formatByteCount(bytes: number): string {
  if (bytes < 1024) {
    return `${bytes} B`;
  }
  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(1)} KB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function formatStatusLabel(state: PreservationRuntimeState): {
  pillState: "info" | "success" | "warning" | "error";
  label: string;
} {
  switch (state.lastCaptureStatus) {
    case "cloud_preserved":
      return { pillState: "success", label: "Cloud Preserved" };
    case "captured_local_only":
      return { pillState: "info", label: "Local Capture Only" };
    case "duplicate_skipped":
      return { pillState: "info", label: "Duplicate State Skipped" };
    case "cloud_failed":
      if (state.cloudOutcome === "auth_required") {
        return { pillState: "warning", label: "Auth Required for Cloud Sync" };
      }
      if (state.cloudOutcome === "offline") {
        return { pillState: "warning", label: "Offline — Cloud Sync Pending" };
      }
      if (state.cloudOutcome === "device_revoked") {
        return { pillState: "error", label: "Device Revoked" };
      }
      if (state.cloudOutcome === "conflict") {
        return { pillState: "warning", label: "Sync Conflict Detected" };
      }
      return { pillState: "error", label: "Cloud Sync Failed" };
    case "capture_failed":
      return { pillState: "error", label: "Browser Capture Failed" };
    default:
      return {
        pillState: "info",
        label: state.settings.periodicEnabled
          ? "Auto-Preservation Ready"
          : "Manual Capture Only",
      };
  }
}

function renderPreservationState(state: PreservationRuntimeState): void {
  const pill = getRequiredElement<HTMLDivElement>("connection-pill");
  const pillLabel = getRequiredElement<HTMLSpanElement>("connection-label");
  const { pillState, label } = formatStatusLabel(state);
  pill.dataset["state"] = pillState;
  pillLabel.textContent = label;

  getRequiredElement<HTMLParagraphElement>("status-message").textContent =
    state.lastCaptureMessage;
  getRequiredElement<HTMLSpanElement>("telemetry-last-capture").textContent =
    state.lastCaptureAt ?? "Never";
  getRequiredElement<HTMLSpanElement>("telemetry-trigger").textContent =
    state.lastCaptureTrigger ?? "—";
  getRequiredElement<HTMLSpanElement>("telemetry-cloud-sync").textContent =
    state.lastSuccessfulCloudSyncAt ?? `Not synced (${state.cloudOutcome})`;
  getRequiredElement<HTMLSpanElement>("telemetry-next-alarm").textContent =
    state.settings.periodicEnabled
      ? (state.nextScheduledAlarmAt ?? `Every ${state.settings.periodicIntervalMinutes} min`)
      : "Disabled";

  getRequiredElement<HTMLSpanElement>("metric-tabs").textContent = String(
    state.lastCapturedTabCount,
  );
  getRequiredElement<HTMLSpanElement>("metric-windows").textContent = String(
    state.lastCapturedWindowCount,
  );
  getRequiredElement<HTMLSpanElement>("metric-redacted").textContent = String(
    state.lastRedactedUrlCount,
  );
  getRequiredElement<HTMLSpanElement>("metric-omitted").textContent = String(
    state.lastOmittedTabCount,
  );

  getRequiredElement<HTMLInputElement>("toggle-periodic").checked =
    state.settings.periodicEnabled;
  getRequiredElement<HTMLSelectElement>("select-interval").value = String(
    state.settings.periodicIntervalMinutes,
  );
  getRequiredElement<HTMLInputElement>("toggle-events").checked =
    state.settings.eventCaptureEnabled;
  getRequiredElement<HTMLInputElement>("toggle-youtube").checked =
    state.settings.youtubeCaptureEnabled;
  getRequiredElement<HTMLInputElement>("toggle-monitoring").checked =
    state.settings.deviceMonitoringEnabled;
  const tabHistoryToggle = document.getElementById("toggle-tab-history") as HTMLInputElement | null;
  if (tabHistoryToggle) {
    tabHistoryToggle.checked = state.settings.tabHistoryEnabled;
  }
  const retentionSelect = document.getElementById("select-retention") as HTMLSelectElement | null;
  if (retentionSelect && state.settings.localRetentionMaxSnapshots !== undefined) {
    retentionSelect.value = String(state.settings.localRetentionMaxSnapshots);
  }

  renderDiagnosticsSummary(state.lastCaptureDiagnostics ?? null, state.lastCapturedTabCount, state.lastOmittedTabCount);
}

function renderDiagnosticsSummary(
  diagnostics: CaptureDiagnostics | null | undefined,
  capturedTabCount: number,
  omittedTabCount: number,
): void {
  const noteEl = document.getElementById("capture-diagnostics-note");
  if (!noteEl) {
    return;
  }
  if (!diagnostics && omittedTabCount === 0) {
    noteEl.textContent = capturedTabCount > 0
      ? `All ${capturedTabCount} accessible tab(s) captured.`
      : "";
    return;
  }
  if (diagnostics) {
    const breakdown = formatCaptureDiagnosticsSummary(diagnostics);
    const sources = diagnostics.omissionDetails
      .slice(0, 3)
      .map((d) => d.sourceSummary)
      .filter(Boolean);
    const sourceSuffix = sources.length > 0 ? ` [${sources.join(", ")}]` : "";
    noteEl.textContent = `Enumerated ${diagnostics.enumeratedTabCount} tab(s): ${diagnostics.capturedCount} captured, ${breakdown}${sourceSuffix}.`;
  } else {
    noteEl.textContent = `${capturedTabCount} captured, ${omittedTabCount} omitted.`;
  }
}

function renderNetworkSyncIndicator(
  info: NetworkSyncStatusInfo | undefined,
  lastCaptureStatus?: PreservationRuntimeState["lastCaptureStatus"],
): void {
  const el = document.getElementById("telemetry-network-sync");
  if (!info) {
    return;
  }
  if (el) {
    el.textContent = info.label;
    el.title = info.detail;
  }

  const pill = document.getElementById("connection-pill");
  const pillLabel = document.getElementById("connection-label");
  if (!pill || !pillLabel) {
    return;
  }

  if (info.state === "offline_local") {
    pill.dataset["state"] = "warning";
    pillLabel.textContent = "Offline — Saving Locally";
  } else if (info.state === "syncing") {
    pill.dataset["state"] = "info";
    pillLabel.textContent = "Synchronizing...";
  } else if (info.state === "auth_required") {
    pill.dataset["state"] = "warning";
    pillLabel.textContent = "Authentication Required";
  } else if (info.state === "sync_failed") {
    pill.dataset["state"] = "error";
    pillLabel.textContent = "Sync Failed";
  } else if (info.state === "online_pending") {
    pill.dataset["state"] = "warning";
    pillLabel.textContent = "Online — Pending Changes";
  } else if (lastCaptureStatus === "cloud_preserved" || info.state === "online_synced") {
    if (pillLabel.textContent !== "Duplicate State Skipped" && pillLabel.textContent !== "Browser Capture Failed") {
      pill.dataset["state"] = "success";
      pillLabel.textContent = info.label;
    }
  }
}

function renderTabHistoryCard(summary: TabHistorySummary | undefined): void {
  const totalEl = document.getElementById("history-total-openings");
  const topEl = document.getElementById("history-top-site");
  const listEl = document.getElementById("history-recent-list");
  if (!totalEl || !topEl || !listEl) {
    return;
  }
  if (!summary) {
    totalEl.textContent = "0";
    topEl.textContent = "Unavailable";
    listEl.replaceChildren();
    return;
  }
  if (!summary.enabled) {
    totalEl.textContent = "Paused";
    topEl.textContent = "Tracking disabled in Settings";
    listEl.replaceChildren();
    return;
  }
  totalEl.textContent = `${summary.totalOpenings} (${summary.uniquePages} pages)`;
  topEl.textContent = summary.topWebsite
    ? `${summary.topWebsite.siteLabel} (${summary.topWebsite.openCount}x)`
    : "No activity yet";

  listEl.replaceChildren();
  for (const item of summary.recentActivity.slice(0, 3)) {
    const li = document.createElement("li");
    li.className = "preview-item";
    const titleEl = document.createElement("span");
    titleEl.className = "preview-title";
    titleEl.textContent = `${item.siteLabel} · ${item.title}`;
    const metaEl = document.createElement("span");
    metaEl.className = "preview-meta";
    metaEl.textContent = `${item.domain} · ${item.openedAt.slice(11, 19)}`;
    li.append(titleEl, metaEl);
    listEl.append(li);
  }
}

function renderStorageAndOutbox(
  storageUsage: LocalStorageUsageSummary,
  outbox: OutboxSummary,
  options?: {
    isRetrying?: boolean;
    online?: boolean;
    feedbackMessage?: string | null;
  },
): void {
  getRequiredElement<HTMLSpanElement>("storage-snapshots").textContent = String(
    storageUsage.snapshotCount,
  );
  getRequiredElement<HTMLSpanElement>("storage-bytes").textContent =
    storageUsage.available
      ? `${formatByteCount(storageUsage.totalBytes)} (${storageUsage.health})`
      : "Unavailable";

  const activePending =
    outbox.pendingCount + outbox.retryScheduledCount + outbox.inFlightCount;
  getRequiredElement<HTMLSpanElement>("storage-pending").textContent = String(activePending);

  const actionableDeadLetter = Math.max(
    0,
    outbox.deadLetterCount - (outbox.unrecoverableCount ?? 0),
  );
  const pausedOrDead = outbox.authPausedCount + actionableDeadLetter;
  getRequiredElement<HTMLSpanElement>("storage-paused").textContent = String(pausedOrDead);

  const totalActionable = activePending + pausedOrDead;
  const retryBtn = getRequiredElement<HTMLButtonElement>("retry-outbox-btn");
  const feedbackEl = document.getElementById("retry-outbox-feedback");

  if (options?.isRetrying) {
    retryBtn.disabled = true;
    retryBtn.textContent = "Retrying Queue...";
    retryBtn.title = "Retrying queued uploads...";
    if (feedbackEl) {
      feedbackEl.textContent = "Retrying queued uploads...";
    }
    return;
  }

  retryBtn.disabled = totalActionable === 0;
  if (totalActionable === 0) {
    retryBtn.textContent = "Retry Queue";
    retryBtn.title = "No pending uploads";
    if (feedbackEl) {
      feedbackEl.textContent =
        options?.feedbackMessage ||
        ((outbox.unrecoverableCount ?? 0) > 0
          ? `No pending uploads (${outbox.unrecoverableCount} historical evicted item(s) archived)`
          : "No pending uploads");
    }
    return;
  }

  retryBtn.textContent = `Retry Queue (${totalActionable})`;
  retryBtn.title =
    options?.online === false
      ? "Offline — click to check queue safely without data loss"
      : "Retry queued snapshot uploads now";
  if (feedbackEl) {
    if (options?.feedbackMessage) {
      feedbackEl.textContent = options.feedbackMessage;
    } else if (options?.online === false) {
      feedbackEl.textContent = `Offline — ${totalActionable} pending upload(s) saved locally and will auto-retry when connected.`;
    } else if (outbox.authPausedCount > 0) {
      feedbackEl.textContent = `${outbox.authPausedCount} upload(s) paused — sign in or click Retry Queue to resume.`;
    } else if (outbox.lastErrorMessage) {
      feedbackEl.textContent = `${totalActionable} pending/failed upload(s): ${outbox.lastErrorMessage}`;
    } else {
      feedbackEl.textContent = `${totalActionable} queued upload(s) ready to synchronize.`;
    }
  }
}

function renderRecoveryBanner(event: RecoveryEventRecord | null): void {
  const card = getRequiredElement<HTMLElement>("recovery-card");
  if (!event || event.status !== "active") {
    card.hidden = true;
    clearRecoveryFeedback();
    hideRecoveryInlinePreview();
    return;
  }

  card.hidden = false;
  getRequiredElement<HTMLSpanElement>("recovery-badge").textContent =
    event.classification === "capture_interrupted"
      ? "Capture Interrupted"
      : "Session Recovery Available";
  getRequiredElement<HTMLParagraphElement>("recovery-summary").textContent = event.summary;
  getRequiredElement<HTMLParagraphElement>("recovery-meta").textContent =
    `Candidate: ${event.candidateTabCount} tabs / ${event.candidateWindowCount} windows · Open: ${event.currentTabCount} tabs (${event.confidence} confidence)`;
  getRequiredElement<HTMLButtonElement>("recovery-review-btn").disabled =
    !event.candidateSnapshotId;
}

function renderSnapshotSelector(snapshots: SnapshotListSummary[]): void {
  const select = getRequiredElement<HTMLSelectElement>("restore-snapshot-select");
  const previousValue = select.value;
  select.replaceChildren();

  if (snapshots.length === 0) {
    const emptyOption = document.createElement("option");
    emptyOption.value = "";
    emptyOption.textContent = "No local snapshots";
    select.append(emptyOption);
    getRequiredElement<HTMLButtonElement>("preview-restore-btn").disabled = true;
    return;
  }

  for (const snap of snapshots) {
    const option = document.createElement("option");
    option.value = snap.id;
    const shortTime = snap.createdAt.slice(11, 19);
    const sourceTag = snap.isRemoteImport && snap.sourceDeviceLabel
      ? ` [${snap.sourceDeviceLabel}]`
      : "";
    option.textContent = `${shortTime} · ${snap.tabCount}t/${snap.windowCount}w · ${snap.primaryDomain}${sourceTag}`;
    select.append(option);
  }

  if (previousValue && snapshots.some((s) => s.id === previousValue)) {
    select.value = previousValue;
  }
  getRequiredElement<HTMLButtonElement>("preview-restore-btn").disabled = false;
}

function pickLatestTimestamp(a: string | null, b: string | null): string | null {
  if (!a) return b;
  if (!b) return a;
  return Date.parse(b) > Date.parse(a) ? b : a;
}

function renderCloudSyncSection(
  auth: CloudAuthStateSummary,
  sync: SyncCursorState,
  options?: {
    lastSuccessfulCloudSyncAt?: string | null;
    remoteSnapshotCount?: number;
    lastSyncError?: string | null;
    online?: boolean;
  },
): void {
  const pill = getRequiredElement<HTMLDivElement>("cloud-auth-pill");
  const label = getRequiredElement<HTMLSpanElement>("cloud-auth-label");
  const isOnline = options?.online !== false;

  if (auth.needsReauth) {
    pill.dataset["state"] = "warning";
    label.textContent = "Session Expired — Reauthenticate";
  } else if (auth.authenticated) {
    pill.dataset["state"] = !isOnline || sync.lastSyncStatus === "offline" ? "warning" : "success";
    label.textContent =
      !isOnline || sync.lastSyncStatus === "offline"
        ? "Connected (Offline)"
        : sync.lastSyncStatus === "revoked"
          ? "Device Revoked"
          : "Connected";
  } else {
    pill.dataset["state"] = "info";
    label.textContent = "Not Signed In";
  }

  getRequiredElement<HTMLSpanElement>("cloud-account-email").textContent =
    auth.email ?? (auth.userId ? `User ${auth.userId.slice(0, 8)}...` : "Not signed in");
  getRequiredElement<HTMLSpanElement>("cloud-sync-state").textContent =
    `${sync.lastSyncStatus} (↑${sync.uploadedCount} ↓${sync.downloadedCount})`;
  const latestSync = pickLatestTimestamp(
    sync.lastSyncAt,
    options?.lastSuccessfulCloudSyncAt ?? null,
  );
  getRequiredElement<HTMLSpanElement>("cloud-last-sync").textContent =
    latestSync ?? "Never";
  const remoteCountEl = document.getElementById("cloud-remote-count");
  if (remoteCountEl) {
    remoteCountEl.textContent = String(options?.remoteSnapshotCount ?? 0);
  }
  const lastErrorEl = document.getElementById("cloud-last-error");
  if (lastErrorEl) {
    lastErrorEl.textContent = options?.lastSyncError || "None";
  }

  const apiUrlInput = getRequiredElement<HTMLInputElement>("auth-api-url");
  if (auth.authenticated || auth.needsReauth || !apiUrlInput.value.trim()) {
    apiUrlInput.value = auth.apiBaseUrl;
  }
  const envSelect = document.getElementById("auth-env-select") as HTMLSelectElement | null;
  if (envSelect) {
    envSelect.value = resolveEnvironmentPreset(apiUrlInput.value);
  }
  getRequiredElement<HTMLDivElement>("auth-connect-form").hidden = auth.authenticated && !auth.needsReauth;
  getRequiredElement<HTMLDivElement>("auth-connected-controls").hidden = !auth.authenticated || auth.needsReauth;
}

function renderDevicesSection(
  device: LocalDeviceIdentity | null,
  devices: RemoteDeviceSummary[],
  remoteSnapshots: RemoteSyncSnapshotMetadata[],
  handlers: {
    onRevoke: (deviceId: string) => void;
  },
): void {
  const currentLabelEl = getRequiredElement<HTMLSpanElement>("current-device-label");
  const rotateBtn = getRequiredElement<HTMLButtonElement>("rotate-device-btn");

  if (!device) {
    currentLabelEl.textContent = "Unavailable";
    rotateBtn.hidden = true;
  } else {
    currentLabelEl.textContent = `${device.deviceLabel} (${device.status})`;
    rotateBtn.hidden = device.status !== "revoked";
  }

  const list = getRequiredElement<HTMLUListElement>("device-list");
  list.replaceChildren();
  for (const d of devices.slice(0, 6)) {
    const li = document.createElement("li");
    li.className = "preview-item";

    const title = document.createElement("span");
    title.className = "preview-title";
    title.textContent = `${d.deviceLabel}${d.isCurrentDevice ? " (This device)" : ""}`;

    const meta = document.createElement("span");
    meta.className = "preview-meta";
    meta.textContent = `${d.status} · ${d.syncStatus} · ${d.snapshotCount} snaps · ${d.lastSeenAt.slice(0, 16)}`;

    li.append(title, meta);

    if (d.status === "active") {
      const actions = document.createElement("div");
      actions.className = "mini-actions";
      const revokeBtn = document.createElement("button");
      revokeBtn.type = "button";
      revokeBtn.className = "mini-btn";
      revokeBtn.textContent = "Revoke";
      revokeBtn.addEventListener("click", () => handlers.onRevoke(d.id));
      actions.append(revokeBtn);
      li.append(actions);
    }

    list.append(li);
  }

  const remoteSelect = getRequiredElement<HTMLSelectElement>("remote-snapshot-select");
  remoteSelect.replaceChildren();
  if (remoteSnapshots.length === 0) {
    const opt = document.createElement("option");
    opt.value = "";
    opt.textContent = "No remote snapshots";
    remoteSelect.append(opt);
    getRequiredElement<HTMLButtonElement>("preview-remote-restore-btn").disabled = true;
  } else {
    for (const snap of remoteSnapshots.slice(0, 15)) {
      const opt = document.createElement("option");
      opt.value = snap.id;
      opt.textContent = `${snap.deviceLabel} · ${snap.tabCount}t · ${snap.createdAt.slice(11, 19)}`;
      remoteSelect.append(opt);
    }
    getRequiredElement<HTMLButtonElement>("preview-remote-restore-btn").disabled = false;
  }
}

function renderConflictsSection(
  conflicts: LocalConflictRecord[],
  handlers: {
    onSelectAction: (conflict: LocalConflictRecord, strategy: ConflictResolutionStrategy) => void;
    onPreviewSnapshot: (snapshotId: string) => void;
  },
): void {
  const openConflicts = conflicts.filter((c) => c.resolutionStatus === "open");
  const card = getRequiredElement<HTMLElement>("conflicts-card");
  getRequiredElement<HTMLSpanElement>("conflict-open-count").textContent = String(
    openConflicts.length,
  );

  if (openConflicts.length === 0) {
    card.hidden = true;
    return;
  }

  card.hidden = false;
  const list = getRequiredElement<HTMLUListElement>("conflict-list");
  list.replaceChildren();

  for (const conflict of openConflicts.slice(0, 5)) {
    const li = document.createElement("li");
    li.className = "preview-item";

    const title = document.createElement("span");
    title.className = "preview-title";
    title.textContent = `${conflict.classification}: ${conflict.localDeviceLabel} vs ${conflict.remoteDeviceLabel}`;

    const meta = document.createElement("span");
    meta.className = "preview-meta";
    meta.textContent = `${conflict.differenceSummary}`;

    const detail = document.createElement("span");
    detail.className = "preview-meta";
    const localPin = conflict.localStats?.pinnedCount ?? 0;
    const remotePin = conflict.remoteStats?.pinnedCount ?? 0;
    detail.textContent = `Pinned L:${localPin} R:${remotePin} · Captured: ${(conflict.remoteCapturedAt ?? conflict.detectedAt).slice(0, 19)}`;

    const actions = document.createElement("div");
    actions.className = "mini-actions";

    const addBtn = (label: string, onClick: () => void) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "mini-btn";
      btn.textContent = label;
      btn.addEventListener("click", onClick);
      actions.append(btn);
    };

    addBtn("Keep Local", () => handlers.onSelectAction(conflict, "keep_local"));
    addBtn("Keep Remote", () => handlers.onSelectAction(conflict, "keep_remote"));
    addBtn("Keep Both", () => handlers.onSelectAction(conflict, "keep_both"));
    if (conflict.remoteSnapshotId || conflict.localSnapshotId) {
      addBtn("Preview Restore", () =>
        handlers.onPreviewSnapshot(
          conflict.remoteSnapshotId ?? conflict.localSnapshotId!,
        ),
      );
    }
    addBtn("Resolve Later", () => handlers.onSelectAction(conflict, "dismissed"));

    li.append(title, meta, detail, actions);
    list.append(li);
  }
}

function populatePreviewTabList(
  list: HTMLUListElement,
  preview: RestorePreview,
): void {
  list.replaceChildren();
  for (const tab of preview.tabs.slice(0, 8)) {
    const li = document.createElement("li");
    li.className = "preview-item";

    const titleEl = document.createElement("span");
    titleEl.className = "preview-title";
    titleEl.textContent = tab.title;

    const metaEl = document.createElement("span");
    metaEl.className = "preview-meta";
    const flags = [
      `win:${tab.windowId}`,
      tab.pinned ? "pinned" : "",
      tab.active ? "active" : "",
    ]
      .filter(Boolean)
      .join(" · ");
    metaEl.textContent = `${tab.host} (${flags})`;

    li.append(titleEl, metaEl);
    list.append(li);
  }
}

function buildPreviewSummaryText(preview: RestorePreview): string {
  const filteredNote =
    preview.filteredOutCount > 0
      ? ` (${preview.filteredOutCount} already open or skipped)`
      : "";
  return `Ready to open ${preview.tabCount} tabs across ${preview.windowCount} window(s) [${preview.pinnedTabCount} pinned]${filteredNote}.`;
}

function renderRestorePreview(
  preview: RestorePreview,
  options?: { fromRecovery?: boolean },
): void {
  const summaryText = buildPreviewSummaryText(preview);

  const panel = getRequiredElement<HTMLDivElement>("restore-preview-panel");
  panel.hidden = false;
  getRequiredElement<HTMLParagraphElement>("restore-preview-summary").textContent =
    summaryText;
  populatePreviewTabList(
    getRequiredElement<HTMLUListElement>("restore-preview-list"),
    preview,
  );
  getRequiredElement<HTMLButtonElement>("confirm-restore-btn").disabled =
    preview.tabCount === 0;

  if (options?.fromRecovery) {
    const inlinePanel = document.getElementById("recovery-inline-preview") as HTMLDivElement | null;
    const inlineSummary = document.getElementById("recovery-preview-summary") as HTMLParagraphElement | null;
    const inlineList = document.getElementById("recovery-preview-list") as HTMLUListElement | null;
    const inlineConfirm = document.getElementById("recovery-confirm-restore-btn") as HTMLButtonElement | null;
    if (inlinePanel && inlineSummary && inlineList) {
      inlineSummary.textContent = summaryText;
      populatePreviewTabList(inlineList, preview);
      if (inlineConfirm) {
        inlineConfirm.disabled = preview.tabCount === 0;
      }
      inlinePanel.hidden = false;
      if (typeof inlinePanel.scrollIntoView === "function") {
        inlinePanel.scrollIntoView({ behavior: "smooth", block: "nearest" });
      }
    } else if (typeof panel.scrollIntoView === "function") {
      panel.scrollIntoView({ behavior: "smooth", block: "nearest" });
    }
  } else if (typeof panel.scrollIntoView === "function") {
    panel.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }
}

function renderRestoreReport(report: RestoreOperationRecord | null): void {
  const banner = getRequiredElement<HTMLDivElement>("restore-report-banner");
  if (!report) {
    banner.hidden = true;
    return;
  }

  banner.hidden = false;
  const failureSuffix =
    report.failures.length > 0
      ? ` · Failed: ${report.failures.length} (${report.failures[0]?.urlHost ?? "tab"})`
      : "";
  getRequiredElement<HTMLSpanElement>("restore-report-text").textContent =
    `Restore ${report.status}: opened ${report.tabsRestored} tab(s) in ${report.windowsCreated} window(s), skipped ${report.tabsSkipped}${failureSuffix}.`;
}

function renderCapturePreview(capture: BrowserStateCaptureResult): void {
  const partialBanner = getRequiredElement<HTMLDivElement>("partial-warning");
  const partialMsg = getRequiredElement<HTMLSpanElement>("partial-message");
  if (capture.partialCapture) {
    partialMsg.textContent = `Partial capture (${capture.partialReasons.join(", ")}). Some tabs or windows were inaccessible.`;
    partialBanner.hidden = false;
  } else {
    partialBanner.hidden = true;
  }

  const previewList = getRequiredElement<HTMLUListElement>("tab-preview-list");
  previewList.replaceChildren();

  const allTabs = capture.windows.flatMap((win) => win.tabs);
  for (const tab of allTabs.slice(0, 6)) {
    const li = document.createElement("li");
    li.className = "preview-item";

    const titleEl = document.createElement("span");
    titleEl.className = "preview-title";
    titleEl.textContent = tab.title;

    const metaEl = document.createElement("span");
    metaEl.className = "preview-meta";
    const ytBadge = tab.youtube
      ? `YouTube ${tab.youtube.kind}${tab.youtube.formattedTimestamp ? ` @ ${tab.youtube.formattedTimestamp}` : ""}`
      : "";
    const flags = [
      `win:${tab.windowId}`,
      tab.active ? "active" : "",
      tab.pinned ? "pinned" : "",
      ytBadge,
    ]
      .filter(Boolean)
      .join(" · ");
    let host = "sanitized-url";
    try {
      host = new URL(tab.url).host;
    } catch {
      host = "sanitized-url";
    }
    metaEl.textContent = `${host} (${flags})`;

    li.append(titleEl, metaEl);
    previewList.append(li);
  }
}

function renderCaptureResponse(data: CaptureActionResponseData): void {
  renderPreservationState(data.preservation);
  renderCapturePreview(data.capture);
  renderDiagnosticsSummary(
    data.capture.diagnostics ?? null,
    data.capture.tabCount,
    data.capture.omittedTabCount,
  );
}

async function initPopup(): Promise<void> {
  const captureBtn = getRequiredElement<HTMLButtonElement>("capture-btn");
  const captureLabel = getRequiredElement<HTMLSpanElement>("capture-btn-label");
  const saveBtn = getRequiredElement<HTMLButtonElement>("save-settings-btn");
  const retryOutboxBtn = getRequiredElement<HTMLButtonElement>("retry-outbox-btn");
  const recoveryReviewBtn = getRequiredElement<HTMLButtonElement>("recovery-review-btn");
  const recoveryDismissBtn = getRequiredElement<HTMLButtonElement>("recovery-dismiss-btn");
  const previewRestoreBtn = getRequiredElement<HTMLButtonElement>("preview-restore-btn");
  const previewRemoteBtn = getRequiredElement<HTMLButtonElement>("preview-remote-restore-btn");
  const confirmRestoreBtn = getRequiredElement<HTMLButtonElement>("confirm-restore-btn");
  const cancelRestoreBtn = getRequiredElement<HTMLButtonElement>("cancel-restore-btn");
  const authModeSelect = getRequiredElement<HTMLSelectElement>("auth-mode-select");
  const authConnectBtn = getRequiredElement<HTMLButtonElement>("auth-connect-btn");
  const authDisconnectBtn = getRequiredElement<HTMLButtonElement>("auth-disconnect-btn");
  const syncNowBtn = getRequiredElement<HTMLButtonElement>("sync-now-btn");
  const renameDeviceBtn = getRequiredElement<HTMLButtonElement>("rename-device-btn");
  const rotateDeviceBtn = getRequiredElement<HTMLButtonElement>("rotate-device-btn");
  const conflictConfirmBtn = getRequiredElement<HTMLButtonElement>("conflict-confirm-btn");
  const conflictCancelBtn = getRequiredElement<HTMLButtonElement>("conflict-cancel-btn");

  let currentStatus: FoundationRuntimeStatus | null = null;
  let isRetryingOutbox = false;
  let lastRetryFeedback: string | null = null;
  let pendingPreview: { snapshotId: string; mode: RestoreMode; recoveryEventId: string | null } | null = null;
  let pendingConflictAction: {
    conflict: LocalConflictRecord;
    strategy: ConflictResolutionStrategy;
  } | null = null;

  const openPreviewForSnapshot = async (
    snapshotId: string,
    mode: RestoreMode,
    recoveryEventId: string | null,
    options?: { fromRecovery?: boolean },
  ): Promise<void> => {
    const previewRes = await sendRuntimeMessage({
      protocolVersion: PROTOCOL_VERSION,
      type: "relay:preview-restore",
      snapshotId,
      mode,
    });
    if (!previewRes.ok) {
      if (options?.fromRecovery) {
        showRecoveryFeedback(previewRes.error.message, true);
      }
      showError(previewRes.error.message);
      return;
    }
    if (previewRes.type !== "relay:preview-restore") {
      const msg = "Unexpected response returned while building restore preview.";
      if (options?.fromRecovery) {
        showRecoveryFeedback(msg, true);
      }
      showError(msg);
      return;
    }
    pendingPreview = { snapshotId, mode, recoveryEventId };
    clearRecoveryFeedback();
    renderRestorePreview(previewRes.data.preview, {
      fromRecovery: options?.fromRecovery,
    });
  };

  const renderAllFromStatus = (status: FoundationRuntimeStatus): void => {
    currentStatus = status;
    renderPreservationState(status.preservation);
    renderNetworkSyncIndicator(status.networkSyncStatus, status.preservation.lastCaptureStatus);
    renderTabHistoryCard(status.tabHistory);
    renderStorageAndOutbox(status.storageUsage, status.outbox, {
      isRetrying: isRetryingOutbox,
      online: status.networkSyncStatus?.online,
      feedbackMessage: lastRetryFeedback,
    });
    renderRecoveryBanner(status.activeRecoveryEvent);
    renderSnapshotSelector(status.localSnapshots);
    renderRestoreReport(status.lastRestoreReport);
    renderCloudSyncSection(status.auth, status.sync, {
      lastSuccessfulCloudSyncAt: status.preservation.lastSuccessfulCloudSyncAt,
      remoteSnapshotCount: status.remoteSnapshotCount ?? status.remoteSnapshots.length,
      lastSyncError: status.lastSyncError ?? null,
      online: status.networkSyncStatus?.online,
    });
    renderDevicesSection(status.device, status.devices, status.remoteSnapshots, {
      onRevoke: async (deviceId) => {
        clearError();
        const res = await sendRuntimeMessage({
          protocolVersion: PROTOCOL_VERSION,
          type: "relay:device-revoke",
          deviceId,
        });
        if (!res.ok) {
          showError(res.error.message);
          return;
        }
        await refreshStatus();
      },
    });
    if (status.networkSyncStatus && !status.networkSyncStatus.online) {
      getRequiredElement<HTMLButtonElement>("preview-remote-restore-btn").disabled = true;
    }
    renderConflictsSection(status.conflicts, {
      onSelectAction: async (conflict, strategy) => {
        clearError();
        if (strategy === "dismissed") {
          const res = await sendRuntimeMessage({
            protocolVersion: PROTOCOL_VERSION,
            type: "relay:conflict-resolve",
            request: {
              conflictId: conflict.conflictId,
              strategy,
              confirmed: false,
              expectedVersion: conflict.version,
            },
          });
          if (!res.ok) {
            showError(res.error.message);
            return;
          }
          await refreshStatus();
          return;
        }
        pendingConflictAction = { conflict, strategy };
        getRequiredElement<HTMLParagraphElement>("conflict-confirm-text").textContent =
          `Confirm resolution "${strategy}" for conflict between ${conflict.localDeviceLabel} and ${conflict.remoteDeviceLabel}? Competing snapshots remain preserved.`;
        getRequiredElement<HTMLDivElement>("conflict-confirm-panel").hidden = false;
      },
      onPreviewSnapshot: (snapshotId) => {
        const mode = getRequiredElement<HTMLSelectElement>("restore-mode-select")
          .value as RestoreMode;
        void openPreviewForSnapshot(snapshotId, mode, null);
      },
    });
  };

  const refreshStatus = async (): Promise<void> => {
    const statusRes = await sendRuntimeMessage({
      protocolVersion: PROTOCOL_VERSION,
      type: "relay:get-status",
    });
    if (statusRes.ok && statusRes.type === "relay:get-status") {
      renderAllFromStatus(statusRes.data);
    } else if (!statusRes.ok) {
      showError(statusRes.error.message);
    }
  };

  authModeSelect.addEventListener("change", () => {
    const isToken = authModeSelect.value === "token";
    getRequiredElement<HTMLDivElement>("auth-credentials-fields").hidden = isToken;
    getRequiredElement<HTMLDivElement>("auth-token-fields").hidden = !isToken;
  });

  const authEnvSelect = document.getElementById("auth-env-select") as HTMLSelectElement | null;
  const authApiUrlInput = getRequiredElement<HTMLInputElement>("auth-api-url");
  if (authEnvSelect) {
    authEnvSelect.addEventListener("change", () => {
      if (authEnvSelect.value === "production") {
        authApiUrlInput.value = PRODUCTION_API_URL;
      } else if (authEnvSelect.value === "local") {
        authApiUrlInput.value = LOCAL_API_URL;
      }
    });
  }
  authApiUrlInput.addEventListener("input", () => {
    if (authEnvSelect) {
      authEnvSelect.value = resolveEnvironmentPreset(authApiUrlInput.value);
    }
  });

  authConnectBtn.addEventListener("click", async () => {
    clearError();
    authConnectBtn.disabled = true;
    const apiBaseUrl = getRequiredElement<HTMLInputElement>("auth-api-url").value.trim();
    const deviceLabel = getRequiredElement<HTMLInputElement>("auth-device-label").value.trim();
    try {
      const credentials =
        authModeSelect.value === "token"
          ? {
            mode: "token" as const,
            apiBaseUrl,
            accessToken: getRequiredElement<HTMLInputElement>("auth-access-token").value.trim(),
            ...(deviceLabel ? { deviceLabel } : {}),
          }
          : {
            mode: "credentials" as const,
            apiBaseUrl,
            email: getRequiredElement<HTMLInputElement>("auth-email").value.trim(),
            password: getRequiredElement<HTMLInputElement>("auth-password").value,
            ...(deviceLabel ? { deviceLabel } : {}),
          };

      const res = await sendRuntimeMessage({
        protocolVersion: PROTOCOL_VERSION,
        type: "relay:auth-connect",
        credentials,
      });
      getRequiredElement<HTMLInputElement>("auth-password").value = "";
      getRequiredElement<HTMLInputElement>("auth-access-token").value = "";
      if (!res.ok) {
        showError(res.error.message);
        return;
      }
      if (res.type === "relay:auth-connect" && !res.data.deviceRegistered) {
        showError(res.data.deviceMessage ?? "Device registration failed");
      }
      await refreshStatus();
    } catch (err) {
      showError(err instanceof Error ? err.message : "Authentication failed");
    } finally {
      authConnectBtn.disabled = false;
    }
  });

  authDisconnectBtn.addEventListener("click", async () => {
    clearError();
    authDisconnectBtn.disabled = true;
    try {
      const res = await sendRuntimeMessage({
        protocolVersion: PROTOCOL_VERSION,
        type: "relay:auth-disconnect",
      });
      if (!res.ok) {
        showError(res.error.message);
        return;
      }
      await refreshStatus();
    } catch (err) {
      showError(err instanceof Error ? err.message : "Failed to disconnect");
    } finally {
      authDisconnectBtn.disabled = false;
    }
  });

  syncNowBtn.addEventListener("click", async () => {
    clearError();
    syncNowBtn.disabled = true;
    try {
      const res = await sendRuntimeMessage({
        protocolVersion: PROTOCOL_VERSION,
        type: "relay:sync-now",
      });
      if (!res.ok) {
        showError(res.error.message);
        return;
      }
      await refreshStatus();
      if (res.type === "relay:sync-now" && !res.data.report.ok) {
        showError(res.data.report.message);
      }
    } catch (err) {
      showError(err instanceof Error ? err.message : "Cloud sync failed");
    } finally {
      syncNowBtn.disabled = false;
    }
  });

  renameDeviceBtn.addEventListener("click", async () => {
    clearError();
    const targetDeviceId = currentStatus?.device?.registeredDeviceId;
    const newLabel = getRequiredElement<HTMLInputElement>("rename-device-input").value.trim();
    if (!targetDeviceId || !newLabel) {
      showError("Device must be registered and new name cannot be empty");
      return;
    }
    renameDeviceBtn.disabled = true;
    try {
      const res = await sendRuntimeMessage({
        protocolVersion: PROTOCOL_VERSION,
        type: "relay:device-rename",
        deviceId: targetDeviceId,
        deviceLabel: newLabel,
      });
      if (!res.ok) {
        showError(res.error.message);
        return;
      }
      getRequiredElement<HTMLInputElement>("rename-device-input").value = "";
      await refreshStatus();
    } finally {
      renameDeviceBtn.disabled = false;
    }
  });

  rotateDeviceBtn.addEventListener("click", async () => {
    clearError();
    rotateDeviceBtn.disabled = true;
    try {
      const res = await sendRuntimeMessage({
        protocolVersion: PROTOCOL_VERSION,
        type: "relay:device-rotate",
      });
      if (!res.ok) {
        showError(res.error.message);
        return;
      }
      await refreshStatus();
    } finally {
      rotateDeviceBtn.disabled = false;
    }
  });

  conflictCancelBtn.addEventListener("click", () => {
    pendingConflictAction = null;
    getRequiredElement<HTMLDivElement>("conflict-confirm-panel").hidden = true;
  });

  conflictConfirmBtn.addEventListener("click", async () => {
    clearError();
    if (!pendingConflictAction) {
      return;
    }
    conflictConfirmBtn.disabled = true;
    try {
      const res = await sendRuntimeMessage({
        protocolVersion: PROTOCOL_VERSION,
        type: "relay:conflict-resolve",
        request: {
          conflictId: pendingConflictAction.conflict.conflictId,
          strategy: pendingConflictAction.strategy,
          confirmed: true,
          expectedVersion: pendingConflictAction.conflict.version,
        },
      });
      if (!res.ok) {
        showError(res.error.message);
        return;
      }
      pendingConflictAction = null;
      getRequiredElement<HTMLDivElement>("conflict-confirm-panel").hidden = true;
      await refreshStatus();
    } finally {
      conflictConfirmBtn.disabled = false;
    }
  });

  previewRemoteBtn.addEventListener("click", async () => {
    clearError();
    const remoteSnapshotId = getRequiredElement<HTMLSelectElement>("remote-snapshot-select").value;
    if (!remoteSnapshotId) {
      showError("Select a remote snapshot first.");
      return;
    }
    const mode = getRequiredElement<HTMLSelectElement>("restore-mode-select")
      .value as RestoreMode;
    previewRemoteBtn.disabled = true;
    try {
      const res = await sendRuntimeMessage({
        protocolVersion: PROTOCOL_VERSION,
        type: "relay:cross-device-preview",
        remoteSnapshotId,
        mode,
      });
      if (!res.ok) {
        showError(res.error.message);
        return;
      }
      if (res.type === "relay:cross-device-preview" && res.data.localSnapshotId) {
        pendingPreview = {
          snapshotId: res.data.localSnapshotId,
          mode,
          recoveryEventId: null,
        };
        renderRestorePreview(res.data.preview);
        await refreshStatus();
      }
    } finally {
      previewRemoteBtn.disabled = false;
    }
  });

  captureBtn.addEventListener("click", async () => {
    clearError();
    lastRetryFeedback = null;
    captureBtn.disabled = true;
    captureLabel.textContent = "Capturing browser state...";

    try {
      const response = await sendRuntimeMessage({
        protocolVersion: PROTOCOL_VERSION,
        type: "relay:capture-browser-state",
      });
      if (!response.ok) {
        showError(response.error.message);
        return;
      }
      if (
        response.type === "relay:capture-browser-state" ||
        response.type === "relay:capture-metadata"
      ) {
        renderCaptureResponse(response.data);
        await refreshStatus();
      }
    } catch (err) {
      showError(
        err instanceof Error ? err.message : "Browser capture failed",
      );
    } finally {
      captureBtn.disabled = false;
      captureLabel.textContent = "Capture Browser State";
    }
  });

  saveBtn.addEventListener("click", async () => {
    clearError();
    saveBtn.disabled = true;

    const periodicEnabled =
      getRequiredElement<HTMLInputElement>("toggle-periodic").checked;
    const intervalRaw = Number.parseInt(
      getRequiredElement<HTMLSelectElement>("select-interval").value,
      10,
    );
    const eventCaptureEnabled =
      getRequiredElement<HTMLInputElement>("toggle-events").checked;
    const youtubeCaptureEnabled =
      getRequiredElement<HTMLInputElement>("toggle-youtube").checked;
    const deviceMonitoringEnabled =
      getRequiredElement<HTMLInputElement>("toggle-monitoring").checked;
    const tabHistoryToggle = document.getElementById("toggle-tab-history") as HTMLInputElement | null;
    const retentionSelect = document.getElementById("select-retention") as HTMLSelectElement | null;
    const parsedRetention = retentionSelect ? Number.parseInt(retentionSelect.value, 10) : NaN;

    try {
      const response = await sendRuntimeMessage({
        protocolVersion: PROTOCOL_VERSION,
        type: "relay:update-settings",
        settings: {
          periodicEnabled,
          periodicIntervalMinutes: intervalRaw,
          eventCaptureEnabled,
          youtubeCaptureEnabled,
          deviceMonitoringEnabled,
          ...(tabHistoryToggle ? { tabHistoryEnabled: tabHistoryToggle.checked } : {}),
          ...(Number.isInteger(parsedRetention)
            ? { localRetentionMaxSnapshots: parsedRetention }
            : {}),
        },
      });
      if (!response.ok) {
        showError(response.error.message);
        return;
      }
      if (response.type === "relay:update-settings") {
        renderPreservationState(response.data.preservation);
      }
    } catch (err) {
      showError(
        err instanceof Error ? err.message : "Failed to update settings",
      );
    } finally {
      saveBtn.disabled = false;
    }
  });

  retryOutboxBtn.addEventListener("click", async () => {
    if (isRetryingOutbox) {
      return;
    }
    clearError();
    isRetryingOutbox = true;
    lastRetryFeedback = null;
    retryOutboxBtn.disabled = true;
    retryOutboxBtn.textContent = "Retrying Queue...";
    const feedbackEl = document.getElementById("retry-outbox-feedback");
    if (feedbackEl) {
      feedbackEl.textContent = "Retrying queued uploads...";
    }
    try {
      const res = await sendRuntimeMessage({
        protocolVersion: PROTOCOL_VERSION,
        type: "relay:retry-outbox",
      });
      if (!res.ok) {
        lastRetryFeedback = res.error.message;
        showError(res.error.message);
        return;
      }
      if (res.type === "relay:retry-outbox") {
        lastRetryFeedback =
          res.data.message ??
          (res.data.succeeded > 0
            ? `Retried and synced ${res.data.succeeded} queued upload(s).`
            : "No pending uploads.");
        const remainingDead = Math.max(
          0,
          res.data.outbox.deadLetterCount - (res.data.outbox.unrecoverableCount ?? 0),
        );
        const remainingPending =
          res.data.outbox.pendingCount +
          res.data.outbox.retryScheduledCount +
          res.data.outbox.inFlightCount;
        if (
          res.data.blockedReason === "auth_required" ||
          (res.data.blockedReason !== "offline" && remainingDead + remainingPending > 0)
        ) {
          showError(lastRetryFeedback);
        }
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Failed to retry queue";
      lastRetryFeedback = msg;
      showError(msg);
    } finally {
      isRetryingOutbox = false;
      try {
        await refreshStatus();
      } catch (refreshErr) {
        if (currentStatus) {
          renderStorageAndOutbox(currentStatus.storageUsage, currentStatus.outbox, {
            isRetrying: false,
            online: currentStatus.networkSyncStatus?.online,
            feedbackMessage: lastRetryFeedback,
          });
        } else {
          retryOutboxBtn.disabled = false;
          retryOutboxBtn.textContent = "Retry Queue";
        }
        if (refreshErr instanceof Error) {
          showError(refreshErr.message);
        }
      }
    }
  });

  recoveryReviewBtn.addEventListener("click", async () => {
    clearError();
    clearRecoveryFeedback();
    const activeRecoveryEvent = currentStatus?.activeRecoveryEvent;
    if (!activeRecoveryEvent?.candidateSnapshotId) {
      const missingMsg =
        "No valid recovery candidate snapshot was found. Select a snapshot in Session Restoration below or capture a new checkpoint.";
      showRecoveryFeedback(missingMsg, true);
      showError(missingMsg);
      return;
    }
    const select = getRequiredElement<HTMLSelectElement>("restore-snapshot-select");
    const selectOptions = (select as { options?: ArrayLike<HTMLOptionElement> }).options;
    if (
      selectOptions &&
      !Array.from(selectOptions).some(
        (opt) => opt.value === activeRecoveryEvent.candidateSnapshotId,
      )
    ) {
      const recoveredOption = document.createElement("option");
      recoveredOption.value = activeRecoveryEvent.candidateSnapshotId;
      recoveredOption.textContent = `Recovery checkpoint · ${activeRecoveryEvent.candidateTabCount}t/${activeRecoveryEvent.candidateWindowCount}w`;
      select.append(recoveredOption);
    }
    select.value = activeRecoveryEvent.candidateSnapshotId;
    const rawMode = getRequiredElement<HTMLSelectElement>("restore-mode-select").value;
    const mode: RestoreMode =
      rawMode === "full_snapshot" ||
      rawMode === "missing_tabs_only" ||
      rawMode === "new_window"
        ? rawMode
        : "new_window";
    recoveryReviewBtn.disabled = true;
    recoveryReviewBtn.textContent = "Loading Preview...";
    try {
      await openPreviewForSnapshot(
        activeRecoveryEvent.candidateSnapshotId,
        mode,
        activeRecoveryEvent.eventId,
        { fromRecovery: true },
      );
    } catch (err) {
      const message =
        err instanceof Error ? err.message : "Failed to preview recovery";
      showRecoveryFeedback(message, true);
      showError(message);
    } finally {
      recoveryReviewBtn.disabled = !currentStatus?.activeRecoveryEvent?.candidateSnapshotId;
      recoveryReviewBtn.textContent = "Review & Restore";
    }
  });

  recoveryDismissBtn.addEventListener("click", async () => {
    clearError();
    const activeRecoveryEvent = currentStatus?.activeRecoveryEvent;
    if (!activeRecoveryEvent) {
      return;
    }
    recoveryDismissBtn.disabled = true;
    try {
      const res = await sendRuntimeMessage({
        protocolVersion: PROTOCOL_VERSION,
        type: "relay:dismiss-recovery",
        eventId: activeRecoveryEvent.eventId,
      });
      if (!res.ok) {
        showError(res.error.message);
        return;
      }
      await refreshStatus();
    } catch (err) {
      showError(err instanceof Error ? err.message : "Failed to dismiss recovery");
    } finally {
      recoveryDismissBtn.disabled = false;
    }
  });

  previewRestoreBtn.addEventListener("click", async () => {
    clearError();
    const snapshotId = getRequiredElement<HTMLSelectElement>("restore-snapshot-select").value;
    if (!snapshotId) {
      showError("Select a local snapshot before previewing.");
      return;
    }
    const mode = getRequiredElement<HTMLSelectElement>("restore-mode-select")
      .value as RestoreMode;
    previewRestoreBtn.disabled = true;
    try {
      await openPreviewForSnapshot(snapshotId, mode, null);
    } catch (err) {
      showError(err instanceof Error ? err.message : "Failed to preview restore");
    } finally {
      previewRestoreBtn.disabled = false;
    }
  });

  const recoveryConfirmRestoreBtn = document.getElementById(
    "recovery-confirm-restore-btn",
  ) as HTMLButtonElement | null;
  const recoveryCancelPreviewBtn = document.getElementById(
    "recovery-cancel-preview-btn",
  ) as HTMLButtonElement | null;

  const closeAllRestorePreviews = (): void => {
    pendingPreview = null;
    getRequiredElement<HTMLDivElement>("restore-preview-panel").hidden = true;
    hideRecoveryInlinePreview();
  };

  const executePendingRestore = async (fromRecovery = false): Promise<void> => {
    clearError();
    clearRecoveryFeedback();
    if (!pendingPreview) {
      const msg = "Open a restore preview before confirming restoration.";
      if (fromRecovery) showRecoveryFeedback(msg, true);
      showError(msg);
      return;
    }
    confirmRestoreBtn.disabled = true;
    if (recoveryConfirmRestoreBtn) {
      recoveryConfirmRestoreBtn.disabled = true;
    }
    try {
      const res = await sendRuntimeMessage({
        protocolVersion: PROTOCOL_VERSION,
        type: "relay:execute-restore",
        request: {
          snapshotId: pendingPreview.snapshotId,
          mode: pendingPreview.mode,
          confirmed: true,
          recoveryEventId: pendingPreview.recoveryEventId,
        },
      });
      if (!res.ok) {
        if (fromRecovery) showRecoveryFeedback(res.error.message, true);
        showError(res.error.message);
        return;
      }
      closeAllRestorePreviews();
      await refreshStatus();
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Session restore failed";
      if (fromRecovery) showRecoveryFeedback(msg, true);
      showError(msg);
    } finally {
      confirmRestoreBtn.disabled = false;
      if (recoveryConfirmRestoreBtn) {
        recoveryConfirmRestoreBtn.disabled = false;
      }
    }
  };

  cancelRestoreBtn.addEventListener("click", closeAllRestorePreviews);
  if (recoveryCancelPreviewBtn) {
    recoveryCancelPreviewBtn.addEventListener("click", closeAllRestorePreviews);
  }

  confirmRestoreBtn.addEventListener("click", async () => {
    await executePendingRestore(false);
  });
  if (recoveryConfirmRestoreBtn) {
    recoveryConfirmRestoreBtn.addEventListener("click", async () => {
      await executePendingRestore(true);
    });
  }

  const openDashboardBtn = document.getElementById("open-dashboard-btn") as HTMLButtonElement | null;
  if (openDashboardBtn) {
    openDashboardBtn.addEventListener("click", () => {
      if (typeof chrome !== "undefined" && chrome.tabs?.create) {
        const activeBackendUrl =
          currentStatus?.auth.authenticated
            ? currentStatus.auth.apiBaseUrl
            : getRequiredElement<HTMLInputElement>("auth-api-url").value;
        void chrome.tabs.create({
          url: resolveDashboardUrlForBackend(activeBackendUrl),
        });
      }
    });
  }

  const clearHistoryBtn = document.getElementById("clear-tab-history-btn") as HTMLButtonElement | null;
  if (clearHistoryBtn) {
    clearHistoryBtn.addEventListener("click", async () => {
      clearError();
      clearHistoryBtn.disabled = true;
      try {
        const res = await sendRuntimeMessage({
          protocolVersion: PROTOCOL_VERSION,
          type: "relay:clear-tab-history",
        });
        if (!res.ok) {
          showError(res.error.message);
          return;
        }
        await refreshStatus();
      } catch (err) {
        showError(err instanceof Error ? err.message : "Failed to clear tab history");
      } finally {
        clearHistoryBtn.disabled = false;
      }
    });
  }

  try {
    await refreshStatus();
  } catch (err) {
    showError(
      err instanceof Error ? err.message : "Failed to connect to worker",
    );
  }
}

export { initPopup };

export function registerPopupLifecycle(): void {
  if (typeof document === "undefined" || typeof chrome === "undefined") {
    return;
  }
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", () => {
      void initPopup();
    });
  } else {
    void initPopup();
  }
}

registerPopupLifecycle();
