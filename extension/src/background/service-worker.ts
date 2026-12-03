import {
  createPreservationCoordinator,
  deriveNetworkSyncStatus,
  RELAY_OUTBOX_ALARM_NAME,
  type AlarmsApiLike,
  type PreservationStorageLike,
} from "../../../features/automatic-preservation/index.js";
import type { BrowserCaptureApi } from "../../../features/browser-capture/index.js";
import {
  createCloudSyncEngine,
  createExtensionAuthManager,
  type RemoteSyncSnapshotMetadata,
  type SyncCursorState,
} from "../../../features/cloud-sync/index.js";
import {
  createConflictResolutionService,
  detectAndRecordConflicts,
} from "../../../features/conflict-resolution/index.js";
import { createDeviceContinuityManager } from "../../../features/device-continuity/index.js";
import {
  detectInterruptionAndBuildRecovery,
  type ChromeSessionsApiLike,
} from "../../../features/interruption-detection/index.js";
import {
  createLocalPersistenceStore,
  type LocalPersistenceStore,
} from "../../../features/local-persistence/index.js";
import type {
  LocalConflictRecord,
  LocalStorageUsageSummary,
  OutboxSummary,
  RecoveryEventClassification,
  RecoveryEventRecord,
  RestoreOperationRecord,
} from "../../../features/local-persistence/types.js";
import {
  buildRestorePreview,
  executeSnapshotRestore,
  type BrowserRestoreApi,
} from "../../../features/session-restoration/index.js";
import {
  createTabHistoryTracker,
  type TabHistorySummary,
} from "../../../features/tab-history/index.js";
import { createErrorResponse, validateExternalSender, validateIncomingMessage } from "../shared/messages.js";
import {
  EXTENSION_VERSION,
  PROTOCOL_VERSION,
  type FoundationRuntimeStatus,
  type RelayMessageRequest,
  type RelayMessageResponse,
  type RelayMessageSource,
} from "../shared/types.js";

export const RELAY_CLOUD_SYNC_ALARM_NAME = "relay-periodic-cloud-sync";
export const RELAY_HEARTBEAT_ALARM_NAME = "relay-device-heartbeat";

export interface ServiceWorkerDependencies {
  browserApi: BrowserCaptureApi;
  browserRestoreApi?: BrowserRestoreApi;
  sessionsApi?: ChromeSessionsApiLike;
  storage: PreservationStorageLike;
  indexedDbFactory?: IDBFactory;
  localStore?: LocalPersistenceStore;
  alarms?: AlarmsApiLike;
  fetchFn?: typeof fetch;
  getAccessToken?: () => Promise<string | null>;
  isOnline?: () => boolean;
  ownExtensionId?: string;
  nowMs?: () => number;
  setTimeoutFn?: typeof setTimeout;
  clearTimeoutFn?: typeof clearTimeout;
  uploadTimeoutMs?: number;
}

const EMPTY_OUTBOX: OutboxSummary = {
  pendingCount: 0,
  inFlightCount: 0,
  retryScheduledCount: 0,
  authPausedCount: 0,
  deadLetterCount: 0,
  completedCount: 0,
  lastErrorMessage: null,
  lastErrorCategory: null,
};

const UNAVAILABLE_USAGE: LocalStorageUsageSummary = {
  available: false,
  snapshotCount: 0,
  totalBytes: 0,
  quotaLimitBytes: 0,
  usagePercent: 0,
  health: "unavailable",
  pendingUploadCount: 0,
  failedOrPausedQueueCount: 0,
};

const DEFAULT_SYNC_CURSOR: SyncCursorState = {
  key: "sync_cursor",
  cursor: null,
  lastSyncAt: null,
  lastSyncStatus: "idle",
  lastSyncMessage: "Cloud sync not yet executed",
  uploadedCount: 0,
  downloadedCount: 0,
  conflictCount: 0,
};

