import type { RelaySupabaseClient } from "../client.js";
import { DatabaseError, mapSupabaseDatabaseError } from "../errors.js";
import type {
  Json,
  SnapshotInsert,
  SnapshotRow,
  SnapshotTrigger,
  SyncStatus,
} from "../types.js";
import {
  assertNonEmptyId,
  clampLimit,
  type ListOptions,
  type SnapshotRepository,
} from "./types.js";

const DEFAULT_LINEAGE_DEPTH = 32;
const MAX_LINEAGE_DEPTH = 100;

export interface SnapshotListOptions extends ListOptions {
  offset?: number;
  userId?: string;
}

export interface CreateSnapshotInput {
  id?: string;
  workspaceId: string;
  sessionId: string;
  userId: string;
  deviceId: string;
  parentSnapshotId: string | null;
  name: string;
  description: string;
  trigger: SnapshotTrigger;
  preservedTabs: Json[];
  tabCount: number;
  formDraftCount: number;
  scrollPositionSaved: boolean;
  sizeBytes: number;
  checksumSha256: string;
  storageObjectKey?: string | null;
  syncStatus?: SyncStatus;
  idempotencyKey: string;
}

export interface CreateSnapshotResult {
  snapshot: SnapshotRow;
  deduplicated: boolean;
}

