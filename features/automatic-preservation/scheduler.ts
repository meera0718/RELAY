import {
  captureBrowserState,
  type BrowserCaptureApi,
  type BrowserStateCaptureResult,
} from "../browser-capture/index.js";
import type { LocalPersistenceStore } from "../local-persistence/repository.js";
import { LocalPersistenceError } from "../local-persistence/types.js";
import {
  serializeBackendPayloadDeterministically,
  serializeCapturedState,
  type CanonicalTrigger,
} from "../state-serialization/index.js";
import {
  DEFAULT_AUTO_PRESERVATION_SETTINGS,
  DEFAULT_CLOUD_TARGET_SETTINGS,
  validateAutoPreservationSettings,
  validateCloudTargetSettings,
  type AutoEventTrigger,
  type AutoPreservationSettings,
  type CloudTargetSettings,
} from "./config.js";
import type {
  CloudPreservationOutcome,
  NetworkSyncStatusInfo,
  PreservationExecutionResult,
  PreservationRuntimeState,
} from "./types.js";

export const RELAY_PERIODIC_ALARM_NAME = "relay-periodic-snapshot-preservation";
export const RELAY_OUTBOX_ALARM_NAME = "relay-outbox-retry";
export const PRESERVATION_STATE_STORAGE_KEY = "relayPreservationState";
const ONE_HOUR_MS = 60 * 60 * 1000;
const DEFAULT_UPLOAD_TIMEOUT_MS = 10_000;

export interface PreservationStorageLike {
  get(keys: string | string[]): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
}

export interface AlarmsApiLike {
  create(
    name: string,
    alarmInfo: { delayInMinutes?: number; periodInMinutes?: number },
  ): Promise<void> | void;
  clear(name: string): Promise<boolean> | boolean;
  get(
    name: string,
  ): Promise<
    { name: string; periodInMinutes?: number; scheduledTime: number } | undefined
  >;
}

export interface PreservationCoordinatorDeps {
  browserApi: BrowserCaptureApi;
  storage: PreservationStorageLike;
  localStore?: LocalPersistenceStore;
  alarms?: AlarmsApiLike;
  fetchFn?: typeof fetch;
  getAccessToken?: () => Promise<string | null>;
  refreshAccessToken?: () => Promise<string | null>;
  getApiBaseUrl?: () => Promise<string | null>;
  onUploadConflict?: (info: {
    localSnapshotId: string;
    sessionId: string;
    idempotencyKey: string;
    reason: string;
  }) => Promise<void>;
  onDeviceRevoked?: () => Promise<void>;
  onRecoverRevokedDevice?: () => Promise<{
    sessionId: string;
    apiBaseUrl?: string;
  } | null>;
  isOnline?: () => boolean;
  nowMs?: () => number;
  setTimeoutFn?: typeof setTimeout;
  clearTimeoutFn?: typeof clearTimeout;
  uploadTimeoutMs?: number;
}

function createInitialState(): PreservationRuntimeState {
  return {
    lastCaptureAt: null,
    lastCaptureTrigger: null,
    lastCaptureStatus: "idle",
    lastCaptureMessage: "No capture executed yet.",
    lastCapturedWindowCount: 0,
    lastCapturedTabCount: 0,
    lastOmittedTabCount: 0,
    lastRedactedUrlCount: 0,
    lastCaptureDiagnostics: null,
    lastStateFingerprint: null,
    lastPreservationAttemptAt: null,
    lastSuccessfulCloudSyncAt: null,
    lastSnapshotId: null,
    lastLocalSnapshotId: null,
    cloudOutcome: "not_attempted",
    nextScheduledAlarmAt: null,
    recentAutoTimestamps: [],
    settings: {
      ...DEFAULT_AUTO_PRESERVATION_SETTINGS,
      enabledEventTriggers: [
        ...DEFAULT_AUTO_PRESERVATION_SETTINGS.enabledEventTriggers,
      ],
    },
    cloudTarget: { ...DEFAULT_CLOUD_TARGET_SETTINGS },
  };
}

function hydrateStoredState(
  raw: unknown,
  nowMs: number,
): PreservationRuntimeState {
  const base = createInitialState();
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return base;
  }

  const obj = raw as Record<string, unknown>;
  const settingsCheck = validateAutoPreservationSettings(obj["settings"]);
  const cloudCheck = validateCloudTargetSettings(obj["cloudTarget"]);

  const recentAutoTimestamps = Array.isArray(obj["recentAutoTimestamps"])
    ? obj["recentAutoTimestamps"]
      .filter(
        (ts): ts is number =>
          typeof ts === "number" &&
          Number.isFinite(ts) &&
          nowMs - ts < ONE_HOUR_MS,
      )
      .slice(-120)
    : [];

  return {
    lastCaptureAt:
      typeof obj["lastCaptureAt"] === "string" ? obj["lastCaptureAt"] : null,
    lastCaptureTrigger:
      typeof obj["lastCaptureTrigger"] === "string"
        ? (obj["lastCaptureTrigger"] as CanonicalTrigger)
        : null,
    lastCaptureStatus:
      typeof obj["lastCaptureStatus"] === "string"
        ? (obj["lastCaptureStatus"] as PreservationRuntimeState["lastCaptureStatus"])
        : "idle",
    lastCaptureMessage:
      typeof obj["lastCaptureMessage"] === "string"
        ? obj["lastCaptureMessage"]
        : base.lastCaptureMessage,
    lastCapturedWindowCount:
      typeof obj["lastCapturedWindowCount"] === "number"
        ? obj["lastCapturedWindowCount"]
        : 0,
    lastCapturedTabCount:
      typeof obj["lastCapturedTabCount"] === "number"
        ? obj["lastCapturedTabCount"]
        : 0,
    lastOmittedTabCount:
      typeof obj["lastOmittedTabCount"] === "number"
        ? obj["lastOmittedTabCount"]
        : 0,
    lastRedactedUrlCount:
      typeof obj["lastRedactedUrlCount"] === "number"
        ? obj["lastRedactedUrlCount"]
        : 0,
    lastCaptureDiagnostics:
      typeof obj["lastCaptureDiagnostics"] === "object" &&
      obj["lastCaptureDiagnostics"] !== null &&
      !Array.isArray(obj["lastCaptureDiagnostics"])
        ? (obj["lastCaptureDiagnostics"] as PreservationRuntimeState["lastCaptureDiagnostics"])
        : null,
    lastStateFingerprint:
      typeof obj["lastStateFingerprint"] === "string"
        ? obj["lastStateFingerprint"]
        : null,
    lastPreservationAttemptAt:
      typeof obj["lastPreservationAttemptAt"] === "string"
        ? obj["lastPreservationAttemptAt"]
        : null,
    lastSuccessfulCloudSyncAt:
      typeof obj["lastSuccessfulCloudSyncAt"] === "string"
        ? obj["lastSuccessfulCloudSyncAt"]
        : null,
    lastSnapshotId:
      typeof obj["lastSnapshotId"] === "string" ? obj["lastSnapshotId"] : null,
    lastLocalSnapshotId:
      typeof obj["lastLocalSnapshotId"] === "string"
        ? obj["lastLocalSnapshotId"]
        : null,
    cloudOutcome:
      typeof obj["cloudOutcome"] === "string"
        ? (obj["cloudOutcome"] as CloudPreservationOutcome)
        : "not_attempted",
    nextScheduledAlarmAt:
      typeof obj["nextScheduledAlarmAt"] === "string"
        ? obj["nextScheduledAlarmAt"]
        : null,
    recentAutoTimestamps,
    settings: settingsCheck.valid ? settingsCheck.settings : base.settings,
    cloudTarget: cloudCheck.valid ? cloudCheck.target : base.cloudTarget,
  };
}