export function createServiceWorkerHandlers(deps: ServiceWorkerDependencies) {
  const localStore: LocalPersistenceStore =
    deps.localStore ??
    createLocalPersistenceStore({ indexedDbFactory: deps.indexedDbFactory });

  const authManager = createExtensionAuthManager({
    storage: deps.storage,
    localStore,
    fetchFn: deps.fetchFn,
    nowMs: deps.nowMs,
  });

  const effectiveGetAccessToken = async () => {
    const authToken = await authManager.getValidAccessToken();
    if (authToken) {
      return authToken;
    }
    return deps.getAccessToken ? deps.getAccessToken() : null;
  };

  let deviceManager: ReturnType<typeof createDeviceContinuityManager>;

  const coordinator = createPreservationCoordinator({
    browserApi: deps.browserApi,
    storage: deps.storage,
    localStore,
    alarms: deps.alarms,
    fetchFn: deps.fetchFn,
    getAccessToken: effectiveGetAccessToken,
    refreshAccessToken: () => authManager.refreshAccessToken(),
    getApiBaseUrl: async () => {
      const authStatus = await authManager.getStatus();
      return authStatus.authenticated ? authStatus.apiBaseUrl : null;
    },
    onDeviceRevoked: async () => {
      if (deviceManager) {
        await deviceManager.markCurrentIdentityRevoked();
      }
    },
    onRecoverRevokedDevice: async () => {
      if (!deviceManager) {
        return null;
      }
      const recovered = await deviceManager
        .ensureActiveIdentity({ recoverRevoked: true })
        .catch(() => null);
      if (!recovered?.ok || !recovered.sessionId) {
        return null;
      }
      const authStatus = await authManager.getStatus().catch(() => null);
      return {
        sessionId: recovered.sessionId,
        ...(authStatus?.apiBaseUrl ? { apiBaseUrl: authStatus.apiBaseUrl } : {}),
      };
    },
    onUploadConflict: async (info) => {
      try {
        const identity = deviceManager ? await deviceManager.getOrCreateIdentity() : null;
        await localStore.upsertConflictRecord({
          conflictId: globalThis.crypto.randomUUID(),
          remoteConflictId: null,
          conflictKey: `upload-conflict:${info.localSnapshotId}:${info.idempotencyKey}`,
          workspaceId: identity?.workspaceId ?? null,
          sessionId: info.sessionId,
          classification: "concurrent_upload_race",
          localSnapshotId: info.localSnapshotId,
          remoteSnapshotId: null,
          localDeviceId: identity?.registeredDeviceId ?? null,
          remoteDeviceId: null,
          localDeviceLabel: identity?.deviceLabel ?? "Current Device",
          remoteDeviceLabel: "Cloud Session",
          localFingerprint: null,
          remoteFingerprint: null,
          localCapturedAt: new Date((deps.nowMs ?? (() => Date.now()))()).toISOString(),
          remoteCapturedAt: null,
          differenceSummary: info.reason,
          localStats: null,
          remoteStats: null,
          resolutionStatus: "open",
          resolutionStrategy: null,
          resolvedSnapshotId: null,
          resolvedAt: null,
          version: 1,
          detectedAt: new Date((deps.nowMs ?? (() => Date.now()))()).toISOString(),
          updatedAt: new Date((deps.nowMs ?? (() => Date.now()))()).toISOString(),
        });
      } catch {
        // Ignore IDB errors safely.
      }
    },
    isOnline: deps.isOnline,
    nowMs: deps.nowMs,
    setTimeoutFn: deps.setTimeoutFn,
    clearTimeoutFn: deps.clearTimeoutFn,
    uploadTimeoutMs: deps.uploadTimeoutMs,
  });

  const syncEngine = createCloudSyncEngine({
    localStore,
    coordinator,
    authManager,
    fetchFn: deps.fetchFn,
    isOnline: deps.isOnline,
    nowMs: deps.nowMs,
    onDeviceRevoked: async () => {
      if (deviceManager) {
        await deviceManager.markCurrentIdentityRevoked();
        void deviceManager.ensureActiveIdentity({ recoverRevoked: true }).catch(() => {});
      }
    },
    onConflictsDetected: async ({ reconciliation, importedSnapshots }) => {
      const identity = deviceManager ? await deviceManager.getOrCreateIdentity() : null;
      await detectAndRecordConflicts({
        localStore,
        authManager,
        fetchFn: deps.fetchFn,
        reconciliation,
        importedSnapshots,
        localDeviceId: identity?.registeredDeviceId ?? null,
        localDeviceLabel: identity?.deviceLabel ?? "Current Device",
        nowMs: deps.nowMs,
      });
    },
  });

  deviceManager = createDeviceContinuityManager({
    storage: deps.storage,
    localStore,
    authManager,
    coordinator,
    syncEngine,
    fetchFn: deps.fetchFn,
    isOnline: deps.isOnline,
    nowMs: deps.nowMs,
    extensionVersion: EXTENSION_VERSION,
  });

  const conflictService = createConflictResolutionService({
    localStore,
    authManager,
    browserRestoreApi: deps.browserRestoreApi,
    fetchFn: deps.fetchFn,
    nowMs: deps.nowMs,
  });

  const tabHistoryTracker = createTabHistoryTracker({
    localStore,
    nowMs: deps.nowMs,
    getConfig: async () => {
      const state = await coordinator.getState();
      return {
        enabled: state.settings.tabHistoryEnabled,
        excludedDomains: state.settings.excludedDomains,
        retentionDays: state.settings.tabHistoryRetentionDays,
        snapshotSessionId: state.cloudTarget.sessionId,
      };
    },
  });

  const checkIsOnline = (): boolean =>
    deps.isOnline
      ? deps.isOnline()
      : typeof globalThis.navigator !== "undefined"
        ? globalThis.navigator.onLine !== false
        : true;

  const REMOTE_SNAPSHOT_CACHE_KEY = "relayRemoteSnapshotCache";
  const MAX_CACHED_REMOTE_SNAPSHOTS = 500;

  let lastClassification: RecoveryEventClassification | null = null;
  let startupDetectedThisWorker = false;
  let cachedRemoteSnapshots: RemoteSyncSnapshotMetadata[] = [];
  let cachedRemoteOwnerUserId: string | null = null;
  let remoteCacheHydrated = false;
  let remoteRefreshedThisWorker = false;
  let activeRemoteRefresh: Promise<RemoteSyncSnapshotMetadata[]> | null = null;

  async function savePersistedRemoteCache(
    userId: string | null,
    workspaceId: string | null,
    snapshots: RemoteSyncSnapshotMetadata[],
  ): Promise<void> {
    try {
      await deps.storage.set({
        [REMOTE_SNAPSHOT_CACHE_KEY]: userId
          ? {
              userId,
              workspaceId,
              updatedAt: new Date((deps.nowMs ?? (() => Date.now()))()).toISOString(),
              snapshots: snapshots.slice(0, MAX_CACHED_REMOTE_SNAPSHOTS),
            }
          : {
              userId: "",
              workspaceId: null,
              updatedAt: new Date((deps.nowMs ?? (() => Date.now()))()).toISOString(),
              snapshots: [],
            },
      });
    } catch {
      // Ignore storage write errors cleanly.
    }
  }

  async function clearRemoteSnapshotsCache(): Promise<void> {
    cachedRemoteSnapshots = [];
    cachedRemoteOwnerUserId = null;
    remoteCacheHydrated = true;
    remoteRefreshedThisWorker = false;
    await savePersistedRemoteCache(null, null, []);
  }

  async function hydrateRemoteSnapshotsCache(
    userId: string | null,
    workspaceId: string | null,
  ): Promise<void> {
    if (!userId) {
      cachedRemoteSnapshots = [];
      cachedRemoteOwnerUserId = null;
      remoteCacheHydrated = true;
      return;
    }
    if (remoteCacheHydrated && cachedRemoteOwnerUserId === userId) {
      return;
    }
    try {
      const raw = await deps.storage.get(REMOTE_SNAPSHOT_CACHE_KEY);
      const entry = raw[REMOTE_SNAPSHOT_CACHE_KEY] as
        | {
            userId?: unknown;
            workspaceId?: unknown;
            snapshots?: unknown;
          }
        | undefined;
      if (
        entry &&
        entry.userId === userId &&
        (!workspaceId || !entry.workspaceId || entry.workspaceId === workspaceId) &&
        Array.isArray(entry.snapshots)
      ) {
        cachedRemoteSnapshots = (entry.snapshots as RemoteSyncSnapshotMetadata[])
          .filter((item) => item && typeof item.id === "string")
          .slice(0, MAX_CACHED_REMOTE_SNAPSHOTS)
          .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
        cachedRemoteOwnerUserId = userId;
      } else {
        cachedRemoteSnapshots = [];
        cachedRemoteOwnerUserId = userId;
      }
    } catch {
      cachedRemoteSnapshots = [];
    } finally {
      remoteCacheHydrated = true;
    }
  }

  function refreshRemoteSnapshotsCache(): Promise<RemoteSyncSnapshotMetadata[]> {
    if (activeRemoteRefresh !== null) {
      return activeRemoteRefresh;
    }
    const p = (async () => {
      try {
        const authStatus = await authManager.getStatus().catch(() => null);
        if (!authStatus?.authenticated || !authStatus.userId) {
          await clearRemoteSnapshotsCache();
          return [];
        }
        const identity = await deviceManager.getOrCreateIdentity().catch(() => null);
        const workspaceId = identity?.workspaceId ?? null;
        await hydrateRemoteSnapshotsCache(authStatus.userId, workspaceId);

        if (!checkIsOnline() || authStatus.needsReauth) {
          return cachedRemoteSnapshots;
        }

        const res = await deviceManager.fetchRemoteRecoveryPoints({
          ...(workspaceId ? { workspaceId } : {}),
        });
        remoteRefreshedThisWorker = true;
        if (res.ok) {
          cachedRemoteSnapshots = res.snapshots.slice(0, MAX_CACHED_REMOTE_SNAPSHOTS);
          cachedRemoteOwnerUserId = authStatus.userId;
          remoteCacheHydrated = true;
          await savePersistedRemoteCache(
            authStatus.userId,
            workspaceId,
            cachedRemoteSnapshots,
          );
        }
        return cachedRemoteSnapshots;
      } catch {
        return cachedRemoteSnapshots;
      }
    })();
    activeRemoteRefresh = p.finally(() => {
      activeRemoteRefresh = null;
    });
    return activeRemoteRefresh;
  }

  async function reconcileCloudSyncAlarm(): Promise<void> {
    if (!deps.alarms) {
      return;
    }
    try {
      const authStatus = await authManager.getStatus();
      const identity = await deviceManager.getOrCreateIdentity();
      const pres = await coordinator.getState();
      if (authStatus.authenticated && identity.status === "active") {
        const existing = await deps.alarms.get(RELAY_CLOUD_SYNC_ALARM_NAME);
        if (!existing) {
          await deps.alarms.create(RELAY_CLOUD_SYNC_ALARM_NAME, {
            delayInMinutes: 1,
            periodInMinutes: 1,
          });
        }
        if (pres.settings.deviceMonitoringEnabled) {
          const existingHb = await deps.alarms.get(RELAY_HEARTBEAT_ALARM_NAME);
          if (!existingHb) {
            await deps.alarms.create(RELAY_HEARTBEAT_ALARM_NAME, {
              delayInMinutes: 2,
              periodInMinutes: 2,
            });
          }
        } else {
          await deps.alarms.clear(RELAY_HEARTBEAT_ALARM_NAME);
        }
      } else {
        await deps.alarms.clear(RELAY_CLOUD_SYNC_ALARM_NAME);
        await deps.alarms.clear(RELAY_HEARTBEAT_ALARM_NAME);
      }
    } catch {
      // Ignore alarm errors cleanly.
    }
  }

  async function ensureInitialized(
    isColdStartup = false,
    startupMarker?: string,
  ): Promise<void> {
    await coordinator.initialize();
    const initAuth = await authManager.getStatus().catch(() => null);
    if (initAuth?.authenticated && !initAuth.needsReauth && checkIsOnline()) {
      void deviceManager
        .ensureActiveIdentity({ recoverRevoked: true })
        .then(() => reconcileCloudSyncAlarm())
        .catch(() => {});
    }
    await reconcileCloudSyncAlarm();
    try {
      const pres = await coordinator.getState();
      await tabHistoryTracker.enforceRetention(pres.settings.tabHistoryRetentionDays);
    } catch {
      // Ignore retention cleanup errors if IDB is unavailable.
    }
    if (!isColdStartup && startupDetectedThisWorker) {
      return;
    }
    startupDetectedThisWorker = true;
    try {
      const outboxSummary = await localStore.getOutboxSummary();
      const detection = await detectInterruptionAndBuildRecovery({
        localStore,
        browserApi: deps.browserApi,
        sessionsApi: deps.sessionsApi,
        isColdStartup,
        startupMarker,
        pendingOutboxResumedCount:
          outboxSummary.pendingCount + outboxSummary.retryScheduledCount,
      });
      lastClassification = detection.classification;
    } catch {
      lastClassification = null;
    }
  }

  async function buildRuntimeStatus(
    includeDetailedSnapshots: boolean,
  ): Promise<FoundationRuntimeStatus> {
    const preservation = await coordinator.getState();
    const configured =
      preservation.cloudTarget.enabled &&
      preservation.cloudTarget.sessionId !== null;

    let storageUsage = UNAVAILABLE_USAGE;
    let outbox = EMPTY_OUTBOX;
    let localSnapshots: FoundationRuntimeStatus["localSnapshots"] = [];
    let activeRecoveryEvent: RecoveryEventRecord | null = null;
    let lastRestoreReport: RestoreOperationRecord | null = null;
    let syncCursor: SyncCursorState = DEFAULT_SYNC_CURSOR;
    let conflicts: LocalConflictRecord[] = [];
    let devices: FoundationRuntimeStatus["devices"] = [];
    let tabHistory: TabHistorySummary = {
      enabled: preservation.settings.tabHistoryEnabled,
      totalOpenings: 0,
      uniquePages: 0,
      currentSessionId: tabHistoryTracker.browserSessionId,
      topWebsite: null,
      websites: [],
      pages: [],
      sessionStats: [],
      recentActivity: [],
    };

    const auth = await authManager.getStatus();
    let deviceIdentity = await deviceManager.getOrCreateIdentity().catch(() => null);
    if (
      auth.authenticated &&
      !auth.needsReauth &&
      checkIsOnline() &&
      (!deviceIdentity ||
        deviceIdentity.status !== "active" ||
        !deviceIdentity.sessionId ||
        !deviceIdentity.registeredDeviceId)
    ) {
      if (includeDetailedSnapshots) {
        const ensured = await deviceManager
          .ensureActiveIdentity({ recoverRevoked: true })
          .catch(() => null);
        if (ensured?.identity) {
          deviceIdentity = ensured.identity;
        }
      } else {
        void deviceManager.ensureActiveIdentity({ recoverRevoked: true }).catch(() => {});
      }
    }
    if (!auth.authenticated || !auth.userId) {
      cachedRemoteSnapshots = [];
      cachedRemoteOwnerUserId = null;
      remoteCacheHydrated = true;
    } else {
      await hydrateRemoteSnapshotsCache(auth.userId, deviceIdentity?.workspaceId ?? null);
      if (!remoteRefreshedThisWorker && !auth.needsReauth && checkIsOnline()) {
        if (includeDetailedSnapshots) {
          await refreshRemoteSnapshotsCache();
        } else {
          // Never block external dashboard telemetry or local Tab History reads on remote network fetches.
          void refreshRemoteSnapshotsCache().catch(() => {});
        }
      }
    }

    try {
      await localStore.initialize();
      const [usageRes, outboxRes, activeRec, restores, syncState, openConflicts, cachedDevs, historySummary] =
        await Promise.all([
          localStore.getStorageUsage(),
          localStore.getOutboxSummary(),
          localStore.getActiveRecoveryEvent(),
          localStore.listRestoreOperations(1),
          syncEngine.getSyncStatus(),
          localStore.listConflictRecords(),
          localStore.listCachedDevices(),
          tabHistoryTracker.getSummary(50),
        ]);
      storageUsage = usageRes;
      outbox = outboxRes;
      syncCursor = syncState;
      tabHistory = preservation.settings.tabHistoryEnabled
        ? historySummary
        : {
            ...tabHistory,
            enabled: false,
          };
      activeRecoveryEvent = includeDetailedSnapshots ? activeRec : null;
      lastRestoreReport = restores[0] ?? null;
      if (includeDetailedSnapshots) {
        localSnapshots = await localStore.listSnapshots(15);
        conflicts = openConflicts;
        devices = cachedDevs.map((c) => ({
          id: c.deviceId,
          deviceLabel: c.deviceLabel,
          browserLabel: c.browserLabel,
          platform: c.platform,
          extensionVersion: c.extensionVersion,
          status: c.status,
          revokedAt: null,
          syncStatus: c.syncStatus,
          lastSeenAt: c.lastSeenAt,
          lastSyncAt: c.lastSyncAt,
          snapshotCount: c.snapshotCount,
          isCurrentDevice: c.isCurrentDevice,
        }));
      }
    } catch {
      storageUsage = UNAVAILABLE_USAGE;
    }

    const isSyncingNow = coordinator.isSyncing() || syncEngine.isSyncing();
    const actionableFailedCount = Math.max(
      0,
      outbox.deadLetterCount - (outbox.unrecoverableCount ?? 0),
    );
    const networkSyncStatus = deriveNetworkSyncStatus({
      online: checkIsOnline(),
      authenticated: auth.authenticated,
      needsReauth: auth.needsReauth,
      syncing: isSyncingNow,
      pendingCount: outbox.pendingCount + outbox.retryScheduledCount + outbox.inFlightCount,
      failedCount: actionableFailedCount,
      authPausedCount: outbox.authPausedCount,
      cloudOutcome: preservation.cloudOutcome,
    });

    const cursorSyncError =
      syncCursor.lastSyncStatus === "error" ||
      syncCursor.lastSyncStatus === "partial" ||
      syncCursor.lastSyncStatus === "revoked" ||
      syncCursor.lastSyncStatus === "auth_required"
        ? syncCursor.lastSyncMessage
        : null;

    const lastSyncError =
      (networkSyncStatus.state !== "online_synced" ? outbox.lastErrorMessage : null) ??
      cursorSyncError ??
      (networkSyncStatus.state !== "online_synced" &&
      preservation.lastCaptureStatus === "cloud_failed"
        ? preservation.lastCaptureMessage
        : null);

    return {
      connectionState: configured
        ? "cloud_target_configured"
        : "foundation_local_only",
      cloudSyncEnabled: configured,
      extensionVersion: EXTENSION_VERSION,
      lastCaptureAt: preservation.lastCaptureAt,
      lastCapturedTabCount: preservation.lastCapturedTabCount,
      lastOmittedTabCount: preservation.lastOmittedTabCount,
      lastRedactedUrlCount: preservation.lastRedactedUrlCount,
      captureDiagnostics: preservation.lastCaptureDiagnostics ?? null,
      networkSyncStatus,
      tabHistory,
      preservation,
      storageUsage,
      outbox,
      localSnapshots,
      activeRecoveryEvent,
      lastInterruptionClassification: lastClassification,
      lastRestoreReport,
      auth,
      sync: syncCursor,
      device: includeDetailedSnapshots ? deviceIdentity : null,
      devices,
      remoteSnapshots: includeDetailedSnapshots ? cachedRemoteSnapshots : [],
      remoteSnapshotCount: cachedRemoteSnapshots.length,
      lastSyncError,
      conflicts,
    };
  }

  async function processMessage(
    rawMessage: unknown,
    source: RelayMessageSource,
    sender: chrome.runtime.MessageSender,
  ): Promise<RelayMessageResponse> {
    if (source === "external") {
      const senderCheck = validateExternalSender(sender, deps.ownExtensionId);
      if (!senderCheck.allowed) {
        return senderCheck.response;
      }
    } else if (
      deps.ownExtensionId !== undefined &&
      sender.id !== undefined &&
      sender.id !== deps.ownExtensionId
    ) {
      return createErrorResponse(
        "UNAUTHORIZED_SENDER",
        "Internal message sender extension ID mismatch",
      );
    }

    const validation = validateIncomingMessage(rawMessage, source);
    if (!validation.valid) {
      return validation.response;
    }

    const msg: RelayMessageRequest = validation.message;
    try {
      if (msg.type === "relay:ping") {
        return {
          protocolVersion: PROTOCOL_VERSION,
          ok: true,
          type: "relay:ping",
          data: { status: "ready", version: EXTENSION_VERSION },
        };
      }

      if (msg.type === "relay:get-status") {
        const status = await buildRuntimeStatus(source === "internal");
        return {
          protocolVersion: PROTOCOL_VERSION,
          ok: true,
          type: "relay:get-status",
          data: status,
        };
      }

      if (msg.type === "relay:update-settings") {
        const updated = await coordinator.updateSettings(msg.settings);
        if (!updated.ok) {
          return createErrorResponse("INVALID_MESSAGE", updated.message);
        }
        try {
          await localStore.enforceRetention({
            maxSnapshots: updated.settings.localRetentionMaxSnapshots,
          });
        } catch {
          // Ignore retention cleanup errors if IDB is unavailable.
        }
        await reconcileCloudSyncAlarm();
        return {
          protocolVersion: PROTOCOL_VERSION,
          ok: true,
          type: "relay:update-settings",
          data: { preservation: updated.state },
        };
      }

      if (msg.type === "relay:update-cloud-target") {
        const updated = await coordinator.updateCloudTarget(msg.cloudTarget);
        if (!updated.ok) {
          return createErrorResponse("INVALID_MESSAGE", updated.message);
        }
        return {
          protocolVersion: PROTOCOL_VERSION,
          ok: true,
          type: "relay:update-cloud-target",
          data: { preservation: updated.state },
        };
      }

      if (msg.type === "relay:retry-outbox") {
        const onlineNow = checkIsOnline();
        if (onlineNow) {
          const authPreRetry = await authManager.getStatus().catch(() => null);
          if (authPreRetry?.authenticated && !authPreRetry.needsReauth) {
            await deviceManager
              .ensureActiveIdentity({ recoverRevoked: true })
              .catch(() => null);
          }
        }
        const res = await coordinator.retryOutboxQueue();
        if (onlineNow) {
          const authBeforeSync = await authManager.getStatus().catch(() => null);
          const updatedIdentity = await deviceManager.getOrCreateIdentity().catch(() => null);
          if (authBeforeSync?.authenticated && updatedIdentity?.status === "active") {
            const syncReport = await syncEngine
              .runFullSync({
                currentDeviceId: updatedIdentity.registeredDeviceId,
                workspaceId: updatedIdentity.workspaceId ?? undefined,
              })
              .catch(() => null);
            if (syncReport?.ok) {
              await coordinator.markCloudSyncHealthy(syncReport.syncedAt).catch(() => {});
            }
          }
          cachedRemoteSnapshots = await refreshRemoteSnapshotsCache();
        }
        const [outbox, storageUsage, auth] = await Promise.all([
          localStore.getOutboxSummary(),
          localStore.getStorageUsage(),
          authManager.getStatus(),
        ]);
        const actionableDeadLetter = Math.max(
          0,
          outbox.deadLetterCount - (outbox.unrecoverableCount ?? 0),
        );
        const totalActionable =
          outbox.pendingCount +
          outbox.retryScheduledCount +
          outbox.inFlightCount +
          outbox.authPausedCount +
          actionableDeadLetter;
        if (onlineNow && auth.authenticated && !auth.needsReauth && totalActionable === 0) {
          await coordinator.markCloudSyncHealthy().catch(() => {});
        }
        const latestPreservation = await coordinator.getState();
        const networkSyncStatus = deriveNetworkSyncStatus({
          online: onlineNow,
          authenticated: auth.authenticated,
          needsReauth: auth.needsReauth,
          syncing: coordinator.isSyncing() || syncEngine.isSyncing(),
          pendingCount:
            outbox.pendingCount + outbox.retryScheduledCount + outbox.inFlightCount,
          failedCount: actionableDeadLetter,
          authPausedCount: outbox.authPausedCount,
          cloudOutcome: latestPreservation.cloudOutcome,
        });

        let blockedReason: "offline" | "auth_required" | null = null;
        let message = "No pending uploads.";

        if (!onlineNow) {
          blockedReason = "offline";
          message =
            totalActionable > 0
              ? `Browser is offline — ${totalActionable} pending upload(s) remain saved locally and will retry automatically when online.`
              : "Browser is offline — no pending uploads in queue.";
        } else if (outbox.authPausedCount > 0 || auth.needsReauth) {
          blockedReason = "auth_required";
          message =
            "Authentication expired or required — sign in again to upload paused snapshots.";
        } else if (actionableDeadLetter > 0) {
          message = outbox.lastErrorMessage
            ? `Retry did not complete: ${outbox.lastErrorMessage}`
            : `Retry deferred for ${actionableDeadLetter} upload(s); local snapshots remain preserved.`;
        } else if (totalActionable > 0) {
          message = outbox.lastErrorMessage
            ? `Retry did not complete: ${outbox.lastErrorMessage}`
            : `${totalActionable} queued upload(s) remaining.`;
        } else if (res.succeeded > 0) {
          message = `Retried and synced ${res.succeeded} queued upload(s). Queue is clear.`;
        } else if ((outbox.unrecoverableCount ?? 0) > 0) {
          message = `Queue reconciled (${outbox.unrecoverableCount} historical evicted item(s) archived).`;
        }

        return {
          protocolVersion: PROTOCOL_VERSION,
          ok: true,
          type: "relay:retry-outbox",
          data: {
            resetCount: res.resetCount,
            processed: res.processed,
            succeeded: res.succeeded,
            failed: totalActionable,
            outbox,
            storageUsage,
            blockedReason,
            message,
            networkSyncStatus,
          },
        };
      }

      if (msg.type === "relay:dismiss-recovery") {
        const updated = await localStore.updateRecoveryEventStatus(
          msg.eventId,
          "dismissed",
        );
        return {
          protocolVersion: PROTOCOL_VERSION,
          ok: true,
          type: "relay:dismiss-recovery",
          data: { dismissed: updated !== null },
        };
      }

      if (msg.type === "relay:preview-restore") {
        await localStore.initialize();
        let snapshot: Awaited<ReturnType<typeof localStore.getSnapshotById>>;
        try {
          snapshot = await localStore.getSnapshotById(msg.snapshotId);
        } catch (err) {
          return createErrorResponse(
            "RESTORE_FAILED",
            err instanceof Error
              ? err.message
              : "Failed to load requested snapshot from local storage",
          );
        }
        if (!snapshot) {
          return createErrorResponse(
            "RESTORE_FAILED",
            "Requested local snapshot was not found in local storage",
          );
        }
        let openTabUrls: string[] = [];
        if (msg.mode === "missing_tabs_only") {
          try {
            const liveTabs = await deps.browserApi.tabs.query({});
            openTabUrls = liveTabs
              .map((t) => t.url)
              .filter((u): u is string => typeof u === "string");
          } catch {
            openTabUrls = [];
          }
        }
        const preview = buildRestorePreview(snapshot, msg.mode, { openTabUrls });
        return {
          protocolVersion: PROTOCOL_VERSION,
          ok: true,
          type: "relay:preview-restore",
          data: { preview },
        };
      }

      if (msg.type === "relay:execute-restore") {
        if (!deps.browserRestoreApi) {
          return createErrorResponse(
            "RESTORE_FAILED",
            "Browser window restoration API is unavailable",
          );
        }
        const restoreRes = await executeSnapshotRestore(msg.request, {
          localStore,
          browserRestoreApi: deps.browserRestoreApi,
        });
        if (!restoreRes.ok) {
          return createErrorResponse("RESTORE_FAILED", restoreRes.message);
        }
        return {
          protocolVersion: PROTOCOL_VERSION,
          ok: true,
          type: "relay:execute-restore",
          data: { report: restoreRes.report },
        };
      }

      if (msg.type === "relay:auth-connect") {
        const res =
          msg.credentials.mode === "credentials"
            ? await authManager.connectWithCredentials(msg.credentials)
            : await authManager.connectWithToken(msg.credentials);
        if (!res.ok) {
          return createErrorResponse("AUTH_FAILED", res.message);
        }
        const boot = await deviceManager.ensureActiveIdentity({
          recoverRevoked: true,
          deviceLabel: msg.credentials.deviceLabel,
        });
        await reconcileCloudSyncAlarm();
        if (boot.ok && checkIsOnline()) {
          await coordinator.retryOutboxQueue().catch(() => {});
          const syncReport = await syncEngine
            .runFullSync({
              currentDeviceId: boot.deviceId,
              workspaceId: boot.workspaceId ?? undefined,
            })
            .catch(() => null);
          if (syncReport?.ok) {
            await coordinator.markCloudSyncHealthy(syncReport.syncedAt).catch(() => {});
          }
          cachedRemoteSnapshots = await refreshRemoteSnapshotsCache();
          await deviceManager.listDevices().catch(() => {});
        }
        return {
          protocolVersion: PROTOCOL_VERSION,
          ok: true,
          type: "relay:auth-connect",
          data: {
            auth: res.status,
            deviceRegistered: boot.ok,
            deviceMessage: boot.message,
          },
        };
      }

      if (msg.type === "relay:auth-disconnect") {
        const auth = await authManager.disconnect();
        await clearRemoteSnapshotsCache();
        await reconcileCloudSyncAlarm();
        return {
          protocolVersion: PROTOCOL_VERSION,
          ok: true,
          type: "relay:auth-disconnect",
          data: { auth },
        };
      }

      if (msg.type === "relay:sync-now") {
        const ensured = await deviceManager.ensureActiveIdentity({ recoverRevoked: true });
        const updatedIdentity = ensured.identity;
        const report = await syncEngine.runFullSync({
          currentDeviceId: updatedIdentity.registeredDeviceId,
          workspaceId: updatedIdentity.workspaceId ?? undefined,
        });
        if (report.ok) {
          await coordinator.markCloudSyncHealthy(report.syncedAt).catch(() => {});
        }
        cachedRemoteSnapshots = await refreshRemoteSnapshotsCache();
        await deviceManager.listDevices().catch(() => { });
        return {
          protocolVersion: PROTOCOL_VERSION,
          ok: true,
          type: "relay:sync-now",
          data: { report },
        };
      }

      if (msg.type === "relay:notify-remote-update") {
        void (async () => {
          const authNow = await authManager.getStatus().catch(() => null);
          if (!authNow?.authenticated || authNow.needsReauth || !checkIsOnline()) {
            return;
          }
          const ensured = await deviceManager
            .ensureActiveIdentity({ recoverRevoked: true })
            .catch(() => null);
          const syncReport = await syncEngine
            .runFullSync({
              currentDeviceId: ensured?.deviceId ?? null,
              workspaceId: ensured?.workspaceId ?? undefined,
            })
            .catch(() => null);
          if (syncReport?.ok) {
            await coordinator.markCloudSyncHealthy(syncReport.syncedAt).catch(() => {});
          }
          cachedRemoteSnapshots = await refreshRemoteSnapshotsCache();
          await deviceManager.listDevices().catch(() => {});
        })();
        return {
          protocolVersion: PROTOCOL_VERSION,
          ok: true,
          type: "relay:notify-remote-update",
          data: { scheduled: true },
        };
      }

      if (msg.type === "relay:device-list") {
        const list = await deviceManager.listDevices();
        cachedRemoteSnapshots = await refreshRemoteSnapshotsCache();
        return {
          protocolVersion: PROTOCOL_VERSION,
          ok: true,
          type: "relay:device-list",
          data: { devices: list.devices },
        };
      }

      if (msg.type === "relay:device-rename") {
        const renamed = await deviceManager.renameDevice(
          msg.deviceId,
          msg.deviceLabel,
        );
        if (!renamed.ok) {
          return createErrorResponse("SYNC_FAILED", renamed.message);
        }
        const list = await deviceManager.listDevices();
        return {
          protocolVersion: PROTOCOL_VERSION,
          ok: true,
          type: "relay:device-rename",
          data: { deviceLabel: renamed.deviceLabel, devices: list.devices },
        };
      }

      if (msg.type === "relay:device-revoke") {
        const revoked = await deviceManager.revokeDevice(msg.deviceId);
        if (!revoked.ok) {
          return createErrorResponse("SYNC_FAILED", revoked.message);
        }
        const list = await deviceManager.listDevices();
        await reconcileCloudSyncAlarm();
        return {
          protocolVersion: PROTOCOL_VERSION,
          ok: true,
          type: "relay:device-revoke",
          data: { revoked: true, devices: list.devices },
        };
      }

      if (msg.type === "relay:device-rotate") {
        const rotated = await deviceManager.rotateRevokedIdentity(msg.deviceLabel);
        const boot = await deviceManager.bootstrapAndRegister({
          deviceLabel: msg.deviceLabel,
        });
        await reconcileCloudSyncAlarm();
        return {
          protocolVersion: PROTOCOL_VERSION,
          ok: true,
          type: "relay:device-rotate",
          data: { identity: boot.ok ? boot.identity : rotated },
        };
      }

      if (msg.type === "relay:cross-device-preview") {
        let target = cachedRemoteSnapshots.find(
          (s) => s.id === msg.remoteSnapshotId,
        );
        if (!target) {
          cachedRemoteSnapshots = await refreshRemoteSnapshotsCache();
          target = cachedRemoteSnapshots.find(
            (s) => s.id === msg.remoteSnapshotId,
          );
        }
        if (!target) {
          return createErrorResponse(
            "RESTORE_FAILED",
            "Remote snapshot metadata is unavailable or inaccessible",
          );
        }
        const prepared = await deviceManager.prepareCrossDeviceRestorePreview(
          target,
          msg.mode,
        );
        if (!prepared.ok) {
          return createErrorResponse("RESTORE_FAILED", prepared.message);
        }
        return {
          protocolVersion: PROTOCOL_VERSION,
          ok: true,
          type: "relay:cross-device-preview",
          data: {
            preview: prepared.preview,
            localSnapshotId: prepared.localSnapshotId,
            imported: prepared.imported,
          },
        };
      }

      if (msg.type === "relay:conflict-resolve") {
        const outcome = await conflictService.resolveConflict(msg.request);
        if (!outcome.ok) {
          return createErrorResponse("CONFLICT_ERROR", outcome.message);
        }
        return {
          protocolVersion: PROTOCOL_VERSION,
          ok: true,
          type: "relay:conflict-resolve",
          data: outcome,
        };
      }

      if (msg.type === "relay:get-tab-history") {
        await coordinator.initialize();
        await localStore.initialize();
        const summary = await tabHistoryTracker.getSummary(msg.limit ?? 50);
        return {
          protocolVersion: PROTOCOL_VERSION,
          ok: true,
          type: "relay:get-tab-history",
          data: summary,
        };
      }

      if (msg.type === "relay:clear-tab-history") {
        await tabHistoryTracker.clearHistory();
        return {
          protocolVersion: PROTOCOL_VERSION,
          ok: true,
          type: "relay:clear-tab-history",
          data: { cleared: true },
        };
      }

      if (msg.type === "relay:delete-tab-history-domain") {
        const deletedCount = await tabHistoryTracker.deleteDomain(msg.domain);
        return {
          protocolVersion: PROTOCOL_VERSION,
          ok: true,
          type: "relay:delete-tab-history-domain",
          data: { deletedCount, domain: msg.domain },
        };
      }

      // Manual browser capture ("relay:capture-browser-state" or "relay:capture-metadata")
      const captureAuth = await authManager.getStatus().catch(() => null);
      if (captureAuth?.authenticated && !captureAuth.needsReauth && checkIsOnline()) {
        await deviceManager.ensureActiveIdentity({ recoverRevoked: true }).catch(() => null);
      }
      const result = await coordinator.triggerManualCapture();
      if (!result.capture) {
        return createErrorResponse("CAPTURE_FAILED", result.message);
      }

      if (result.status === "cloud_preserved") {
        await deviceManager
          .sendHeartbeat({ minIntervalMs: 0, syncStatus: "synced" })
          .catch(() => {});
        await refreshRemoteSnapshotsCache();
      }

      return {
        protocolVersion: PROTOCOL_VERSION,
        ok: true,
        type: msg.type,
        data: {
          capture: result.capture,
          status: result.status,
          cloudOutcome: result.cloudOutcome,
          snapshotId: result.snapshotId,
          localSnapshotId: result.localSnapshotId,
          message: result.message,
          preservation: result.state,
        },
      };
    } catch {
      return createErrorResponse(
        msg.type === "relay:capture-metadata" ||
          msg.type === "relay:capture-browser-state"
          ? "CAPTURE_FAILED"
          : msg.type === "relay:preview-restore" ||
            msg.type === "relay:execute-restore" ||
            msg.type === "relay:cross-device-preview"
            ? "RESTORE_FAILED"
            : "INTERNAL_ERROR",
        "RELAY service worker operation failed",
      );
    }
  }

  async function handleAlarmName(alarmName: string): Promise<void> {
    if (alarmName === RELAY_HEARTBEAT_ALARM_NAME) {
      const pres = await coordinator.getState();
      if (pres.settings.deviceMonitoringEnabled) {
        const hb = await deviceManager.sendHeartbeat();
        if (!hb.ok && hb.status === "revoked") {
          await deviceManager
            .ensureActiveIdentity({ recoverRevoked: true })
            .catch(() => null);
        }
      }
      return;
    }
    if (alarmName === RELAY_CLOUD_SYNC_ALARM_NAME) {
      const alarmAuth = await authManager.getStatus().catch(() => null);
      const ensured =
        alarmAuth?.authenticated && !alarmAuth.needsReauth && checkIsOnline()
          ? await deviceManager
              .ensureActiveIdentity({ recoverRevoked: true })
              .catch(() => null)
          : null;
      const identity = ensured?.identity ?? (await deviceManager.getOrCreateIdentity());
      if (identity.status === "active") {
        const syncReport = await syncEngine.runFullSync({
          currentDeviceId: identity.registeredDeviceId,
          workspaceId: identity.workspaceId ?? undefined,
        });
        if (syncReport.ok) {
          await coordinator.markCloudSyncHealthy(syncReport.syncedAt).catch(() => {});
        }
        cachedRemoteSnapshots = await refreshRemoteSnapshotsCache();
        const pres = await coordinator.getState();
        if (pres.settings.deviceMonitoringEnabled) {
          await deviceManager.sendHeartbeat();
        }
      }
      return;
    }
    await coordinator.handleAlarm(alarmName);
    if (alarmName === RELAY_OUTBOX_ALARM_NAME && checkIsOnline()) {
      const authStatus = await authManager.getStatus().catch(() => null);
      if (authStatus?.authenticated) {
        cachedRemoteSnapshots = await refreshRemoteSnapshotsCache();
      }
    }
  }

  async function handleOnlineReconnect(): Promise<void> {
    const authOnReconnect = await authManager.getStatus().catch(() => null);
    if (authOnReconnect?.authenticated && !authOnReconnect.needsReauth) {
      await deviceManager
        .ensureActiveIdentity({ recoverRevoked: true })
        .catch(() => null);
    }
    await coordinator.retryOutboxQueue();
    const identity = await deviceManager.getOrCreateIdentity();
    if (identity.status === "active") {
      const syncReport = await syncEngine.runFullSync({
        currentDeviceId: identity.registeredDeviceId,
        workspaceId: identity.workspaceId ?? undefined,
      });
      if (syncReport.ok) {
        await coordinator.markCloudSyncHealthy(syncReport.syncedAt).catch(() => {});
      }
      await refreshRemoteSnapshotsCache();
      const pres = await coordinator.getState();
      if (pres.settings.deviceMonitoringEnabled) {
        await deviceManager.sendHeartbeat({ minIntervalMs: 0 });
      }
    } else {
      await refreshRemoteSnapshotsCache();
    }
  }

  return {
    coordinator,
    localStore,
    authManager,
    deviceManager,
    syncEngine,
    conflictService,
    tabHistoryTracker,
    ensureInitialized,
    processMessage,
    handleAlarmName,
    handleOnlineReconnect,
    outboxAlarmName: RELAY_OUTBOX_ALARM_NAME,
    cloudSyncAlarmName: RELAY_CLOUD_SYNC_ALARM_NAME,
  };
}

