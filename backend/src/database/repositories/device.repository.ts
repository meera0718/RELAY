import type { RelaySupabaseClient } from "../client.js";
import { DatabaseError, mapSupabaseDatabaseError } from "../errors.js";
import type { DeviceInsert, DeviceRow, DeviceSyncStatus, DeviceUpdate, Json } from "../types.js";
import { assertNonEmptyId, clampLimit, type ListOptions } from "./types.js";

export interface RegisterDeviceInput {
  userId: string;
  fingerprintHash: string;
  deviceLabel: string;
  browserLabel: string;
  platform: string;
  extensionVersion: string;
  metadata?: Record<string, Json | undefined>;
  nowIso?: string;
}

export interface RegisterDeviceResult {
  device: DeviceRow;
  created: boolean;
}

export interface UpdateDeviceInput {
  deviceLabel?: string;
  browserLabel?: string;
  platform?: string;
  extensionVersion?: string;
  lastSeenAt?: string;
  lastSyncAt?: string;
  syncStatus?: DeviceSyncStatus;
}

export interface DeviceRepository {
  listDevicesByUser(userId: string, options?: ListOptions): Promise<DeviceRow[]>;
  getDeviceById(deviceId: string, userId?: string): Promise<DeviceRow | null>;
  findDeviceByFingerprint(userId: string, fingerprintHash: string): Promise<DeviceRow | null>;
  registerOrTouchDevice(input: RegisterDeviceInput): Promise<RegisterDeviceResult>;
  updateDevice(
    deviceId: string,
    userId: string,
    update: UpdateDeviceInput,
  ): Promise<DeviceRow | null>;
  revokeDevice(
    deviceId: string,
    userId: string,
    revokedAtIso?: string,
  ): Promise<DeviceRow | null>;
}

