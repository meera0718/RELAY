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
import { createSessionRepository } from "../database/repositories/session.repository.js";
import { createSyncActivityRepository } from "../database/repositories/sync-activity.repository.js";
import { createWorkspaceRepository } from "../database/repositories/workspace.repository.js";
import type {
  ConflictClassification,
  ConflictResolutionStatus,
  ConflictResolutionStrategy,
  Json,
  SnapshotConflictRow,
} from "../database/types.js";
import { toDeviceDto } from "../devices/device.routes.js";

const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 100;
const MAX_OFFSET = 100_000;

const limitQuerySchema = z
  .string()
  .regex(/^[1-9]\d*$/, "limit must be an integer between 1 and 100")
  .transform((raw) => Number.parseInt(raw, 10))
  .pipe(z.number().int().min(1).max(MAX_LIMIT));

const offsetQuerySchema = z
  .string()
  .regex(/^(0|[1-9]\d*)$/, "offset must be a non-negative integer")
  .transform((raw) => Number.parseInt(raw, 10))
  .pipe(z.number().int().min(0).max(MAX_OFFSET));

const syncSnapshotsQuerySchema = z.strictObject({
  workspaceId: z.uuid({ message: "workspaceId must be a valid UUID" }).optional(),
  deviceId: z.uuid({ message: "deviceId must be a valid UUID" }).optional(),
  cursor: z.iso
    .datetime({ offset: true, message: "cursor must be an ISO timestamp" })
    .optional(),
  limit: limitQuerySchema.optional().default(DEFAULT_LIMIT),
  offset: offsetQuerySchema.optional().default(0),
  order: z.enum(["asc", "desc"]).optional().default("asc"),
});

const bootstrapBodySchema = z.strictObject({
  fingerprintHash: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-f0-9]{64}$/, "fingerprintHash must be a 64-character SHA-256 hex digest"),
  deviceLabel: z.string().trim().min(1).max(120),
  browserLabel: z.string().trim().min(1).max(120),
  platform: z.string().trim().min(1).max(64).optional().default("unknown"),
  extensionVersion: z.string().trim().max(32).optional().default("0.1.0"),
  workspaceId: z.uuid().optional(),
  sessionName: z.string().trim().min(1).max(160).optional().default("Chrome Extension Continuity"),
});

const conflictListQuerySchema = z.strictObject({
  workspaceId: z.uuid().optional(),
  sessionId: z.uuid().optional(),
  status: z.enum(["open", "resolved", "dismissed"]).optional(),
  limit: limitQuerySchema.optional().default(DEFAULT_LIMIT),
  offset: offsetQuerySchema.optional().default(0),
});

const conflictParamsSchema = z.strictObject({
  conflictId: z.uuid({ message: "conflictId must be a valid UUID" }),
});

const workspaceParamsSchema = z.strictObject({
  workspaceId: z.uuid({ message: "workspaceId must be a valid UUID" }),
});

const syncActivityQuerySchema = z.strictObject({
  limit: limitQuerySchema.optional().default(30),
});

const summaryObjectSchema = z.record(z.string(), z.unknown()).optional().default({});

const createConflictBodySchema = z.strictObject({
  workspaceId: z.uuid(),
  sessionId: z.uuid(),
  conflictKey: z.string().trim().min(8).max(160),
  classification: z.enum([
    "concurrent_device_divergence",
    "lineage_divergence",
    "competing_local_newer",
    "competing_remote_newer",
    "idempotency_payload_mismatch",
    "concurrent_upload_race",
    "deleted_or_unavailable_remote",
    "concurrent_restore_conflict",
  ]),
  localSnapshotId: z.string().trim().max(128).nullable().optional().default(null),
  remoteSnapshotId: z.uuid().nullable().optional().default(null),
  localDeviceId: z.uuid().nullable().optional().default(null),
  remoteDeviceId: z.uuid().nullable().optional().default(null),
  localFingerprint: z.string().trim().max(128).nullable().optional().default(null),
  remoteFingerprint: z.string().trim().max(128).nullable().optional().default(null),
  localSummary: summaryObjectSchema,
  remoteSummary: summaryObjectSchema,
});

