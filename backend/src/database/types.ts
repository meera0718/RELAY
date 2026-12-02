export type Json =
  | string
  | number
  | boolean
  | null
  | { [key: string]: Json | undefined }
  | Json[];

export type WorkspaceAccentToken =
  | "accent"
  | "accent-secondary"
  | "success"
  | "warning";

export type WorkspaceEnvironment = "Production" | "Staging" | "Research";

export type WorkspaceRole = "owner" | "admin" | "member";

export type SessionCategory =
  | "engineering"
  | "analytics"
  | "design"
  | "docs"
  | "operations"
  | "crm";

export type SessionStatus =
  | "active"
  | "idle"
  | "interrupted"
  | "recoverable"
  | "restored";

export type SessionSource = "web_sdk" | "extension" | "manual";

export type SnapshotStatus = "available" | "restoring" | "restored" | "expired";

export type SyncStatus = "synced" | "pending" | "syncing" | "failed";

export type SnapshotTrigger = "auto" | "manual" | "pre-crash";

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

export type DeviceStatus = "active" | "revoked";

export type DeviceSyncStatus =
  | "idle"
  | "syncing"
  | "synced"
  | "error"
  | "offline";

export type ConflictClassification =
  | "concurrent_device_divergence"
  | "lineage_divergence"
  | "competing_local_newer"
  | "competing_remote_newer"
  | "idempotency_payload_mismatch"
  | "concurrent_upload_race"
  | "deleted_or_unavailable_remote"
  | "concurrent_restore_conflict";

export type ConflictResolutionStatus = "open" | "resolved" | "dismissed";

export type ConflictResolutionStrategy =
  | "keep_local"
  | "keep_remote"
  | "keep_both"
  | "restore_checkpoint"
  | "dismissed";

export type AutoCaptureIntervalSec = 30 | 60 | 180;

export type BackgroundJobType =
  | "verify_snapshot_payload"
  | "detect_stale_sessions"
  | "enforce_retention_policy"
  | "retry_sync_dispatch"
  | "deliver_notification";

export type BackgroundJobStatus =
  | "pending"
  | "running"
  | "completed"
  | "failed"
  | "dead_letter";

export type ProfileRow = {
  id: string;
  username: string | null;
  display_name: string;
  avatar_initials: string;
  role_label: string;
  created_at: string;
  updated_at: string;
};

export type ProfileInsert = {
  id: string;
  username?: string | null;
  display_name?: string;
  avatar_initials?: string;
  role_label?: string;
  created_at?: string;
  updated_at?: string;
};

export type ProfileUpdate = {
  username?: string | null;
  display_name?: string;
  avatar_initials?: string;
  role_label?: string;
  updated_at?: string;
};

export type UserPreferencesRow = {
  user_id: string;
  auto_capture_interval_sec: AutoCaptureIntervalSec;
  notify_on_interruption: boolean;
  notify_on_sync_failure: boolean;
  confirm_before_restore: boolean;
  retain_snapshots_limit: number;
  version: number;
  created_at: string;
  updated_at: string;
};

export type UserPreferencesInsert = {
  user_id: string;
  auto_capture_interval_sec?: AutoCaptureIntervalSec;
  notify_on_interruption?: boolean;
  notify_on_sync_failure?: boolean;
  confirm_before_restore?: boolean;
  retain_snapshots_limit?: number;
  version?: number;
  created_at?: string;
  updated_at?: string;
};

export type UserPreferencesUpdate = {
  auto_capture_interval_sec?: AutoCaptureIntervalSec;
  notify_on_interruption?: boolean;
  notify_on_sync_failure?: boolean;
  confirm_before_restore?: boolean;
  retain_snapshots_limit?: number;
  version?: number;
  updated_at?: string;
};

export type WorkspaceRow = {
  id: string;
  owner_id: string;
  name: string;
  slug: string;
  description: string;
  initials: string;
  accent_token: WorkspaceAccentToken;
  environment: WorkspaceEnvironment;
  version: number;
  created_at: string;
  updated_at: string;
};

