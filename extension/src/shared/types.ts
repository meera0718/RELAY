import type {
  CloudPreservationOutcome,
  LastCaptureStatus,
  NetworkSyncStatusInfo,
  PreservationRuntimeState,
} from "../../../features/automatic-preservation/types.js";
import type {
  BrowserStateCaptureResult,
  CaptureDiagnostics,
} from "../../../features/browser-capture/types.js";
import type {
  CloudAuthStateSummary,
  CloudSyncExecutionReport,
  RemoteSyncSnapshotMetadata,
  SyncCursorState,
} from "../../../features/cloud-sync/types.js";
import type {
  ConflictResolutionOutcome,
  ConflictResolutionRequest,
} from "../../../features/conflict-resolution/types.js";
import type {
  LocalDeviceIdentity,
  RemoteDeviceSummary,
} from "../../../features/device-continuity/types.js";
import type {
  LocalConflictRecord,
  LocalStorageUsageSummary,
  OutboxSummary,
  RecoveryEventClassification,
  RecoveryEventRecord,
  RestoreMode,
  RestoreOperationRecord,
  SnapshotListSummary,
} from "../../../features/local-persistence/types.js";
import type {
  RestoreExecutionRequest,
  RestorePreview,
} from "../../../features/session-restoration/types.js";
import type { TabHistorySummary } from "../../../features/tab-history/types.js";

export const PROTOCOL_VERSION = 1 as const;
export const EXTENSION_VERSION = "0.1.0";

export type RelayMessageType =
  | "relay:ping"
  | "relay:get-status"
  | "relay:capture-metadata"
  | "relay:capture-browser-state"
  | "relay:update-settings"
  | "relay:update-cloud-target"
  | "relay:retry-outbox"
  | "relay:dismiss-recovery"
  | "relay:preview-restore"
  | "relay:execute-restore"
  | "relay:auth-connect"
  | "relay:auth-disconnect"
  | "relay:sync-now"
  | "relay:notify-remote-update"
  | "relay:device-list"
  | "relay:device-rename"
  | "relay:device-revoke"
  | "relay:device-rotate"
  | "relay:cross-device-preview"
  | "relay:conflict-resolve"
  | "relay:get-tab-history"
  | "relay:clear-tab-history"
  | "relay:delete-tab-history-domain";

export type RelayMessageSource = "internal" | "external";

export interface RelayPingRequest {
  protocolVersion: typeof PROTOCOL_VERSION;
  type: "relay:ping";
}

export interface RelayGetStatusRequest {
  protocolVersion: typeof PROTOCOL_VERSION;
  type: "relay:get-status";
}

export interface RelayCaptureBrowserStateRequest {
  protocolVersion: typeof PROTOCOL_VERSION;
  type: "relay:capture-metadata" | "relay:capture-browser-state";
}

export interface RelayUpdateSettingsRequest {
  protocolVersion: typeof PROTOCOL_VERSION;
  type: "relay:update-settings";
  settings: unknown;
}

export interface RelayUpdateCloudTargetRequest {
  protocolVersion: typeof PROTOCOL_VERSION;
  type: "relay:update-cloud-target";
  cloudTarget: unknown;
}

export interface RelayRetryOutboxRequest {
  protocolVersion: typeof PROTOCOL_VERSION;
  type: "relay:retry-outbox";
}

export interface RelayDismissRecoveryRequest {
  protocolVersion: typeof PROTOCOL_VERSION;
  type: "relay:dismiss-recovery";
  eventId: string;
}

export interface RelayPreviewRestoreRequest {
  protocolVersion: typeof PROTOCOL_VERSION;
  type: "relay:preview-restore";
  snapshotId: string;
  mode: RestoreMode;
}

export interface RelayExecuteRestoreRequest {
  protocolVersion: typeof PROTOCOL_VERSION;
  type: "relay:execute-restore";
  request: RestoreExecutionRequest;
}

export type AuthConnectCredentialsPayload =
  | {
      mode: "credentials";
      apiBaseUrl: string;
      email: string;
      password: string;
      deviceLabel?: string;
    }
  | {
      mode: "token";
      apiBaseUrl: string;
      accessToken: string;
      refreshToken?: string | null;
      expiresAt?: string | null;
      deviceLabel?: string;
    };

export interface RelayAuthConnectRequest {
  protocolVersion: typeof PROTOCOL_VERSION;
  type: "relay:auth-connect";
  credentials: AuthConnectCredentialsPayload;
}

export interface RelayAuthDisconnectRequest {
  protocolVersion: typeof PROTOCOL_VERSION;
  type: "relay:auth-disconnect";
}

export interface RelaySyncNowRequest {
  protocolVersion: typeof PROTOCOL_VERSION;
  type: "relay:sync-now";
}