const resolveConflictBodySchema = z.strictObject({
  expectedVersion: z.number().int().min(1).optional(),
  resolutionStatus: z.enum(["resolved", "dismissed"]).optional().default("resolved"),
  resolutionStrategy: z.enum([
    "keep_local",
    "keep_remote",
    "keep_both",
    "restore_checkpoint",
    "dismissed",
  ]),
  resolvedSnapshotId: z.string().trim().max(128).nullable().optional().default(null),
  note: z.string().trim().max(300).optional(),
  confirmed: z.boolean(),
});

export interface ConflictDto {
  id: string;
  workspaceId: string;
  sessionId: string;
  userId: string;
  conflictKey: string;
  classification: ConflictClassification;
  localSnapshotId: string | null;
  remoteSnapshotId: string | null;
  localDeviceId: string | null;
  remoteDeviceId: string | null;
  localFingerprint: string | null;
  remoteFingerprint: string | null;
  localSummary: Record<string, Json | undefined>;
  remoteSummary: Record<string, Json | undefined>;
  resolutionStatus: ConflictResolutionStatus;
  resolutionStrategy: ConflictResolutionStrategy | null;
  resolvedSnapshotId: string | null;
  resolvedByUserId: string | null;
  resolvedAt: string | null;
  auditLog: Json[];
  version: number;
  createdAt: string;
  updatedAt: string;
}

export interface SyncRoutesOptions {
  authenticate: AuthenticatePreHandler;
  databaseClientFactory: UserDatabaseClientFactory;
}

