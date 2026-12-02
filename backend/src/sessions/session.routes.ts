import type { FastifyInstance } from "fastify";
import { z } from "zod";
import {
  extractBearerToken,
  type AuthenticatePreHandler,
} from "../auth/authentication.js";
import type { UserDatabaseClientFactory } from "../database/client.js";
import { createDeviceRepository } from "../database/repositories/device.repository.js";
import { createSessionRepository } from "../database/repositories/session.repository.js";
import { createWorkspaceRepository } from "../database/repositories/workspace.repository.js";
import type {
  SessionCategory,
  SessionRow,
  SessionSource,
  SessionStatus,
} from "../database/types.js";

const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 100;
const MAX_OFFSET = 100_000;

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

const sessionListQuerySchema = z.strictObject({
  workspaceId: z
    .uuid({ message: "workspaceId must be a valid UUID" })
    .optional(),
  limit: limitQuerySchema.optional().default(DEFAULT_LIMIT),
  offset: offsetQuerySchema.optional().default(0),
});

const sessionParamsSchema = z.strictObject({
  sessionId: z.uuid({ message: "sessionId must be a valid UUID" }),
});

const workspaceParamsSchema = z.strictObject({
  workspaceId: z.uuid({ message: "workspaceId must be a valid UUID" }),
});

const createSessionBodySchema = z.strictObject({
  deviceId: z.uuid({ message: "deviceId must be a valid UUID" }),
  name: z.string().trim().min(1, "Session name is required").max(160),
  source: z.enum(["web_sdk", "extension", "manual"]).optional().default("extension"),
});

const emptyQuerySchema = z.strictObject({});

export interface SessionDto {
  id: string;
  workspaceId: string;
  userId: string;
  deviceId: string;
  name: string;
  applicationLabel: string;
  domainLabel: string;
  category: SessionCategory;
  status: SessionStatus;
  source: SessionSource;
  lastActivityAt: string;
  capturedAt: string | null;
  heartbeatAt: string;
  isRecoverable: boolean;
  recoveryReadinessPercent: number;
  tabCount: number;
  formDraftCount: number;
  scrollRestorable: boolean;
  interruptionReason: string | null;
  latestSnapshotId: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface SessionListResponse {
  data: SessionDto[];
  pagination: {
    limit: number;
    offset: number;
  };
}

export interface SessionDetailResponse {
  data: SessionDto;
}

export interface SessionRoutesOptions {
  authenticate: AuthenticatePreHandler;
  databaseClientFactory: UserDatabaseClientFactory;
}

function toSessionDto(row: SessionRow): SessionDto {
  return {
    id: row.id,
    workspaceId: row.workspace_id,
    userId: row.user_id,
    deviceId: row.device_id,
    name: row.name,
    applicationLabel: row.application_label,
    domainLabel: row.domain_label,
    category: row.category,
    status: row.status,
    source: row.source,
    lastActivityAt: row.last_activity_at,
    capturedAt: row.captured_at,
    heartbeatAt: row.heartbeat_at,
    isRecoverable: row.is_recoverable,
    recoveryReadinessPercent: row.recovery_readiness_percent,
    tabCount: row.tab_count,
    formDraftCount: row.form_draft_count,
    scrollRestorable: row.scroll_restorable,
    interruptionReason: row.interruption_reason,
    latestSnapshotId: row.latest_snapshot_id,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export async function registerSessionRoutes(
  app: FastifyInstance,
  options: SessionRoutesOptions,
): Promise<void> {
  app.get(
    "/api/v1/sessions",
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

      const { workspaceId, limit, offset } = sessionListQuerySchema.parse(
        request.query,
      );
      const client = options.databaseClientFactory(extracted.token);
      const repository = createSessionRepository(client);
      const rows = await repository.listSessions({
        userId: authUser.id,
        workspaceId,
        limit,
        offset,
      });

      const payload: SessionListResponse = {
        data: rows.map(toSessionDto),
        pagination: {
          limit,
          offset,
        },
      };

      return reply.status(200).send(payload);
    },
  );

  app.get(
    "/api/v1/sessions/:sessionId",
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
      const { sessionId } = sessionParamsSchema.parse(request.params);
      const client = options.databaseClientFactory(extracted.token);
      const repository = createSessionRepository(client);
      const session = await repository.getSessionById(sessionId, authUser.id);

      if (!session) {
        return reply.status(404).send({
          error: {
            code: "NOT_FOUND",
            message: "Session not found",
          },
        });
      }

      const payload: SessionDetailResponse = {
        data: toSessionDto(session),
      };

      return reply.status(200).send(payload);
    },
  );

  app.post(
    "/api/v1/workspaces/:workspaceId/sessions",
    {
      preHandler: options.authenticate,
      bodyLimit: 16_384,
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
      const body = createSessionBodySchema.parse(request.body);
      const client = options.databaseClientFactory(extracted.token);

      const workspaceRepo = createWorkspaceRepository(client);
      const membership = await workspaceRepo.getMembership(workspaceId, authUser.id);
      if (!membership) {
        return reply.status(404).send({
          error: { code: "NOT_FOUND", message: "Workspace not found" },
        });
      }

      const deviceRepo = createDeviceRepository(client);
      const device = await deviceRepo.getDeviceById(body.deviceId, authUser.id);
      if (!device) {
        return reply.status(404).send({
          error: { code: "NOT_FOUND", message: "Device not found" },
        });
      }
      if (device.status === "revoked") {
        return reply.status(403).send({
          error: {
            code: "DEVICE_REVOKED",
            message: "Revoked devices cannot create continuity sessions",
          },
        });
      }

      const sessionRepo = createSessionRepository(client);
      const created = await sessionRepo.createSession({
        workspaceId,
        userId: authUser.id,
        deviceId: device.id,
        name: body.name,
        source: body.source,
      });

      return reply.status(201).send({ data: toSessionDto(created) });
    },
  );
}
