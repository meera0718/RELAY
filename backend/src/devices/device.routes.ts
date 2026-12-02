import type { FastifyInstance } from "fastify";
import { z } from "zod";
import {
  extractBearerToken,
  type AuthenticatePreHandler,
} from "../auth/authentication.js";
import type { UserDatabaseClientFactory } from "../database/client.js";
import { createConflictRepository } from "../database/repositories/conflict.repository.js";
import { createDeviceRepository } from "../database/repositories/device.repository.js";
import { createProfileRepository } from "../database/repositories/profile.repository.js";
import type { DeviceRow, DeviceStatus, DeviceSyncStatus } from "../database/types.js";

const CONTROL_CHAR_PATTERN = /[\u0000-\u001F\u007F]/;

const deviceParamsSchema = z.strictObject({
  deviceId: z.uuid({ message: "deviceId must be a valid UUID" }),
});

const emptyQuerySchema = z.strictObject({});

const registerDeviceBodySchema = z.strictObject({
  fingerprintHash: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-f0-9]{64}$/, "fingerprintHash must be a 64-character SHA-256 hex digest"),
  deviceLabel: z
    .string()
    .trim()
    .min(1, "deviceLabel is required")
    .max(120, "deviceLabel exceeds 120 characters")
    .refine((v) => !CONTROL_CHAR_PATTERN.test(v), "deviceLabel contains invalid characters"),
  browserLabel: z
    .string()
    .trim()
    .min(1, "browserLabel is required")
    .max(120, "browserLabel exceeds 120 characters")
    .refine((v) => !CONTROL_CHAR_PATTERN.test(v), "browserLabel contains invalid characters"),
  platform: z
    .string()
    .trim()
    .min(1)
    .max(64)
    .refine((v) => !CONTROL_CHAR_PATTERN.test(v), "platform contains invalid characters")
    .optional()
    .default("unknown"),
  extensionVersion: z
    .string()
    .trim()
    .max(32)
    .refine((v) => !CONTROL_CHAR_PATTERN.test(v), "extensionVersion contains invalid characters")
    .optional()
    .default("0.1.0"),
});

const updateDeviceBodySchema = z
  .strictObject({
    deviceLabel: z
      .string()
      .trim()
      .min(1, "deviceLabel cannot be empty")
      .max(120, "deviceLabel exceeds 120 characters")
      .refine((v) => !CONTROL_CHAR_PATTERN.test(v), "deviceLabel contains invalid characters")
      .optional(),
    syncStatus: z.enum(["idle", "syncing", "synced", "error", "offline"]).optional(),
    lastSeenAt: z.iso.datetime({ message: "lastSeenAt must be ISO datetime" }).optional(),
    lastSyncAt: z.iso.datetime({ message: "lastSyncAt must be ISO datetime" }).optional(),
    extensionVersion: z.string().trim().max(32).optional(),
  })
  .refine(
    (b) =>
      b.deviceLabel !== undefined ||
      b.syncStatus !== undefined ||
      b.lastSeenAt !== undefined ||
      b.lastSyncAt !== undefined ||
      b.extensionVersion !== undefined,
    { message: "At least one updatable device field is required" },
  );

export interface DeviceDto {
  id: string;
  userId: string;
  fingerprintHash: string;
  deviceLabel: string;
  browserLabel: string;
  platform: string;
  extensionVersion: string;
  status: DeviceStatus;
  revokedAt: string | null;
  lastSyncAt: string | null;
  syncStatus: DeviceSyncStatus;
  lastSeenAt: string;
  createdAt: string;
  updatedAt: string;
  snapshotCount?: number;
}

export interface DeviceRoutesOptions {
  authenticate: AuthenticatePreHandler;
  databaseClientFactory: UserDatabaseClientFactory;
}

export function toDeviceDto(row: DeviceRow, snapshotCount?: number): DeviceDto {
  return {
    id: row.id,
    userId: row.user_id,
    fingerprintHash: row.fingerprint_hash,
    deviceLabel: row.device_label,
    browserLabel: row.browser_label,
    platform: row.platform,
    extensionVersion: row.extension_version ?? "",
    status: row.status ?? "active",
    revokedAt: row.revoked_at ?? null,
    lastSyncAt: row.last_sync_at ?? null,
    syncStatus: row.sync_status ?? "idle",
    lastSeenAt: row.last_seen_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    ...(snapshotCount !== undefined ? { snapshotCount } : {}),
  };
}