export interface ExtendedSnapshotRepository extends SnapshotRepository {
  listSnapshotsBySession(
    sessionId: string,
    options?: SnapshotListOptions,
  ): Promise<SnapshotRow[]>;
  getSnapshotById(
    snapshotId: string,
    userId?: string,
  ): Promise<SnapshotRow | null>;
  findSnapshotByIdempotencyKey(
    workspaceId: string,
    idempotencyKey: string,
  ): Promise<SnapshotRow | null>;
  getSnapshotLineage(
    snapshotId: string,
    maxDepth?: number,
    userId?: string,
  ): Promise<SnapshotRow[]>;
  createSnapshot(input: CreateSnapshotInput): Promise<CreateSnapshotResult>;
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

export function createSnapshotRepository(
  client: RelaySupabaseClient,
): ExtendedSnapshotRepository {
  async function fetchSnapshotById(
    snapshotId: string,
    userId?: string,
  ): Promise<SnapshotRow | null> {
    const normalizedSnapshotId = assertNonEmptyId(snapshotId, "snapshotId");
    try {
      let query = client
        .from("snapshots")
        .select("*")
        .eq("id", normalizedSnapshotId);

      if (userId !== undefined) {
        query = query.eq("user_id", assertNonEmptyId(userId, "userId"));
      }

      const { data, error } = await query.maybeSingle();

      if (error) {
        throw mapSupabaseDatabaseError(error, "fetching snapshot");
      }
      return data;
    } catch (err) {
      throw mapSupabaseDatabaseError(err, "fetching snapshot");
    }
  }

  return {
    async listSnapshotsBySession(
      sessionId: string,
      options?: SnapshotListOptions,
    ): Promise<SnapshotRow[]> {
      const normalizedSessionId = assertNonEmptyId(sessionId, "sessionId");
      const limit = clampLimit(options?.limit);
      const offset = parseOptionalOffset(options?.offset);
      try {
        let query = client
          .from("snapshots")
          .select("*")
          .eq("session_id", normalizedSessionId);

        if (options?.userId !== undefined) {
          query = query.eq(
            "user_id",
            assertNonEmptyId(options.userId, "userId"),
          );
        }

        const orderedQuery = query.order("created_at", { ascending: false });
        const { data, error } =
          offset !== undefined
            ? await orderedQuery
                .order("id", { ascending: false })
                .range(offset, offset + limit - 1)
            : await orderedQuery.limit(limit);

        if (error) {
          throw mapSupabaseDatabaseError(error, "listing snapshots");
        }
        return data ?? [];
      } catch (err) {
        throw mapSupabaseDatabaseError(err, "listing snapshots");
      }
    },

    getSnapshotById: fetchSnapshotById,

    async findSnapshotByIdempotencyKey(
      workspaceId: string,
      idempotencyKey: string,
    ): Promise<SnapshotRow | null> {
      const normalizedWorkspaceId = assertNonEmptyId(workspaceId, "workspaceId");
      const normalizedKey = assertNonEmptyId(idempotencyKey, "idempotencyKey");
      try {
        const { data, error } = await client
          .from("snapshots")
          .select("*")
          .eq("workspace_id", normalizedWorkspaceId)
          .eq("idempotency_key", normalizedKey)
          .maybeSingle();

        if (error) {
          throw mapSupabaseDatabaseError(
            error,
            "checking snapshot idempotency key",
          );
        }
        return data;
      } catch (err) {
        throw mapSupabaseDatabaseError(
          err,
          "checking snapshot idempotency key",
        );
      }
    },

    /**
     * Traverses parent references from the requested snapshot back toward its root ancestor
     * (`child-to-root` order: `[requestedSnapshot, parent, grandparent, ...]`).
     * Enforces cycle detection, bounded depth, and strict workspace/session containment.
     */
    async getSnapshotLineage(
      snapshotId: string,
      maxDepth?: number,
      userId?: string,
    ): Promise<SnapshotRow[]> {
      const depthCap = clampLimit(
        maxDepth,
        DEFAULT_LINEAGE_DEPTH,
        MAX_LINEAGE_DEPTH,
      );
      const lineage: SnapshotRow[] = [];
      const visited = new Set<string>();
      let currentId: string | null = assertNonEmptyId(snapshotId, "snapshotId");
      let expectedWorkspaceId: string | null = null;
      let expectedSessionId: string | null = null;

      while (currentId !== null && lineage.length < depthCap) {
        if (visited.has(currentId)) {
          break;
        }
        visited.add(currentId);

        const snapshot = await fetchSnapshotById(currentId, userId);
        if (!snapshot) {
          break;
        }

        if (expectedWorkspaceId === null) {
          expectedWorkspaceId = snapshot.workspace_id;
          expectedSessionId = snapshot.session_id;
        } else if (
          snapshot.workspace_id !== expectedWorkspaceId ||
          snapshot.session_id !== expectedSessionId
        ) {
          break;
        }

        lineage.push(snapshot);
        currentId = snapshot.parent_snapshot_id;
      }

      return lineage;
    },

    async createSnapshot(
      input: CreateSnapshotInput,
    ): Promise<CreateSnapshotResult> {
      const workspaceId = assertNonEmptyId(input.workspaceId, "workspaceId");
      const sessionId = assertNonEmptyId(input.sessionId, "sessionId");
      const userId = assertNonEmptyId(input.userId, "userId");
      const deviceId = assertNonEmptyId(input.deviceId, "deviceId");
      const idempotencyKey = assertNonEmptyId(
        input.idempotencyKey,
        "idempotencyKey",
      );
      const parentSnapshotId =
        input.parentSnapshotId === null
          ? null
          : assertNonEmptyId(input.parentSnapshotId, "parentSnapshotId");

      const payload: SnapshotInsert = {
        ...(input.id !== undefined
          ? { id: assertNonEmptyId(input.id, "id") }
          : {}),
        workspace_id: workspaceId,
        session_id: sessionId,
        user_id: userId,
        device_id: deviceId,
        parent_snapshot_id: parentSnapshotId,
        name: input.name,
        description: input.description,
        status: "available",
        sync_status: input.syncStatus ?? "pending",
        trigger: input.trigger,
        tab_count: input.tabCount,
        preserved_tabs: input.preservedTabs,
        form_draft_count: input.formDraftCount,
        scroll_position_saved: input.scrollPositionSaved,
        size_bytes: input.sizeBytes,
        checksum_sha256: input.checksumSha256,
        storage_object_key: input.storageObjectKey ?? null,
        idempotency_key: idempotencyKey,
      };

      try {
        const { data, error } = await client
          .from("snapshots")
          .insert(payload)
          .select("*")
          .single();

        if (!error) {
          return {
            snapshot: data,
            deduplicated: false,
          };
        }

        const errorCode =
          typeof (error as { code?: unknown }).code === "string"
            ? (error as { code: string }).code
            : undefined;

        if (errorCode === "23505") {
          const { data: existing, error: lookupError } = await client
            .from("snapshots")
            .select("*")
            .eq("workspace_id", workspaceId)
            .eq("idempotency_key", idempotencyKey)
            .maybeSingle();

          if (lookupError) {
            throw mapSupabaseDatabaseError(
              lookupError,
              "resolving duplicate snapshot idempotency key",
            );
          }

          if (
            !existing ||
            existing.session_id !== sessionId ||
            existing.user_id !== userId ||
            existing.checksum_sha256 !== input.checksumSha256
          ) {
            throw new DatabaseError({
              code: "CONSTRAINT_VIOLATION",
              message:
                "Idempotency key conflicts with an existing snapshot or belongs to another session",
              statusCode: 409,
              pgCode: "23505",
            });
          }

          return {
            snapshot: existing,
            deduplicated: true,
          };
        }

        throw mapSupabaseDatabaseError(error, "creating snapshot");
      } catch (err) {
        throw mapSupabaseDatabaseError(err, "creating snapshot");
      }
    },
  };
}
