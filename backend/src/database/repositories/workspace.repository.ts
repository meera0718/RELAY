import type { RelaySupabaseClient } from "../client.js";
import { DatabaseError, mapSupabaseDatabaseError } from "../errors.js";
import type {
  WorkspaceAccentToken,
  WorkspaceEnvironment,
  WorkspaceInsert,
  WorkspaceMemberRow,
  WorkspaceRow,
} from "../types.js";
import {
  assertNonEmptyId,
  clampLimit,
  type ListOptions,
  type WorkspaceRepository,
} from "./types.js";

export interface WorkspaceListOptions extends ListOptions {
  offset?: number;
}

export interface ExtendedWorkspaceRepository extends WorkspaceRepository {
  listWorkspaces(options?: WorkspaceListOptions): Promise<WorkspaceRow[]>;
  createDefaultWorkspace(userId: string): Promise<WorkspaceRow>;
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

export function createWorkspaceRepository(
  client: RelaySupabaseClient,
): ExtendedWorkspaceRepository {
  return {
    async listWorkspaces(
      options?: WorkspaceListOptions,
    ): Promise<WorkspaceRow[]> {
      const limit = clampLimit(options?.limit);
      const offset = parseOptionalOffset(options?.offset);
      try {
        const baseQuery = client
          .from("workspaces")
          .select("*")
          .order("updated_at", { ascending: false });

        const { data, error } =
          offset !== undefined
            ? await baseQuery
              .order("id", { ascending: false })
              .range(offset, offset + limit - 1)
            : await baseQuery.limit(limit);

        if (error) {
          throw mapSupabaseDatabaseError(error, "listing workspaces");
        }
        return data ?? [];
      } catch (err) {
        throw mapSupabaseDatabaseError(err, "listing workspaces");
      }
    },

    async getWorkspaceById(workspaceId: string): Promise<WorkspaceRow | null> {
      const normalizedWorkspaceId = assertNonEmptyId(workspaceId, "workspaceId");
      try {
        const { data, error } = await client
          .from("workspaces")
          .select("*")
          .eq("id", normalizedWorkspaceId)
          .maybeSingle();

        if (error) {
          throw mapSupabaseDatabaseError(error, "fetching workspace");
        }
        return data;
      } catch (err) {
        throw mapSupabaseDatabaseError(err, "fetching workspace");
      }
    },

    async getMembership(
      workspaceId: string,
      userId: string,
    ): Promise<WorkspaceMemberRow | null> {
      const normalizedWorkspaceId = assertNonEmptyId(workspaceId, "workspaceId");
      const normalizedUserId = assertNonEmptyId(userId, "userId");
      try {
        const { data, error } = await client
          .from("workspace_members")
          .select("*")
          .eq("workspace_id", normalizedWorkspaceId)
          .eq("user_id", normalizedUserId)
          .maybeSingle();

        if (error) {
          throw mapSupabaseDatabaseError(error, "fetching workspace membership");
        }
        return data;
      } catch (err) {
        throw mapSupabaseDatabaseError(err, "fetching workspace membership");
      }
    },

    async createDefaultWorkspace(userId: string): Promise<WorkspaceRow> {
      const ownerId = assertNonEmptyId(userId, "userId");
      const slug = `relay-${ownerId.slice(0, 8).toLowerCase()}`;
      const insertPayload: WorkspaceInsert = {
        owner_id: ownerId,
        name: "Personal Continuity",
        slug,
        description: "Default cross-device workflow continuity workspace",
        initials: "RL",
        accent_token: "accent",
        environment: "Production" satisfies WorkspaceEnvironment,
      };
      try {
        const { data, error } = await client
          .from("workspaces")
          .insert(insertPayload)
          .select("*")
          .single();

        if (error) {
          throw mapSupabaseDatabaseError(error, "creating default workspace");
        }
        return data;
      } catch (err) {
        throw mapSupabaseDatabaseError(err, "creating default workspace");
      }
    },
  };
}
