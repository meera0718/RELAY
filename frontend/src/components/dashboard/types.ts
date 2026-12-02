export type ThemeMode = "dark" | "light";

export type DashboardSection =
  | "overview"
  | "sessions"
  | "snapshots"
  | "recovery"
  | "tab-history"
  | "sync"
  | "settings";

export type ConnectionStatus = "online" | "offline";

export type SyncStatus = "synced" | "pending" | "syncing" | "failed";

export type SessionStatus =
  | "active"
  | "idle"
  | "interrupted"
  | "recoverable"
  | "restored";

export type SnapshotStatus =
  | "available"
  | "restoring"
  | "restored"
  | "expired";

export type RecoveryPriority =
  | "critical"
  | "warning"
  | "healthy"
  | "informational";

export type ActivityEventCategory =
  | "capture"
  | "restore"
  | "sync"
  | "recovery"
  | "connection"
  | "workspace";

export type NotificationType = "success" | "error" | "warning" | "info";

export type StatusBadgeValue =
  | SyncStatus
  | SessionStatus
  | SnapshotStatus
  | ConnectionStatus
  | RecoveryPriority;

export type WorkspaceAccent =
  | "accent"
  | "accent-secondary"
  | "success"
  | "warning";

export type WorkspaceEnvironment = "Production" | "Staging" | "Research";

export type SessionAppCategory =
  | "engineering"
  | "analytics"
  | "design"
  | "docs"
  | "operations"
  | "crm";

export interface Workspace {
  id: string;
  name: string;
  slug: string;
  description: string;
  initials: string;
  accentToken: WorkspaceAccent;
  environment: WorkspaceEnvironment;
  createdAt: string;
  updatedAt: string;
}

export interface Session {
  id: string;
  workspaceId: string;
  name: string;
  applicationLabel: string;
  domainLabel: string;
  category: SessionAppCategory;
  status: SessionStatus;
  lastActivityAt: string;
  capturedAt: string | null;
  snapshotCount: number;
  isRecoverable: boolean;
  recoveryReadinessPercent: number;
  tabCount: number;
  formDraftCount: number;
  scrollRestorable: boolean;
  deviceLabel: string;
  browserLabel: string;
  interruptionReason?: string;
  latestSnapshotId?: string;
}

export interface Snapshot {
  id: string;
  workspaceId: string;
  sessionId: string;
  name: string;
  description: string;
  status: SnapshotStatus;
  syncStatus: SyncStatus;
  createdAt: string;
  sizeBytes: number;
  tabCount: number;
  preservedTabs: string[];
  formDraftCount: number;
  scrollPositionSaved: boolean;
  checksum: string;
  trigger: "auto" | "manual" | "pre-crash";
  deviceLabel: string;
  browserLabel: string;
}

export interface RecoveryPoint {
  id: string;
  workspaceId: string;
  sessionId: string;
  snapshotId: string;
  title: string;
  description: string;
  createdAt: string;
  priority: RecoveryPriority;
  readinessPercent: number;
  status: SnapshotStatus;
  isRecommended: boolean;
}

export interface SyncActivity {
  id: string;
  workspaceId: string;
  sessionId?: string;
  snapshotId?: string;
  category: ActivityEventCategory;
  title: string;
  description: string;
  timestamp: string;
  status: SyncStatus;
  payloadBytes?: number;
  retryCount: number;
  errorMessage?: string;
}

export interface Notification {
  id: string;
  workspaceId: string;
  type: NotificationType;
  title: string;
  message: string;
  createdAt: string;
  read: boolean;
}

export interface UserPreferences {
  autoCaptureIntervalSec: 30 | 60 | 180;
  notifyOnInterruption: boolean;
  notifyOnSyncFailure: boolean;
  confirmBeforeRestore: boolean;
  retainSnapshotsLimit: number;
}

export interface DemoUser {
  id: string;
  name: string;
  email: string;
  role: string;
  initials: string;
  storageModeLabel: string;
}

export interface DashboardState {
  workspaces: Workspace[];
  activeWorkspaceId: string;
  sessions: Session[];
  snapshots: Snapshot[];
  recoveryPoints: RecoveryPoint[];
  syncActivities: SyncActivity[];
  notifications: Notification[];
  connectionStatus: ConnectionStatus;
  lastSyncAt: string | null;
  preferences: UserPreferences;
}

export interface DashboardMetrics {
  activeSessionsCount: number;
  recoverableSessionsCount: number;
  interruptedSessionsCount: number;
  savedSnapshotsCount: number;
  pendingSyncCount: number;
  failedSyncCount: number;
  recoveryHealthPercent: number;
  latestCaptureAt: string | null;
}

export type DashboardModalState =
  | null
  | { type: "capture"; sessionId?: string }
  | { type: "restore-snapshot"; snapshotId: string }
  | { type: "restore-session"; sessionId: string; snapshotId?: string }
  | { type: "inspect-snapshot"; snapshotId: string }
  | { type: "inspect-session"; sessionId: string }
  | { type: "help" };

export interface ToastMessage {
  id: string;
  type: NotificationType;
  title: string;
  description?: string;
}

export type DashboardAction =
  | {
      type: "CAPTURE_STATE";
      payload: {
        workspaceId: string;
        sessionId?: string;
        snapshotName?: string;
        timestamp: string;
      };
    }
  | {
      type: "RESTORE_SNAPSHOT";
      payload: {
        snapshotId: string;
        timestamp: string;
      };
    }
  | {
      type: "RESTORE_SESSION";
      payload: {
        sessionId: string;
        snapshotId?: string;
        timestamp: string;
      };
    }
  | {
      type: "SWITCH_WORKSPACE";
      payload: {
        workspaceId: string;
      };
    }
  | {
      type: "GO_OFFLINE";
      payload: {
        timestamp: string;
      };
    }
  | {
      type: "GO_ONLINE";
      payload: {
        timestamp: string;
      };
    }
  | {
      type: "FLUSH_PENDING_SYNC";
      payload: {
        workspaceId?: string;
        timestamp: string;
      };
    }
  | {
      type: "RETRY_SYNC_ACTIVITY";
      payload: {
        activityId: string;
        timestamp: string;
      };
    }
  | {
      type: "ADD_NOTIFICATION";
      payload: {
        notification: Notification;
      };
    }
  | {
      type: "MARK_NOTIFICATION_READ";
      payload: {
        notificationId: string;
      };
    }
  | {
      type: "MARK_ALL_NOTIFICATIONS_READ";
      payload?: {
        workspaceId?: string;
      };
    }
  | {
      type: "DISMISS_NOTIFICATION";
      payload: {
        notificationId: string;
      };
    }
  | {
      type: "UPDATE_SESSION_STATUS";
      payload: {
        sessionId: string;
        status: SessionStatus;
        timestamp: string;
      };
    }
  | {
      type: "UPDATE_SNAPSHOT_STATUS";
      payload: {
        snapshotId: string;
        status: SnapshotStatus;
        syncStatus?: SyncStatus;
      };
    }
  | {
      type: "UPDATE_PREFERENCES";
      payload: Partial<UserPreferences>;
    };
