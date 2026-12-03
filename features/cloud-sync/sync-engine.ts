import type { PreservationCoordinator } from "../automatic-preservation/scheduler.js";
import type { LocalPersistenceStore } from "../local-persistence/repository.js";
import type { PersistedSnapshotRecord } from "../local-persistence/types.js";
import type {
  BackendPreservedTabPayload,
  BackendSnapshotCreatePayload,
  CanonicalSerializedSnapshot,
  CanonicalTabRecord,
  CanonicalWindowRecord,
  SerializedSnapshotArtifact,
} from "../state-serialization/types.js";
import { serializeBackendPayloadDeterministically } from "../state-serialization/index.js";
import type { ExtensionAuthManager } from "./auth.js";
import type {
  CloudSyncExecutionReport,
  RemoteSyncSnapshotMetadata,
  SyncCursorState,
  SyncReconciliationPlan,
} from "./types.js";

const SYNC_CURSOR_KEY = "sync_cursor";
const MAX_DOWNLOAD_PAYLOAD_BYTES = 131_072;
const DEFAULT_PAGE_LIMIT = 50;
const DEFAULT_MAX_PAGES = 10;

const BLOCKED_PARAM_KEYS = new Set([
  "password",
  "passwd",
  "pwd",
  "secret",
  "token",
  "accesstoken",
  "idtoken",
  "refreshtoken",
  "authtoken",
  "apikey",
  "authorization",
  "code",
  "sessionid",
  "sid",
  "sig",
  "signature",
]);

function normalizeKey(key: string): string {
  return key.toLowerCase().replace(/[_-]/g, "");
}

function validateSafeRemoteUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return false;
    }
    if (parsed.username !== "" || parsed.password !== "") {
      return false;
    }
    for (const [k] of parsed.searchParams.entries()) {
      if (BLOCKED_PARAM_KEYS.has(normalizeKey(k))) {
        return false;
      }
    }
    return rawUrl.length <= 2048;
  } catch {
    return false;
  }
}

async function computeSha256Hex(raw: string): Promise<string> {
  const bytes = new TextEncoder().encode(raw);
  const digest = await globalThis.crypto.subtle.digest("SHA-256", bytes.buffer);
  const view = new Uint8Array(digest);
  let hex = "";
  for (let i = 0; i < view.length; i += 1) {
    hex += view[i]!.toString(16).padStart(2, "0");
  }
  return hex;
}

function normalizeCursorTimestamp(raw: string | null | undefined): string | null {
  if (typeof raw !== "string") {
    return null;
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    return null;
  }
  const parsedMs = Date.parse(trimmed);
  if (!Number.isFinite(parsedMs)) {
    return null;
  }
  if (/Z$/i.test(trimmed)) {
    return `${trimmed.slice(0, -1)}Z`;
  }
  if (/[+-]00:00$/.test(trimmed)) {
    return `${trimmed.slice(0, -6)}Z`;
  }
  return new Date(parsedMs).toISOString();
}

function isNewerCursor(candidate: string, current: string | null): boolean {
  if (!current) {
    return true;
  }
  const candidateMs = Date.parse(candidate);
  const currentMs = Date.parse(current);
  if (Number.isFinite(candidateMs) && Number.isFinite(currentMs)) {
    if (candidateMs !== currentMs) {
      return candidateMs > currentMs;
    }
  }
  return candidate > current;
}

interface RemotePayloadResponseData {
  snapshotId: string;
  workspaceId: string;
  sessionId: string;
  parentSnapshotId: string | null;
  name: string;
  description: string;
  trigger: "auto" | "manual" | "pre-crash";
  tabCount: number;
  formDraftCount: number;
  scrollPositionSaved: boolean;
  sizeBytes: number;
  checksumSha256: string;
  capturedAt: string;
  preservedTabs: Array<{
    url: string;
    title: string;
    active: boolean;
    pinned: boolean;
    windowId?: string;
  }>;
}

