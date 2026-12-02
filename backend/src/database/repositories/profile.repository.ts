import type { RelaySupabaseClient } from "../client.js";
import { mapSupabaseDatabaseError } from "../errors.js";
import type {
  AutoCaptureIntervalSec,
  ProfileRow,
  UserPreferencesRow,
  UserPreferencesUpdate,
} from "../types.js";
import { assertNonEmptyId, type ProfileRepository } from "./types.js";

export interface ExtendedProfileRepository extends ProfileRepository {
  ensureProfile(userId: string, email?: string): Promise<ProfileRow | null>;
  upsertPreferences(
    userId: string,
    update: {
      autoCaptureIntervalSec?: AutoCaptureIntervalSec;
      notifyOnInterruption?: boolean;
      notifyOnSyncFailure?: boolean;
      confirmBeforeRestore?: boolean;
      retainSnapshotsLimit?: number;
    },
  ): Promise<UserPreferencesRow>;
}

function buildDefaultProfileFields(email?: string): {
  display_name: string;
  avatar_initials: string;
} {
  const localPart = (email ?? "").split("@")[0]?.trim() ?? "";
  const displayName = (localPart || "RELAY User").slice(0, 120);
  const alphaNum = displayName.replace(/[^A-Za-z0-9]/g, "").toUpperCase();
  const initials = (alphaNum.slice(0, 2) || "RL").padEnd(1, "R");
  return {
    display_name: displayName,
    avatar_initials: initials,
  };
}

export function createProfileRepository(
  client: RelaySupabaseClient,
): ExtendedProfileRepository {
  return {
    async getProfile(userId: string): Promise<ProfileRow | null> {
      const normalizedUserId = assertNonEmptyId(userId, "userId");
      try {
        const { data, error } = await client
          .from("profiles")
          .select("*")
          .eq("id", normalizedUserId)
          .maybeSingle();

        if (error) {
          throw mapSupabaseDatabaseError(error, "fetching user profile");
        }
        return data;
      } catch (err) {
        throw mapSupabaseDatabaseError(err, "fetching user profile");
      }
    },

    async ensureProfile(userId: string, email?: string): Promise<ProfileRow | null> {
      const normalizedUserId = assertNonEmptyId(userId, "userId");
      try {
        const existing = await this.getProfile(normalizedUserId);
        if (existing) {
          return existing;
        }
        const defaults = buildDefaultProfileFields(email);
        const { data, error } = await client
          .from("profiles")
          .insert({
            id: normalizedUserId,
            display_name: defaults.display_name,
            avatar_initials: defaults.avatar_initials,
          })
          .select("*")
          .maybeSingle();

        if (error) {
          if (error.code === "23505") {
            return await this.getProfile(normalizedUserId);
          }
          throw mapSupabaseDatabaseError(error, "creating default user profile");
        }
        return data;
      } catch (err) {
        throw mapSupabaseDatabaseError(err, "ensuring user profile");
      }
    },

    async getPreferences(userId: string): Promise<UserPreferencesRow | null> {
      const normalizedUserId = assertNonEmptyId(userId, "userId");
      try {
        const { data, error } = await client
          .from("user_preferences")
          .select("*")
          .eq("user_id", normalizedUserId)
          .maybeSingle();

        if (error) {
          throw mapSupabaseDatabaseError(error, "fetching user preferences");
        }
        return data;
      } catch (err) {
        throw mapSupabaseDatabaseError(err, "fetching user preferences");
      }
    },

    async upsertPreferences(userId, update): Promise<UserPreferencesRow> {
      const normalizedUserId = assertNonEmptyId(userId, "userId");
      try {
        const existing = await this.getPreferences(normalizedUserId);
        if (!existing) {
          const { data, error } = await client
            .from("user_preferences")
            .insert({
              user_id: normalizedUserId,
              ...(update.autoCaptureIntervalSec !== undefined
                ? { auto_capture_interval_sec: update.autoCaptureIntervalSec }
                : {}),
              ...(update.notifyOnInterruption !== undefined
                ? { notify_on_interruption: update.notifyOnInterruption }
                : {}),
              ...(update.notifyOnSyncFailure !== undefined
                ? { notify_on_sync_failure: update.notifyOnSyncFailure }
                : {}),
              ...(update.confirmBeforeRestore !== undefined
                ? { confirm_before_restore: update.confirmBeforeRestore }
                : {}),
              ...(update.retainSnapshotsLimit !== undefined
                ? { retain_snapshots_limit: update.retainSnapshotsLimit }
                : {}),
            })
            .select("*")
            .single();

          if (error) {
            throw mapSupabaseDatabaseError(error, "creating user preferences");
          }
          return data;
        }

        const patch: UserPreferencesUpdate = {
          ...(update.autoCaptureIntervalSec !== undefined
            ? { auto_capture_interval_sec: update.autoCaptureIntervalSec }
            : {}),
          ...(update.notifyOnInterruption !== undefined
            ? { notify_on_interruption: update.notifyOnInterruption }
            : {}),
          ...(update.notifyOnSyncFailure !== undefined
            ? { notify_on_sync_failure: update.notifyOnSyncFailure }
            : {}),
          ...(update.confirmBeforeRestore !== undefined
            ? { confirm_before_restore: update.confirmBeforeRestore }
            : {}),
          ...(update.retainSnapshotsLimit !== undefined
            ? { retain_snapshots_limit: update.retainSnapshotsLimit }
            : {}),
        };

        if (Object.keys(patch).length === 0) {
          return existing;
        }

        const { data, error } = await client
          .from("user_preferences")
          .update(patch)
          .eq("user_id", normalizedUserId)
          .select("*")
          .single();

        if (error) {
          throw mapSupabaseDatabaseError(error, "updating user preferences");
        }
        return data;
      } catch (err) {
        throw mapSupabaseDatabaseError(err, "updating user preferences");
      }
    },
  };
}
