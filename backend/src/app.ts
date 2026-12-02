import cors from "@fastify/cors";
import helmet from "@fastify/helmet";
import Fastify, { type FastifyError, type FastifyInstance } from "fastify";
import { ZodError } from "zod";
import { createAuthenticatePreHandler } from "./auth/authentication.js";
import { registerAuthRoutes } from "./auth/routes.js";
import { createSupabaseAuthVerifier } from "./auth/supabase.js";
import type { AuthTokenVerifier } from "./auth/types.js";
import {
  resolveAllowedCorsOrigins,
  type AppConfig,
} from "./config.js";
import {
  createUserDatabaseClientFactory,
  type UserDatabaseClientFactory,
} from "./database/client.js";
import { DatabaseError } from "./database/errors.js";
import { registerRecoveryPointRoutes } from "./recovery-points/recovery-point.routes.js";
import { registerDeviceRoutes } from "./devices/device.routes.js";
import { registerSessionRoutes } from "./sessions/session.routes.js";
import { registerSnapshotRoutes } from "./snapshots/snapshot.routes.js";
import { registerSyncRoutes } from "./sync/sync.routes.js";
import { SnapshotStorageError } from "./storage/snapshot-storage.service.js";
import { registerWorkspaceRoutes } from "./workspaces/workspace.routes.js";

declare module "fastify" {
  interface FastifyInstance {
    databaseClientFactory: UserDatabaseClientFactory;
  }
}

export interface HealthResponse {
  status: "ok";
  service: "relay-backend";
  timestamp: string;
  environment?: "development" | "test" | "production";
  supabaseConfigured?: boolean;
  authReady?: boolean;
  realtimeSupported?: boolean;
}

export interface ApiErrorResponse {
  error: {
    code: string;
    message: string;
  };
}

export interface BuildAppOptions {
  authVerifier?: AuthTokenVerifier;
  databaseClientFactory?: UserDatabaseClientFactory;
}

