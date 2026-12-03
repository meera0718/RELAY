import type { FastifyReply, FastifyRequest } from "fastify";
import type { AuthTokenVerifier } from "./types.js";

export type BearerExtractionResult =
  | { ok: true; token: string }
  | { ok: false; reason: "missing_token" | "malformed_header" };

export function extractBearerToken(
  authorizationHeader: string | string[] | undefined,
): BearerExtractionResult {
  if (authorizationHeader === undefined) {
    return { ok: false, reason: "missing_token" };
  }

  if (Array.isArray(authorizationHeader)) {
    return { ok: false, reason: "malformed_header" };
  }

  const trimmed = authorizationHeader.trim();
  if (!trimmed) {
    return { ok: false, reason: "missing_token" };
  }

  const match = /^Bearer\s+(\S+)$/.exec(trimmed);
  if (!match || !match[1]) {
    return { ok: false, reason: "malformed_header" };
  }

  return { ok: true, token: match[1] };
}

export type AuthenticatePreHandler = (
  request: FastifyRequest,
  reply: FastifyReply,
) => Promise<void>;

export function createAuthenticatePreHandler(
  verifier: AuthTokenVerifier | null,
): AuthenticatePreHandler {
  return async function authenticateRequest(
    request: FastifyRequest,
    reply: FastifyReply,
  ): Promise<void> {
    request.authUser = null;

    const extracted = extractBearerToken(request.headers.authorization);
    if (!extracted.ok) {
      await reply.status(401).send({
        error: {
          code: "UNAUTHORIZED",
          message:
            extracted.reason === "missing_token"
              ? "Authentication required"
              : "Malformed authorization header",
        },
      });
      return;
    }

    if (verifier === null) {
      request.log.warn(
        "Protected endpoint rejected request because authentication is not configured",
      );
      await reply.status(503).send({
        error: {
          code: "AUTH_SERVICE_UNAVAILABLE",
          message: "Authentication service is unavailable",
        },
      });
      return;
    }

    let verification;
    try {
      verification = await verifier.verifyAccessToken(extracted.token);
    } catch {
      request.log.error(
        "Authentication verifier threw an unexpected exception",
      );
      await reply.status(503).send({
        error: {
          code: "AUTH_SERVICE_UNAVAILABLE",
          message: "Authentication service is unavailable",
        },
      });
      return;
    }

    if (!verification.ok) {
      if (verification.reason === "rate_limited") {
        await reply.status(429).send({
          error: {
            code: "RATE_LIMITED",
            message: "Authentication rate limit reached; please retry shortly",
          },
        });
        return;
      }

      if (verification.reason === "provider_unavailable") {
        request.log.error("Supabase authentication verification unavailable");
        await reply.status(503).send({
          error: {
            code: "AUTH_SERVICE_UNAVAILABLE",
            message: "Authentication service is unavailable",
          },
        });
        return;
      }

      request.log.warn("Rejected invalid or expired authentication token");
      await reply.status(401).send({
        error: {
          code: "UNAUTHORIZED",
          message: "Invalid or expired authentication token",
        },
      });
      return;
    }

    request.authUser = verification.user;
  };
}
