import type { RelaySupabaseClient } from "../client.js";
import { DatabaseError, mapSupabaseDatabaseError } from "../errors.js";
import type {
  ConflictClassification,
  ConflictResolutionStatus,
  ConflictResolutionStrategy,
  Json,
  SnapshotConflictInsert,
  SnapshotConflictRow,
  SnapshotRow,
} from "../types.js";
import { assertNonEmptyId, clampLimit, type ListOptions } from "./types.js";

export interface SnapshotSyncListOptions extends ListOptions {
  userId: string;
  workspaceId?: string;
  deviceId?: string;
  createdAfter?: string;
  offset?: number;
  order?: "asc" | "desc";
}

export interface ConflictListOptions extends ListOptions {
  workspaceId?: string;
  sessionId?: string;
  resolutionStatus?: ConflictResolutionStatus;
  offset?: number;
}

export interface CreateConflictInput {
  workspaceId: string;
  sessionId: string;
  userId: string;
  conflictKey: string;
  classification: ConflictClassification;
  localSnapshotId?: string | null;
  remoteSnapshotId?: string | null;
  localDeviceId?: string | null;
  remoteDeviceId?: string | null;
  localFingerprint?: string | null;
  remoteFingerprint?: string | null;
  localSummary?: Record<string, Json | undefined>;
  remoteSummary?: Record<string, Json | undefined>;
  detectedAtIso?: string;
}

export interface CreateConflictResult {
  conflict: SnapshotConflictRow;
  deduplicated: boolean;
}

export interface ResolveConflictInput {
  conflictId: string;
  actorUserId: string;
  expectedVersion?: number;
  resolutionStatus: Exclude<ConflictResolutionStatus, "open">;
  resolutionStrategy: ConflictResolutionStrategy;
  resolvedSnapshotId?: string | null;
  note?: string;
  resolvedAtIso?: string;
}

export interface ResolveConflictResult {
  conflict: SnapshotConflictRow;
  idempotentReplay: boolean;
}

export interface ConflictRepository {
  listConflicts(options?: ConflictListOptions): Promise<SnapshotConflictRow[]>;
  getConflictById(conflictId: string): Promise<SnapshotConflictRow | null>;
  createOrDeduplicateConflict(input: CreateConflictInput): Promise<CreateConflictResult>;
  resolveConflict(input: ResolveConflictInput): Promise<ResolveConflictResult>;
  listSnapshotsForSync(options: SnapshotSyncListOptions): Promise<SnapshotRow[]>;
  countSnapshotsForSync(
    options: Pick<
      SnapshotSyncListOptions,
      "userId" | "workspaceId" | "deviceId" | "createdAfter"
    >,
  ): Promise<number | null>;
}

