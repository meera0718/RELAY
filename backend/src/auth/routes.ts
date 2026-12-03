import type { FastifyInstance } from "fastify";
import { z } from "zod";
import {
  extractBearerToken,
  type AuthenticatePreHandler,
} from "../auth/authentication.js";
import type { AuthTokenVerifier } from "../auth/types.js";
import type { UserDatabaseClientFactory } from "../database/client.js";
import { createProfileRepository } from "../database/repositories/profile.repository.js";
import type { AutoCaptureIntervalSec } from "../database/types.js";

export interface AuthMeResponse {
  id: string;
  email?: string;
  authenticated: true;
}

export interface AuthSessionResponse {
  accessToken: string;
  refreshToken: string;
  expiresAt: string | null;
  expiresInSec: number | null;
  user: {
    id: string;
    email?: string;
  };
}

export interface AuthRateLimitConfig {
  windowMs?: number;
  maxSignInAttempts?: number;
  maxRefreshAttempts?: number;
  nowMs?: () => number;
}

export interface AuthRoutesOptions {
  authenticate: AuthenticatePreHandler;
  authVerifier: AuthTokenVerifier | null;
  databaseClientFactory?: UserDatabaseClientFactory;
  rateLimit?: AuthRateLimitConfig;
}

const signUpBodySchema = z.strictObject({
  email: z.string().trim().email("Valid email address is required").max(254),
  password: z
    .string()
    .min(6, "Password must be at least 6 characters")
    .max(512),
});

const resetPasswordBodySchema = z.strictObject({
  email: z.string().trim().email("Valid email address is required").max(254),
});

const updatePreferencesBodySchema = z
  .strictObject({
    autoCaptureIntervalSec: z
      .union([z.literal(30), z.literal(60), z.literal(180)])
      .optional(),
    notifyOnInterruption: z.boolean().optional(),
    notifyOnSyncFailure: z.boolean().optional(),
    confirmBeforeRestore: z.boolean().optional(),
    retainSnapshotsLimit: z.number().int().min(1).max(500).optional(),
  })
  .refine(
    (b) =>
      b.autoCaptureIntervalSec !== undefined ||
      b.notifyOnInterruption !== undefined ||
      b.notifyOnSyncFailure !== undefined ||
      b.confirmBeforeRestore !== undefined ||
      b.retainSnapshotsLimit !== undefined,
    { message: "At least one preference field is required" },
  );

const MAX_RATE_LIMIT_BUCKETS = 5000;

function createBoundedRateLimiter(
  maxRequests: number,
  windowMs: number,
  nowMs: () => number,
) {
  const buckets = new Map<string, { count: number; resetAtMs: number }>();

  return function checkLimit(key: string): {
    allowed: boolean;
    retryAfterSeconds: number;
  } {
    const now = nowMs();
    const existing = buckets.get(key);
    if (!existing || existing.resetAtMs <= now) {
      if (buckets.size >= MAX_RATE_LIMIT_BUCKETS) {
        const firstKey = buckets.keys().next().value;
        if (firstKey !== undefined) {
          buckets.delete(firstKey);
        }
      }
      buckets.set(key, { count: 1, resetAtMs: now + windowMs });
      return { allowed: true, retryAfterSeconds: 0 };
    }

    existing.count += 1;
    if (existing.count > maxRequests) {
      const retryAfterSeconds = Math.max(
        1,
        Math.ceil((existing.resetAtMs - now) / 1000),
      );
      return { allowed: false, retryAfterSeconds };
    }
    return { allowed: true, retryAfterSeconds: 0 };
  };
}

const signInBodySchema = z.strictObject({
  email: z.string().trim().email("Valid email address is required").max(254),
  password: z.string().min(1, "Password is required").max(512),
});

const refreshBodySchema = z.strictObject({
  refreshToken: z.string().trim().min(8, "Refresh token is required").max(4096),
});

