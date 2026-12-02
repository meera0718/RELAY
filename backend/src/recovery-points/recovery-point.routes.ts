import type { FastifyInstance } from "fastify";
import { z } from "zod";
import {
  extractBearerToken,
  type AuthenticatePreHandler,
} from "../auth/authentication.js";
import type { UserDatabaseClientFactory } from "../database/client.js";
import { createRecoveryPointRepository } from "../database/repositories/recovery-point.repository.js";
import { createSnapshotRepository } from "../database/repositories/snapshot.repository.js";
import { createWorkspaceRepository } from "../database/repositories/workspace.repository.js";
import type {
  RecoveryPointRow,
  RecoveryPriority,
  SnapshotStatus,
} from "../database/types.js";

const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 100;
const MAX_OFFSET = 100_000;
const MAX_RECOVERY_POINT_BODY_BYTES = 16_384;

const limitQuerySchema = z
  .string({ error: "limit must be an integer between 1 and 100" })
  .regex(/^[1-9]\d*$/, "limit must be an integer between 1 and 100")
  .transform((raw) => Number.parseInt(raw, 10))
  .pipe(
    z
      .number()
      .int()
      .min(1, "limit must be an integer between 1 and 100")
      .max(MAX_LIMIT, "limit must be an integer between 1 and 100"),
  );

const offsetQuerySchema = z
  .string({ error: "offset must be a non-negative integer" })
  .regex(/^(0|[1-9]\d*)$/, "offset must be a non-negative integer")
  .transform((raw) => Number.parseInt(raw, 10))
  .pipe(
    z
      .number()
      .int()
      .min(0, "offset must be a non-negative integer")
      .max(MAX_OFFSET, "offset exceeds maximum allowed range"),
  );

const recoveryPointListQuerySchema = z.strictObject({
  sessionId: z.uuid({ message: "sessionId must be a valid UUID" }).optional(),
  onlyRecommended: z
    .enum(["true", "false"])
    .transform((v) => v === "true")
    .optional(),
  limit: limitQuerySchema.optional().default(DEFAULT_LIMIT),
  offset: offsetQuerySchema.optional().default(0),
});

const workspaceParamsSchema = z.strictObject({
  workspaceId: z.uuid({ message: "workspaceId must be a valid UUID" }),
});

const recoveryPointParamsSchema = z.strictObject({
  recoveryPointId: z.uuid({ message: "recoveryPointId must be a valid UUID" }),
});

const emptyQuerySchema = z.strictObject({});

const createRecoveryPointBodySchema = z.strictObject({
  snapshotId: z.uuid({ message: "snapshotId must be a valid UUID" }),
  title: z
    .string()
    .trim()
    .min(1, "Recovery point title is required")
    .max(160, "Recovery point title exceeds maximum length of 160 characters"),
  description: z
    .string()
    .trim()
    .max(500, "Recovery point description exceeds maximum length of 500 characters")
    .optional()
    .default(""),
  priority: z
    .enum(["critical", "warning", "healthy", "informational"])
    .optional()
    .default("healthy"),
  readinessPercent: z.number().int().min(0).max(100).optional().default(100),
  isRecommended: z.boolean().optional().default(false),
});

