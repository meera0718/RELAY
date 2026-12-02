import {
  captureBrowserState,
  type BrowserCaptureApi,
} from "../browser-capture/index.js";
import type {
  LocalPersistenceStore,
  PersistedSnapshotRecord,
  RecoveryEventClassification,
  RecoveryEventConfidence,
  RecoveryEventRecord,
  RuntimeCheckpointRecord,
} from "../local-persistence/index.js";
import { serializeCapturedState } from "../state-serialization/index.js";

export interface ChromeSessionsApiLike {
  getRecentlyClosed?: (filter?: {
    maxResults?: number;
  }) => Promise<chrome.sessions.Session[]>;
}

export interface InterruptionDetectionDeps {
  localStore: LocalPersistenceStore;
  browserApi: BrowserCaptureApi;
  sessionsApi?: ChromeSessionsApiLike;
  isColdStartup: boolean;
  startupMarker?: string;
  pendingOutboxResumedCount?: number;
  nowIso?: string;
}

export interface InterruptionDetectionResult {
  classification: RecoveryEventClassification;
  confidence: RecoveryEventConfidence;
  actionRequired: boolean;
  summary: string;
  recoveryEvent: RecoveryEventRecord | null;
  candidateSnapshot: PersistedSnapshotRecord | null;
  pendingOutboxResumedCount: number;
  sessionRestoreCount: number;
}

async function selectLatestValidSnapshot(
  localStore: LocalPersistenceStore,
): Promise<PersistedSnapshotRecord | null> {
  const summaries = await localStore.listSnapshots(15);
  for (const summary of summaries) {
    try {
      const record = await localStore.getSnapshotById(summary.id);
      if (record && record.canonical.summary.tabCount > 0) {
        return record;
      }
    } catch {
      // Skip corrupted snapshots that fail SHA-256 or schema checks.
    }
  }
  return null;
}

async function inspectChromeSessionsCount(
  sessionsApi?: ChromeSessionsApiLike,
): Promise<number> {
  if (!sessionsApi?.getRecentlyClosed) {
    return 0;
  }
  try {
    const recent = await sessionsApi.getRecentlyClosed({ maxResults: 5 });
    return Array.isArray(recent) ? recent.length : 0;
  } catch {
    return 0;
  }
}