function isValidRemotePayload(raw: unknown): raw is RemotePayloadResponseData {
  if (typeof raw !== "object" || raw === null) {
    return false;
  }
  const obj = raw as Record<string, unknown>;
  if (
    typeof obj["snapshotId"] !== "string" ||
    typeof obj["workspaceId"] !== "string" ||
    typeof obj["sessionId"] !== "string" ||
    typeof obj["name"] !== "string" ||
    typeof obj["checksumSha256"] !== "string" ||
    typeof obj["capturedAt"] !== "string" ||
    !Array.isArray(obj["preservedTabs"]) ||
    obj["preservedTabs"].length > 100
  ) {
    return false;
  }

  for (const tab of obj["preservedTabs"]) {
    if (typeof tab !== "object" || tab === null) {
      return false;
    }
    const t = tab as Record<string, unknown>;
    if (
      typeof t["url"] !== "string" ||
      typeof t["title"] !== "string" ||
      typeof t["active"] !== "boolean" ||
      typeof t["pinned"] !== "boolean" ||
      !validateSafeRemoteUrl(t["url"])
    ) {
      return false;
    }
  }
  return true;
}

async function buildArtifactFromRemotePayload(
  meta: RemoteSyncSnapshotMetadata,
  payload: RemotePayloadResponseData,
): Promise<SerializedSnapshotArtifact> {
  const windowGroups = new Map<number, CanonicalTabRecord[]>();
  let syntheticTabId = 1;

  for (const tab of payload.preservedTabs) {
    const parsedWindow = tab.windowId ? Number.parseInt(tab.windowId, 10) : 1;
    const numericWindowId =
      Number.isSafeInteger(parsedWindow) && parsedWindow > 0 ? parsedWindow : 1;
    const list = windowGroups.get(numericWindowId) ?? [];
    list.push({
      tabId: syntheticTabId,
      windowId: numericWindowId,
      index: list.length,
      url: tab.url,
      title: tab.title.trim() || "Untitled tab",
      active: tab.active,
      pinned: tab.pinned,
      status: "complete",
      discarded: false,
      openerTabId: null,
    });
    syntheticTabId += 1;
    windowGroups.set(numericWindowId, list);
  }

  const windows: CanonicalWindowRecord[] = Array.from(windowGroups.entries()).map(
    ([windowId, tabs], idx) => {
      const activeTab = tabs.find((t) => t.active) ?? tabs[0] ?? null;
      return {
        windowId,
        type: "normal",
        focused: idx === 0,
        state: "normal",
        activeTabId: activeTab ? activeTab.tabId : null,
        tabCount: tabs.length,
        tabs,
      };
    },
  );

  const firstTab = windows[0]?.tabs[0];
  let primaryDomain = "relay.dev";
  if (firstTab) {
    try {
      primaryDomain = new URL(firstTab.url).host || "relay.dev";
    } catch {
      primaryDomain = "relay.dev";
    }
  }

  const canonical: CanonicalSerializedSnapshot = {
    schemaVersion: 1,
    capturedAt: payload.capturedAt || meta.createdAt,
    trigger: payload.trigger === "auto" ? "periodic" : "manual",
    backendTrigger: payload.trigger === "auto" ? "auto" : "manual",
    captureMode: "full",
    activeWindowId: windows[0]?.windowId ?? null,
    activeTabId: windows[0]?.activeTabId ?? null,
    summary: {
      windowCount: windows.length,
      tabCount: payload.preservedTabs.length,
      omittedTabCount: 0,
      redactedUrlCount: 0,
      primaryDomain,
      primaryTitle: firstTab?.title ?? payload.name,
    },
    windows,
  };

  const backendTabs: BackendPreservedTabPayload[] = payload.preservedTabs.map((t) => ({
    url: t.url,
    title: t.title,
    active: t.active,
    pinned: t.pinned,
    windowId: t.windowId ?? "1",
  }));

  const backendPayload: BackendSnapshotCreatePayload = {
    name: payload.name,
    description: payload.description,
    trigger: payload.trigger === "auto" ? "auto" : "manual",
    preservedTabs: backendTabs,
    formDraftCount: payload.formDraftCount,
    scrollPositionSaved: payload.scrollPositionSaved,
  };

  const canonicalJson = JSON.stringify(canonical);
  const backendPayloadJson = serializeBackendPayloadDeterministically(backendPayload);
  const [checksumSha256, stateFingerprint] = await Promise.all([
    computeSha256Hex(backendPayloadJson),
    computeSha256Hex(canonicalJson),
  ]);

  return {
    canonical,
    canonicalJson,
    canonicalByteLength: new TextEncoder().encode(canonicalJson).byteLength,
    backendPayload,
    backendPayloadJson,
    backendPayloadByteLength: new TextEncoder().encode(backendPayloadJson).byteLength,
    checksumSha256,
    stateFingerprint,
    idempotencyKey: meta.idempotencyKey,
  };
}