export interface RecoveryPointDto {
  id: string;
  workspaceId: string;
  sessionId: string;
  snapshotId: string;
  title: string;
  description: string;
  priority: RecoveryPriority;
  readinessPercent: number;
  status: SnapshotStatus;
  isRecommended: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface RecoveryPointListResponse {
  data: RecoveryPointDto[];
  pagination: {
    limit: number;
    offset: number;
  };
}

export interface RecoveryPointDetailResponse {
  data: RecoveryPointDto;
}

export interface RecoveryPointRoutesOptions {
  authenticate: AuthenticatePreHandler;
  databaseClientFactory: UserDatabaseClientFactory;
}

function toRecoveryPointDto(row: RecoveryPointRow): RecoveryPointDto {
  return {
    id: row.id,
    workspaceId: row.workspace_id,
    sessionId: row.session_id,
    snapshotId: row.snapshot_id,
    title: row.title,
    description: row.description,
    priority: row.priority,
    readinessPercent: row.readiness_percent,
    status: row.status,
    isRecommended: row.is_recommended,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export async function registerRecoveryPointRoutes(
  app: FastifyInstance,
  options: RecoveryPointRoutesOptions,
): Promise<void> {
  app.post(
    "/api/v1/workspaces/:workspaceId/recovery-points",
    {
      preHandler: options.authenticate,
      bodyLimit: MAX_RECOVERY_POINT_BODY_BYTES,
    },
    async (request, reply) => {
      const authUser = request.authUser;
      const extracted = extractBearerToken(request.headers.authorization);
      if (!authUser || !extracted.ok) {
        return reply.status(401).send({
          error: {
            code: "UNAUTHORIZED",
            message: "Authentication required",
          },
        });
      }

      emptyQuerySchema.parse(request.query);
      const { workspaceId } = workspaceParamsSchema.parse(request.params);
      const body = createRecoveryPointBodySchema.parse(request.body);

      const client = options.databaseClientFactory(extracted.token);
      const workspaceRepo = createWorkspaceRepository(client);
      const membership = await workspaceRepo.getMembership(
        workspaceId,
        authUser.id,
      );
      if (!membership) {
        return reply.status(404).send({
          error: {
            code: "NOT_FOUND",
            message: "Workspace not found",
          },
        });
      }

      const snapshotRepo = createSnapshotRepository(client);
      const snapshot = await snapshotRepo.getSnapshotById(body.snapshotId);
      if (!snapshot) {
        return reply.status(404).send({
          error: {
            code: "NOT_FOUND",
            message: "Snapshot not found",
          },
        });
      }

      if (snapshot.workspace_id !== workspaceId) {
        return reply.status(400).send({
          error: {
            code: "VALIDATION_ERROR",
            message: "Snapshot does not belong to the specified workspace",
          },
        });
      }

      if (snapshot.user_id !== authUser.id) {
        return reply.status(403).send({
          error: {
            code: "PERMISSION_DENIED",
            message:
              "Only the authenticated snapshot owner can create a recovery point",
          },
        });
      }

      const recoveryPointRepo = createRecoveryPointRepository(client);
      const created = await recoveryPointRepo.createRecoveryPoint({
        workspaceId,
        sessionId: snapshot.session_id,
        snapshotId: snapshot.id,
        title: body.title,
        description: body.description,
        priority: body.priority,
        readinessPercent: body.readinessPercent,
        isRecommended: body.isRecommended,
      });

      const payload: RecoveryPointDetailResponse = {
        data: toRecoveryPointDto(created),
      };

      return reply.status(201).send(payload);
    },
  );

  app.get(
    "/api/v1/workspaces/:workspaceId/recovery-points",
    {
      preHandler: options.authenticate,
    },
    async (request, reply) => {
      const authUser = request.authUser;
      const extracted = extractBearerToken(request.headers.authorization);
      if (!authUser || !extracted.ok) {
        return reply.status(401).send({
          error: {
            code: "UNAUTHORIZED",
            message: "Authentication required",
          },
        });
      }

      const { workspaceId } = workspaceParamsSchema.parse(request.params);
      const { sessionId, onlyRecommended, limit, offset } =
        recoveryPointListQuerySchema.parse(request.query);

      const client = options.databaseClientFactory(extracted.token);
      const workspaceRepo = createWorkspaceRepository(client);
      const membership = await workspaceRepo.getMembership(
        workspaceId,
        authUser.id,
      );
      if (!membership) {
        return reply.status(404).send({
          error: {
            code: "NOT_FOUND",
            message: "Workspace not found",
          },
        });
      }

      const recoveryPointRepo = createRecoveryPointRepository(client);
      const rows = await recoveryPointRepo.listRecoveryPointsByWorkspace({
        workspaceId,
        sessionId,
        onlyRecommended,
        limit,
        offset,
      });

      const payload: RecoveryPointListResponse = {
        data: rows.map(toRecoveryPointDto),
        pagination: {
          limit,
          offset,
        },
      };

      return reply.status(200).send(payload);
    },
  );

  app.get(
    "/api/v1/recovery-points/:recoveryPointId",
    {
      preHandler: options.authenticate,
    },
    async (request, reply) => {
      const authUser = request.authUser;
      const extracted = extractBearerToken(request.headers.authorization);
      if (!authUser || !extracted.ok) {
        return reply.status(401).send({
          error: {
            code: "UNAUTHORIZED",
            message: "Authentication required",
          },
        });
      }

      emptyQuerySchema.parse(request.query);
      const { recoveryPointId } = recoveryPointParamsSchema.parse(
        request.params,
      );

      const client = options.databaseClientFactory(extracted.token);
      const recoveryPointRepo = createRecoveryPointRepository(client);
      const recoveryPoint = await recoveryPointRepo.getRecoveryPointById(
        recoveryPointId,
      );

      if (!recoveryPoint) {
        return reply.status(404).send({
          error: {
            code: "NOT_FOUND",
            message: "Recovery point not found",
          },
        });
      }

      const workspaceRepo = createWorkspaceRepository(client);
      const membership = await workspaceRepo.getMembership(
        recoveryPoint.workspace_id,
        authUser.id,
      );
      if (!membership) {
        return reply.status(404).send({
          error: {
            code: "NOT_FOUND",
            message: "Recovery point not found",
          },
        });
      }

      const payload: RecoveryPointDetailResponse = {
        data: toRecoveryPointDto(recoveryPoint),
      };

      return reply.status(200).send(payload);
    },
  );
}