function toConflictDto(row: SnapshotConflictRow): ConflictDto {
  return {
    id: row.id,
    workspaceId: row.workspace_id,
    sessionId: row.session_id,
    userId: row.user_id,
    conflictKey: row.conflict_key,
    classification: row.classification,
    localSnapshotId: row.local_snapshot_id,
    remoteSnapshotId: row.remote_snapshot_id,
    localDeviceId: row.local_device_id,
    remoteDeviceId: row.remote_device_id,
    localFingerprint: row.local_fingerprint,
    remoteFingerprint: row.remote_fingerprint,
    localSummary: row.local_summary,
    remoteSummary: row.remote_summary,
    resolutionStatus: row.resolution_status,
    resolutionStrategy: row.resolution_strategy,
    resolvedSnapshotId: row.resolved_snapshot_id,
    resolvedByUserId: row.resolved_by_user_id,
    resolvedAt: row.resolved_at,
    auditLog: row.audit_log,
    version: row.version,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export async function registerSyncRoutes(
  app: FastifyInstance,
  options: SyncRoutesOptions,
): Promise<void> {
  app.post(
    "/api/v1/sync/bootstrap",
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

      const body = bootstrapBodySchema.parse(request.body);
      const client = options.databaseClientFactory(extracted.token);
      const profileRepo = createProfileRepository(client);
      await profileRepo.ensureProfile(authUser.id, authUser.email).catch(() => null);
      const deviceRepo = createDeviceRepository(client);
      const workspaceRepo = createWorkspaceRepository(client);
      const sessionRepo = createSessionRepository(client);

      const { device } = await deviceRepo.registerOrTouchDevice({
        userId: authUser.id,
        fingerprintHash: body.fingerprintHash,
        deviceLabel: body.deviceLabel,
        browserLabel: body.browserLabel,
        platform: body.platform,
        extensionVersion: body.extensionVersion,
      });

      let workspace = body.workspaceId
        ? await workspaceRepo.getWorkspaceById(body.workspaceId)
        : (await workspaceRepo.listWorkspaces({ limit: 1 }))[0] ?? null;

      if (!workspace && !body.workspaceId) {
        workspace = await workspaceRepo.createDefaultWorkspace(authUser.id);
      }

      if (!workspace) {
        return reply.status(404).send({
          error: { code: "NOT_FOUND", message: "Workspace not found" },
        });
      }

      const existingSessions = await sessionRepo.listSessions({
        userId: authUser.id,
        workspaceId: workspace.id,
        limit: 20,
      });

      const deviceSession =
        existingSessions.find((s) => s.device_id === device.id) ??
        (await sessionRepo.createSession({
          workspaceId: workspace.id,
          userId: authUser.id,
          deviceId: device.id,
          name: body.sessionName,
          source: "extension",
        }));

      return reply.status(200).send({
        data: {
          device: toDeviceDto(device),
          workspaceId: workspace.id,
          workspaceName: workspace.name,
          sessionId: deviceSession.id,
          sessionName: deviceSession.name,
        },
      });
    },
  );

  app.get(
    "/api/v1/sync/snapshots",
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

      const query = syncSnapshotsQuerySchema.parse(request.query);
      const client = options.databaseClientFactory(extracted.token);
      const conflictRepo = createConflictRepository(client);
      const deviceRepo = createDeviceRepository(client);

      const [rows, totalCount, devices] = await Promise.all([
        conflictRepo.listSnapshotsForSync({
          userId: authUser.id,
          workspaceId: query.workspaceId,
          deviceId: query.deviceId,
          createdAfter: query.cursor,
          limit: query.limit + 1,
          offset: query.offset,
          order: query.order,
        }),
        conflictRepo.countSnapshotsForSync({
          userId: authUser.id,
          workspaceId: query.workspaceId,
          deviceId: query.deviceId,
          createdAfter: query.cursor,
        }),
        deviceRepo.listDevicesByUser(authUser.id, { limit: 100 }),
      ]);

      const hasMore = rows.length > query.limit;
      const pageRows = hasMore ? rows.slice(0, query.limit) : rows;
      const deviceLabels = new Map(devices.map((d) => [d.id, d.device_label]));

      const nextCursor =
        pageRows.length > 0
          ? pageRows[pageRows.length - 1]!.created_at
          : (query.cursor ?? null);

      return reply.status(200).send({
        data: pageRows.map((row) => ({
          id: row.id,
          workspaceId: row.workspace_id,
          sessionId: row.session_id,
          userId: row.user_id,
          deviceId: row.device_id,
          deviceLabel: deviceLabels.get(row.device_id) ?? "Connected Device",
          parentSnapshotId: row.parent_snapshot_id,
          name: row.name,
          description: row.description,
          status: row.status,
          syncStatus: row.sync_status,
          trigger: row.trigger,
          tabCount: row.tab_count,
          formDraftCount: row.form_draft_count,
          scrollPositionSaved: row.scroll_position_saved,
          sizeBytes: row.size_bytes,
          checksumSha256: row.checksum_sha256,
          idempotencyKey: row.idempotency_key,
          createdAt: row.created_at,
        })),
        sync: {
          nextCursor,
          hasMore,
          limit: query.limit,
          offset: query.offset,
          ...(totalCount !== null ? { totalCount } : {}),
        },
      });
    },
  );

  app.get(
    "/api/v1/sync/conflicts",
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

      const query = conflictListQuerySchema.parse(request.query);
      const client = options.databaseClientFactory(extracted.token);
      const conflictRepo = createConflictRepository(client);
      const rows = await conflictRepo.listConflicts({
        workspaceId: query.workspaceId,
        sessionId: query.sessionId,
        resolutionStatus: query.status,
        limit: query.limit,
        offset: query.offset,
      });

      return reply.status(200).send({
        data: rows.map(toConflictDto),
        pagination: {
          limit: query.limit,
          offset: query.offset,
        },
      });
    },
  );

  app.post(
    "/api/v1/sync/conflicts",
    {
      preHandler: options.authenticate,
      bodyLimit: 32_768,
    },
    async (request, reply) => {
      const authUser = request.authUser;
      const extracted = extractBearerToken(request.headers.authorization);
      if (!authUser || !extracted.ok) {
        return reply.status(401).send({
          error: { code: "UNAUTHORIZED", message: "Authentication required" },
        });
      }

      const body = createConflictBodySchema.parse(request.body);
      const client = options.databaseClientFactory(extracted.token);
      const workspaceRepo = createWorkspaceRepository(client);
      const membership = await workspaceRepo.getMembership(
        body.workspaceId,
        authUser.id,
      );
      if (!membership) {
        return reply.status(403).send({
          error: {
            code: "PERMISSION_DENIED",
            message: "User is not a member of the target workspace",
          },
        });
      }

      const conflictRepo = createConflictRepository(client);
      const result = await conflictRepo.createOrDeduplicateConflict({
        workspaceId: body.workspaceId,
        sessionId: body.sessionId,
        userId: authUser.id,
        conflictKey: body.conflictKey,
        classification: body.classification,
        localSnapshotId: body.localSnapshotId,
        remoteSnapshotId: body.remoteSnapshotId,
        localDeviceId: body.localDeviceId,
        remoteDeviceId: body.remoteDeviceId,
        localFingerprint: body.localFingerprint,
        remoteFingerprint: body.remoteFingerprint,
        localSummary: body.localSummary as Record<string, Json | undefined>,
        remoteSummary: body.remoteSummary as Record<string, Json | undefined>,
      });

      return reply.status(result.deduplicated ? 200 : 201).send({
        data: toConflictDto(result.conflict),
        deduplicated: result.deduplicated,
      });
    },
  );

  app.post(
    "/api/v1/sync/conflicts/:conflictId/resolve",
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

      const { conflictId } = conflictParamsSchema.parse(request.params);
      const body = resolveConflictBodySchema.parse(request.body);
      if (!body.confirmed && body.resolutionStrategy !== "dismissed") {
        return reply.status(400).send({
          error: {
            code: "VALIDATION_ERROR",
            message: "Explicit user confirmation is required to resolve conflicts",
          },
        });
      }

      const client = options.databaseClientFactory(extracted.token);
      const conflictRepo = createConflictRepository(client);
      const result = await conflictRepo.resolveConflict({
        conflictId,
        actorUserId: authUser.id,
        expectedVersion: body.expectedVersion,
        resolutionStatus:
          body.resolutionStrategy === "dismissed" ? "dismissed" : body.resolutionStatus,
        resolutionStrategy: body.resolutionStrategy,
        resolvedSnapshotId: body.resolvedSnapshotId,
        note: body.note,
      });

      return reply.status(200).send({
        data: toConflictDto(result.conflict),
        idempotentReplay: result.idempotentReplay,
      });
    },
  );

  app.get(
    "/api/v1/workspaces/:workspaceId/sync-activities",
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

      const { workspaceId } = workspaceParamsSchema.parse(request.params);
      const { limit } = syncActivityQuerySchema.parse(request.query);
      const client = options.databaseClientFactory(extracted.token);

      const workspaceRepo = createWorkspaceRepository(client);
      const membership = await workspaceRepo.getMembership(workspaceId, authUser.id);
      if (!membership) {
        return reply.status(404).send({
          error: { code: "NOT_FOUND", message: "Workspace not found" },
        });
      }

      const activityRepo = createSyncActivityRepository(client);
      const rows = await activityRepo.listSyncActivities({
        workspaceId,
        limit,
      });

      return reply.status(200).send({
        data: rows.map((row) => ({
          id: row.id,
          workspaceId: row.workspace_id,
          sessionId: row.session_id,
          snapshotId: row.snapshot_id,
          category: row.category,
          title: row.title,
          description: row.description,
          status: row.status,
          payloadBytes: row.payload_bytes,
          retryCount: row.retry_count,
          errorMessage: row.error_message,
          timestamp: row.created_at,
        })),
      });
    },
  );
}
