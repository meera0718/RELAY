import type { FastifyInstance } from "fastify";
import { z } from "zod";
import {
  extractBearerToken,
  type AuthenticatePreHandler,
} from "../auth/authentication.js";
import type { UserDatabaseClientFactory } from "../database/client.js";
import { createProfileRepository } from "../database/repositories/profile.repository.js";
import { createWorkspaceRepository } from "../database/repositories/workspace.repository.js";
import type {
  WorkspaceAccentToken,
  WorkspaceEnvironment,
  WorkspaceMemberRow,
  WorkspaceRole,
  WorkspaceRow,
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

const workspaceListQuerySchema = z.strictObject({
  limit: limitQuerySchema.optional().default(DEFAULT_LIMIT),
  offset: offsetQuerySchema.optional().default(0),
});

const workspaceParamsSchema = z.strictObject({
  workspaceId: z.uuid({ message: "workspaceId must be a valid UUID" }),
});

const emptyQuerySchema = z.strictObject({});

export interface WorkspaceDto {
  id: string;
  ownerId: string;
  name: string;
  slug: string;
  description: string;
  initials: string;
  accentToken: WorkspaceAccentToken;
  environment: WorkspaceEnvironment;
  createdAt: string;
  updatedAt: string;
}

export interface WorkspaceMembershipDto {
  workspaceId: string;
  userId: string;
  role: WorkspaceRole;
  joinedAt: string;
  updatedAt: string;
}

export interface WorkspaceListResponse {
  data: WorkspaceDto[];
  pagination: {
    limit: number;
    offset: number;
  };
}

export interface WorkspaceDetailResponse {
  data: WorkspaceDto;
}

export interface WorkspaceMembershipResponse {
  data: WorkspaceMembershipDto;
}

export interface WorkspaceRoutesOptions {
  authenticate: AuthenticatePreHandler;
  databaseClientFactory: UserDatabaseClientFactory;
}

function toWorkspaceDto(row: WorkspaceRow): WorkspaceDto {
  return {
    id: row.id,
    ownerId: row.owner_id,
    name: row.name,
    slug: row.slug,
    description: row.description,
    initials: row.initials,
    accentToken: row.accent_token,
    environment: row.environment,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function toWorkspaceMembershipDto(
  row: WorkspaceMemberRow,
): WorkspaceMembershipDto {
  return {
    workspaceId: row.workspace_id,
    userId: row.user_id,
    role: row.role,
    joinedAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export async function registerWorkspaceRoutes(
  app: FastifyInstance,
  options: WorkspaceRoutesOptions,
): Promise<void> {
  app.get(
    "/api/v1/workspaces",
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

      const { limit, offset } = workspaceListQuerySchema.parse(request.query);
      const client = options.databaseClientFactory(extracted.token);
      const repository = createWorkspaceRepository(client);
      const rows = await repository.listWorkspaces({ limit, offset });

      const payload: WorkspaceListResponse = {
        data: rows.map(toWorkspaceDto),
        pagination: {
          limit,
          offset,
        },
      };

      return reply.status(200).send(payload);
    },
  );

  app.get(
    "/api/v1/workspaces/:workspaceId",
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
      const { workspaceId } = workspaceParamsSchema.parse(request.params);
      const client = options.databaseClientFactory(extracted.token);
      const repository = createWorkspaceRepository(client);
      const workspace = await repository.getWorkspaceById(workspaceId);

      if (!workspace) {
        return reply.status(404).send({
          error: {
            code: "NOT_FOUND",
            message: "Workspace not found",
          },
        });
      }

      const payload: WorkspaceDetailResponse = {
        data: toWorkspaceDto(workspace),
      };

      return reply.status(200).send(payload);
    },
  );

  app.get(
    "/api/v1/workspaces/:workspaceId/membership",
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
      const { workspaceId } = workspaceParamsSchema.parse(request.params);
      const client = options.databaseClientFactory(extracted.token);
      const repository = createWorkspaceRepository(client);
      const membership = await repository.getMembership(
        workspaceId,
        authUser.id,
      );

      if (!membership) {
        return reply.status(404).send({
          error: {
            code: "NOT_FOUND",
            message: "Workspace membership not found",
          },
        });
      }

      const payload: WorkspaceMembershipResponse = {
        data: toWorkspaceMembershipDto(membership),
      };

      return reply.status(200).send(payload);
    },
  );

  app.post(
    "/api/v1/workspaces/bootstrap",
    {
      preHandler: options.authenticate,
      bodyLimit: 4096,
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

      const client = options.databaseClientFactory(extracted.token);
      const profileRepo = createProfileRepository(client);
      await profileRepo.ensureProfile(authUser.id, authUser.email).catch(() => null);

      const workspaceRepo = createWorkspaceRepository(client);
      const existing = await workspaceRepo.listWorkspaces({ limit: 1 });
      if (existing.length > 0) {
        return reply.status(200).send({
          data: toWorkspaceDto(existing[0]!),
          created: false,
        });
      }

      const created = await workspaceRepo.createDefaultWorkspace(authUser.id);
      return reply.status(201).send({
        data: toWorkspaceDto(created),
        created: true,
      });
    },
  );
}
