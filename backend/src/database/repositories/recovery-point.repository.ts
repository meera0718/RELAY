import type { RelaySupabaseClient } from "../client.js";
import { DatabaseError, mapSupabaseDatabaseError } from "../errors.js";
import type {
  RecoveryPointInsert,
  RecoveryPointRow,
  RecoveryPriority,
} from "../types.js";
import {
  assertNonEmptyId,
  clampLimit,
  type RecoveryPointListOptions,
  type RecoveryPointRepository,
} from "./types.js";

export interface ExtendedRecoveryPointListOptions
  extends RecoveryPointListOptions {
  offset?: number;
}

export interface CreateRecoveryPointInput {
  workspaceId: string;
  sessionId: string;
  snapshotId: string;
  title: string;
  description: string;
  priority: RecoveryPriority;
  readinessPercent: number;
  isRecommended: boolean;
}

export interface ExtendedRecoveryPointRepository
  extends RecoveryPointRepository {
  listRecoveryPointsByWorkspace(
    options: ExtendedRecoveryPointListOptions,
  ): Promise<RecoveryPointRow[]>;
  createRecoveryPoint(
    input: CreateRecoveryPointInput,
  ): Promise<RecoveryPointRow>;
}

function parseOptionalOffset(offset: number | undefined): number | undefined {
  if (offset === undefined) {
    return undefined;
  }
  if (!Number.isInteger(offset) || offset < 0) {
    throw new DatabaseError({
      code: "INVALID_OPERATION",
      message: "offset must be a non-negative integer",
      statusCode: 400,
    });
  }
  return offset;
}

export function createRecoveryPointRepository(
  client: RelaySupabaseClient,
): ExtendedRecoveryPointRepository {
  return {
    async listRecoveryPointsByWorkspace(
      options: ExtendedRecoveryPointListOptions,
    ): Promise<RecoveryPointRow[]> {
      const normalizedWorkspaceId = assertNonEmptyId(
        options.workspaceId,
        "workspaceId",
      );
      const limit = clampLimit(options.limit);
      const offset = parseOptionalOffset(options.offset);

      try {
        let query = client
          .from("recovery_points")
          .select("*")
          .eq("workspace_id", normalizedWorkspaceId);

        if (options.sessionId !== undefined) {
          query = query.eq(
            "session_id",
            assertNonEmptyId(options.sessionId, "sessionId"),
          );
        }

        if (options.onlyRecommended === true) {
          query = query.eq("is_recommended", true);
        }

        const orderedQuery = query
          .order("is_recommended", { ascending: false })
          .order("readiness_percent", { ascending: false })
          .order("created_at", { ascending: false });

        const { data, error } =
          offset !== undefined
            ? await orderedQuery
                .order("id", { ascending: false })
                .range(offset, offset + limit - 1)
            : await orderedQuery.limit(limit);

        if (error) {
          throw mapSupabaseDatabaseError(error, "listing recovery points");
        }
        return data ?? [];
      } catch (err) {
        throw mapSupabaseDatabaseError(err, "listing recovery points");
      }
    },

    async getRecoveryPointById(
      recoveryPointId: string,
    ): Promise<RecoveryPointRow | null> {
      const normalizedRecoveryPointId = assertNonEmptyId(
        recoveryPointId,
        "recoveryPointId",
      );
      try {
        const { data, error } = await client
          .from("recovery_points")
          .select("*")
          .eq("id", normalizedRecoveryPointId)
          .maybeSingle();

        if (error) {
          throw mapSupabaseDatabaseError(error, "fetching recovery point");
        }
        return data;
      } catch (err) {
        throw mapSupabaseDatabaseError(err, "fetching recovery point");
      }
    },

    async createRecoveryPoint(
      input: CreateRecoveryPointInput,
    ): Promise<RecoveryPointRow> {
      const workspaceId = assertNonEmptyId(input.workspaceId, "workspaceId");
      const sessionId = assertNonEmptyId(input.sessionId, "sessionId");
      const snapshotId = assertNonEmptyId(input.snapshotId, "snapshotId");

      const payload: RecoveryPointInsert = {
        workspace_id: workspaceId,
        session_id: sessionId,
        snapshot_id: snapshotId,
        title: input.title,
        description: input.description,
        priority: input.priority,
        readiness_percent: input.readinessPercent,
        status: "available",
        is_recommended: input.isRecommended,
      };

      try {
        const { data, error } = await client
          .from("recovery_points")
          .insert(payload)
          .select("*")
          .single();

        if (error) {
          throw mapSupabaseDatabaseError(error, "creating recovery point");
        }
        return data;
      } catch (err) {
        throw mapSupabaseDatabaseError(err, "creating recovery point");
      }
    },
  };
}