export interface RelayNotifyRemoteUpdateRequest {
  protocolVersion: typeof PROTOCOL_VERSION;
  type: "relay:notify-remote-update";
}

export interface RelayDeviceListRequest {
  protocolVersion: typeof PROTOCOL_VERSION;
  type: "relay:device-list";
}

export interface RelayDeviceRenameRequest {
  protocolVersion: typeof PROTOCOL_VERSION;
  type: "relay:device-rename";
  deviceId: string;
  deviceLabel: string;
}

export interface RelayDeviceRevokeRequest {
  protocolVersion: typeof PROTOCOL_VERSION;
  type: "relay:device-revoke";
  deviceId: string;
}

export interface RelayDeviceRotateRequest {
  protocolVersion: typeof PROTOCOL_VERSION;
  type: "relay:device-rotate";
  deviceLabel?: string;
}

export interface RelayCrossDevicePreviewRequest {
  protocolVersion: typeof PROTOCOL_VERSION;
  type: "relay:cross-device-preview";
  remoteSnapshotId: string;
  mode: RestoreMode;
}

export interface RelayConflictResolveRequest {
  protocolVersion: typeof PROTOCOL_VERSION;
  type: "relay:conflict-resolve";
  request: ConflictResolutionRequest;
}

export interface RelayGetTabHistoryRequest {
  protocolVersion: typeof PROTOCOL_VERSION;
  type: "relay:get-tab-history";
  limit?: number;
}

export interface RelayClearTabHistoryRequest {
  protocolVersion: typeof PROTOCOL_VERSION;
  type: "relay:clear-tab-history";
}

export interface RelayDeleteTabHistoryDomainRequest {
  protocolVersion: typeof PROTOCOL_VERSION;
  type: "relay:delete-tab-history-domain";
  domain: string;
}

export type RelayMessageRequest =
  | RelayPingRequest
  | RelayGetStatusRequest
  | RelayCaptureBrowserStateRequest
  | RelayUpdateSettingsRequest
  | RelayUpdateCloudTargetRequest
  | RelayRetryOutboxRequest
  | RelayDismissRecoveryRequest
  | RelayPreviewRestoreRequest
  | RelayExecuteRestoreRequest
  | RelayAuthConnectRequest
  | RelayAuthDisconnectRequest
  | RelaySyncNowRequest
  | RelayNotifyRemoteUpdateRequest
  | RelayDeviceListRequest
  | RelayDeviceRenameRequest
  | RelayDeviceRevokeRequest
  | RelayDeviceRotateRequest
  | RelayCrossDevicePreviewRequest
  | RelayConflictResolveRequest
  | RelayGetTabHistoryRequest
  | RelayClearTabHistoryRequest
  | RelayDeleteTabHistoryDomainRequest;

export interface FoundationRuntimeStatus {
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
  preservation: PreservationRuntimeState;
  storageUsage: LocalStorageUsageSummary;
  outbox: OutboxSummary;
  localSnapshots: SnapshotListSummary[];
  activeRecoveryEvent: RecoveryEventRecord | null;
  lastInterruptionClassification: RecoveryEventClassification | null;
  lastRestoreReport: RestoreOperationRecord | null;
  auth: CloudAuthStateSummary;
  sync: SyncCursorState;
  device: LocalDeviceIdentity | null;
  devices: RemoteDeviceSummary[];
  remoteSnapshots: RemoteSyncSnapshotMetadata[];
  remoteSnapshotCount?: number;
  lastSyncError?: string | null;
  conflicts: LocalConflictRecord[];
}

export interface CaptureActionResponseData {
  capture: BrowserStateCaptureResult;
  status: LastCaptureStatus;
  cloudOutcome: CloudPreservationOutcome;
  snapshotId: string | null;
  localSnapshotId: string | null;
  message: string;
  preservation: PreservationRuntimeState;
}

export type RelayProtocolErrorCode =
  | "INVALID_MESSAGE"
  | "UNSUPPORTED_VERSION"
  | "UNKNOWN_MESSAGE_TYPE"
  | "UNAUTHORIZED_SENDER"
  | "FORBIDDEN_EXTERNAL_ACTION"
  | "CAPTURE_FAILED"
  | "RESTORE_FAILED"
  | "AUTH_FAILED"
  | "SYNC_FAILED"
  | "CONFLICT_ERROR"
  | "INTERNAL_ERROR";

export interface RelayErrorResponse {
  protocolVersion: typeof PROTOCOL_VERSION;
  ok: false;
  error: {
    code: RelayProtocolErrorCode;
    message: string;
  };
}

export interface RelayPingSuccessResponse {
  protocolVersion: typeof PROTOCOL_VERSION;
  ok: true;
  type: "relay:ping";
  data: {
    status: "ready";
    version: string;
  };
}

