import type { RelaySupabaseClient } from "../client.js";
import { DatabaseError, mapSupabaseDatabaseError } from "../errors.js";
import type { SessionInsert, SessionRow, SessionSource } from "../types.js";
import {
  assertNonEmptyId,
  clampLimit,
  type SessionListOptions,
  type SessionRepository,
} from "./types.js";

export interface ScopedSessionListOptions extends SessionListOptions {
  userId?: string;
  offset?: number;
}

export interface CreateSessionInput {
  workspaceId: string;
  userId: string;
  deviceId: string;
  name: string;
  source?: SessionSource;
}

export interface ExtendedSessionRepository extends SessionRepository {
  listSessions(options?: ScopedSessionListOptions): Promise<SessionRow[]>;
  getSessionById(
    sessionId: string,
    userId?: string,
  ): Promise<SessionRow | null>;
  createSession(input: CreateSessionInput): Promise<SessionRow>;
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

export function createSessionRepository(
  client: RelaySupabaseClient,
): ExtendedSessionRepository {
  return {
    async listSessions(
      options?: ScopedSessionListOptions,
    ): Promise<SessionRow[]> {
      const limit = clampLimit(options?.limit);
      const offset = parseOptionalOffset(options?.offset);
      try {
        let query = client.from("sessions").select("*");

        if (options?.userId !== undefined) {
          query = query.eq(
            "user_id",
            assertNonEmptyId(options.userId, "userId"),
          );
        }

        if (options?.workspaceId !== undefined) {
          query = query.eq(
            "workspace_id",
            assertNonEmptyId(options.workspaceId, "workspaceId"),
          );
        }

        if (options?.status !== undefined) {
          query = query.eq("status", options.status);
        }

        const orderedQuery = query.order("last_activity_at", {
          ascending: false,
        });

        const { data, error } =
          offset !== undefined
            ? await orderedQuery
                .order("id", { ascending: false })
                .range(offset, offset + limit - 1)
            : await orderedQuery.limit(limit);

        if (error) {
          throw mapSupabaseDatabaseError(error, "listing sessions");
        }
        return data ?? [];
      } catch (err) {
        throw mapSupabaseDatabaseError(err, "listing sessions");
      }
    },

    async getSessionById(
      sessionId: string,
      userId?: string,
    ): Promise<SessionRow | null> {
      const normalizedSessionId = assertNonEmptyId(sessionId, "sessionId");
      try {
        let query = client
          .from("sessions")
          .select("*")
          .eq("id", normalizedSessionId);

        if (userId !== undefined) {
          query = query.eq("user_id", assertNonEmptyId(userId, "userId"));
        }

        const { data, error } = await query.maybeSingle();

        if (error) {
          throw mapSupabaseDatabaseError(error, "fetching session");
        }
        return data;
      } catch (err) {
        throw mapSupabaseDatabaseError(err, "fetching session");
      }
    },

    async createSession(input: CreateSessionInput): Promise<SessionRow> {
      const insertPayload: SessionInsert = {
        workspace_id: assertNonEmptyId(input.workspaceId, "workspaceId"),
        user_id: assertNonEmptyId(input.userId, "userId"),
        device_id: assertNonEmptyId(input.deviceId, "deviceId"),
        name: input.name.trim(),
        source: input.source ?? "extension",
        status: "active",
      };
      try {
        const { data, error } = await client
          .from("sessions")
          .insert(insertPayload)
          .select("*")
          .single();

        if (error) {
          throw mapSupabaseDatabaseError(error, "creating session");
        }
        return data;
      } catch (err) {
        throw mapSupabaseDatabaseError(err, "creating session");
      }
    },
  };
}