export function reconcileSnapshots(input: {
  localSnapshots: PersistedSnapshotRecord[];
  outboxPendingCount: number;
  remoteSnapshots: RemoteSyncSnapshotMetadata[];
  currentDeviceId: string | null;
}): SyncReconciliationPlan {
  const byCloudId = new Map<string, PersistedSnapshotRecord>();
  const byIdemKey = new Map<string, PersistedSnapshotRecord>();
  const localUnsyncedBySession = new Map<string, PersistedSnapshotRecord[]>();

  for (const local of input.localSnapshots) {
    if (local.cloudSnapshotId) {
      byCloudId.set(local.cloudSnapshotId, local);
    }
    byIdemKey.set(local.idempotencyKey, local);
    if (local.sessionId && !local.cloudSnapshotId && !local.isRemoteImport) {
      const arr = localUnsyncedBySession.get(local.sessionId) ?? [];
      arr.push(local);
      localUnsyncedBySession.set(local.sessionId, arr);
    }
  }

  const toDownload: RemoteSyncSnapshotMetadata[] = [];
  const alreadySyncedIds: string[] = [];
  const conflictPairs: SyncReconciliationPlan["conflictPairs"] = [];
  let skippedDuplicateCount = 0;

  for (const remote of input.remoteSnapshots) {
    if (byCloudId.has(remote.id)) {
      alreadySyncedIds.push(remote.id);
      skippedDuplicateCount += 1;
      continue;
    }

    const sameIdem = byIdemKey.get(remote.idempotencyKey);
    if (sameIdem) {
      if (
        sameIdem.remoteChecksumSha256 === remote.checksumSha256 ||
        sameIdem.checksumSha256 === remote.checksumSha256
      ) {
        alreadySyncedIds.push(remote.id);
        skippedDuplicateCount += 1;
      } else {
        conflictPairs.push({
          classification: "idempotency_payload_mismatch",
          localSnapshotId: sameIdem.id,
          remoteSnapshot: remote,
        });
        toDownload.push(remote);
      }
      continue;
    }

    // Check competing snapshots in same session or across devices.
    const competingLocals = input.localSnapshots.filter(
      (local) =>
        !local.isRemoteImport &&
        local.cloudSnapshotId !== remote.id &&
        ((remote.deviceId !== input.currentDeviceId &&
          local.sourceDeviceId !== remote.deviceId &&
          Date.parse(local.createdAt) >= Date.parse(remote.createdAt) - 5 * 60_000) ||
          (local.sessionId === remote.sessionId &&
            !local.cloudSnapshotId &&
            Date.parse(remote.createdAt) > Date.parse(local.createdAt) - 60_000)),
    );

    const competing = competingLocals[0];
    if (competing) {
      const localNewer = Date.parse(competing.createdAt) > Date.parse(remote.createdAt);
      const isDifferentDevice =
        input.currentDeviceId !== null && remote.deviceId !== input.currentDeviceId;
      conflictPairs.push({
        classification: isDifferentDevice
          ? "concurrent_device_divergence"
          : localNewer
            ? "competing_local_newer"
            : "competing_remote_newer",
        localSnapshotId: competing.id,
        remoteSnapshot: remote,
      });
    }

    toDownload.push(remote);
  }

  return {
    uploadQueueCount: input.outboxPendingCount,
    remoteDiscoveredCount: input.remoteSnapshots.length,
    toDownload,
    alreadySyncedIds,
    conflictPairs,
    skippedDuplicateCount,
  };
}

