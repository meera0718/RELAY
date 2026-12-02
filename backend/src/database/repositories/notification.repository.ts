import type { RelaySupabaseClient } from "../client.js";
import { DatabaseError, mapSupabaseDatabaseError } from "../errors.js";
import type { NotificationRow } from "../types.js";
import {
  assertNonEmptyId,
  clampLimit,
  type NotificationListOptions,
  type NotificationRepository,
} from "./types.js";

export function createNotificationRepository(
  client: RelaySupabaseClient,
): NotificationRepository {
  return {
    async listNotifications(
      userId: string,
      options?: NotificationListOptions,
    ): Promise<NotificationRow[]> {
      const normalizedUserId = assertNonEmptyId(userId, "userId");
      const limit = clampLimit(options?.limit);

      try {
        let query = client
          .from("notifications")
          .select("*")
          .eq("user_id", normalizedUserId);

        if (options?.workspaceId !== undefined) {
          query = query.eq(
            "workspace_id",
            assertNonEmptyId(options.workspaceId, "workspaceId"),
          );
        }

        if (options?.unreadOnly === true) {
          query = query.eq("read", false);
        }

        const { data, error } = await query
          .order("created_at", { ascending: false })
          .limit(limit);

        if (error) {
          throw mapSupabaseDatabaseError(error, "listing notifications");
        }
        return data ?? [];
      } catch (err) {
        throw mapSupabaseDatabaseError(err, "listing notifications");
      }
    },

    async markAsRead(
      notificationId: string,
      userId: string,
      readAtIso?: string,
    ): Promise<NotificationRow | null> {
      const normalizedNotificationId = assertNonEmptyId(
        notificationId,
        "notificationId",
      );
      const normalizedUserId = assertNonEmptyId(userId, "userId");

      let effectiveReadAt: string;
      if (readAtIso !== undefined) {
        const trimmed = readAtIso.trim();
        if (!trimmed || Number.isNaN(Date.parse(trimmed))) {
          throw new DatabaseError({
            code: "INVALID_OPERATION",
            message: "readAtIso must be a valid ISO timestamp",
            statusCode: 400,
          });
        }
        effectiveReadAt = trimmed;
      } else {
        effectiveReadAt = new Date().toISOString();
      }

      try {
        const { data, error } = await client
          .from("notifications")
          .update({
            read: true,
            read_at: effectiveReadAt,
          })
          .eq("id", normalizedNotificationId)
          .eq("user_id", normalizedUserId)
          .select("*")
          .maybeSingle();

        if (error) {
          throw mapSupabaseDatabaseError(error, "marking notification as read");
        }
        return data;
      } catch (err) {
        throw mapSupabaseDatabaseError(err, "marking notification as read");
      }
    },
  };
}