export function createConflictRepository(client: RelaySupabaseClient): ConflictRepository {
  async function findByConflictKey(
    workspaceId: string,
    conflictKey: string,
  ): Promise<SnapshotConflictRow | null> {
    const { data, error } = await client
      .from("snapshot_conflicts")
      .select("*")
      .eq("workspace_id", assertNonEmptyId(workspaceId, "workspaceId"))
      .eq("conflict_key", assertNonEmptyId(conflictKey, "conflictKey"))
      .maybeSingle();

    if (error) {
      throw mapSupabaseDatabaseError(error, "checking conflict key");
    }
    return data;
  }

  return {
    async listConflicts(options?: ConflictListOptions): Promise<SnapshotConflictRow[]> {
      const limit = clampLimit(options?.limit);
      const offset = options?.offset;
      try {
        let query = client.from("snapshot_conflicts").select("*");
        if (options?.workspaceId !== undefined) {
          query = query.eq("workspace_id", assertNonEmptyId(options.workspaceId, "workspaceId"));
        }
        if (options?.sessionId !== undefined) {
          query = query.eq("session_id", assertNonEmptyId(options.sessionId, "sessionId"));
        }
        if (options?.resolutionStatus !== undefined) {
          query = query.eq("resolution_status", options.resolutionStatus);
        }

        const ordered = query.order("updated_at", { ascending: false });
        const { data, error } =
          offset !== undefined
            ? await ordered.order("id", { ascending: false }).range(offset, offset + limit - 1)
            : await ordered.limit(limit);

        if (error) {
          throw mapSupabaseDatabaseError(error, "listing snapshot conflicts");
        }
        return data ?? [];
      } catch (err) {
        throw mapSupabaseDatabaseError(err, "listing snapshot conflicts");
      }
    },

    async getConflictById(conflictId: string): Promise<SnapshotConflictRow | null> {
      const normalizedId = assertNonEmptyId(conflictId, "conflictId");
      try {
        const { data, error } = await client
          .from("snapshot_conflicts")
          .select("*")
          .eq("id", normalizedId)
          .maybeSingle();

        if (error) {
          throw mapSupabaseDatabaseError(error, "fetching snapshot conflict");
        }
        return data;
      } catch (err) {
        throw mapSupabaseDatabaseError(err, "fetching snapshot conflict");
      }
    },

    async createOrDeduplicateConflict(input: CreateConflictInput): Promise<CreateConflictResult> {
      const workspaceId = assertNonEmptyId(input.workspaceId, "workspaceId");
      const sessionId = assertNonEmptyId(input.sessionId, "sessionId");
      const userId = assertNonEmptyId(input.userId, "userId");
      const conflictKey = assertNonEmptyId(input.conflictKey, "conflictKey");
      const nowIso = input.detectedAtIso ?? new Date().toISOString();

      try {
        const existing = await findByConflictKey(workspaceId, conflictKey);
        if (existing) {
          return { conflict: existing, deduplicated: true };
        }

        const initialAudit: Json[] = [
          {
            event: "detected",
            at: nowIso,
            actorUserId: userId,
            classification: input.classification,
          },
        ];

        const payload: SnapshotConflictInsert = {
          workspace_id: workspaceId,
          session_id: sessionId,
          user_id: userId,
          conflict_key: conflictKey,
          classification: input.classification,
          local_snapshot_id: input.localSnapshotId ?? null,
          remote_snapshot_id: input.remoteSnapshotId ?? null,
          local_device_id: input.localDeviceId ?? null,
          remote_device_id: input.remoteDeviceId ?? null,
          local_fingerprint: input.localFingerprint ?? null,
          remote_fingerprint: input.remoteFingerprint ?? null,
          local_summary: input.localSummary ?? {},
          remote_summary: input.remoteSummary ?? {},
          resolution_status: "open",
          resolution_strategy: null,
          resolved_snapshot_id: null,
          resolved_by_user_id: null,
          resolved_at: null,
          audit_log: initialAudit,
          created_at: nowIso,
          updated_at: nowIso,
        };

        const { data, error } = await client
          .from("snapshot_conflicts")
          .insert(payload)
          .select("*")
          .single();

        if (error) {
          if (error.code === "23505") {
            const raced = await findByConflictKey(workspaceId, conflictKey);
            if (raced) {
              return { conflict: raced, deduplicated: true };
            }
          }
          throw mapSupabaseDatabaseError(error, "creating snapshot conflict");
        }

        if (!data) {
          throw new DatabaseError({
            code: "UNEXPECTED_ERROR",
            message: "Conflict creation did not return a record",
            statusCode: 500,
          });
        }

        return { conflict: data, deduplicated: false };
      } catch (err) {
        throw mapSupabaseDatabaseError(err, "creating snapshot conflict");
      }
    },

    async resolveConflict(input: ResolveConflictInput): Promise<ResolveConflictResult> {
      const conflictId = assertNonEmptyId(input.conflictId, "conflictId");
      const actorUserId = assertNonEmptyId(input.actorUserId, "actorUserId");
      const nowIso = input.resolvedAtIso ?? new Date().toISOString();

      try {
        const existing = await this.getConflictById(conflictId);
        if (!existing) {
          throw new DatabaseError({
            code: "NOT_FOUND",
            message: "Snapshot conflict not found",
            statusCode: 404,
          });
        }

        const desiredResolvedSnapshot = input.resolvedSnapshotId ?? null;
        if (
          existing.resolution_status === input.resolutionStatus &&
          existing.resolution_strategy === input.resolutionStrategy &&
          (existing.resolved_snapshot_id ?? null) === desiredResolvedSnapshot
        ) {
          return { conflict: existing, idempotentReplay: true };
        }

        if (
          input.expectedVersion !== undefined &&
          existing.version !== input.expectedVersion
        ) {
          throw new DatabaseError({
            code: "CONSTRAINT_VIOLATION",
            message: "Conflict record changed concurrently; refresh conflicts before resolving",
            statusCode: 409,
          });
        }

        if (existing.resolution_status === "resolved") {
          throw new DatabaseError({
            code: "CONSTRAINT_VIOLATION",
            message: "Conflict was already resolved with a different strategy",
            statusCode: 409,
          });
        }

        const nextAudit: Json[] = [
          ...existing.audit_log,
          {
            event: input.resolutionStatus,
            strategy: input.resolutionStrategy,
            at: nowIso,
            actorUserId,
            resolvedSnapshotId: desiredResolvedSnapshot,
            ...(input.note ? { note: input.note } : {}),
          },
        ];

        const { data, error } = await client
          .from("snapshot_conflicts")
          .update({
            resolution_status: input.resolutionStatus,
            resolution_strategy: input.resolutionStrategy,
            resolved_snapshot_id: desiredResolvedSnapshot,
            resolved_by_user_id: actorUserId,
            resolved_at: nowIso,
            audit_log: nextAudit,
          })
          .eq("id", conflictId)
          .eq("version", existing.version)
          .select("*")
          .maybeSingle();

        if (error) {
          throw mapSupabaseDatabaseError(error, "resolving snapshot conflict");
        }

        if (!data) {
          throw new DatabaseError({
            code: "CONSTRAINT_VIOLATION",
            message: "Conflict update raced with another modification; reload conflict",
            statusCode: 409,
          });
        }

        return { conflict: data, idempotentReplay: false };
      } catch (err) {
        throw mapSupabaseDatabaseError(err, "resolving snapshot conflict");
      }
    },

    async listSnapshotsForSync(options: SnapshotSyncListOptions): Promise<SnapshotRow[]> {
      const normalizedUserId = assertNonEmptyId(options.userId, "userId");
      const limit = clampLimit(options.limit);
      const offset = options.offset;
      const ascending = options.order !== "desc";
      try {
        let query = client
          .from("snapshots")
          .select("*")
          .eq("user_id", normalizedUserId);

        if (options.workspaceId !== undefined) {
          query = query.eq("workspace_id", assertNonEmptyId(options.workspaceId, "workspaceId"));
        }
        if (options.deviceId !== undefined) {
          query = query.eq("device_id", assertNonEmptyId(options.deviceId, "deviceId"));
        }
        if (options.createdAfter !== undefined) {
          query = query.gt("created_at", options.createdAfter);
        }

        const ordered = query.order("created_at", { ascending });
        const { data, error } =
          offset !== undefined
            ? await ordered.order("id", { ascending }).range(offset, offset + limit - 1)
            : await ordered.order("id", { ascending }).limit(limit);

        if (error) {
          throw mapSupabaseDatabaseError(error, "listing sync snapshots");
        }
        return data ?? [];
      } catch (err) {
        throw mapSupabaseDatabaseError(err, "listing sync snapshots");
      }
    },

    async countSnapshotsForSync(
      options: Pick<
        SnapshotSyncListOptions,
        "userId" | "workspaceId" | "deviceId" | "createdAfter"
      >,
    ): Promise<number | null> {
      const normalizedUserId = assertNonEmptyId(options.userId, "userId");
      try {
        let query = client
          .from("snapshots")
          .select("id", { count: "exact", head: true })
          .eq("user_id", normalizedUserId);

        if (options.workspaceId !== undefined) {
          query = query.eq("workspace_id", assertNonEmptyId(options.workspaceId, "workspaceId"));
        }
        if (options.deviceId !== undefined) {
          query = query.eq("device_id", assertNonEmptyId(options.deviceId, "deviceId"));
        }
        if (options.createdAfter !== undefined) {
          query = query.gt("created_at", options.createdAfter);
        }

        const { count, error } = await query;
        if (error) {
          return null;
        }
        return typeof count === "number" && Number.isFinite(count) ? count : null;
      } catch {
        return null;
      }
    },
  };
}