export async function detectInterruptionAndBuildRecovery(
  deps: InterruptionDetectionDeps,
): Promise<InterruptionDetectionResult> {
  const nowIso = deps.nowIso ?? new Date().toISOString();
  const pendingOutboxResumedCount = deps.pendingOutboxResumedCount ?? 0;

  let checkpoint: RuntimeCheckpointRecord | null = null;
  try {
    checkpoint = await deps.localStore.getRuntimeCheckpoint();
  } catch {
    checkpoint = null;
  }

  const [candidate, sessionRestoreCount, liveCapture] = await Promise.all([
    selectLatestValidSnapshot(deps.localStore),
    inspectChromeSessionsCount(deps.sessionsApi),
    captureBrowserState(deps.browserApi, nowIso),
  ]);

  let currentWindowCount = 0;
  let currentTabCount = 0;
  let currentFingerprint: string | null = null;

  if (liveCapture.ok) {
    currentWindowCount = liveCapture.capture.windowCount;
    currentTabCount = liveCapture.capture.tabCount;
    const serialized = await serializeCapturedState(liveCapture.capture, {
      trigger: "startup",
      idempotencyNonce: "detect",
    });
    if (serialized.ok) {
      currentFingerprint = serialized.artifact.stateFingerprint;
    }
  }

  const clearInFlightCheckpoint = async () => {
    try {
      await deps.localStore.saveRuntimeCheckpoint({
        key: "browser_state_checkpoint",
        lastHeartbeatAt: nowIso,
        lastCleanShutdown: false,
        captureInProgress: false,
        lastCaptureTrigger: checkpoint?.lastCaptureTrigger ?? null,
        lastKnownWindowCount:
          currentWindowCount > 0
            ? currentWindowCount
            : (checkpoint?.lastKnownWindowCount ?? 0),
        lastKnownTabCount:
          currentTabCount > 0
            ? currentTabCount
            : (checkpoint?.lastKnownTabCount ?? 0),
        lastKnownFingerprint:
          currentFingerprint ?? checkpoint?.lastKnownFingerprint ?? null,
        lastKnownSnapshotId:
          candidate?.id ?? checkpoint?.lastKnownSnapshotId ?? null,
        lastStartupMarker:
          deps.startupMarker ?? checkpoint?.lastStartupMarker ?? null,
      });
    } catch {
      // Ignore checkpoint persistence failure cleanly.
    }
  };

  if (candidate === null && checkpoint === null) {
    await clearInFlightCheckpoint();
    return {
      classification: "no_recoverable_state",
      confidence: "high",
      actionRequired: false,
      summary: "No prior browser continuity snapshot is stored yet.",
      recoveryEvent: null,
      candidateSnapshot: null,
      pendingOutboxResumedCount,
      sessionRestoreCount,
    };
  }

  // Ordinary MV3 service worker wakeup must NOT be misclassified as a crash.
  if (!deps.isColdStartup && !checkpoint?.captureInProgress) {
    return {
      classification:
        pendingOutboxResumedCount > 0
          ? "pending_cloud_work_resumed"
          : "normal_startup",
      confidence: "high",
      actionRequired: false,
      summary:
        pendingOutboxResumedCount > 0
          ? `Service worker resumed ${pendingOutboxResumedCount} queued cloud upload(s).`
          : "Extension service worker initialized normally.",
      recoveryEvent: null,
      candidateSnapshot: candidate,
      pendingOutboxResumedCount,
      sessionRestoreCount,
    };
  }

  const stateEquivalent =
    candidate !== null &&
    currentFingerprint !== null &&
    candidate.stateFingerprint === currentFingerprint;

  let classification: RecoveryEventClassification;
  let confidence: RecoveryEventConfidence;
  let actionRequired = false;
  let summary: string;

  if (checkpoint?.captureInProgress && candidate !== null && !stateEquivalent) {
    classification = "capture_interrupted";
    confidence = "medium";
    actionRequired = true;
    summary = `A prior snapshot capture was interrupted; local checkpoint (${candidate.canonical.summary.tabCount} tabs) is ready to review and restore.`;
  } else if (
    candidate !== null &&
    !stateEquivalent &&
    (currentTabCount === 0 ||
      (candidate.canonical.summary.tabCount >= 2 &&
        currentTabCount < candidate.canonical.summary.tabCount &&
        checkpoint?.lastCleanShutdown !== true))
  ) {
    classification = "possible_unexpected_interruption";
    confidence = sessionRestoreCount > 0 ? "high" : "medium";
    actionRequired = true;
    summary = `Possible interruption detected (${candidate.canonical.summary.tabCount} tabs in latest checkpoint vs ${currentTabCount} open now). Recovery candidate is available.`;
  } else if (
    sessionRestoreCount > 0 &&
    candidate !== null &&
    !stateEquivalent
  ) {
    classification = "session_restoration_available";
    confidence = "medium";
    actionRequired = true;
    summary = `Browser session restoration is available (${candidate.canonical.summary.tabCount} saved tabs across ${candidate.canonical.summary.windowCount} window(s)).`;
  } else if (pendingOutboxResumedCount > 0) {
    classification = "pending_cloud_work_resumed";
    confidence = "high";
    actionRequired = false;
    summary = `Browser restarted with state intact; ${pendingOutboxResumedCount} pending cloud upload(s) resumed.`;
  } else if (candidate !== null) {
    classification = "browser_restart";
    confidence = "high";
    actionRequired = false;
    summary = "Browser started cleanly with current state matching saved continuity.";
  } else {
    classification = "unknown_interruption";
    confidence = "low";
    actionRequired = false;
    summary =
      "Previous runtime exited unexpectedly, but no valid local snapshot candidate exists.";
  }

  await clearInFlightCheckpoint();

  if (!actionRequired || candidate === null) {
    return {
      classification,
      confidence,
      actionRequired: false,
      summary,
      recoveryEvent: null,
      candidateSnapshot: candidate,
      pendingOutboxResumedCount,
      sessionRestoreCount,
    };
  }

  const dedupScope = deps.startupMarker ?? candidate.stateFingerprint;
  const deduplicationKey = `${candidate.id}:${dedupScope}`;

  // Avoid re-prompting if this exact startup+candidate event was already resolved/dismissed.
  const recentEvents = await deps.localStore.listRecoveryEvents(20);
  const existingForStartup = recentEvents.find(
    (ev) => ev.deduplicationKey === deduplicationKey,
  );
  if (existingForStartup) {
    return {
      classification: existingForStartup.classification,
      confidence: existingForStartup.confidence,
      actionRequired: existingForStartup.status === "active",
      summary: existingForStartup.summary,
      recoveryEvent:
        existingForStartup.status === "active" ? existingForStartup : null,
      candidateSnapshot: candidate,
      pendingOutboxResumedCount,
      sessionRestoreCount,
    };
  }

  const persistedEvent = await deps.localStore.saveRecoveryEvent({
    eventId: globalThis.crypto.randomUUID(),
    deduplicationKey,
    classification,
    confidence,
    summary,
    detectedAt: nowIso,
    candidateSnapshotId: candidate.id,
    candidateTabCount: candidate.canonical.summary.tabCount,
    candidateWindowCount: candidate.canonical.summary.windowCount,
    currentTabCount,
    currentWindowCount,
    pendingOutboxResumedCount,
    sessionRestoreCount,
    actionRequired: true,
    status: "active",
    resolvedAt: null,
  });

  return {
    classification,
    confidence,
    actionRequired: true,
    summary,
    recoveryEvent: persistedEvent,
    candidateSnapshot: candidate,
    pendingOutboxResumedCount,
    sessionRestoreCount,
  };
}