export type WorkspaceInsert = {
  id?: string;
  owner_id: string;
  name: string;
  slug: string;
  description?: string;
  initials: string;
  accent_token?: WorkspaceAccentToken;
  environment?: WorkspaceEnvironment;
  version?: number;
  created_at?: string;
  updated_at?: string;
};

export type WorkspaceUpdate = {
  owner_id?: string;
  name?: string;
  slug?: string;
  description?: string;
  initials?: string;
  accent_token?: WorkspaceAccentToken;
  environment?: WorkspaceEnvironment;
  version?: number;
  updated_at?: string;
};

export type WorkspaceMemberRow = {
  workspace_id: string;
  user_id: string;
  role: WorkspaceRole;
  created_at: string;
  updated_at: string;
};

export type WorkspaceMemberInsert = {
  workspace_id: string;
  user_id: string;
  role?: WorkspaceRole;
  created_at?: string;
  updated_at?: string;
};

export type WorkspaceMemberUpdate = {
  role?: WorkspaceRole;
  updated_at?: string;
};

export type DeviceRow = {
  id: string;
  user_id: string;
  fingerprint_hash: string;
  device_label: string;
  browser_label: string;
  platform: string;
  extension_version: string;
  status: DeviceStatus;
  revoked_at: string | null;
  last_sync_at: string | null;
  sync_status: DeviceSyncStatus;
  metadata: Record<string, Json | undefined>;
  last_seen_at: string;
  created_at: string;
  updated_at: string;
};

export type DeviceInsert = {
  id?: string;
  user_id: string;
  fingerprint_hash: string;
  device_label: string;
  browser_label: string;
  platform?: string;
  extension_version?: string;
  status?: DeviceStatus;
  revoked_at?: string | null;
  last_sync_at?: string | null;
  sync_status?: DeviceSyncStatus;
  metadata?: Record<string, Json | undefined>;
  last_seen_at?: string;
  created_at?: string;
  updated_at?: string;
};

export type DeviceUpdate = {
  device_label?: string;
  browser_label?: string;
  platform?: string;
  extension_version?: string;
  status?: DeviceStatus;
  revoked_at?: string | null;
  last_sync_at?: string | null;
  sync_status?: DeviceSyncStatus;
  metadata?: Record<string, Json | undefined>;
  last_seen_at?: string;
  updated_at?: string;
};

export type SnapshotConflictRow = {
  id: string;
  workspace_id: string;
  session_id: string;
  user_id: string;
  conflict_key: string;
  classification: ConflictClassification;
  local_snapshot_id: string | null;
  remote_snapshot_id: string | null;
  local_device_id: string | null;
  remote_device_id: string | null;
  local_fingerprint: string | null;
  remote_fingerprint: string | null;
  local_summary: Record<string, Json | undefined>;
  remote_summary: Record<string, Json | undefined>;
  resolution_status: ConflictResolutionStatus;
  resolution_strategy: ConflictResolutionStrategy | null;
  resolved_snapshot_id: string | null;
  resolved_by_user_id: string | null;
  resolved_at: string | null;
  audit_log: Json[];
  version: number;
  created_at: string;
  updated_at: string;
};

export type SnapshotConflictInsert = {
  id?: string;
  workspace_id: string;
  session_id: string;
  user_id: string;
  conflict_key: string;
  classification: ConflictClassification;
  local_snapshot_id?: string | null;
  remote_snapshot_id?: string | null;
  local_device_id?: string | null;
  remote_device_id?: string | null;
  local_fingerprint?: string | null;
  remote_fingerprint?: string | null;
  local_summary?: Record<string, Json | undefined>;
  remote_summary?: Record<string, Json | undefined>;
  resolution_status?: ConflictResolutionStatus;
  resolution_strategy?: ConflictResolutionStrategy | null;
  resolved_snapshot_id?: string | null;
  resolved_by_user_id?: string | null;
  resolved_at?: string | null;
  audit_log?: Json[];
  version?: number;
  created_at?: string;
  updated_at?: string;
};

export type SnapshotConflictUpdate = {
  local_snapshot_id?: string | null;
  remote_snapshot_id?: string | null;
  local_summary?: Record<string, Json | undefined>;
  remote_summary?: Record<string, Json | undefined>;
  resolution_status?: ConflictResolutionStatus;
  resolution_strategy?: ConflictResolutionStrategy | null;
  resolved_snapshot_id?: string | null;
  resolved_by_user_id?: string | null;
  resolved_at?: string | null;
  audit_log?: Json[];
  version?: number;
  updated_at?: string;
};