export async function registerDeviceRoutes(
  app: FastifyInstance,
  options: DeviceRoutesOptions,
): Promise<void> {
  app.post(
    "/api/v1/devices/register",
    {
      preHandler: options.authenticate,
      bodyLimit: 16_384,
    },
    async (request, reply) => {
      const authUser = request.authUser;
      const extracted = extractBearerToken(request.headers.authorization);
      if (!authUser || !extracted.ok) {
        return reply.status(401).send({
          error: { code: "UNAUTHORIZED", message: "Authentication required" },
        });
      }

      emptyQuerySchema.parse(request.query);
      const body = registerDeviceBodySchema.parse(request.body);
      const client = options.databaseClientFactory(extracted.token);
      const profileRepo = createProfileRepository(client);
      await profileRepo.ensureProfile(authUser.id, authUser.email).catch(() => null);
      const deviceRepo = createDeviceRepository(client);

      const result = await deviceRepo.registerOrTouchDevice({
        userId: authUser.id,
        fingerprintHash: body.fingerprintHash,
        deviceLabel: body.deviceLabel,
        browserLabel: body.browserLabel,
        platform: body.platform,
        extensionVersion: body.extensionVersion,
      });

      return reply.status(result.created ? 201 : 200).send({
        data: toDeviceDto(result.device),
        created: result.created,
      });
    },
  );

  app.get(
    "/api/v1/devices",
    {
      preHandler: options.authenticate,
    },
    async (request, reply) => {
      const authUser = request.authUser;
      const extracted = extractBearerToken(request.headers.authorization);
      if (!authUser || !extracted.ok) {
        return reply.status(401).send({
          error: { code: "UNAUTHORIZED", message: "Authentication required" },
        });
      }

      emptyQuerySchema.parse(request.query);
      const client = options.databaseClientFactory(extracted.token);
      const profileRepo = createProfileRepository(client);
      await profileRepo.ensureProfile(authUser.id, authUser.email).catch(() => null);
      const deviceRepo = createDeviceRepository(client);
      const conflictRepo = createConflictRepository(client);

      const devices = await deviceRepo.listDevicesByUser(authUser.id, { limit: 100 });
      const recentSnapshots = await conflictRepo.listSnapshotsForSync({
        userId: authUser.id,
        limit: 200,
      });

      const countsByDevice = new Map<string, number>();
      for (const snap of recentSnapshots) {
        countsByDevice.set(snap.device_id, (countsByDevice.get(snap.device_id) ?? 0) + 1);
      }

      return reply.status(200).send({
        data: devices.map((d) => toDeviceDto(d, countsByDevice.get(d.id) ?? 0)),
      });
    },
  );

  app.patch(
    "/api/v1/devices/:deviceId",
    {
      preHandler: options.authenticate,
      bodyLimit: 16_384,
    },
    async (request, reply) => {
      const authUser = request.authUser;
      const extracted = extractBearerToken(request.headers.authorization);
      if (!authUser || !extracted.ok) {
        return reply.status(401).send({
          error: { code: "UNAUTHORIZED", message: "Authentication required" },
        });
      }

      emptyQuerySchema.parse(request.query);
      const { deviceId } = deviceParamsSchema.parse(request.params);
      const body = updateDeviceBodySchema.parse(request.body);
      const client = options.databaseClientFactory(extracted.token);
      const profileRepo = createProfileRepository(client);
      await profileRepo.ensureProfile(authUser.id, authUser.email).catch(() => null);
      const deviceRepo = createDeviceRepository(client);

      const updated = await deviceRepo.updateDevice(deviceId, authUser.id, body);
      if (!updated) {
        return reply.status(404).send({
          error: { code: "NOT_FOUND", message: "Device not found" },
        });
      }

      return reply.status(200).send({ data: toDeviceDto(updated) });
    },
  );

  app.post(
    "/api/v1/devices/:deviceId/revoke",
    {
      preHandler: options.authenticate,
      bodyLimit: 4096,
    },
    async (request, reply) => {
      const authUser = request.authUser;
      const extracted = extractBearerToken(request.headers.authorization);
      if (!authUser || !extracted.ok) {
        return reply.status(401).send({
          error: { code: "UNAUTHORIZED", message: "Authentication required" },
        });
      }

      emptyQuerySchema.parse(request.query);
      const { deviceId } = deviceParamsSchema.parse(request.params);
      const client = options.databaseClientFactory(extracted.token);
      const profileRepo = createProfileRepository(client);
      await profileRepo.ensureProfile(authUser.id, authUser.email).catch(() => null);
      const deviceRepo = createDeviceRepository(client);

      const revoked = await deviceRepo.revokeDevice(deviceId, authUser.id);
      if (!revoked) {
        return reply.status(404).send({
          error: { code: "NOT_FOUND", message: "Device not found" },
        });
      }

      return reply.status(200).send({ data: toDeviceDto(revoked) });
    },
  );
}
