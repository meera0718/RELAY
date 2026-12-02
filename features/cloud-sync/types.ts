import type { CanonicalTrigger } from "../state-serialization/types.js";

export interface CloudAuthSession {
  userId: string;
  email: string | null;
  accessToken: string;
  refreshToken: string | null;
  expiresAt: string | null;
  apiBaseUrl: string;
  authenticatedAt: string;
}

export interface CloudAuthStateSummary {
  authenticated: boolean;
  userId: string | null;
  email: string | null;
  apiBaseUrl: string;
  expiresAt: string | null;
  tokenExpired: boolean;
  needsReauth: boolean;
}

export interface SyncCursorState {
  key: "sync_cursor";
  cursor: string | null;
  lastSyncAt: string | null;
  lastSyncStatus:
    | "idle"
    | "syncing"
    | "synced"
    | "partial"
    | "auth_required"
    | "offline"
    | "revoked"
    | "error";
  lastSyncMessage: string;
  uploadedCount: number;
  downloadedCount: number;
  conflictCount: number;
}

export interface RemoteSyncSnapshotMetadata {
  id: string;
  workspaceId: string;
  sessionId: string;
  userId: string;
  deviceId: string;
  deviceLabel: string;
  parentSnapshotId: string | null;
  name: string;
  description: string;
  status: "available" | "restoring" | "restored" | "expired";
  syncStatus: "synced" | "pending" | "syncing" | "failed";
  trigger: "auto" | "manual" | "pre-crash" | CanonicalTrigger;
  tabCount: number;
  formDraftCount: number;
  scrollPositionSaved: boolean;
  sizeBytes: number;
  checksumSha256: string;
  idempotencyKey: string;
  createdAt: string;
}

export interface SyncReconciliationPlan {
  uploadQueueCount: number;
  remoteDiscoveredCount: number;
  toDownload: RemoteSyncSnapshotMetadata[];
  alreadySyncedIds: string[];
  conflictPairs: Array<{
    classification:
      | "concurrent_device_divergence"
      | "lineage_divergence"
      | "competing_local_newer"
      | "competing_remote_newer"
      | "idempotency_payload_mismatch";
    localSnapshotId: string;
    remoteSnapshot: RemoteSyncSnapshotMetadata;
  }>;
  skippedDuplicateCount: number;
}

export interface CloudSyncExecutionReport {
  ok: boolean;
  status: SyncCursorState["lastSyncStatus"];
  message: string;
  uploadedCount: number;
  uploadFailedCount: number;
  downloadedCount: number;
  skippedDuplicateCount: number;
  rejectedPayloadCount: number;
  conflictCount: number;
  cursor: string | null;
  syncedAt: string;
}