export type SessionRow = {
  id: string;
  workspace_id: string;
  user_id: string;
  device_id: string;
  name: string;
  application_label: string;
  domain_label: string;
  category: SessionCategory;
  status: SessionStatus;
  source: SessionSource;
  last_activity_at: string;
  captured_at: string | null;
  heartbeat_at: string;
  is_recoverable: boolean;
  recovery_readiness_percent: number;
  tab_count: number;
  form_draft_count: number;
  scroll_restorable: boolean;
  interruption_reason: string | null;
  latest_snapshot_id: string | null;
  version: number;
  created_at: string;
  updated_at: string;
};

export type SessionInsert = {
  id?: string;
  workspace_id: string;
  user_id: string;
  device_id: string;
  name: string;
  application_label?: string;
  domain_label?: string;
  category?: SessionCategory;
  status?: SessionStatus;
  source?: SessionSource;
  last_activity_at?: string;
  captured_at?: string | null;
  heartbeat_at?: string;
  is_recoverable?: boolean;
  recovery_readiness_percent?: number;
  tab_count?: number;
  form_draft_count?: number;
  scroll_restorable?: boolean;
  interruption_reason?: string | null;
  latest_snapshot_id?: string | null;
  version?: number;
  created_at?: string;
  updated_at?: string;
};

export type SessionUpdate = {
  name?: string;
  application_label?: string;
  domain_label?: string;
  category?: SessionCategory;
  status?: SessionStatus;
  source?: SessionSource;
  last_activity_at?: string;
  captured_at?: string | null;
  heartbeat_at?: string;
  is_recoverable?: boolean;
  recovery_readiness_percent?: number;
  tab_count?: number;
  form_draft_count?: number;
  scroll_restorable?: boolean;
  interruption_reason?: string | null;
  latest_snapshot_id?: string | null;
  version?: number;
  updated_at?: string;
};

export type SnapshotRow = {
  id: string;
  workspace_id: string;
  session_id: string;
  user_id: string;
  device_id: string;
  parent_snapshot_id: string | null;
  name: string;
  description: string;
  status: SnapshotStatus;
  sync_status: SyncStatus;
  trigger: SnapshotTrigger;
  tab_count: number;
  preserved_tabs: Json[];
  form_draft_count: number;
  scroll_position_saved: boolean;
  size_bytes: number;
  checksum_sha256: string;
  storage_object_key: string | null;
  idempotency_key: string;
  created_at: string;
};

export type SnapshotInsert = {
  id?: string;
  workspace_id: string;
  session_id: string;
  user_id: string;
  device_id: string;
  parent_snapshot_id?: string | null;
  name: string;
  description?: string;
  status?: SnapshotStatus;
  sync_status?: SyncStatus;
  trigger?: SnapshotTrigger;
  tab_count?: number;
  preserved_tabs?: Json[];
  form_draft_count?: number;
  scroll_position_saved?: boolean;
  size_bytes?: number;
  checksum_sha256: string;
  storage_object_key?: string | null;
  idempotency_key: string;
  created_at?: string;
};

export type SnapshotUpdate = {
  status?: SnapshotStatus;
  sync_status?: SyncStatus;
};

export type RecoveryPointRow = {
  id: string;
  workspace_id: string;
  session_id: string;
  snapshot_id: string;
  title: string;
  description: string;
  priority: RecoveryPriority;
  readiness_percent: number;
  status: SnapshotStatus;
  is_recommended: boolean;
  created_at: string;
  updated_at: string;
};

export type RecoveryPointInsert = {
  id?: string;
  workspace_id: string;
  session_id: string;
  snapshot_id: string;
  title: string;
  description?: string;
  priority?: RecoveryPriority;
  readiness_percent?: number;
  status?: SnapshotStatus;
  is_recommended?: boolean;
  created_at?: string;
  updated_at?: string;
};