export async function registerAuthRoutes(
  app: FastifyInstance,
  options: AuthRoutesOptions,
): Promise<void> {
  const windowMs = options.rateLimit?.windowMs ?? 60_000;
  const nowMs = options.rateLimit?.nowMs ?? (() => Date.now());
  const signInLimiter = createBoundedRateLimiter(
    options.rateLimit?.maxSignInAttempts ?? 15,
    windowMs,
    nowMs,
  );
  const refreshLimiter = createBoundedRateLimiter(
    options.rateLimit?.maxRefreshAttempts ?? 30,
    windowMs,
    nowMs,
  );

  app.get(
    "/api/v1/auth/me",
    {
      preHandler: options.authenticate,
    },
    async (request, reply) => {
      const user = request.authUser;
      if (!user) {
        return reply.status(401).send({
          error: {
            code: "UNAUTHORIZED",
            message: "Authentication required",
          },
        });
      }

      const payload: AuthMeResponse = user.email
        ? {
            id: user.id,
            email: user.email,
            authenticated: true,
          }
        : {
            id: user.id,
            authenticated: true,
          };

      return reply.status(200).send(payload);
    },
  );

  app.post(
    "/api/v1/auth/sign-in",
    {
      bodyLimit: 8192,
    },
    async (request, reply) => {
      const limitCheck = signInLimiter(request.ip || "unknown");
      if (!limitCheck.allowed) {
        return reply
          .header("Retry-After", String(limitCheck.retryAfterSeconds))
          .status(429)
          .send({
            error: {
              code: "RATE_LIMITED",
              message: "Too many sign-in attempts; please retry shortly",
            },
          });
      }

      if (!options.authVerifier?.signInWithPassword) {
        return reply.status(503).send({
          error: {
            code: "AUTH_SERVICE_UNAVAILABLE",
            message: "Password sign-in exchange is not configured on this server",
          },
        });
      }

      const body = signInBodySchema.parse(request.body);
      const result = await options.authVerifier.signInWithPassword(
        body.email,
        body.password,
      );

      if (!result.ok) {
        const status =
          result.reason === "rate_limited"
            ? 429
            : result.reason === "provider_unavailable"
              ? 503
              : 401;
        return reply.status(status).send({
          error: {
            code:
              result.reason === "rate_limited"
                ? "RATE_LIMITED"
                : result.reason === "provider_unavailable"
                  ? "AUTH_SERVICE_UNAVAILABLE"
                  : "UNAUTHORIZED",
            message: result.message,
          },
        });
      }

      const payload: AuthSessionResponse = {
        accessToken: result.accessToken,
        refreshToken: result.refreshToken,
        expiresAt: result.expiresAt,
        expiresInSec: result.expiresInSec,
        user: result.user,
      };
      return reply.status(200).send(payload);
    },
  );

  app.post(
    "/api/v1/auth/refresh",
    {
      bodyLimit: 8192,
    },
    async (request, reply) => {
      const limitCheck = refreshLimiter(request.ip || "unknown");
      if (!limitCheck.allowed) {
        return reply
          .header("Retry-After", String(limitCheck.retryAfterSeconds))
          .status(429)
          .send({
            error: {
              code: "RATE_LIMITED",
              message: "Too many refresh requests; please retry shortly",
            },
          });
      }

      if (!options.authVerifier?.refreshSession) {
        return reply.status(503).send({
          error: {
            code: "AUTH_SERVICE_UNAVAILABLE",
            message: "Session refresh is not configured on this server",
          },
        });
      }

      const body = refreshBodySchema.parse(request.body);
      const result = await options.authVerifier.refreshSession(body.refreshToken);

      if (!result.ok) {
        const status =
          result.reason === "rate_limited"
            ? 429
            : result.reason === "provider_unavailable"
              ? 503
              : 401;
        return reply.status(status).send({
          error: {
            code:
              result.reason === "rate_limited"
                ? "RATE_LIMITED"
                : result.reason === "provider_unavailable"
                  ? "AUTH_SERVICE_UNAVAILABLE"
                  : "UNAUTHORIZED",
            message: result.message,
          },
        });
      }

      const payload: AuthSessionResponse = {
        accessToken: result.accessToken,
        refreshToken: result.refreshToken,
        expiresAt: result.expiresAt,
        expiresInSec: result.expiresInSec,
        user: result.user,
      };
      return reply.status(200).send(payload);
    },
  );

  app.post(
    "/api/v1/auth/sign-up",
    {
      bodyLimit: 8192,
    },
    async (request, reply) => {
      const limitCheck = signInLimiter(request.ip || "unknown");
      if (!limitCheck.allowed) {
        return reply
          .header("Retry-After", String(limitCheck.retryAfterSeconds))
          .status(429)
          .send({
            error: {
              code: "RATE_LIMITED",
              message: "Too many registration attempts; please retry shortly",
            },
          });
      }

      if (!options.authVerifier?.signUpWithPassword) {
        return reply.status(503).send({
          error: {
            code: "AUTH_SERVICE_UNAVAILABLE",
            message: "Account registration is not configured on this server",
          },
        });
      }

      const body = signUpBodySchema.parse(request.body);
      const result = await options.authVerifier.signUpWithPassword(
        body.email,
        body.password,
      );

      if (!result.ok) {
        const status = result.reason === "provider_unavailable" ? 503 : 400;
        return reply.status(status).send({
          error: {
            code:
              result.reason === "provider_unavailable"
                ? "AUTH_SERVICE_UNAVAILABLE"
                : "VALIDATION_ERROR",
            message: result.message,
          },
        });
      }

      return reply.status(result.requiresEmailConfirmation ? 202 : 201).send({
        requiresEmailConfirmation: result.requiresEmailConfirmation,
        accessToken: result.accessToken,
        refreshToken: result.refreshToken,
        expiresAt: result.expiresAt,
        expiresInSec: result.expiresInSec,
        user: result.user,
        message: result.message,
      });
    },
  );

  app.post(
    "/api/v1/auth/reset-password",
    {
      bodyLimit: 4096,
    },
    async (request, reply) => {
      const limitCheck = signInLimiter(request.ip || "unknown");
      if (!limitCheck.allowed) {
        return reply
          .header("Retry-After", String(limitCheck.retryAfterSeconds))
          .status(429)
          .send({
            error: {
              code: "RATE_LIMITED",
              message: "Too many password reset attempts; please retry shortly",
            },
          });
      }

      if (!options.authVerifier?.resetPasswordForEmail) {
        return reply.status(503).send({
          error: {
            code: "AUTH_SERVICE_UNAVAILABLE",
            message: "Password reset is not configured on this server",
          },
        });
      }

      const body = resetPasswordBodySchema.parse(request.body);
      const result = await options.authVerifier.resetPasswordForEmail(body.email);

      if (!result.ok) {
        return reply.status(503).send({
          error: {
            code: "AUTH_SERVICE_UNAVAILABLE",
            message: result.message,
          },
        });
      }

      return reply.status(200).send({
        ok: true,
        message: result.message,
      });
    },
  );

  app.post("/api/v1/auth/sign-out", async (_request, reply) => {
    return reply.status(200).send({ ok: true });
  });

  app.get(
    "/api/v1/preferences",
    {
      preHandler: options.authenticate,
    },
    async (request, reply) => {
      const authUser = request.authUser;
      const extracted = extractBearerToken(request.headers.authorization);
      if (!authUser || !extracted.ok || !options.databaseClientFactory) {
        return reply.status(401).send({
          error: { code: "UNAUTHORIZED", message: "Authentication required" },
        });
      }

      const client = options.databaseClientFactory(extracted.token);
      const profileRepo = createProfileRepository(client);
      const existingPrefs = await profileRepo.getPreferences(authUser.id);
      if (!existingPrefs) {
        await profileRepo.ensureProfile(authUser.id, authUser.email).catch(() => null);
      }
      const prefs =
        existingPrefs ?? (await profileRepo.upsertPreferences(authUser.id, {}));
      return reply.status(200).send({
        data: {
          autoCaptureIntervalSec: prefs.auto_capture_interval_sec,
          notifyOnInterruption: prefs.notify_on_interruption,
          notifyOnSyncFailure: prefs.notify_on_sync_failure,
          confirmBeforeRestore: prefs.confirm_before_restore,
          retainSnapshotsLimit: prefs.retain_snapshots_limit,
          updatedAt: prefs.updated_at,
        },
      });
    },
  );

  app.patch(
    "/api/v1/preferences",
    {
      preHandler: options.authenticate,
      bodyLimit: 4096,
    },
    async (request, reply) => {
      const authUser = request.authUser;
      const extracted = extractBearerToken(request.headers.authorization);
      if (!authUser || !extracted.ok || !options.databaseClientFactory) {
        return reply.status(401).send({
          error: { code: "UNAUTHORIZED", message: "Authentication required" },
        });
      }

      const body = updatePreferencesBodySchema.parse(request.body);
      const client = options.databaseClientFactory(extracted.token);
      const profileRepo = createProfileRepository(client);
      await profileRepo.ensureProfile(authUser.id, authUser.email).catch(() => null);
      const prefs = await profileRepo.upsertPreferences(authUser.id, {
        autoCaptureIntervalSec: body.autoCaptureIntervalSec as
          | AutoCaptureIntervalSec
          | undefined,
        notifyOnInterruption: body.notifyOnInterruption,
        notifyOnSyncFailure: body.notifyOnSyncFailure,
        confirmBeforeRestore: body.confirmBeforeRestore,
        retainSnapshotsLimit: body.retainSnapshotsLimit,
      });

      return reply.status(200).send({
        data: {
          autoCaptureIntervalSec: prefs.auto_capture_interval_sec,
          notifyOnInterruption: prefs.notify_on_interruption,
          notifyOnSyncFailure: prefs.notify_on_sync_failure,
          confirmBeforeRestore: prefs.confirm_before_restore,
          retainSnapshotsLimit: prefs.retain_snapshots_limit,
          updatedAt: prefs.updated_at,
        },
      });
    },
  );
}
