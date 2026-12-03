import type { CloudPreservationOutcome } from "../automatic-preservation/types.js";
import type {
  BackendSnapshotCreatePayload,
  CanonicalSerializedSnapshot,
  CanonicalTrigger,
} from "../state-serialization/types.js";

export const RELAY_IDB_NAME = "relay_local_persistence";
export const RELAY_IDB_VERSION = 3;

export const STORE_SNAPSHOTS = "snapshots";
export const STORE_OUTBOX = "outbox";
export const STORE_RECOVERY_EVENTS = "recovery_events";
export const STORE_RESTORE_HISTORY = "restore_history";
export const STORE_RUNTIME_META = "runtime_meta";
export const STORE_SYNC_META = "sync_meta";
export const STORE_CONFLICTS = "conflicts";
export const STORE_DEVICE_CACHE = "device_cache";
export const STORE_TAB_HISTORY = "tab_history";
export const STORE_TAB_SESSION_STATS = "tab_session_stats";

export type LocalSnapshotStatus =
  | "stored"
  | "sync_pending"
  | "synced"
  | "sync_failed"
  | "restoring";

export interface PersistedSnapshotRecord {
  id: string;
  schemaVersion: 1;
  canonical: CanonicalSerializedSnapshot;
  backendPayload: BackendSnapshotCreatePayload;
  canonicalByteLength: number;
  backendPayloadByteLength: number;
  checksumSha256: string;
  stateFingerprint: string;
  idempotencyKey: string;
  workspaceId: string | null;
  sessionId: string | null;
  trigger: CanonicalTrigger;
  localStatus: LocalSnapshotStatus;
  isProtectedRecoveryPoint: boolean;
  createdAt: string;
  updatedAt: string;
  cloudSnapshotId: string | null;
  sourceDeviceId?: string | null;
  sourceDeviceLabel?: string | null;
  parentSnapshotId?: string | null;
  isRemoteImport?: boolean;
  remoteChecksumSha256?: string | null;
}

export interface SnapshotListSummary {
  id: string;
  createdAt: string;
  trigger: CanonicalTrigger;
  windowCount: number;
  tabCount: number;
  primaryDomain: string;
  primaryTitle: string;
  byteLength: number;
  localStatus: LocalSnapshotStatus;
  isProtectedRecoveryPoint: boolean;
  cloudSnapshotId: string | null;
  sourceDeviceId?: string | null;
  sourceDeviceLabel?: string | null;
  isRemoteImport?: boolean;
}

export interface SyncMetaRecord {
  key: string;
}

export interface LocalConflictRecord {
  conflictId: string;
  remoteConflictId: string | null;
  conflictKey: string;
  workspaceId: string | null;
  sessionId: string | null;
  classification:
  | "concurrent_device_divergence"
  | "lineage_divergence"
  | "competing_local_newer"
  | "competing_remote_newer"
  | "idempotency_payload_mismatch"
  | "concurrent_upload_race"
  | "deleted_or_unavailable_remote"
  | "concurrent_restore_conflict";
  localSnapshotId: string | null;
  remoteSnapshotId: string | null;
  localDeviceId: string | null;
  remoteDeviceId: string | null;
  localDeviceLabel: string;
  remoteDeviceLabel: string;
  localFingerprint: string | null;
  remoteFingerprint: string | null;
  localCapturedAt: string | null;
  remoteCapturedAt: string | null;
  differenceSummary: string;
  localStats: {
    windowCount: number;
    tabCount: number;
    pinnedCount: number;
    activeTitles: string[];
  } | null;
  remoteStats: {
    windowCount: number;
    tabCount: number;
    pinnedCount: number;
    activeTitles: string[];
  } | null;
  resolutionStatus: "open" | "resolved" | "dismissed";
  resolutionStrategy:
  | "keep_local"
  | "keep_remote"
  | "keep_both"
  | "restore_checkpoint"
  | "dismissed"
  | null;
  resolvedSnapshotId: string | null;
  resolvedAt: string | null;
  version: number;
  detectedAt: string;
  updatedAt: string;
}

export interface CachedDeviceRecord {
  deviceId: string;
  deviceLabel: string;
  browserLabel: string;
  platform: string;
  extensionVersion: string;
  status: "active" | "revoked";
  syncStatus: "idle" | "syncing" | "synced" | "error" | "offline";
  lastSeenAt: string;
  lastSyncAt: string | null;
  snapshotCount: number;
  isCurrentDevice: boolean;
}