export type RecoveryPointUpdate = {
  title?: string;
  description?: string;
  priority?: RecoveryPriority;
  readiness_percent?: number;
  status?: SnapshotStatus;
  is_recommended?: boolean;
  updated_at?: string;
};

export type SyncActivityRow = {
  id: string;
  workspace_id: string;
  session_id: string | null;
  snapshot_id: string | null;
  actor_user_id: string | null;
  category: ActivityEventCategory;
  title: string;
  description: string;
  status: SyncStatus;
  payload_bytes: number | null;
  retry_count: number;
  error_message: string | null;
  idempotency_key: string | null;
  correlation_id: string;
  created_at: string;
  updated_at: string;
};

export type SyncActivityInsert = {
  id?: string;
  workspace_id: string;
  session_id?: string | null;
  snapshot_id?: string | null;
  actor_user_id?: string | null;
  category: ActivityEventCategory;
  title: string;
  description?: string;
  status?: SyncStatus;
  payload_bytes?: number | null;
  retry_count?: number;
  error_message?: string | null;
  idempotency_key?: string | null;
  correlation_id?: string;
  created_at?: string;
  updated_at?: string;
};

export type SyncActivityUpdate = {
  status?: SyncStatus;
  retry_count?: number;
  error_message?: string | null;
  updated_at?: string;
};

export type NotificationRow = {
  id: string;
  workspace_id: string;
  user_id: string;
  type: NotificationType;
  title: string;
  message: string;
  read: boolean;
  read_at: string | null;
  created_at: string;
  updated_at: string;
};

export type NotificationInsert = {
  id?: string;
  workspace_id: string;
  user_id: string;
  type: NotificationType;
  title: string;
  message?: string;
  read?: boolean;
  read_at?: string | null;
  created_at?: string;
  updated_at?: string;
};

export type NotificationUpdate = {
  read?: boolean;
  read_at?: string | null;
  updated_at?: string;
};

export type BackgroundJobRow = {
  id: string;
  workspace_id: string | null;
  actor_user_id: string | null;
  job_type: BackgroundJobType;
  payload: Record<string, Json | undefined>;
  status: BackgroundJobStatus;
  priority: number;
  idempotency_key: string;
  attempts: number;
  max_attempts: number;
  run_at: string;
  locked_by: string | null;
  last_worker_id: string | null;
  locked_at: string | null;
  lease_expires_at: string | null;
  completed_at: string | null;
  last_error: string | null;
  correlation_id: string;
  created_at: string;
  updated_at: string;
};

export type BackgroundJobInsert = {
  id?: string;
  workspace_id?: string | null;
  actor_user_id?: string | null;
  job_type: BackgroundJobType;
  payload?: Record<string, Json | undefined>;
  status?: BackgroundJobStatus;
  priority?: number;
  idempotency_key: string;
  attempts?: number;
  max_attempts?: number;
  run_at?: string;
  locked_by?: string | null;
  last_worker_id?: string | null;
  locked_at?: string | null;
  lease_expires_at?: string | null;
  completed_at?: string | null;
  last_error?: string | null;
  correlation_id?: string;
  created_at?: string;
  updated_at?: string;
};

export type BackgroundJobUpdate = {
  status?: BackgroundJobStatus;
  attempts?: number;
  run_at?: string;
  locked_by?: string | null;
  last_worker_id?: string | null;
  locked_at?: string | null;
  lease_expires_at?: string | null;
  completed_at?: string | null;
  last_error?: string | null;
  updated_at?: string;
};

export type BackgroundJobDlqRow = {
  id: string;
  original_job_id: string;
  workspace_id: string | null;
  job_type: string;
  payload: Record<string, Json | undefined>;
  idempotency_key: string;
  attempts: number;
  max_attempts: number;
  final_error: string;
  correlation_id: string;
  failed_at: string;
};

export type BackgroundJobDlqInsert = {
  id?: string;
  original_job_id: string;
  workspace_id?: string | null;
  job_type: string;
  payload?: Record<string, Json | undefined>;
  idempotency_key: string;
  attempts: number;
  max_attempts: number;
  final_error: string;
  correlation_id: string;
  failed_at?: string;
};

export type BackgroundJobDlqUpdate = {
  final_error?: string;
};