function mapHttpStatusToCloudOutcome(
  status: number,
  errorCode: string | undefined,
): CloudPreservationOutcome {
  if (status === 401) {
    return "unauthorized";
  }
  if (status === 403) {
    return errorCode === "DEVICE_REVOKED" ? "device_revoked" : "forbidden";
  }
  if (status === 409) {
    return "conflict";
  }
  if (status === 413) {
    return "payload_too_large";
  }
  if (status === 429) {
    return "rate_limited";
  }
  if (status === 503) {
    return errorCode === "STORAGE_UNAVAILABLE"
      ? "storage_unavailable"
      : "backend_unavailable";
  }
  return "error";
}

function isNonRetryableOutcome(outcome: CloudPreservationOutcome): boolean {
  return (
    outcome === "payload_too_large" ||
    outcome === "forbidden" ||
    outcome === "device_revoked" ||
    outcome === "conflict"
  );
}

export function createPreservationCoordinator(
  deps: PreservationCoordinatorDeps,
) {
  const getNowMs = deps.nowMs ?? (() => Date.now());
  const scheduleTimeout = deps.setTimeoutFn ?? setTimeout;
  const cancelTimeout = deps.clearTimeoutFn ?? clearTimeout;
  const checkOnline =
    deps.isOnline ??
    (() =>
      typeof globalThis.navigator !== "undefined"
        ? globalThis.navigator.onLine !== false
        : true);
  const uploadTimeoutMs = deps.uploadTimeoutMs ?? DEFAULT_UPLOAD_TIMEOUT_MS;

  let activeCycle: Promise<PreservationExecutionResult> | null = null;
  let activeOutboxDrain: Promise<{
    processed: number;
    succeeded: number;
    failed: number;
  }> | null = null;
  let activeRetryPromise: Promise<{
    resetCount: number;
    processed: number;
    succeeded: number;
    failed: number;
  }> | null = null;
  let debounceTimer: ReturnType<typeof setTimeout> | null = null;
  let pendingDebouncedTrigger: CanonicalTrigger | null = null;
  let pendingTrailingTrigger: CanonicalTrigger | null = null;

  async function loadState(): Promise<PreservationRuntimeState> {
    const raw = await deps.storage.get(PRESERVATION_STATE_STORAGE_KEY);
    return hydrateStoredState(
      raw[PRESERVATION_STATE_STORAGE_KEY],
      getNowMs(),
    );
  }

  async function saveState(state: PreservationRuntimeState): Promise<void> {
    await deps.storage.set({ [PRESERVATION_STATE_STORAGE_KEY]: state });
  }

  async function scheduleOutboxAlarmIfNeeded(): Promise<void> {
    if (!deps.alarms || !deps.localStore) {
      return;
    }
    try {
      const items = await deps.localStore.listOutboxItems();
      const nextRetryMs = items
        .filter(
          (i) => i.status === "pending" || i.status === "retry_scheduled",
        )
        .map((i) => Date.parse(i.nextRetryAt))
        .filter((ts) => Number.isFinite(ts))
        .sort((a, b) => a - b)[0];

      if (nextRetryMs === undefined) {
        await deps.alarms.clear(RELAY_OUTBOX_ALARM_NAME);
        return;
      }

      const delayMs = Math.max(60_000, nextRetryMs - getNowMs());
      await deps.alarms.create(RELAY_OUTBOX_ALARM_NAME, {
        delayInMinutes: Math.max(1, Math.ceil(delayMs / 60_000)),
      });
    } catch {
      // Ignore storage/alarm errors safely; next startup reconciles queue.
    }
  }

  async function reconcilePeriodicAlarm(
    state: PreservationRuntimeState,
  ): Promise<PreservationRuntimeState> {
    if (!deps.alarms) {
      return state;
    }

    if (!state.settings.periodicEnabled) {
      await deps.alarms.clear(RELAY_PERIODIC_ALARM_NAME);
      const clearedState: PreservationRuntimeState = {
        ...state,
        nextScheduledAlarmAt: null,
      };
      await saveState(clearedState);
      return clearedState;
    }

    const existingAlarm = await deps.alarms.get(RELAY_PERIODIC_ALARM_NAME);
    if (
      !existingAlarm ||
      existingAlarm.periodInMinutes !== state.settings.periodicIntervalMinutes
    ) {
      await deps.alarms.create(RELAY_PERIODIC_ALARM_NAME, {
        delayInMinutes: state.settings.periodicIntervalMinutes,
        periodInMinutes: state.settings.periodicIntervalMinutes,
      });
    }

    const activeAlarm = await deps.alarms.get(RELAY_PERIODIC_ALARM_NAME);
    const nextScheduledAlarmAt = activeAlarm
      ? new Date(activeAlarm.scheduledTime).toISOString()
      : new Date(
        getNowMs() + state.settings.periodicIntervalMinutes * 60_000,
      ).toISOString();

    const updatedState: PreservationRuntimeState = {
      ...state,
      nextScheduledAlarmAt,
    };
    await saveState(updatedState);
    return updatedState;
  }

  async function submitSnapshotPayload(input: {
    apiBaseUrl: string;
    sessionId: string;
    idempotencyKey: string;
    payloadJson: string;
    accessToken: string;
  }): Promise<
    | { ok: true; snapshotId: string }
    | { ok: false; outcome: CloudPreservationOutcome; message: string }
  > {
    const fetcher = deps.fetchFn ?? globalThis.fetch;
    const endpoint = `${input.apiBaseUrl}/api/v1/sessions/${input.sessionId}/snapshots`;
    const abortController = new AbortController();
    const timeoutHandle = scheduleTimeout(() => {
      abortController.abort();
    }, uploadTimeoutMs);

    try {
      const response = await fetcher(endpoint, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${input.accessToken}`,
          "Idempotency-Key": input.idempotencyKey,
        },
        body: input.payloadJson,
        signal: abortController.signal,
      });

      if (response.status === 200 || response.status === 201) {
        const parsed = (await response.json()) as {
          data?: { id?: unknown; syncStatus?: unknown };
        };
        const createdId =
          typeof parsed.data?.id === "string" ? parsed.data.id : null;
        if (!createdId) {
          return {
            ok: false,
            outcome: "error",
            message:
              "Backend returned unexpected response without snapshot ID",
          };
        }
        if (parsed.data?.syncStatus === "failed") {
          return {
            ok: false,
            outcome: "storage_unavailable",
            message:
              "Cloud snapshot metadata did not confirm storage verification",
          };
        }
        return { ok: true, snapshotId: createdId };
      }

      let errorCode: string | undefined;
      try {
        const errBody = (await response.json()) as {
          error?: { code?: unknown };
        };
        if (typeof errBody.error?.code === "string") {
          errorCode = errBody.error.code;
        }
      } catch {
        errorCode = undefined;
      }

      const outcome = mapHttpStatusToCloudOutcome(response.status, errorCode);
      return {
        ok: false,
        outcome,
        message: `Cloud snapshot submission failed (${outcome})`,
      };
    } catch (fetchErr) {
      const isTimeout =
        fetchErr instanceof Error && fetchErr.name === "AbortError";
      const outcome: CloudPreservationOutcome = isTimeout
        ? "timeout"
        : "offline";
      return {
        ok: false,
        outcome,
        message: isTimeout
          ? "Cloud snapshot upload timed out"
          : "Network unavailable during cloud snapshot upload",
      };
    } finally {
      cancelTimeout(timeoutHandle);
    }
  }

  async function drainOutboxQueue(): Promise<{
    processed: number;
    succeeded: number;
    failed: number;
  }> {
    if (!deps.localStore) {
      return { processed: 0, succeeded: 0, failed: 0 };
    }

    const nowMs = getNowMs();
    const nowIso = new Date(nowMs).toISOString();
    const dueItems = await deps.localStore.getDueOutboxItems(nowIso);
    if (dueItems.length === 0) {
      await scheduleOutboxAlarmIfNeeded();
      return { processed: 0, succeeded: 0, failed: 0 };
    }

    if (!checkOnline()) {
      await scheduleOutboxAlarmIfNeeded();
      return { processed: 0, succeeded: 0, failed: dueItems.length };
    }

    const accessToken = deps.getAccessToken
      ? await deps.getAccessToken()
      : null;
    if (!accessToken || !accessToken.trim()) {
      for (const item of dueItems) {
        await deps.localStore.recordOutboxAttemptResult({
          queueId: item.queueId,
          outcome: "auth_paused",
          errorCategory: "auth_required",
          errorMessage: "Authentication required for cloud sync",
          nowMs,
        });
      }
      await scheduleOutboxAlarmIfNeeded();
      return { processed: 0, succeeded: 0, failed: dueItems.length };
    }

    let processed = 0;
    let succeeded = 0;
    let failed = 0;

    for (const item of dueItems) {
      processed += 1;
      await deps.localStore.markOutboxInFlight(item.queueId, nowIso);

      let snapshotRecord = null;
      let integrityFailed = false;
      try {
        snapshotRecord = await deps.localStore.getSnapshotById(item.snapshotId);
      } catch (err) {
        if (err instanceof LocalPersistenceError && err.code === "INTEGRITY_ERROR") {
          integrityFailed = true;
        }
        snapshotRecord = null;
      }

      if (!snapshotRecord && !integrityFailed) {
        try {
          snapshotRecord = await deps.localStore.findSnapshotByIdempotencyKey(
            item.idempotencyKey,
          );
        } catch (err) {
          if (err instanceof LocalPersistenceError && err.code === "INTEGRITY_ERROR") {
            integrityFailed = true;
          }
          snapshotRecord = null;
        }
      }

      if (!snapshotRecord) {
        await deps.localStore.recordOutboxAttemptResult({
          queueId: item.queueId,
          outcome: "dead_letter",
          errorCategory: integrityFailed ? "integrity_error" : "local_snapshot_missing",
          errorMessage: integrityFailed
            ? "Local snapshot failed integrity verification"
            : "Local snapshot no longer present in local storage",
          nowMs,
        });
        failed += 1;
        continue;
      }

      if (snapshotRecord.localStatus === "synced" && snapshotRecord.cloudSnapshotId) {
        await deps.localStore.recordOutboxAttemptResult({
          queueId: item.queueId,
          outcome: "completed",
          cloudSnapshotId: snapshotRecord.cloudSnapshotId,
          nowMs,
        });
        const currentState = await loadState();
        await saveState({
          ...currentState,
          lastSnapshotId: snapshotRecord.cloudSnapshotId,
          lastSuccessfulCloudSyncAt: currentState.lastSuccessfulCloudSyncAt ?? nowIso,
          cloudOutcome: "preserved",
          lastCaptureStatus: "cloud_preserved",
          lastCaptureMessage: "Queued snapshot confirmed synced to private cloud",
        });
        succeeded += 1;
        continue;
      }

      const payloadJson = serializeBackendPayloadDeterministically(
        snapshotRecord.backendPayload,
      );

      const activeApiBaseUrl = deps.getApiBaseUrl
        ? (await deps.getApiBaseUrl().catch(() => null))?.trim()
        : undefined;
      let configuredCloudUrl: string | undefined;
      if (!activeApiBaseUrl) {
        const currentState = await loadState();
        if (currentState.cloudTarget.enabled && currentState.cloudTarget.apiBaseUrl?.trim()) {
          configuredCloudUrl = currentState.cloudTarget.apiBaseUrl.trim();
        }
      }
      const targetApiBaseUrl = (
        activeApiBaseUrl ||
        configuredCloudUrl ||
        item.apiBaseUrl.trim()
      ).replace(/\/+$/, "");

      let submission = await submitSnapshotPayload({
        apiBaseUrl: targetApiBaseUrl,
        sessionId: item.sessionId,
        idempotencyKey: item.idempotencyKey,
        payloadJson,
        accessToken: accessToken.trim(),
      });

      if (!submission.ok && submission.outcome === "unauthorized" && deps.refreshAccessToken) {
        const refreshedToken = await deps.refreshAccessToken();
        if (refreshedToken && refreshedToken.trim()) {
          submission = await submitSnapshotPayload({
            apiBaseUrl: targetApiBaseUrl,
            sessionId: item.sessionId,
            idempotencyKey: item.idempotencyKey,
            payloadJson,
            accessToken: refreshedToken.trim(),
          });
        }
      }

      if (!submission.ok && submission.outcome === "device_revoked") {
        await deps.onDeviceRevoked?.();
        const recovered = deps.onRecoverRevokedDevice
          ? await deps.onRecoverRevokedDevice().catch(() => null)
          : null;
        if (recovered?.sessionId) {
          const recoveredApiBaseUrl = (
            recovered.apiBaseUrl?.trim() || targetApiBaseUrl
          ).replace(/\/+$/, "");
          const retryToken = deps.getAccessToken
            ? await deps.getAccessToken().catch(() => accessToken)
            : accessToken;
          if (retryToken && retryToken.trim()) {
            submission = await submitSnapshotPayload({
              apiBaseUrl: recoveredApiBaseUrl,
              sessionId: recovered.sessionId,
              idempotencyKey: item.idempotencyKey,
              payloadJson,
              accessToken: retryToken.trim(),
            });
          }
        }
      }

      if (submission.ok) {
        await deps.localStore.recordOutboxAttemptResult({
          queueId: item.queueId,
          outcome: "completed",
          cloudSnapshotId: submission.snapshotId,
          nowMs,
        });
        const currentState = await loadState();
        await saveState({
          ...currentState,
          lastSnapshotId: submission.snapshotId,
          lastSuccessfulCloudSyncAt: nowIso,
          cloudOutcome: "preserved",
          lastCaptureStatus: "cloud_preserved",
          lastCaptureMessage: "Queued snapshot synced to private cloud",
        });
        succeeded += 1;
      } else if (submission.outcome === "unauthorized") {
        await deps.localStore.recordOutboxAttemptResult({
          queueId: item.queueId,
          outcome: "auth_paused",
          errorCategory: submission.outcome,
          errorMessage: submission.message,
          nowMs,
        });
        failed += 1;
      } else if (submission.outcome === "device_revoked") {
        await deps.onDeviceRevoked?.();
        await deps.localStore.recordOutboxAttemptResult({
          queueId: item.queueId,
          outcome: "dead_letter",
          errorCategory: submission.outcome,
          errorMessage: submission.message,
          nowMs,
        });
        failed += 1;
      } else if (submission.outcome === "conflict") {
        await deps.onUploadConflict?.({
          localSnapshotId: item.snapshotId,
          sessionId: item.sessionId,
          idempotencyKey: item.idempotencyKey,
          reason: submission.message,
        });
        await deps.localStore.recordOutboxAttemptResult({
          queueId: item.queueId,
          outcome: "dead_letter",
          errorCategory: submission.outcome,
          errorMessage: submission.message,
          nowMs,
        });
        failed += 1;
      } else if (isNonRetryableOutcome(submission.outcome)) {
        await deps.localStore.recordOutboxAttemptResult({
          queueId: item.queueId,
          outcome: "dead_letter",
          errorCategory: submission.outcome,
          errorMessage: submission.message,
          nowMs,
        });
        failed += 1;
      } else {
        await deps.localStore.recordOutboxAttemptResult({
          queueId: item.queueId,
          outcome: "retry",
          errorCategory: submission.outcome,
          errorMessage: submission.message,
          nowMs,
        });
        failed += 1;
      }
    }

    await scheduleOutboxAlarmIfNeeded();
    return { processed, succeeded, failed };
  }

  async function processOutboxQueue(): Promise<{
    processed: number;
    succeeded: number;
    failed: number;
  }> {
    if (activeOutboxDrain !== null) {
      return activeOutboxDrain;
    }
    const promise = (async () => {
      try {
        return await drainOutboxQueue();
      } finally {
        activeOutboxDrain = null;
      }
    })();
    activeOutboxDrain = promise;
    return promise;
  }

  async function markRuntimeCaptureFlag(
    inProgress: boolean,
    nowIso: string,
    trigger: CanonicalTrigger | null,
    snapshotInfo?: {
      windowCount: number;
      tabCount: number;
      fingerprint: string;
      snapshotId: string;
    },
  ): Promise<void> {
    if (!deps.localStore) {
      return;
    }
    try {
      const existing = await deps.localStore.getRuntimeCheckpoint();
      await deps.localStore.saveRuntimeCheckpoint({
        key: "browser_state_checkpoint",
        lastHeartbeatAt: nowIso,
        lastCleanShutdown: false,
        captureInProgress: inProgress,
        lastCaptureTrigger: trigger ?? existing?.lastCaptureTrigger ?? null,
        lastKnownWindowCount:
          snapshotInfo?.windowCount ?? existing?.lastKnownWindowCount ?? 0,
        lastKnownTabCount:
          snapshotInfo?.tabCount ?? existing?.lastKnownTabCount ?? 0,
        lastKnownFingerprint:
          snapshotInfo?.fingerprint ?? existing?.lastKnownFingerprint ?? null,
        lastKnownSnapshotId:
          snapshotInfo?.snapshotId ?? existing?.lastKnownSnapshotId ?? null,
        lastStartupMarker: existing?.lastStartupMarker ?? null,
      });
    } catch {
      // Do not fail browser capture if IndexedDB checkpoint write is unavailable.
    }
  }

  async function executeSingleCycle(
    trigger: CanonicalTrigger,
  ): Promise<PreservationExecutionResult> {
    const currentNowMs = getNowMs();
    const nowIso = new Date(currentNowMs).toISOString();
    let state = await loadState();

    if (trigger !== "manual") {
      if (trigger === "periodic" && !state.settings.periodicEnabled) {
        return {
          trigger,
          status: state.lastCaptureStatus,
          cloudOutcome: state.cloudOutcome,
          message: "Periodic preservation is disabled",
          capture: null,
          snapshotId: null,
          localSnapshotId: null,
          state,
        };
      }

      if (
        trigger !== "periodic" &&
        (!state.settings.eventCaptureEnabled ||
          !state.settings.enabledEventTriggers.includes(
            trigger as AutoEventTrigger,
          ))
      ) {
        return {
          trigger,
          status: state.lastCaptureStatus,
          cloudOutcome: state.cloudOutcome,
          message: "Event-driven capture is disabled for trigger",
          capture: null,
          snapshotId: null,
          localSnapshotId: null,
          state,
        };
      }

      if (state.lastCaptureAt !== null) {
        const elapsedMs = currentNowMs - Date.parse(state.lastCaptureAt);
        if (elapsedMs >= 0 && elapsedMs < state.settings.minCaptureCooldownMs) {
          state = {
            ...state,
            lastPreservationAttemptAt: nowIso,
            lastCaptureMessage:
              "Skipped automatic capture within cooldown window",
          };
          await saveState(state);
          return {
            trigger,
            status: state.lastCaptureStatus,
            cloudOutcome: state.cloudOutcome,
            message: state.lastCaptureMessage,
            capture: null,
            snapshotId: null,
            localSnapshotId: null,
            state,
          };
        }
      }

      const recentInHour = state.recentAutoTimestamps.filter(
        (ts) => currentNowMs - ts < ONE_HOUR_MS,
      );
      if (recentInHour.length >= state.settings.maxAutoCapturesPerHour) {
        state = {
          ...state,
          lastPreservationAttemptAt: nowIso,
          recentAutoTimestamps: recentInHour,
          cloudOutcome: "rate_limited",
          lastCaptureMessage:
            "Automatic capture hourly protection limit reached",
        };
        await saveState(state);
        return {
          trigger,
          status: state.lastCaptureStatus,
          cloudOutcome: "rate_limited",
          message: state.lastCaptureMessage,
          capture: null,
          snapshotId: null,
          localSnapshotId: null,
          state,
        };
      }
    }

    await markRuntimeCaptureFlag(true, nowIso, trigger);

    const captureOutcome = await captureBrowserState(deps.browserApi, nowIso, {
      youtubeCaptureEnabled: state.settings.youtubeCaptureEnabled,
      excludedDomains: state.settings.excludedDomains,
    });
    if (!captureOutcome.ok) {
      await markRuntimeCaptureFlag(false, nowIso, trigger);
      state = {
        ...state,
        lastCaptureTrigger: trigger,
        lastCaptureStatus: "capture_failed",
        lastCaptureMessage: captureOutcome.message,
        lastPreservationAttemptAt: nowIso,
        cloudOutcome: "not_attempted",
      };
      await saveState(state);
      return {
        trigger,
        status: "capture_failed",
        cloudOutcome: "not_attempted",
        message: captureOutcome.message,
        capture: null,
        snapshotId: null,
        localSnapshotId: null,
        state,
      };
    }

    const capture: BrowserStateCaptureResult = captureOutcome.capture;
    const serializationOutcome = await serializeCapturedState(capture, {
      trigger,
      maxPayloadBytes: state.settings.maxPayloadBytes,
    });

    if (!serializationOutcome.ok) {
      await markRuntimeCaptureFlag(false, nowIso, trigger);
      state = {
        ...state,
        lastCaptureTrigger: trigger,
        lastCaptureStatus: "capture_failed",
        lastCaptureMessage: serializationOutcome.message,
        lastPreservationAttemptAt: nowIso,
        cloudOutcome:
          serializationOutcome.code === "PAYLOAD_TOO_LARGE"
            ? "payload_too_large"
            : "not_attempted",
      };
      await saveState(state);
      return {
        trigger,
        status: "capture_failed",
        cloudOutcome: state.cloudOutcome,
        message: serializationOutcome.message,
        capture,
        snapshotId: null,
        localSnapshotId: null,
        state,
      };
    }

    const { artifact } = serializationOutcome;

    if (
      trigger !== "manual" &&
      state.lastStateFingerprint !== null &&
      state.lastStateFingerprint === artifact.stateFingerprint &&
      state.lastCaptureStatus !== "cloud_failed" &&
      state.lastCaptureStatus !== "capture_failed"
    ) {
      await markRuntimeCaptureFlag(false, nowIso, trigger);
      state = {
        ...state,
        lastPreservationAttemptAt: nowIso,
        lastCaptureStatus: "duplicate_skipped",
        lastCaptureMessage: "Duplicate state suppressed; no browser changes",
      };
      await saveState(state);
      return {
        trigger,
        status: "duplicate_skipped",
        cloudOutcome: state.cloudOutcome,
        message: state.lastCaptureMessage,
        capture,
        snapshotId: state.lastSnapshotId,
        localSnapshotId: state.lastLocalSnapshotId,
        state,
      };
    }

    // Local-first durability: persist locally in IndexedDB BEFORE attempting cloud upload.
    let localSnapshotId: string | null = null;
    if (deps.localStore) {
      try {
        const persisted = await deps.localStore.saveSnapshotLocalFirst({
          artifact,
          sessionId: state.cloudTarget.sessionId,
          nowIso,
        });
        localSnapshotId = persisted.id;
        await markRuntimeCaptureFlag(false, nowIso, trigger, {
          windowCount: capture.windowCount,
          tabCount: capture.tabCount,
          fingerprint: artifact.stateFingerprint,
          snapshotId: persisted.id,
        });
      } catch (persistErr) {
        if (
          persistErr instanceof LocalPersistenceError &&
          persistErr.code === "DB_UNAVAILABLE"
        ) {
          localSnapshotId = null;
        } else {
          await markRuntimeCaptureFlag(false, nowIso, trigger);
          const persistMsg =
            persistErr instanceof Error
              ? persistErr.message
              : "Failed to persist snapshot locally";
          state = {
            ...state,
            lastCaptureTrigger: trigger,
            lastCaptureStatus: "capture_failed",
            lastCaptureMessage: persistMsg,
            lastPreservationAttemptAt: nowIso,
            cloudOutcome: "not_attempted",
          };
          await saveState(state);
          return {
            trigger,
            status: "capture_failed",
            cloudOutcome: "not_attempted",
            message: persistMsg,
            capture,
            snapshotId: null,
            localSnapshotId: null,
            state,
          };
        }
      }
    }

    const nextAutoTimestamps =
      trigger !== "manual"
        ? [
          ...state.recentAutoTimestamps.filter(
            (ts) => currentNowMs - ts < ONE_HOUR_MS,
          ),
          currentNowMs,
        ]
        : state.recentAutoTimestamps;

    state = {
      ...state,
      lastCaptureAt: nowIso,
      lastCaptureTrigger: trigger,
      lastCapturedWindowCount: capture.windowCount,
      lastCapturedTabCount: capture.tabCount,
      lastOmittedTabCount: capture.omittedTabCount,
      lastRedactedUrlCount: capture.redactedUrlCount,
      lastCaptureDiagnostics: capture.diagnostics ?? null,
      lastPreservationAttemptAt: nowIso,
      lastLocalSnapshotId: localSnapshotId,
      recentAutoTimestamps: nextAutoTimestamps,
    };

    if (!state.cloudTarget.enabled || state.cloudTarget.sessionId === null) {
      state = {
        ...state,
        lastCaptureStatus: "captured_local_only",
        cloudOutcome: "not_configured",
        lastStateFingerprint: artifact.stateFingerprint,
        lastCaptureMessage: localSnapshotId
          ? "Snapshot stored locally in IndexedDB; cloud preservation is not configured"
          : "Browser state captured locally; cloud preservation target is not configured",
      };
      await saveState(state);
      return {
        trigger,
        status: "captured_local_only",
        cloudOutcome: "not_configured",
        message: state.lastCaptureMessage,
        capture,
        snapshotId: null,
        localSnapshotId,
        state,
      };
    }

    let effectiveSessionId = state.cloudTarget.sessionId;
    const activeCaptureApiUrl = deps.getApiBaseUrl
      ? (await deps.getApiBaseUrl().catch(() => null))?.trim()
      : undefined;
    const apiBaseUrl = (
      activeCaptureApiUrl || state.cloudTarget.apiBaseUrl
    ).replace(/\/+$/, "");

    const enqueueAndRecordFailure = async (
      outcome: CloudPreservationOutcome,
      msg: string,
    ) => {
      if (deps.localStore && localSnapshotId !== null) {
        const queued = await deps.localStore.enqueueUpload({
          snapshotId: localSnapshotId,
          idempotencyKey: artifact.idempotencyKey,
          sessionId: effectiveSessionId,
          apiBaseUrl,
          nowIso,
        });
        await deps.localStore.recordOutboxAttemptResult({
          queueId: queued.queueId,
          outcome:
            outcome === "auth_required" || outcome === "unauthorized"
              ? "auth_paused"
              : isNonRetryableOutcome(outcome)
                ? "dead_letter"
                : "retry",
          errorCategory: outcome,
          errorMessage: msg,
          nowMs: currentNowMs,
        });
        await scheduleOutboxAlarmIfNeeded();
      }
    };

    if (!checkOnline()) {
      if (!state.settings.offlineAutoQueueEnabled) {
        const offlineLocalMsg =
          "Browser is offline; snapshot saved locally in IndexedDB (auto-queue disabled)";
        state = {
          ...state,
          lastCaptureStatus: "captured_local_only",
          cloudOutcome: "offline",
          lastStateFingerprint: artifact.stateFingerprint,
          lastCaptureMessage: offlineLocalMsg,
        };
        await saveState(state);
        return {
          trigger,
          status: "captured_local_only",
          cloudOutcome: "offline",
          message: offlineLocalMsg,
          capture,
          snapshotId: null,
          localSnapshotId,
          state,
        };
      }
      const offlineMsg =
        "Browser is offline; snapshot saved locally and queued for upload";
      await enqueueAndRecordFailure("offline", offlineMsg);
      state = {
        ...state,
        lastCaptureStatus: "cloud_failed",
        cloudOutcome: "offline",
        lastStateFingerprint: artifact.stateFingerprint,
        lastCaptureMessage: offlineMsg,
      };
      await saveState(state);
      return {
        trigger,
        status: "cloud_failed",
        cloudOutcome: "offline",
        message: offlineMsg,
        capture,
        snapshotId: null,
        localSnapshotId,
        state,
      };
    }

    const accessToken = deps.getAccessToken
      ? await deps.getAccessToken()
      : null;
    if (!accessToken || !accessToken.trim()) {
      const authMsg =
        "Snapshot saved locally; authentication required for cloud upload";
      await enqueueAndRecordFailure("auth_required", authMsg);
      state = {
        ...state,
        lastCaptureStatus: "cloud_failed",
        cloudOutcome: "auth_required",
        lastStateFingerprint: artifact.stateFingerprint,
        lastCaptureMessage: authMsg,
      };
      await saveState(state);
      return {
        trigger,
        status: "cloud_failed",
        cloudOutcome: "auth_required",
        message: authMsg,
        capture,
        snapshotId: null,
        localSnapshotId,
        state,
      };
    }

    let uploadRes = await submitSnapshotPayload({
      apiBaseUrl,
      sessionId: effectiveSessionId,
      idempotencyKey: artifact.idempotencyKey,
      payloadJson: artifact.backendPayloadJson,
      accessToken: accessToken.trim(),
    });

    if (!uploadRes.ok && uploadRes.outcome === "unauthorized" && deps.refreshAccessToken) {
      const refreshedToken = await deps.refreshAccessToken();
      if (refreshedToken && refreshedToken.trim()) {
        uploadRes = await submitSnapshotPayload({
          apiBaseUrl,
          sessionId: effectiveSessionId,
          idempotencyKey: artifact.idempotencyKey,
          payloadJson: artifact.backendPayloadJson,
          accessToken: refreshedToken.trim(),
        });
      }
    }

    if (!uploadRes.ok && uploadRes.outcome === "device_revoked") {
      await deps.onDeviceRevoked?.();
      const recovered = deps.onRecoverRevokedDevice
        ? await deps.onRecoverRevokedDevice().catch(() => null)
        : null;
      if (recovered?.sessionId) {
        effectiveSessionId = recovered.sessionId;
        const recoveredApiUrl = (
          recovered.apiBaseUrl?.trim() || apiBaseUrl
        ).replace(/\/+$/, "");
        const retryToken = deps.getAccessToken
          ? await deps.getAccessToken().catch(() => accessToken)
          : accessToken;
        if (retryToken && retryToken.trim()) {
          uploadRes = await submitSnapshotPayload({
            apiBaseUrl: recoveredApiUrl,
            sessionId: recovered.sessionId,
            idempotencyKey: artifact.idempotencyKey,
            payloadJson: artifact.backendPayloadJson,
            accessToken: retryToken.trim(),
          });
        }
      }
    } else if (!uploadRes.ok && uploadRes.outcome === "conflict" && localSnapshotId !== null) {
      await deps.onUploadConflict?.({
        localSnapshotId,
        sessionId: effectiveSessionId,
        idempotencyKey: artifact.idempotencyKey,
        reason: uploadRes.message,
      });
    }

    if (uploadRes.ok) {
      if (deps.localStore && localSnapshotId !== null) {
        await deps.localStore.updateSnapshotStatus(localSnapshotId, {
          localStatus: "synced",
          cloudSnapshotId: uploadRes.snapshotId,
          nowIso,
        });
      }
      state = {
        ...state,
        lastCaptureStatus: "cloud_preserved",
        cloudOutcome: "preserved",
        lastSuccessfulCloudSyncAt: nowIso,
        lastSnapshotId: uploadRes.snapshotId,
        lastStateFingerprint: artifact.stateFingerprint,
        lastCaptureMessage: "Snapshot captured locally and preserved in cloud",
      };
      await saveState(state);
      return {
        trigger,
        status: "cloud_preserved",
        cloudOutcome: "preserved",
        message: state.lastCaptureMessage,
        capture,
        snapshotId: uploadRes.snapshotId,
        localSnapshotId,
        state,
      };
    }

    await enqueueAndRecordFailure(uploadRes.outcome, uploadRes.message);
    state = {
      ...state,
      lastCaptureStatus: "cloud_failed",
      cloudOutcome: uploadRes.outcome,
      lastStateFingerprint: artifact.stateFingerprint,
      lastCaptureMessage: uploadRes.message,
    };
    await saveState(state);
    return {
      trigger,
      status: "cloud_failed",
      cloudOutcome: uploadRes.outcome,
      message: uploadRes.message,
      capture,
      snapshotId: null,
      localSnapshotId,
      state,
    };
  }

  async function runPreservationCycle(
    trigger: CanonicalTrigger,
  ): Promise<PreservationExecutionResult> {
    if (activeCycle !== null) {
      pendingTrailingTrigger = trigger;
      return activeCycle;
    }

    const cyclePromise = (async () => {
      try {
        return await executeSingleCycle(trigger);
      } finally {
        activeCycle = null;
        const followUp = pendingTrailingTrigger;
        pendingTrailingTrigger = null;
        if (followUp !== null) {
          scheduleDebouncedCapture(followUp);
        }
      }
    })();

    activeCycle = cyclePromise;
    return cyclePromise;
  }

  function scheduleDebouncedCapture(trigger: CanonicalTrigger): void {
    pendingDebouncedTrigger = trigger;
    if (debounceTimer !== null) {
      cancelTimeout(debounceTimer);
      debounceTimer = null;
    }

    void (async () => {
      const state = await loadState();
      if (!state.settings.eventCaptureEnabled) {
        return;
      }
      if (debounceTimer !== null) {
        cancelTimeout(debounceTimer);
      }
      debounceTimer = scheduleTimeout(() => {
        debounceTimer = null;
        const targetTrigger = pendingDebouncedTrigger;
        pendingDebouncedTrigger = null;
        if (targetTrigger !== null) {
          void runPreservationCycle(targetTrigger);
        }
      }, state.settings.debounceMs);
    })();
  }

  return {
    async initialize(): Promise<PreservationRuntimeState> {
      if (deps.localStore) {
        try {
          await deps.localStore.initialize();
          await deps.localStore.resumeInterruptedQueueOnStartup(
            new Date(getNowMs()).toISOString(),
          );
          await scheduleOutboxAlarmIfNeeded();
        } catch {
          // Proceed cleanly if IndexedDB is temporarily unavailable.
        }
      }
      const state = await loadState();
      return reconcilePeriodicAlarm(state);
    },

    async getState(): Promise<PreservationRuntimeState> {
      const state = await loadState();
      if (deps.alarms && state.settings.periodicEnabled) {
        const alarm = await deps.alarms.get(RELAY_PERIODIC_ALARM_NAME);
        if (alarm) {
          return {
            ...state,
            nextScheduledAlarmAt: new Date(alarm.scheduledTime).toISOString(),
          };
        }
      }
      return state;
    },

    async updateSettings(
      rawSettings: unknown,
    ): Promise<
      | {
        ok: true;
        settings: AutoPreservationSettings;
        state: PreservationRuntimeState;
      }
      | { ok: false; message: string }
    > {
      const current = await loadState();
      const validated = validateAutoPreservationSettings(
        rawSettings,
        current.settings,
      );
      if (!validated.valid) {
        return { ok: false, message: validated.message };
      }

      const nextState: PreservationRuntimeState = {
        ...current,
        settings: validated.settings,
      };
      await saveState(nextState);
      const reconciled = await reconcilePeriodicAlarm(nextState);
      return {
        ok: true,
        settings: reconciled.settings,
        state: reconciled,
      };
    },

    async updateCloudTarget(
      rawTarget: unknown,
    ): Promise<
      | {
        ok: true;
        cloudTarget: CloudTargetSettings;
        state: PreservationRuntimeState;
      }
      | { ok: false; message: string }
    > {
      const current = await loadState();
      const validated = validateCloudTargetSettings(
        rawTarget,
        current.cloudTarget,
      );
      if (!validated.valid) {
        return { ok: false, message: validated.message };
      }

      const nextState: PreservationRuntimeState = {
        ...current,
        cloudTarget: validated.target,
      };
      await saveState(nextState);
      return {
        ok: true,
        cloudTarget: nextState.cloudTarget,
        state: nextState,
      };
    },

    async handleBrowserEvent(trigger: AutoEventTrigger): Promise<void> {
      const state = await loadState();
      if (
        !state.settings.eventCaptureEnabled ||
        !state.settings.enabledEventTriggers.includes(trigger)
      ) {
        return;
      }

      if (activeCycle !== null) {
        pendingTrailingTrigger = trigger;
        return;
      }

      pendingDebouncedTrigger = trigger;
      if (debounceTimer !== null) {
        cancelTimeout(debounceTimer);
      }
      debounceTimer = scheduleTimeout(() => {
        debounceTimer = null;
        const targetTrigger = pendingDebouncedTrigger;
        pendingDebouncedTrigger = null;
        if (targetTrigger !== null) {
          void runPreservationCycle(targetTrigger);
        }
      }, state.settings.debounceMs);
    },

    async handleAlarm(
      alarmName: string,
    ): Promise<PreservationExecutionResult | null> {
      if (alarmName === RELAY_OUTBOX_ALARM_NAME) {
        await processOutboxQueue();
        return null;
      }
      if (alarmName !== RELAY_PERIODIC_ALARM_NAME) {
        return null;
      }
      if (activeCycle !== null) {
        pendingTrailingTrigger = "periodic";
        return activeCycle;
      }
      const state = await loadState();
      const reconciled = await reconcilePeriodicAlarm(state);
      if (!reconciled.settings.periodicEnabled) {
        return null;
      }
      return runPreservationCycle("periodic");
    },

    async triggerManualCapture(): Promise<PreservationExecutionResult> {
      if (debounceTimer !== null) {
        cancelTimeout(debounceTimer);
        debounceTimer = null;
        pendingDebouncedTrigger = null;
      }
      return runPreservationCycle("manual");
    },

    processOutboxQueue,

    async markCloudSyncHealthy(syncedAtIso?: string): Promise<void> {
      const current = await loadState();
      const timestamp = syncedAtIso ?? new Date(getNowMs()).toISOString();
      const shouldUpdateStatus =
        current.lastCaptureStatus === "cloud_failed" ||
        current.cloudOutcome !== "preserved";
      if (!shouldUpdateStatus && current.lastSuccessfulCloudSyncAt) {
        return;
      }
      await saveState({
        ...current,
        lastSuccessfulCloudSyncAt: timestamp,
        cloudOutcome: "preserved",
        lastCaptureStatus:
          current.lastCaptureStatus === "cloud_failed"
            ? "cloud_preserved"
            : current.lastCaptureStatus,
        lastCaptureMessage:
          current.lastCaptureStatus === "cloud_failed"
            ? "Cloud synchronization restored"
            : current.lastCaptureMessage,
      });
    },

    isSyncing(): boolean {
      return activeOutboxDrain !== null || activeRetryPromise !== null;
    },

    retryOutboxQueue(): Promise<{
      resetCount: number;
      processed: number;
      succeeded: number;
      failed: number;
    }> {
      if (activeRetryPromise !== null) {
        return activeRetryPromise;
      }
      const p = (async () => {
        if (!deps.localStore) {
          return { resetCount: 0, processed: 0, succeeded: 0, failed: 0 };
        }
        if (!checkOnline()) {
          const summary = await deps.localStore.getOutboxSummary();
          const queuedCount =
            summary.pendingCount +
            summary.retryScheduledCount +
            summary.inFlightCount +
            summary.authPausedCount +
            summary.deadLetterCount;
          await scheduleOutboxAlarmIfNeeded();
          return {
            resetCount: 0,
            processed: 0,
            succeeded: 0,
            failed: queuedCount,
          };
        }
        const nowIso = new Date(getNowMs()).toISOString();
        const resetCount = await deps.localStore.retryRecoverableQueueItems(
          undefined,
          nowIso,
        );
        const drainRes = await processOutboxQueue();
        return { resetCount, ...drainRes };
      })();
      activeRetryPromise = p.finally(() => {
        activeRetryPromise = null;
      });
      return activeRetryPromise;
    },

    async flushPendingDebounceForTest(): Promise<PreservationExecutionResult | null> {
      if (debounceTimer !== null) {
        cancelTimeout(debounceTimer);
        debounceTimer = null;
      }
      const target = pendingDebouncedTrigger;
      pendingDebouncedTrigger = null;
      if (target === null) {
        return null;
      }
      return runPreservationCycle(target);
    },
  };
}

export type PreservationCoordinator = ReturnType<typeof createPreservationCoordinator>;

export function deriveNetworkSyncStatus(input: {
  online: boolean;
  authenticated: boolean;
  needsReauth: boolean;
  syncing?: boolean;
  pendingCount: number;
  failedCount: number;
  authPausedCount: number;
  cloudOutcome?: CloudPreservationOutcome;
}): NetworkSyncStatusInfo {
  if (!input.online) {
    return {
      state: "offline_local",
      label: "Offline — saving locally",
      detail:
        input.pendingCount > 0
          ? `Local preservation active (${input.pendingCount} pending upload(s) queued for reconnect).`
          : "Local preservation and restoration remain active without internet.",
      online: false,
    };
  }

  if (input.syncing) {
    return {
      state: "syncing",
      label: "Synchronization in progress",
      detail: "Uploading queued snapshots and reconciling workspace state.",
      online: true,
    };
  }

  if (input.needsReauth || input.authPausedCount > 0 || input.cloudOutcome === "auth_required" || input.cloudOutcome === "unauthorized") {
    return {
      state: "auth_required",
      label: "Authentication required",
      detail:
        input.authPausedCount > 0
          ? `${input.authPausedCount} local upload(s) paused until you sign in.`
          : "Sign in to synchronize local snapshots to Supabase.",
      online: true,
    };
  }

  if (input.failedCount > 0) {
    return {
      state: "sync_failed",
      label: "Synchronization failed",
      detail: `${input.failedCount} queued operation(s) require retry; local snapshots remain safe.`,
      online: true,
    };
  }

  if (input.pendingCount > 0) {
    return {
      state: "online_pending",
      label: "Online with pending changes",
      detail: `${input.pendingCount} snapshot(s) queued for cloud upload.`,
      online: true,
    };
  }

  if (
    input.cloudOutcome &&
    input.cloudOutcome !== "preserved" &&
    input.cloudOutcome !== "not_attempted" &&
    input.cloudOutcome !== "not_configured" &&
    input.cloudOutcome !== "offline"
  ) {
    return {
      state: "sync_failed",
      label: "Synchronization failed",
      detail: "Last cloud sync attempt failed; local snapshots remain preserved.",
      online: true,
    };
  }

  if (!input.authenticated) {
    return {
      state: "online_synced",
      label: "Online (local mode)",
      detail: "Local IndexedDB preservation active; sign in anytime for cloud sync.",
      online: true,
    };
  }

  return {
    state: "online_synced",
    label: "Online and synced",
    detail: "All local snapshots are preserved and synchronized.",
    online: true,
  };
}
