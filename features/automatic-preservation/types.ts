import type {
  BrowserStateCaptureResult,
  CaptureDiagnostics,
} from "../browser-capture/types.js";
import type { CanonicalTrigger } from "../state-serialization/types.js";
import type {
  AutoPreservationSettings,
  CloudTargetSettings,
} from "./config.js";

export type NetworkSyncStateCode =
  | "online_synced"
  | "online_pending"
  | "offline_local"
  | "syncing"
  | "auth_required"
  | "sync_failed";

export interface NetworkSyncStatusInfo {
  state: NetworkSyncStateCode;
  label: string;
  detail: string;
  online: boolean;
}

export type LastCaptureStatus =
  | "idle"
  | "captured_local_only"
  | "duplicate_skipped"
  | "cloud_preserved"
  | "cloud_failed"
  | "capture_failed";

export type CloudPreservationOutcome =
  | "not_attempted"
  | "preserved"
  | "auth_required"
  | "not_configured"
  | "offline"
  | "timeout"
  | "rate_limited"
  | "unauthorized"
  | "forbidden"
  | "device_revoked"
  | "conflict"
  | "payload_too_large"
  | "storage_unavailable"
  | "backend_unavailable"
  | "error";

export interface PreservationRuntimeState {
  lastCaptureAt: string | null;
  lastCaptureTrigger: CanonicalTrigger | null;
  lastCaptureStatus: LastCaptureStatus;
  lastCaptureMessage: string;
  lastCapturedWindowCount: number;
  lastCapturedTabCount: number;
  lastOmittedTabCount: number;
  lastRedactedUrlCount: number;
  lastCaptureDiagnostics?: CaptureDiagnostics | null;
  lastStateFingerprint: string | null;
  lastPreservationAttemptAt: string | null;
  lastSuccessfulCloudSyncAt: string | null;
  lastSnapshotId: string | null;
  lastLocalSnapshotId: string | null;
  cloudOutcome: CloudPreservationOutcome;
  nextScheduledAlarmAt: string | null;
  recentAutoTimestamps: number[];
  settings: AutoPreservationSettings;
  cloudTarget: CloudTargetSettings;
}

export interface PreservationExecutionResult {
  trigger: CanonicalTrigger;
  status: LastCaptureStatus;
  cloudOutcome: CloudPreservationOutcome;
  message: string;
  capture: BrowserStateCaptureResult | null;
  snapshotId: string | null;
  localSnapshotId: string | null;
  state: PreservationRuntimeState;
}