export type Database = {
  __InternalSupabase: {
    PostgrestVersion: "12";
  };
  public: {
    Tables: {
      profiles: {
        Row: ProfileRow;
        Insert: ProfileInsert;
        Update: ProfileUpdate;
        Relationships: [];
      };
      user_preferences: {
        Row: UserPreferencesRow;
        Insert: UserPreferencesInsert;
        Update: UserPreferencesUpdate;
        Relationships: [
          {
            foreignKeyName: "user_preferences_user_id_fkey";
            columns: ["user_id"];
            isOneToOne: true;
            referencedRelation: "profiles";
            referencedColumns: ["id"];
          },
        ];
      };
      workspaces: {
        Row: WorkspaceRow;
        Insert: WorkspaceInsert;
        Update: WorkspaceUpdate;
        Relationships: [
          {
            foreignKeyName: "workspaces_owner_id_fkey";
            columns: ["owner_id"];
            isOneToOne: false;
            referencedRelation: "profiles";
            referencedColumns: ["id"];
          },
        ];
      };
      workspace_members: {
        Row: WorkspaceMemberRow;
        Insert: WorkspaceMemberInsert;
        Update: WorkspaceMemberUpdate;
        Relationships: [
          {
            foreignKeyName: "workspace_members_workspace_id_fkey";
            columns: ["workspace_id"];
            isOneToOne: false;
            referencedRelation: "workspaces";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "workspace_members_user_id_fkey";
            columns: ["user_id"];
            isOneToOne: false;
            referencedRelation: "profiles";
            referencedColumns: ["id"];
          },
        ];
      };
      devices: {
        Row: DeviceRow;
        Insert: DeviceInsert;
        Update: DeviceUpdate;
        Relationships: [
          {
            foreignKeyName: "devices_user_id_fkey";
            columns: ["user_id"];
            isOneToOne: false;
            referencedRelation: "profiles";
            referencedColumns: ["id"];
          },
        ];
      };
      sessions: {
        Row: SessionRow;
        Insert: SessionInsert;
        Update: SessionUpdate;
        Relationships: [
          {
            foreignKeyName: "sessions_workspace_id_fkey";
            columns: ["workspace_id"];
            isOneToOne: false;
            referencedRelation: "workspaces";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "sessions_user_id_fkey";
            columns: ["user_id"];
            isOneToOne: false;
            referencedRelation: "profiles";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "sessions_device_owner_fk";
            columns: ["device_id", "user_id"];
            isOneToOne: false;
            referencedRelation: "devices";
            referencedColumns: ["id", "user_id"];
          },
          {
            foreignKeyName: "sessions_latest_snapshot_fk";
            columns: ["latest_snapshot_id", "workspace_id", "id"];
            isOneToOne: false;
            referencedRelation: "snapshots";
            referencedColumns: ["id", "workspace_id", "session_id"];
          },
        ];
      };
      snapshots: {
        Row: SnapshotRow;
        Insert: SnapshotInsert;
        Update: SnapshotUpdate;
        Relationships: [
          {
            foreignKeyName: "snapshots_workspace_id_fkey";
            columns: ["workspace_id"];
            isOneToOne: false;
            referencedRelation: "workspaces";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "snapshots_session_workspace_fk";
            columns: ["session_id", "workspace_id"];
            isOneToOne: false;
            referencedRelation: "sessions";
            referencedColumns: ["id", "workspace_id"];
          },
          {
            foreignKeyName: "snapshots_device_owner_fk";
            columns: ["device_id", "user_id"];
            isOneToOne: false;
            referencedRelation: "devices";
            referencedColumns: ["id", "user_id"];
          },
          {
            foreignKeyName: "snapshots_parent_lineage_fk";
            columns: ["parent_snapshot_id", "workspace_id", "session_id"];
            isOneToOne: false;
            referencedRelation: "snapshots";
            referencedColumns: ["id", "workspace_id", "session_id"];
          },
        ];
      };
      snapshot_conflicts: {
        Row: SnapshotConflictRow;
        Insert: SnapshotConflictInsert;
        Update: SnapshotConflictUpdate;
        Relationships: [
          {
            foreignKeyName: "snapshot_conflicts_workspace_id_fkey";
            columns: ["workspace_id"];
            isOneToOne: false;
            referencedRelation: "workspaces";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "snapshot_conflicts_session_workspace_fk";
            columns: ["session_id", "workspace_id"];
            isOneToOne: false;
            referencedRelation: "sessions";
            referencedColumns: ["id", "workspace_id"];
          },
        ];
      };
      recovery_points: {
        Row: RecoveryPointRow;
        Insert: RecoveryPointInsert;
        Update: RecoveryPointUpdate;
        Relationships: [
          {
            foreignKeyName: "recovery_points_workspace_id_fkey";
            columns: ["workspace_id"];
            isOneToOne: false;
            referencedRelation: "workspaces";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "recovery_points_snapshot_tuple_fk";
            columns: ["snapshot_id", "workspace_id", "session_id"];
            isOneToOne: false;
            referencedRelation: "snapshots";
            referencedColumns: ["id", "workspace_id", "session_id"];
          },
        ];
      };
      sync_activities: {
        Row: SyncActivityRow;
        Insert: SyncActivityInsert;
        Update: SyncActivityUpdate;
        Relationships: [
          {
            foreignKeyName: "sync_activities_workspace_id_fkey";
            columns: ["workspace_id"];
            isOneToOne: false;
            referencedRelation: "workspaces";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "sync_activities_session_workspace_fk";
            columns: ["session_id", "workspace_id"];
            isOneToOne: false;
            referencedRelation: "sessions";
            referencedColumns: ["id", "workspace_id"];
          },
          {
            foreignKeyName: "sync_activities_snapshot_workspace_fk";
            columns: ["snapshot_id", "workspace_id"];
            isOneToOne: false;
            referencedRelation: "snapshots";
            referencedColumns: ["id", "workspace_id"];
          },
          {
            foreignKeyName: "sync_activities_actor_user_id_fkey";
            columns: ["actor_user_id"];
            isOneToOne: false;
            referencedRelation: "profiles";
            referencedColumns: ["id"];
          },
        ];
      };
      notifications: {
        Row: NotificationRow;
        Insert: NotificationInsert;
        Update: NotificationUpdate;
        Relationships: [
          {
            foreignKeyName: "notifications_workspace_id_fkey";
            columns: ["workspace_id"];
            isOneToOne: false;
            referencedRelation: "workspaces";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "notifications_user_id_fkey";
            columns: ["user_id"];
            isOneToOne: false;
            referencedRelation: "profiles";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "notifications_workspace_member_fk";
            columns: ["workspace_id", "user_id"];
            isOneToOne: false;
            referencedRelation: "workspace_members";
            referencedColumns: ["workspace_id", "user_id"];
          },
        ];
      };
      background_jobs: {
        Row: BackgroundJobRow;
        Insert: BackgroundJobInsert;
        Update: BackgroundJobUpdate;
        Relationships: [
          {
            foreignKeyName: "background_jobs_workspace_id_fkey";
            columns: ["workspace_id"];
            isOneToOne: false;
            referencedRelation: "workspaces";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "background_jobs_actor_user_id_fkey";
            columns: ["actor_user_id"];
            isOneToOne: false;
            referencedRelation: "profiles";
            referencedColumns: ["id"];
          },
        ];
      };
      background_job_dlq: {
        Row: BackgroundJobDlqRow;
        Insert: BackgroundJobDlqInsert;
        Update: BackgroundJobDlqUpdate;
        Relationships: [
          {
            foreignKeyName: "background_job_dlq_original_job_id_fkey";
            columns: ["original_job_id"];
            isOneToOne: true;
            referencedRelation: "background_jobs";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "background_job_dlq_workspace_id_fkey";
            columns: ["workspace_id"];
            isOneToOne: false;
            referencedRelation: "workspaces";
            referencedColumns: ["id"];
          },
        ];
      };
    };
    Views: Record<string, never>;
    Functions: {
      is_workspace_member: {
        Args: { p_workspace_id: string };
        Returns: boolean;
      };
      has_workspace_role: {
        Args: { p_workspace_id: string; p_roles: string[] };
        Returns: boolean;
      };
    };
  };
};