export function registerServiceWorkerListeners(): void {
  if (typeof chrome === "undefined" || !chrome.runtime) {
    return;
  }

  const handlers = createServiceWorkerHandlers({
    browserApi: chrome,
    browserRestoreApi: chrome,
    sessionsApi: chrome.sessions,
    storage: chrome.storage.local,
    alarms: chrome.alarms,
    ownExtensionId: chrome.runtime.id,
  });

  chrome.runtime.onInstalled.addListener(() => {
    void handlers.ensureInitialized(false);
  });

  chrome.runtime.onStartup.addListener(() => {
    const startupMarker = `boot-${Date.now()}`;
    void handlers.ensureInitialized(true, startupMarker).then(() => {
      void handlers.coordinator.handleBrowserEvent("startup");
    });
  });

  if (typeof globalThis.addEventListener === "function") {
    globalThis.addEventListener("online", () => {
      void handlers.handleOnlineReconnect();
    });
  }

  if (chrome.alarms?.onAlarm) {
    chrome.alarms.onAlarm.addListener((alarm) => {
      void handlers.handleAlarmName(alarm.name);
    });
  }

  if (chrome.windows) {
    chrome.windows.onCreated?.addListener(() => {
      void handlers.coordinator.handleBrowserEvent("window_created");
    });
    chrome.windows.onRemoved?.addListener(() => {
      void handlers.coordinator.handleBrowserEvent("window_removed");
    });
    chrome.windows.onFocusChanged?.addListener((windowId) => {
      if (windowId !== chrome.windows.WINDOW_ID_NONE) {
        void handlers.coordinator.handleBrowserEvent("window_focus_changed");
      }
    });
  }

  if (chrome.tabs) {
    chrome.tabs.onCreated?.addListener((tab) => {
      void handlers.coordinator.handleBrowserEvent("tab_created");
      void handlers.tabHistoryTracker.recordTabEvent({
        source: "created",
        tabId: tab.id,
        url: tab.url,
        pendingUrl: tab.pendingUrl,
        status: tab.status,
        title: tab.title,
        incognito: tab.incognito,
      });
    });
    chrome.tabs.onRemoved?.addListener((tabId) => {
      handlers.tabHistoryTracker.handleTabRemoved(tabId);
      void handlers.coordinator.handleBrowserEvent("tab_removed");
    });
    chrome.tabs.onActivated?.addListener(() => {
      void handlers.coordinator.handleBrowserEvent("tab_activated");
    });
    chrome.tabs.onUpdated?.addListener((tabId, changeInfo, tab) => {
      if (
        changeInfo.status === "complete" ||
        typeof changeInfo.url === "string"
      ) {
        void handlers.tabHistoryTracker.recordTabEvent({
          source: "updated",
          tabId,
          changeUrl: changeInfo.url,
          url: tab.url,
          pendingUrl: tab.pendingUrl,
          status: changeInfo.status,
          title: tab.title,
          incognito: tab.incognito,
        });
      }
      if (
        changeInfo.status === "complete" ||
        typeof changeInfo.url === "string" ||
        typeof changeInfo.pinned === "boolean"
      ) {
        void handlers.coordinator.handleBrowserEvent("tab_updated");
      }
    });
  }

  chrome.runtime.onMessage.addListener(
    (message: unknown, sender, sendResponse) => {
      void handlers
        .processMessage(message, "internal", sender)
        .then(
          (response) => {
            sendResponse(response);
          },
          () => {
            sendResponse(
              createErrorResponse(
                "INTERNAL_ERROR",
                "RELAY service worker message handler failed",
              ),
            );
          },
        );
      return true;
    },
  );

  chrome.runtime.onMessageExternal.addListener(
    (message: unknown, sender, sendResponse) => {
      void handlers
        .processMessage(message, "external", sender)
        .then(
          (response) => {
            sendResponse(response);
          },
          () => {
            sendResponse(
              createErrorResponse(
                "INTERNAL_ERROR",
                "RELAY service worker message handler failed",
              ),
            );
          },
        );
      return true;
    },
  );
}

registerServiceWorkerListeners();