export async function buildApp(
  config: AppConfig,
  options?: BuildAppOptions,
): Promise<FastifyInstance> {
  if (config.nodeEnv === "production" && options?.authVerifier !== undefined) {
    throw new Error("Custom authVerifier cannot be enabled in production");
  }

  if (
    config.nodeEnv === "production" &&
    options?.databaseClientFactory !== undefined
  ) {
    throw new Error(
      "Custom databaseClientFactory cannot be enabled in production",
    );
  }

  if (config.nodeEnv === "production" && config.supabase === null) {
    throw new Error(
      "Supabase authentication configuration is required in production",
    );
  }

  const authVerifier: AuthTokenVerifier | null =
    options?.authVerifier ??
    (config.supabase ? createSupabaseAuthVerifier(config.supabase) : null);

  const databaseClientFactory: UserDatabaseClientFactory =
    options?.databaseClientFactory ?? createUserDatabaseClientFactory(config);

  const app = Fastify({
    logger: {
      level: config.logLevel,
      redact: {
        paths: [
          "req.headers.authorization",
          "req.headers.cookie",
          'req.headers["x-api-key"]',
        ],
        censor: "[REDACTED]",
      },
    },
  });

  app.decorateRequest("authUser", null);
  app.decorate("databaseClientFactory", databaseClientFactory);

  await app.register(helmet);

  const allowedCorsOrigins = resolveAllowedCorsOrigins(config);

  await app.register(cors, {
    origin:
      allowedCorsOrigins.length > 1
        ? allowedCorsOrigins
        : allowedCorsOrigins[0],
    credentials: true,
    methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allowedHeaders: ["Content-Type", "Authorization", "Idempotency-Key"],
  });

  app.get("/api/v1/health", async (_request, reply) => {
    const payload: HealthResponse = {
      status: "ok",
      service: "relay-backend",
      timestamp: new Date().toISOString(),
      environment: config.nodeEnv,
      supabaseConfigured: config.supabase !== null,
      authReady: authVerifier !== null,
      realtimeSupported: config.supabase !== null,
    };
    return reply.status(200).send(payload);
  });

  const authenticate = createAuthenticatePreHandler(authVerifier);

  await registerAuthRoutes(app, {
    authenticate,
    authVerifier,
    databaseClientFactory,
  });

  await registerDeviceRoutes(app, {
    authenticate,
    databaseClientFactory,
  });

  await registerWorkspaceRoutes(app, {
    authenticate,
    databaseClientFactory,
  });

  await registerSessionRoutes(app, {
    authenticate,
    databaseClientFactory,
  });

  await registerSnapshotRoutes(app, {
    authenticate,
    databaseClientFactory,
  });

  await registerRecoveryPointRoutes(app, {
    authenticate,
    databaseClientFactory,
  });

  await registerSyncRoutes(app, {
    authenticate,
    databaseClientFactory,
  });

  app.setNotFoundHandler((_request, reply) => {
    const payload: ApiErrorResponse = {
      error: {
        code: "NOT_FOUND",
        message: "Route not found",
      },
    };
    return reply.status(404).send(payload);
  });

  app.setErrorHandler((error: FastifyError, request, reply) => {
    if (error instanceof ZodError) {
      const firstIssue = error.issues[0];
      const message =
        firstIssue?.code === "unrecognized_keys"
          ? "Unsupported query or route parameters"
          : (firstIssue?.message ?? "Invalid request parameters");

      request.log.warn({ err: error }, "Request validation error");
      const payload: ApiErrorResponse = {
        error: {
          code: "VALIDATION_ERROR",
          message,
        },
      };
      return reply.status(400).send(payload);
    }

    if (error instanceof DatabaseError) {
      if (error.statusCode >= 500) {
        request.log.error({ err: error }, "Database error");
        const payload: ApiErrorResponse = {
          error: {
            code:
              error.code === "UNEXPECTED_ERROR"
                ? "INTERNAL_SERVER_ERROR"
                : error.code,
            message:
              error.statusCode === 503
                ? "Database service is unavailable"
                : "An internal server error occurred",
          },
        };
        return reply.status(error.statusCode).send(payload);
      }

      request.log.warn(
        { err: error, statusCode: error.statusCode },
        "Database request error",
      );
      const payload: ApiErrorResponse = {
        error: {
          code: error.code,
          message: error.message,
        },
      };
      return reply.status(error.statusCode).send(payload);
    }

    if (error instanceof SnapshotStorageError) {
      const storageLogFields = {
        errCode: error.code,
        statusCode: error.statusCode,
        ...(error.upstreamStatus !== undefined
          ? { upstreamStatus: error.upstreamStatus }
          : {}),
        ...(error.upstreamCode !== undefined
          ? { upstreamCode: error.upstreamCode }
          : {}),
        ...(error.upstreamDetail !== undefined
          ? { upstreamDetail: error.upstreamDetail }
          : {}),
      };
      if (error.statusCode >= 500) {
        request.log.error(storageLogFields, "Snapshot storage error");
      } else {
        request.log.warn(storageLogFields, "Snapshot storage request error");
      }

      const payload: ApiErrorResponse = {
        error: {
          code: error.code,
          message: error.message,
        },
      };
      return reply.status(error.statusCode).send(payload);
    }

    if (error.statusCode === 413 || error.code === "FST_ERR_CTP_BODY_TOO_LARGE") {
      request.log.warn({ err: error }, "Request body exceeded limit");
      const payload: ApiErrorResponse = {
        error: {
          code: "PAYLOAD_TOO_LARGE",
          message: "Request payload exceeds maximum allowed size",
        },
      };
      return reply.status(413).send(payload);
    }

    const rawStatus = error.statusCode;
    const statusCode =
      typeof rawStatus === "number" && rawStatus >= 400 && rawStatus < 600
        ? rawStatus
        : 500;

    if (statusCode >= 500) {
      request.log.error({ err: error }, "Unhandled server error");
      const payload: ApiErrorResponse = {
        error: {
          code: "INTERNAL_SERVER_ERROR",
          message: "An internal server error occurred",
        },
      };
      return reply.status(statusCode).send(payload);
    }

    request.log.warn({ err: error, statusCode }, "Client request error");
    const payload: ApiErrorResponse = {
      error: {
        code:
          typeof error.code === "string" && error.code.length > 0
            ? error.code
            : "REQUEST_ERROR",
        message:
          config.nodeEnv === "production" && !error.validation
            ? "Request could not be processed"
            : error.message,
      },
    };
    return reply.status(statusCode).send(payload);
  });

  return app;
}
