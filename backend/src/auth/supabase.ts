import { createClient } from "@supabase/supabase-js";
import type { SupabaseConfig } from "../config.js";
import type {
  AuthTokenVerifier,
  AuthVerificationResult,
  AuthenticatedUser,
} from "./types.js";

export type SupabaseAuthFailureClass =
  | "rate_limited"
  | "provider_unavailable"
  | "invalid_or_rejected";

export function classifySupabaseAuthError(error: {
  name?: string;
  status?: number;
  code?: string;
}): SupabaseAuthFailureClass {
  if (error.status === 429 || error.code === "over_request_rate_limit") {
    return "rate_limited";
  }
  if (
    error.name === "AuthRetryableFetchError" ||
    error.status === 0 ||
    (typeof error.status === "number" && error.status >= 500)
  ) {
    return "provider_unavailable";
  }
  return "invalid_or_rejected";
}

export function createSupabaseAuthVerifier(
  config: SupabaseConfig,
): AuthTokenVerifier {
  const client = createClient(config.url, config.anonKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
  });

  return {
    async verifyAccessToken(
      accessToken: string,
    ): Promise<AuthVerificationResult> {
      try {
        const { data, error } = await client.auth.getUser(accessToken);

        if (error) {
          const failureClass = classifySupabaseAuthError(error);
          return {
            ok: false,
            reason:
              failureClass === "rate_limited"
                ? "rate_limited"
                : failureClass === "provider_unavailable"
                  ? "provider_unavailable"
                  : "invalid_token",
          };
        }

        if (!data.user || typeof data.user.id !== "string" || !data.user.id) {
          return { ok: false, reason: "invalid_token" };
        }

        const user: AuthenticatedUser = data.user.email
          ? { id: data.user.id, email: data.user.email }
          : { id: data.user.id };

        return { ok: true, user };
      } catch {
        return { ok: false, reason: "provider_unavailable" };
      }
    },

    async signInWithPassword(email: string, password: string) {
      try {
        const { data, error } = await client.auth.signInWithPassword({
          email,
          password,
        });

        if (error) {
          const failureClass = classifySupabaseAuthError(error);
          if (failureClass === "rate_limited") {
            return {
              ok: false as const,
              reason: "rate_limited" as const,
              message: "Authentication rate limit reached; please retry shortly",
            };
          }
          const isUpstreamFailure = failureClass === "provider_unavailable";
          return {
            ok: false as const,
            reason: isUpstreamFailure
              ? ("provider_unavailable" as const)
              : ("invalid_credentials" as const),
            message: isUpstreamFailure
              ? "Authentication service is unavailable"
              : "Invalid email or password",
          };
        }

        if (!data.session || !data.user || !data.user.id) {
          return {
            ok: false as const,
            reason: "invalid_credentials" as const,
            message: "Authentication session was not returned",
          };
        }

        const user: AuthenticatedUser = data.user.email
          ? { id: data.user.id, email: data.user.email }
          : { id: data.user.id };

        return {
          ok: true as const,
          accessToken: data.session.access_token,
          refreshToken: data.session.refresh_token,
          expiresAt:
            typeof data.session.expires_at === "number"
              ? new Date(data.session.expires_at * 1000).toISOString()
              : null,
          expiresInSec:
            typeof data.session.expires_in === "number"
              ? data.session.expires_in
              : null,
          user,
        };
      } catch {
        return {
          ok: false as const,
          reason: "provider_unavailable" as const,
          message: "Authentication service is unavailable",
        };
      }
    },

    async refreshSession(refreshToken: string) {
      try {
        const { data, error } = await client.auth.refreshSession({
          refresh_token: refreshToken,
        });

        if (error) {
          const failureClass = classifySupabaseAuthError(error);
          if (failureClass === "rate_limited") {
            return {
              ok: false as const,
              reason: "rate_limited" as const,
              message: "Authentication rate limit reached; please retry shortly",
            };
          }
          const isUpstreamFailure = failureClass === "provider_unavailable";
          return {
            ok: false as const,
            reason: isUpstreamFailure
              ? ("provider_unavailable" as const)
              : ("invalid_token" as const),
            message: isUpstreamFailure
              ? "Authentication service is unavailable"
              : "Refresh token is invalid or expired",
          };
        }

        if (!data.session || !data.user || !data.user.id) {
          return {
            ok: false as const,
            reason: "invalid_token" as const,
            message: "Unable to refresh authentication session",
          };
        }

        const user: AuthenticatedUser = data.user.email
          ? { id: data.user.id, email: data.user.email }
          : { id: data.user.id };

        return {
          ok: true as const,
          accessToken: data.session.access_token,
          refreshToken: data.session.refresh_token,
          expiresAt:
            typeof data.session.expires_at === "number"
              ? new Date(data.session.expires_at * 1000).toISOString()
              : null,
          expiresInSec:
            typeof data.session.expires_in === "number"
              ? data.session.expires_in
              : null,
          user,
        };
      } catch {
        return {
          ok: false as const,
          reason: "provider_unavailable" as const,
          message: "Authentication service is unavailable",
        };
      }
    },

    async signUpWithPassword(
      email: string,
      password: string,
      emailRedirectTo?: string,
    ) {
      try {
        const { data, error } = await client.auth.signUp({
          email,
          password,
          ...(emailRedirectTo ? { options: { emailRedirectTo } } : {}),
        });

        if (error) {
          const isUpstreamFailure =
            error.name === "AuthRetryableFetchError" ||
            error.status === 0 ||
            (typeof error.status === "number" && error.status >= 500);
          return {
            ok: false as const,
            reason: isUpstreamFailure
              ? ("provider_unavailable" as const)
              : ("validation_error" as const),
            message: isUpstreamFailure
              ? "Authentication service is unavailable"
              : error.message || "Unable to register account",
          };
        }

        if (!data.user || !data.user.id) {
          return {
            ok: false as const,
            reason: "validation_error" as const,
            message: "Account registration did not return user details",
          };
        }

        const user: AuthenticatedUser = data.user.email
          ? { id: data.user.id, email: data.user.email }
          : { id: data.user.id };

        if (!data.session) {
          return {
            ok: true as const,
            requiresEmailConfirmation: true,
            accessToken: null,
            refreshToken: null,
            expiresAt: null,
            expiresInSec: null,
            user,
            message:
              "Check your inbox to confirm your email address, then return to sign in.",
          };
        }

        return {
          ok: true as const,
          requiresEmailConfirmation: false,
          accessToken: data.session.access_token,
          refreshToken: data.session.refresh_token,
          expiresAt:
            typeof data.session.expires_at === "number"
              ? new Date(data.session.expires_at * 1000).toISOString()
              : null,
          expiresInSec:
            typeof data.session.expires_in === "number"
              ? data.session.expires_in
              : null,
          user,
          message: "Account created and signed in.",
        };
      } catch {
        return {
          ok: false as const,
          reason: "provider_unavailable" as const,
          message: "Authentication service is unavailable",
        };
      }
    },

    async resetPasswordForEmail(email: string, redirectTo?: string) {
      try {
        const { error } = await client.auth.resetPasswordForEmail(
          email,
          redirectTo ? { redirectTo } : undefined,
        );
        if (error) {
          const isUpstreamFailure =
            error.name === "AuthRetryableFetchError" ||
            error.status === 0 ||
            (typeof error.status === "number" && error.status >= 500);
          if (isUpstreamFailure) {
            return {
              ok: false as const,
              reason: "provider_unavailable" as const,
              message: "Authentication service is unavailable",
            };
          }
        }
        return {
          ok: true as const,
          message:
            "If an account exists for that email, a password reset link has been sent.",
        };
      } catch {
        return {
          ok: false as const,
          reason: "provider_unavailable" as const,
          message: "Authentication service is unavailable",
        };
      }
    },
  };
}
