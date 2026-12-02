import { DatabaseError } from "../errors.js";
import type {
  ActivityEventCategory,
  NotificationRow,
  ProfileRow,
  RecoveryPointRow,
  SessionRow,
  SessionStatus,
  SnapshotRow,
  SyncActivityRow,
  SyncStatus,
  UserPreferencesRow,
  WorkspaceMemberRow,
  WorkspaceRow,
} from "../types.js";

export interface ListOptions {
  limit?: number;
}

export interface SessionListOptions extends ListOptions {
  workspaceId?: string;
  status?: SessionStatus;
}

export interface RecoveryPointListOptions extends ListOptions {
  workspaceId: string;
  sessionId?: string;
  onlyRecommended?: boolean;
}

export interface NotificationListOptions extends ListOptions {
  workspaceId?: string;
  unreadOnly?: boolean;
}

export interface SyncActivityListOptions extends ListOptions {
  workspaceId?: string;
  sessionId?: string;
  status?: SyncStatus;
}

export interface CreateSyncActivityInput {
  workspaceId: string;
  actorUserId: string;
  category: ActivityEventCategory;
  title: string;
  description?: string;
  status?: Exclude<SyncStatus, "synced">;
  sessionId?: string | null;
  snapshotId?: string | null;
  payloadBytes?: number | null;
  idempotencyKey?: string | null;
  correlationId?: string;
}

export interface ProfileRepository {
  getProfile(userId: string): Promise<ProfileRow | null>;
  getPreferences(userId: string): Promise<UserPreferencesRow | null>;
}

export interface WorkspaceRepository {
  listWorkspaces(options?: ListOptions): Promise<WorkspaceRow[]>;
  getWorkspaceById(workspaceId: string): Promise<WorkspaceRow | null>;
  getMembership(
    workspaceId: string,
    userId: string,
  ): Promise<WorkspaceMemberRow | null>;
}

export interface SessionRepository {
  listSessions(options?: SessionListOptions): Promise<SessionRow[]>;
  getSessionById(sessionId: string): Promise<SessionRow | null>;
}

export interface SnapshotRepository {
  listSnapshotsBySession(
    sessionId: string,
    options?: ListOptions,
  ): Promise<SnapshotRow[]>;
  getSnapshotById(snapshotId: string): Promise<SnapshotRow | null>;
  getSnapshotLineage(
    snapshotId: string,
    maxDepth?: number,
  ): Promise<SnapshotRow[]>;
}

export interface RecoveryPointRepository {
  listRecoveryPointsByWorkspace(
    options: RecoveryPointListOptions,
  ): Promise<RecoveryPointRow[]>;
  getRecoveryPointById(
    recoveryPointId: string,
  ): Promise<RecoveryPointRow | null>;
}

export interface NotificationRepository {
  listNotifications(
    userId: string,
    options?: NotificationListOptions,
  ): Promise<NotificationRow[]>;
  markAsRead(
    notificationId: string,
    userId: string,
    readAtIso?: string,
  ): Promise<NotificationRow | null>;
}

export interface SyncActivityRepository {
  listSyncActivities(
    options?: SyncActivityListOptions,
  ): Promise<SyncActivityRow[]>;
  createSyncActivity(input: CreateSyncActivityInput): Promise<SyncActivityRow>;
}

export function assertNonEmptyId(value: string, fieldName: string): string {
  const trimmed = value.trim();
  if (!trimmed) {
    throw new DatabaseError({
      code: "INVALID_OPERATION",
      message: `${fieldName} must be a non-empty identifier`,
      statusCode: 400,
    });
  }
  return trimmed;
}

export function clampLimit(
  limit: number | undefined,
  defaultLimit = 50,
  maxLimit = 200,
): number {
  if (limit === undefined) {
    return defaultLimit;
  }
  if (!Number.isFinite(limit) || limit < 1) {
    throw new DatabaseError({
      code: "INVALID_OPERATION",
      message: "limit must be a positive number",
      statusCode: 400,
    });
  }
  return Math.min(maxLimit, Math.trunc(limit));
}