export function createCloudSyncEngine(deps: {
  localStore: LocalPersistenceStore;
  coordinator: PreservationCoordinator;
  authManager: ExtensionAuthManager;
  fetchFn?: typeof fetch;
  isOnline?: () => boolean;
  nowMs?: () => number;
  onConflictsDetected?: (input: {
    reconciliation: SyncReconciliationPlan;
    importedSnapshots: Map<string, PersistedSnapshotRecord>;
  }) => Promise<void>;
  onDeviceRevoked?: () => Promise<void>;
}) {
  const fetcher = deps.fetchFn ?? globalThis.fetch;
  const checkOnline =
    deps.isOnline ??
    (() =>
      typeof globalThis.navigator !== "undefined"
        ? globalThis.navigator.onLine !== false
        : true);
  const getNowMs = deps.nowMs ?? (() => Date.now());
  let activeSync: Promise<CloudSyncExecutionReport> | null = null;

  async function authorizedFetch(url: string): Promise<Response> {
    const token = await deps.authManager.getValidAccessToken();
    if (!token) {
      return new Response(null, { status: 401 });
    }
    const first = await fetcher(url, {
      method: "GET",
      headers: { Authorization: `Bearer ${token}` },
    });
    if (first.status !== 401) {
      return first;
    }
    const refreshed = await deps.authManager.refreshAccessToken();
    if (!refreshed) {
      return first;
    }
    return fetcher(url, {
      method: "GET",
      headers: { Authorization: `Bearer ${refreshed}` },
    });
  }

  async function getCursorState(): Promise<SyncCursorState> {
    try {
      const stored = await deps.localStore.getSyncMeta<SyncCursorState>(SYNC_CURSOR_KEY);
      if (stored) {
        return stored;
      }
    } catch {
      // Fall back to default idle cursor state.
    }
    return {
      key: SYNC_CURSOR_KEY,
      cursor: null,
      lastSyncAt: null,
      lastSyncStatus: "idle",
      lastSyncMessage: "Cloud sync not yet executed",
      uploadedCount: 0,
      downloadedCount: 0,
      conflictCount: 0,
    };
  }

  async function saveCursorState(state: SyncCursorState): Promise<void> {
    try {
      await deps.localStore.setSyncMeta(state);
    } catch {
      // Ignore if IDB unavailable.
    }
  }

  async function downloadAndImportRemoteSnapshot(
    meta: RemoteSyncSnapshotMetadata,
  ): Promise<
    | { ok: true; record: PersistedSnapshotRecord; imported: boolean }
    | { ok: false; reason: string }
  > {
    if (meta.sizeBytes > MAX_DOWNLOAD_PAYLOAD_BYTES) {
      return { ok: false, reason: "Remote payload size exceeds safety cap" };
    }

    const baseUrl = await deps.authManager.getApiBaseUrl();
    const res = await authorizedFetch(`${baseUrl}/api/v1/snapshots/${meta.id}/payload`);
    if (res.status === 401) {
      return { ok: false, reason: "Authentication expired during payload download" };
    }
    if (res.status === 403 || res.status === 404) {
      return { ok: false, reason: `Snapshot payload unavailable (${res.status})` };
    }
    if (!res.ok) {
      return { ok: false, reason: `Payload retrieval failed (${res.status})` };
    }

    const json = (await res.json()) as { data?: unknown };
    if (!isValidRemotePayload(json.data)) {
      return { ok: false, reason: "Remote payload failed strict schema and URL validation" };
    }

    // Verify deterministic Storage checksum against snapshot metadata checksum.
    const verifiedStorageObject = {
      schemaVersion: 1 as const,
      workspaceId: json.data.workspaceId,
      sessionId: json.data.sessionId,
      parentSnapshotId: json.data.parentSnapshotId,
      name: json.data.name,
      description: json.data.description,
      trigger: json.data.trigger,
      tabCount: json.data.preservedTabs.length,
      formDraftCount: json.data.formDraftCount,
      scrollPositionSaved: json.data.scrollPositionSaved,
      preservedTabs: json.data.preservedTabs,
    };
    const recomputedRemoteChecksum = await computeSha256Hex(
      JSON.stringify(verifiedStorageObject),
    );
    if (
      (meta.checksumSha256 && recomputedRemoteChecksum !== meta.checksumSha256) ||
      recomputedRemoteChecksum !== json.data.checksumSha256
    ) {
      return { ok: false, reason: "Remote payload checksum verification failed" };
    }

    const artifact = await buildArtifactFromRemotePayload(meta, json.data);
    const saved = await deps.localStore.importRemoteSnapshot({
      cloudSnapshotId: meta.id,
      workspaceId: meta.workspaceId,
      sessionId: meta.sessionId,
      sourceDeviceId: meta.deviceId,
      sourceDeviceLabel: meta.deviceLabel,
      parentSnapshotId: meta.parentSnapshotId,
      idempotencyKey: meta.idempotencyKey,
      remoteChecksumSha256: meta.checksumSha256,
      artifact,
      createdAt: meta.createdAt,
      nowIso: new Date(getNowMs()).toISOString(),
    });

    return { ok: true, record: saved.record, imported: saved.imported };
  }

  async function executeSync(options?: {
    currentDeviceId?: string | null;
    workspaceId?: string;
    maxPages?: number;
  }): Promise<CloudSyncExecutionReport> {
    const nowIso = new Date(getNowMs()).toISOString();
    const prevCursor = await getCursorState();

    if (!checkOnline()) {
      const report: CloudSyncExecutionReport = {
        ok: false,
        status: "offline",
        message: "Browser is offline; cloud sync deferred",
        uploadedCount: 0,
        uploadFailedCount: 0,
        downloadedCount: 0,
        skippedDuplicateCount: 0,
        rejectedPayloadCount: 0,
        conflictCount: 0,
        cursor: prevCursor.cursor,
        syncedAt: nowIso,
      };
      await saveCursorState({
        ...prevCursor,
        lastSyncStatus: "offline",
        lastSyncMessage: report.message,
      });
      return report;
    }

    const token = await deps.authManager.getValidAccessToken();
    if (!token) {
      const report: CloudSyncExecutionReport = {
        ok: false,
        status: "auth_required",
        message: "Sign in required to synchronize snapshots with RELAY cloud",
        uploadedCount: 0,
        uploadFailedCount: 0,
        downloadedCount: 0,
        skippedDuplicateCount: 0,
        rejectedPayloadCount: 0,
        conflictCount: 0,
        cursor: prevCursor.cursor,
        syncedAt: nowIso,
      };
      await saveCursorState({
        ...prevCursor,
        lastSyncStatus: "auth_required",
        lastSyncMessage: report.message,
      });
      return report;
    }

    // Step 1: Drain due outbox uploads (local-first durability -> cloud upload).
    const uploadResult = await deps.coordinator.retryOutboxQueue();
    const outboxItems = await deps.localStore.listOutboxItems();
    const revokedItem = outboxItems.find((i) => i.lastErrorCategory === "device_revoked");
    if (revokedItem) {
      await deps.onDeviceRevoked?.();
      const report: CloudSyncExecutionReport = {
        ok: false,
        status: "revoked",
        message: "Device access has been revoked; register a new device to sync",
        uploadedCount: uploadResult.succeeded,
        uploadFailedCount: uploadResult.failed,
        downloadedCount: 0,
        skippedDuplicateCount: 0,
        rejectedPayloadCount: 0,
        conflictCount: 0,
        cursor: prevCursor.cursor,
        syncedAt: nowIso,
      };
      await saveCursorState({
        ...prevCursor,
        lastSyncStatus: "revoked",
        lastSyncMessage: report.message,
      });
      return report;
    }

    // Step 2: Paginated incremental remote snapshot discovery.
    const baseUrl = await deps.authManager.getApiBaseUrl();
    const discoveredRemote: RemoteSyncSnapshotMetadata[] = [];
    const maxPages = Math.max(1, Math.min(20, options?.maxPages ?? DEFAULT_MAX_PAGES));
    let offset = 0;
    const cursorForRun = normalizeCursorTimestamp(prevCursor.cursor);

    for (let page = 0; page < maxPages; page += 1) {
      const params = new URLSearchParams({
        limit: String(DEFAULT_PAGE_LIMIT),
        offset: String(offset),
      });
      if (cursorForRun) {
        params.set("cursor", cursorForRun);
      }
      if (options?.workspaceId) {
        params.set("workspaceId", options.workspaceId);
      }

      const listRes = await authorizedFetch(
        `${baseUrl}/api/v1/sync/snapshots?${params.toString()}`,
      );
      if (listRes.status === 401) {
        const authReport: CloudSyncExecutionReport = {
          ok: false,
          status: "auth_required",
          message: "Authentication expired during cloud sync",
          uploadedCount: uploadResult.succeeded,
          uploadFailedCount: uploadResult.failed,
          downloadedCount: 0,
          skippedDuplicateCount: 0,
          rejectedPayloadCount: 0,
          conflictCount: 0,
          cursor: cursorForRun,
          syncedAt: nowIso,
        };
        await saveCursorState({
          ...prevCursor,
          cursor: cursorForRun,
          lastSyncStatus: "auth_required",
          lastSyncMessage: authReport.message,
        });
        return authReport;
      }
      if (!listRes.ok) {
        const errReport: CloudSyncExecutionReport = {
          ok: false,
          status: listRes.status === 429 ? "partial" : "error",
          message: `Cloud discovery failed (${listRes.status})`,
          uploadedCount: uploadResult.succeeded,
          uploadFailedCount: uploadResult.failed,
          downloadedCount: 0,
          skippedDuplicateCount: 0,
          rejectedPayloadCount: 0,
          conflictCount: 0,
          cursor: cursorForRun,
          syncedAt: nowIso,
        };
        await saveCursorState({
          ...prevCursor,
          cursor: cursorForRun,
          lastSyncStatus: errReport.status,
          lastSyncMessage: errReport.message,
        });
        return errReport;
      }

      const pageJson = (await listRes.json()) as {
        data?: RemoteSyncSnapshotMetadata[];
        sync?: { hasMore?: boolean };
      };
      const items = Array.isArray(pageJson.data) ? pageJson.data : [];
      discoveredRemote.push(...items);
      if (!pageJson.sync?.hasMore || items.length < DEFAULT_PAGE_LIMIT) {
        break;
      }
      offset += items.length;
    }

    // Reconcile any uncompleted outbox items whose idempotencyKey already exists on the backend.
    const currentOutbox = await deps.localStore.listOutboxItems();
    const uncompletedOutbox = currentOutbox.filter((item) => item.status !== "completed");
    if (uncompletedOutbox.length > 0) {
      const remoteByIdem = new Map<string, RemoteSyncSnapshotMetadata>();
      for (const remote of discoveredRemote) {
        remoteByIdem.set(remote.idempotencyKey, remote);
      }

      const needsUnCursoredLookup =
        cursorForRun !== null &&
        uncompletedOutbox.some((item) => !remoteByIdem.has(item.idempotencyKey));
      if (needsUnCursoredLookup) {
        const fallbackParams = new URLSearchParams({
          limit: "100",
          offset: "0",
        });
        if (options?.workspaceId) {
          fallbackParams.set("workspaceId", options.workspaceId);
        }
        const fallbackRes = await authorizedFetch(
          `${baseUrl}/api/v1/sync/snapshots?${fallbackParams.toString()}`,
        ).catch(() => null);
        if (fallbackRes?.ok) {
          const fallbackJson = (await fallbackRes.json().catch(() => null)) as {
            data?: RemoteSyncSnapshotMetadata[];
          } | null;
          if (Array.isArray(fallbackJson?.data)) {
            for (const remote of fallbackJson.data) {
              remoteByIdem.set(remote.idempotencyKey, remote);
            }
          }
        }
      }

      for (const item of uncompletedOutbox) {
        const matched = remoteByIdem.get(item.idempotencyKey);
        if (matched) {
          await deps.localStore.recordOutboxAttemptResult({
            queueId: item.queueId,
            outcome: "completed",
            cloudSnapshotId: matched.id,
            nowMs: getNowMs(),
          });
        }
      }
    }

    // Step 3: Reconcile local + outbox + remote state before importing.
    const [localSnapshots, outboxSummary] = await Promise.all([
      deps.localStore.listAllSnapshotRecords(),
      deps.localStore.getOutboxSummary(),
    ]);

    const reconciliation = reconcileSnapshots({
      localSnapshots,
      outboxPendingCount:
        outboxSummary.pendingCount +
        outboxSummary.retryScheduledCount +
        outboxSummary.authPausedCount,
      remoteSnapshots: discoveredRemote,
      currentDeviceId: options?.currentDeviceId ?? null,
    });

    // Step 4: Download, verify integrity, and import remote snapshots safely.
    let downloadedCount = 0;
    let skippedDuplicateCount = reconciliation.skippedDuplicateCount;
    let rejectedPayloadCount = 0;
    const importedByRemoteId = new Map<string, PersistedSnapshotRecord>();
    let latestDownloadedCursor = cursorForRun;

    for (const remoteMeta of reconciliation.toDownload) {
      const outcome = await downloadAndImportRemoteSnapshot(remoteMeta);
      if (outcome.ok) {
        importedByRemoteId.set(remoteMeta.id, outcome.record);
        if (outcome.imported) {
          downloadedCount += 1;
        } else {
          skippedDuplicateCount += 1;
        }
        const normalizedCreatedAt = normalizeCursorTimestamp(remoteMeta.createdAt);
        if (
          normalizedCreatedAt &&
          isNewerCursor(normalizedCreatedAt, latestDownloadedCursor)
        ) {
          latestDownloadedCursor = normalizedCreatedAt;
        }
      } else {
        rejectedPayloadCount += 1;
      }
    }

    if (reconciliation.conflictPairs.length > 0 && deps.onConflictsDetected) {
      await deps.onConflictsDetected({
        reconciliation,
        importedSnapshots: importedByRemoteId,
      });
    }

    const postOutboxSummary = await deps.localStore.getOutboxSummary();
    const actionableUploadFailures =
      postOutboxSummary.pendingCount +
      postOutboxSummary.retryScheduledCount +
      postOutboxSummary.inFlightCount +
      postOutboxSummary.authPausedCount +
      Math.max(
        0,
        postOutboxSummary.deadLetterCount -
          (postOutboxSummary.unrecoverableCount ?? 0),
      );
    const hadFailures = actionableUploadFailures > 0 || rejectedPayloadCount > 0;
    const status: SyncCursorState["lastSyncStatus"] = hadFailures
      ? "partial"
      : "synced";
    const message = hadFailures
      ? `Synced (${uploadResult.succeeded} up, ${downloadedCount} down, ${actionableUploadFailures + rejectedPayloadCount} deferred/rejected)`
      : `Cloud sync complete (${uploadResult.succeeded} up, ${downloadedCount} down)`;

    await saveCursorState({
      key: SYNC_CURSOR_KEY,
      cursor: latestDownloadedCursor,
      lastSyncAt: nowIso,
      lastSyncStatus: status,
      lastSyncMessage: message,
      uploadedCount: uploadResult.succeeded,
      downloadedCount,
      conflictCount: reconciliation.conflictPairs.length,
    });

    return {
      ok: !hadFailures,
      status,
      message,
      uploadedCount: uploadResult.succeeded,
      uploadFailedCount: actionableUploadFailures,
      downloadedCount,
      skippedDuplicateCount,
      rejectedPayloadCount,
      conflictCount: reconciliation.conflictPairs.length,
      cursor: latestDownloadedCursor,
      syncedAt: nowIso,
    };
  }

  return {
    getSyncStatus: getCursorState,
    isSyncing(): boolean {
      return activeSync !== null;
    },
    downloadAndImportRemoteSnapshot,
    runFullSync(options?: {
      currentDeviceId?: string | null;
      workspaceId?: string;
      maxPages?: number;
    }): Promise<CloudSyncExecutionReport> {
      if (activeSync !== null) {
        return activeSync;
      }
      const p = (async () => {
        try {
          return await executeSync(options);
        } finally {
          activeSync = null;
        }
      })();
      activeSync = p;
      return p;
    },
  };
}

export type CloudSyncEngine = ReturnType<typeof createCloudSyncEngine>;