export function createDeviceRepository(client: RelaySupabaseClient): DeviceRepository {
  async function findByFingerprint(
    userId: string,
    fingerprintHash: string,
  ): Promise<DeviceRow | null> {
    const { data, error } = await client
      .from("devices")
      .select("*")
      .eq("user_id", assertNonEmptyId(userId, "userId"))
      .eq("fingerprint_hash", assertNonEmptyId(fingerprintHash, "fingerprintHash"))
      .maybeSingle();

    if (error) {
      throw mapSupabaseDatabaseError(error, "looking up device fingerprint");
    }
    return data;
  }

  return {
    async listDevicesByUser(userId: string, options?: ListOptions): Promise<DeviceRow[]> {
      const normalizedUserId = assertNonEmptyId(userId, "userId");
      const limit = clampLimit(options?.limit);
      try {
        const { data, error } = await client
          .from("devices")
          .select("*")
          .eq("user_id", normalizedUserId)
          .order("last_seen_at", { ascending: false })
          .limit(limit);

        if (error) {
          throw mapSupabaseDatabaseError(error, "listing devices");
        }
        return data ?? [];
      } catch (err) {
        throw mapSupabaseDatabaseError(err, "listing devices");
      }
    },

    async getDeviceById(deviceId: string, userId?: string): Promise<DeviceRow | null> {
      const normalizedDeviceId = assertNonEmptyId(deviceId, "deviceId");
      try {
        let query = client.from("devices").select("*").eq("id", normalizedDeviceId);
        if (userId !== undefined) {
          query = query.eq("user_id", assertNonEmptyId(userId, "userId"));
        }
        const { data, error } = await query.maybeSingle();
        if (error) {
          throw mapSupabaseDatabaseError(error, "fetching device");
        }
        return data;
      } catch (err) {
        throw mapSupabaseDatabaseError(err, "fetching device");
      }
    },

    findDeviceByFingerprint: findByFingerprint,

    async registerOrTouchDevice(input: RegisterDeviceInput): Promise<RegisterDeviceResult> {
      const userId = assertNonEmptyId(input.userId, "userId");
      const fingerprintHash = assertNonEmptyId(input.fingerprintHash, "fingerprintHash").toLowerCase();
      const nowIso = input.nowIso ?? new Date().toISOString();

      try {
        const existing = await findByFingerprint(userId, fingerprintHash);
        if (existing) {
          if (existing.status === "revoked") {
            throw new DatabaseError({
              code: "PERMISSION_DENIED",
              message: "This device installation has been revoked; generate a new device identity",
              statusCode: 403,
            });
          }

          const updatePayload: DeviceUpdate = {
            last_seen_at: nowIso,
            browser_label: input.browserLabel,
            platform: input.platform,
            extension_version: input.extensionVersion,
            ...(input.deviceLabel.trim() ? { device_label: input.deviceLabel.trim() } : {}),
            ...(input.metadata ? { metadata: input.metadata } : {}),
          };

          const { data: updated, error: updateErr } = await client
            .from("devices")
            .update(updatePayload)
            .eq("id", existing.id)
            .eq("user_id", userId)
            .select("*")
            .maybeSingle();

          if (updateErr) {
            throw mapSupabaseDatabaseError(updateErr, "updating device registration");
          }
          return { device: updated ?? existing, created: false };
        }

        const insertPayload: DeviceInsert = {
          user_id: userId,
          fingerprint_hash: fingerprintHash,
          device_label: input.deviceLabel.trim(),
          browser_label: input.browserLabel,
          platform: input.platform,
          extension_version: input.extensionVersion,
          status: "active",
          sync_status: "idle",
          metadata: input.metadata ?? {},
          last_seen_at: nowIso,
        };

        const { data, error } = await client
          .from("devices")
          .insert(insertPayload)
          .select("*")
          .single();

        if (error) {
          if (error.code === "23505") {
            const raced = await findByFingerprint(userId, fingerprintHash);
            if (raced) {
              if (raced.status === "revoked") {
                throw new DatabaseError({
                  code: "PERMISSION_DENIED",
                  message: "This device installation has been revoked",
                  statusCode: 403,
                });
              }
              return { device: raced, created: false };
            }
          }
          throw mapSupabaseDatabaseError(error, "registering device");
        }

        if (!data) {
          throw new DatabaseError({
            code: "UNEXPECTED_ERROR",
            message: "Device registration did not return created record",
            statusCode: 500,
          });
        }

        return { device: data, created: true };
      } catch (err) {
        throw mapSupabaseDatabaseError(err, "registering device");
      }
    },

    async updateDevice(
      deviceId: string,
      userId: string,
      update: UpdateDeviceInput,
    ): Promise<DeviceRow | null> {
      const normalizedDeviceId = assertNonEmptyId(deviceId, "deviceId");
      const normalizedUserId = assertNonEmptyId(userId, "userId");

      try {
        const existing = await this.getDeviceById(normalizedDeviceId, normalizedUserId);
        if (!existing) {
          return null;
        }
        if (existing.status === "revoked") {
          throw new DatabaseError({
            code: "PERMISSION_DENIED",
            message: "Revoked devices cannot be updated",
            statusCode: 403,
          });
        }

        const payload: DeviceUpdate = {
          ...(update.deviceLabel !== undefined ? { device_label: update.deviceLabel.trim() } : {}),
          ...(update.browserLabel !== undefined ? { browser_label: update.browserLabel } : {}),
          ...(update.platform !== undefined ? { platform: update.platform } : {}),
          ...(update.extensionVersion !== undefined
            ? { extension_version: update.extensionVersion }
            : {}),
          ...(update.lastSeenAt !== undefined ? { last_seen_at: update.lastSeenAt } : {}),
          ...(update.lastSyncAt !== undefined ? { last_sync_at: update.lastSyncAt } : {}),
          ...(update.syncStatus !== undefined ? { sync_status: update.syncStatus } : {}),
        };

        const { data, error } = await client
          .from("devices")
          .update(payload)
          .eq("id", normalizedDeviceId)
          .eq("user_id", normalizedUserId)
          .select("*")
          .maybeSingle();

        if (error) {
          throw mapSupabaseDatabaseError(error, "updating device");
        }
        return data;
      } catch (err) {
        throw mapSupabaseDatabaseError(err, "updating device");
      }
    },

    async revokeDevice(
      deviceId: string,
      userId: string,
      revokedAtIso?: string,
    ): Promise<DeviceRow | null> {
      const normalizedDeviceId = assertNonEmptyId(deviceId, "deviceId");
      const normalizedUserId = assertNonEmptyId(userId, "userId");

      try {
        const existing = await this.getDeviceById(normalizedDeviceId, normalizedUserId);
        if (!existing) {
          return null;
        }
        if (existing.status === "revoked") {
          return existing;
        }

        const nowIso = revokedAtIso ?? new Date().toISOString();
        const { data, error } = await client
          .from("devices")
          .update({
            status: "revoked",
            revoked_at: nowIso,
            sync_status: "offline",
          })
          .eq("id", normalizedDeviceId)
          .eq("user_id", normalizedUserId)
          .select("*")
          .maybeSingle();

        if (error) {
          throw mapSupabaseDatabaseError(error, "revoking device");
        }
        return data;
      } catch (err) {
        throw mapSupabaseDatabaseError(err, "revoking device");
      }
    },
  };
}