export interface RelayGetStatusSuccessResponse {
  protocolVersion: typeof PROTOCOL_VERSION;
  ok: true;
  type: "relay:get-status";
  data: FoundationRuntimeStatus;
}

export interface RelayCaptureSuccessResponse {
  protocolVersion: typeof PROTOCOL_VERSION;
  ok: true;
  type: "relay:capture-metadata" | "relay:capture-browser-state";
  data: CaptureActionResponseData;
}

export interface RelaySettingsUpdatedResponse {
  protocolVersion: typeof PROTOCOL_VERSION;
  ok: true;
  type: "relay:update-settings" | "relay:update-cloud-target";
  data: {
    preservation: PreservationRuntimeState;
  };
}

export interface RelayRetryOutboxResponse {
  protocolVersion: typeof PROTOCOL_VERSION;
  ok: true;
  type: "relay:retry-outbox";
  data: {
    resetCount: number;
    processed: number;
    succeeded: number;
    failed: number;
    outbox: OutboxSummary;
    storageUsage: LocalStorageUsageSummary;
    blockedReason?: "offline" | "auth_required" | null;
    message?: string;
    networkSyncStatus?: NetworkSyncStatusInfo;
  };
}

export interface RelayDismissRecoveryResponse {
  protocolVersion: typeof PROTOCOL_VERSION;
  ok: true;
  type: "relay:dismiss-recovery";
  data: {
    dismissed: boolean;
  };
}

export interface RelayPreviewRestoreResponse {
  protocolVersion: typeof PROTOCOL_VERSION;
  ok: true;
  type: "relay:preview-restore" | "relay:cross-device-preview";
  data: {
    preview: RestorePreview;
    localSnapshotId?: string;
    imported?: boolean;
  };
}

export interface RelayExecuteRestoreResponse {
  protocolVersion: typeof PROTOCOL_VERSION;
  ok: true;
  type: "relay:execute-restore";
  data: {
    report: RestoreOperationRecord;
  };
}

export interface RelayAuthConnectResponse {
  protocolVersion: typeof PROTOCOL_VERSION;
  ok: true;
  type: "relay:auth-connect" | "relay:auth-disconnect";
  data: {
    auth: CloudAuthStateSummary;
    deviceRegistered?: boolean;
    deviceMessage?: string;
  };
}

export interface RelaySyncNowResponse {
  protocolVersion: typeof PROTOCOL_VERSION;
  ok: true;
  type: "relay:sync-now";
  data: {
    report: CloudSyncExecutionReport;
  };
}

export interface RelayNotifyRemoteUpdateResponse {
  protocolVersion: typeof PROTOCOL_VERSION;
  ok: true;
  type: "relay:notify-remote-update";
  data: {
    scheduled: true;
  };
}

export interface RelayDeviceActionResponse {
  protocolVersion: typeof PROTOCOL_VERSION;
  ok: true;
  type: "relay:device-list" | "relay:device-rename" | "relay:device-revoke" | "relay:device-rotate";
  data: {
    devices?: RemoteDeviceSummary[];
    deviceLabel?: string;
    revoked?: boolean;
    identity?: LocalDeviceIdentity;
  };
}

export interface RelayConflictResolveResponse {
  protocolVersion: typeof PROTOCOL_VERSION;
  ok: true;
  type: "relay:conflict-resolve";
  data: ConflictResolutionOutcome & { ok: true };
}

export interface RelayGetTabHistoryResponse {
  protocolVersion: typeof PROTOCOL_VERSION;
  ok: true;
  type: "relay:get-tab-history";
  data: TabHistorySummary;
}

export interface RelayClearTabHistoryResponse {
  protocolVersion: typeof PROTOCOL_VERSION;
  ok: true;
  type: "relay:clear-tab-history";
  data: { cleared: true };
}

export interface RelayDeleteTabHistoryDomainResponse {
  protocolVersion: typeof PROTOCOL_VERSION;
  ok: true;
  type: "relay:delete-tab-history-domain";
  data: { deletedCount: number; domain: string };
}

export type RelayMessageResponse =
  | RelayPingSuccessResponse
  | RelayGetStatusSuccessResponse
  | RelayCaptureSuccessResponse
  | RelaySettingsUpdatedResponse
  | RelayRetryOutboxResponse
  | RelayDismissRecoveryResponse
  | RelayPreviewRestoreResponse
  | RelayExecuteRestoreResponse
  | RelayAuthConnectResponse
  | RelaySyncNowResponse
  | RelayNotifyRemoteUpdateResponse
  | RelayDeviceActionResponse
  | RelayConflictResolveResponse
  | RelayGetTabHistoryResponse
  | RelayClearTabHistoryResponse
  | RelayDeleteTabHistoryDomainResponse
  | RelayErrorResponse;
