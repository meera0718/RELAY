import type { RelaySupabaseClient } from "../client.js";
import { DatabaseError, mapSupabaseDatabaseError } from "../errors.js";
import type { SyncActivityInsert, SyncActivityRow } from "../types.js";
import {
  assertNonEmptyId,
  clampLimit,
  type CreateSyncActivityInput,
  type SyncActivityListOptions,
  type SyncActivityRepository,
} from "./types.js";

export function createSyncActivityRepository(
  client: RelaySupabaseClient,
): SyncActivityRepository {
  return {
    async listSyncActivities(
      options?: SyncActivityListOptions,
    ): Promise<SyncActivityRow[]> {
      const limit = clampLimit(options?.limit);

      try {
        let query = client.from("sync_activities").select("*");

        if (options?.workspaceId !== undefined) {
          query = query.eq(
            "workspace_id",
            assertNonEmptyId(options.workspaceId, "workspaceId"),
          );
        }

        if (options?.sessionId !== undefined) {
          query = query.eq(
            "session_id",
            assertNonEmptyId(options.sessionId, "sessionId"),
          );
        }

        if (options?.status !== undefined) {
          query = query.eq("status", options.status);
        }

        const { data, error } = await query
          .order("created_at", { ascending: false })
          .limit(limit);

        if (error) {
          throw mapSupabaseDatabaseError(error, "listing sync activities");
        }
        return data ?? [];
      } catch (err) {
        throw mapSupabaseDatabaseError(err, "listing sync activities");
      }
    },

    async createSyncActivity(
      input: CreateSyncActivityInput,
    ): Promise<SyncActivityRow> {
      const workspaceId = assertNonEmptyId(input.workspaceId, "workspaceId");
      const actorUserId = assertNonEmptyId(input.actorUserId, "actorUserId");
      const title = input.title.trim();

      if (!title) {
        throw new DatabaseError({
          code: "INVALID_OPERATION",
          message: "title must be a non-empty string",
          statusCode: 400,
        });
      }

      const requestedStatus: string = input.status ?? "pending";
      const hasSnapshotRef =
        typeof input.snapshotId === "string" && input.snapshotId.trim().length > 0;
      if (requestedStatus === "synced" && !hasSnapshotRef) {
        throw new DatabaseError({
          code: "INVALID_OPERATION",
          message:
            "Authenticated clients cannot create sync activities with status 'synced' without a snapshotId",
          statusCode: 400,
        });
      }

      if (
        input.payloadBytes !== undefined &&
        input.payloadBytes !== null &&
        (!Number.isFinite(input.payloadBytes) || input.payloadBytes < 0)
      ) {
        throw new DatabaseError({
          code: "INVALID_OPERATION",
          message: "payloadBytes must be a non-negative number",
          statusCode: 400,
        });
      }

      const payload: SyncActivityInsert = {
        workspace_id: workspaceId,
        actor_user_id: actorUserId,
        category: input.category,
        title,
        description: input.description ?? "",
        status: input.status ?? "pending",
        session_id:
          input.sessionId === undefined || input.sessionId === null
            ? null
            : assertNonEmptyId(input.sessionId, "sessionId"),
        snapshot_id:
          input.snapshotId === undefined || input.snapshotId === null
            ? null
            : assertNonEmptyId(input.snapshotId, "snapshotId"),
        payload_bytes: input.payloadBytes ?? null,
        idempotency_key: input.idempotencyKey ?? null,
        ...(input.correlationId !== undefined
          ? {
              correlation_id: assertNonEmptyId(
                input.correlationId,
                "correlationId",
              ),
            }
          : {}),
      };

      try {
        const { data, error } = await client
          .from("sync_activities")
          .insert(payload)
          .select("*")
          .single();

        if (error) {
          throw mapSupabaseDatabaseError(error, "creating sync activity");
        }
        return data;
      } catch (err) {
        throw mapSupabaseDatabaseError(err, "creating sync activity");
      }
    },
  };
}