export type OutboxItemStatus =
  | "pending"
  | "in_flight"
  | "retry_scheduled"
  | "auth_paused"
  | "completed"
  | "dead_letter";

export type OutboxErrorCategory =
  | CloudPreservationOutcome
  | "local_snapshot_missing"
  | "integrity_error";

export interface OutboxQueueItem {
  queueId: string;
  snapshotId: string;
  idempotencyKey: string;
  sessionId: string;
  apiBaseUrl: string;
  createdAt: string;
  lastAttemptAt: string | null;
  retryCount: number;
  maxRetries: number;
  nextRetryAt: string;
  status: OutboxItemStatus;
  lastErrorCategory: OutboxErrorCategory | null;
  lastErrorMessage: string | null;
}

export interface OutboxSummary {
  pendingCount: number;
  inFlightCount: number;
  retryScheduledCount: number;
  authPausedCount: number;
  deadLetterCount: number;
  unrecoverableCount?: number;
  completedCount: number;
  lastErrorMessage?: string | null;
  lastErrorCategory?: string | null;
}

export interface RetentionPolicy {
  maxSnapshots: number;
  maxTotalBytes: number;
  preserveRecentCount: number;
}

export const DEFAULT_RETENTION_POLICY: RetentionPolicy = {
  maxSnapshots: 50,
  maxTotalBytes: 4 * 1024 * 1024,
  preserveRecentCount: 5,
};

export interface LocalStorageUsageSummary {
  available: boolean;
  snapshotCount: number;
  totalBytes: number;
  quotaLimitBytes: number;
  usagePercent: number;
  health: "healthy" | "warning" | "critical" | "unavailable";
  pendingUploadCount: number;
  failedOrPausedQueueCount: number;
}

export type RecoveryEventClassification =
  | "normal_startup"
  | "browser_restart"
  | "possible_unexpected_interruption"
  | "session_restoration_available"
  | "capture_interrupted"
  | "pending_cloud_work_resumed"
  | "no_recoverable_state"
  | "unknown_interruption";

export type RecoveryEventConfidence = "high" | "medium" | "low";

export type RecoveryEventStatus = "active" | "restored" | "dismissed";

export interface RecoveryEventRecord {
  eventId: string;
  deduplicationKey: string;
  classification: RecoveryEventClassification;
  confidence: RecoveryEventConfidence;
  summary: string;
  detectedAt: string;
  candidateSnapshotId: string | null;
  candidateTabCount: number;
  candidateWindowCount: number;
  currentTabCount: number;
  currentWindowCount: number;
  pendingOutboxResumedCount: number;
  sessionRestoreCount: number;
  actionRequired: boolean;
  status: RecoveryEventStatus;
  resolvedAt: string | null;
}

export interface RuntimeCheckpointRecord {
  key: "browser_state_checkpoint";
  lastHeartbeatAt: string;
  lastCleanShutdown: boolean;
  captureInProgress: boolean;
  lastCaptureTrigger: CanonicalTrigger | null;
  lastKnownWindowCount: number;
  lastKnownTabCount: number;
  lastKnownFingerprint: string | null;
  lastKnownSnapshotId: string | null;
  lastStartupMarker: string | null;
}

export type RestoreMode =
  | "full_snapshot"
  | "selected_windows"
  | "selected_tabs"
  | "new_window"
  | "missing_tabs_only";

export interface RestoreFailureDetail {
  urlHost: string;
  title: string;
  reason: string;
}

export interface RestoreOperationRecord {
  operationId: string;
  snapshotId: string;
  mode: RestoreMode;
  status: "complete" | "partial" | "failed" | "cancelled";
  windowsCreated: number;
  tabsRestored: number;
  tabsSkipped: number;
  failures: RestoreFailureDetail[];
  startedAt: string;
  completedAt: string;
}

export type LocalPersistenceErrorCode =
  | "DB_UNAVAILABLE"
  | "QUOTA_EXCEEDED"
  | "TRANSACTION_ABORTED"
  | "INTEGRITY_ERROR"
  | "QUEUE_LIMIT_REACHED"
  | "NOT_FOUND"
  | "INVALID_OPERATION";

export class LocalPersistenceError extends Error {
  readonly code: LocalPersistenceErrorCode;

  constructor(code: LocalPersistenceErrorCode, message: string) {
    super(message);
    this.name = "LocalPersistenceError";
    this.code = code;
  }
}
