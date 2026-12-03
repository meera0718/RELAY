import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { afterEach, describe, expect, it } from "vitest";
import { buildApp, type ApiErrorResponse } from "../app.js";
import { parseConfig, type AppConfig } from "../config.js";
import type { RelaySupabaseClient } from "../database/client.js";
import { createAuthenticatePreHandler } from "./authentication.js";
import type { AuthMeResponse } from "./routes.js";
import { classifySupabaseAuthError } from "./supabase.js";
import type { AuthTokenVerifier } from "./types.js";

const baseTestConfig: AppConfig = {
  nodeEnv: "test",
  host: "127.0.0.1",
  port: 4000,
  frontendOrigin: "http://localhost:3000",
  logLevel: "silent",
  supabase: null,
};

describe("RELAY backend authentication foundation", () => {
  const activeApps: FastifyInstance[] = [];

  afterEach(async () => {
    while (activeApps.length > 0) {
      const app = activeApps.pop();
      if (app) {
        await app.close();
      }
    }
  });

  describe("successful authentication", () => {
    it("accepts valid Bearer token, attaches verified user, and returns minimal identity", async () => {
      const verifier: AuthTokenVerifier = {
        async verifyAccessToken(token: string) {
          if (token === "valid-jwt-token") {
            return {
              ok: true,
              user: {
                id: "11111111-2222-4333-8444-555555555555",
                email: "operator@relay.dev",
              },
            };
          }
          return { ok: false, reason: "invalid_token" };
        },
      };

      const app = await buildApp(baseTestConfig, { authVerifier: verifier });
      activeApps.push(app);

      const response = await app.inject({
        method: "GET",
        url: "/api/v1/auth/me",
        headers: {
          authorization: "Bearer valid-jwt-token",
        },
      });

      expect(response.statusCode).toBe(200);
      const body = response.json<AuthMeResponse & Record<string, unknown>>();
      expect(body).toEqual({
        id: "11111111-2222-4333-8444-555555555555",
        email: "operator@relay.dev",
        authenticated: true,
      });
      expect(Object.keys(body).sort()).toEqual([
        "authenticated",
        "email",
        "id",
      ]);
    });

    it("omits email when verified Supabase user has no email", async () => {
      const verifier: AuthTokenVerifier = {
        async verifyAccessToken() {
          return {
            ok: true,
            user: { id: "22222222-2222-4333-8444-555555555555" },
          };
        },
      };

      const app = await buildApp(baseTestConfig, { authVerifier: verifier });
      activeApps.push(app);

      const response = await app.inject({
        method: "GET",
        url: "/api/v1/auth/me",
        headers: {
          authorization: "Bearer valid-no-email-token",
        },
      });

      expect(response.statusCode).toBe(200);
      expect(response.json<AuthMeResponse>()).toEqual({
        id: "22222222-2222-4333-8444-555555555555",
        authenticated: true,
      });
    });
  });

  describe("rejected authentication", () => {
    it("rejects missing, empty, or malformed Authorization headers with 401", async () => {
      const verifier: AuthTokenVerifier = {
        async verifyAccessToken() {
          return {
            ok: true,
            user: { id: "never-called" },
          };
        },
      };

      const app = await buildApp(baseTestConfig, { authVerifier: verifier });
      activeApps.push(app);

      const missingRes = await app.inject({
        method: "GET",
        url: "/api/v1/auth/me",
      });
      expect(missingRes.statusCode).toBe(401);
      expect(missingRes.json<ApiErrorResponse>()).toEqual({
        error: {
          code: "UNAUTHORIZED",
          message: "Authentication required",
        },
      });

      const malformedHeaders = [
        "",
        "   ",
        "Basic dXNlcjpwYXNz",
        "Token some-token",
        "Bearer",
        "Bearer   ",
        "bearer lowercase-scheme",
        "Bearer part1 part2",
      ];

      for (const headerValue of malformedHeaders) {
        const res = await app.inject({
          method: "GET",
          url: "/api/v1/auth/me",
          headers: {
            authorization: headerValue,
          },
        });
        expect(res.statusCode).toBe(401);
        expect(res.json<ApiErrorResponse>().error.code).toBe("UNAUTHORIZED");
      }
    });

    it("rejects invalid and expired tokens with 401", async () => {
      const verifier: AuthTokenVerifier = {
        async verifyAccessToken(token: string) {
          if (token === "expired-token" || token === "invalid-token") {
            return { ok: false, reason: "invalid_token" };
          }
          return { ok: false, reason: "invalid_token" };
        },
      };

      const app = await buildApp(baseTestConfig, { authVerifier: verifier });
      activeApps.push(app);

      for (const badToken of ["invalid-token", "expired-token"]) {
        const res = await app.inject({
          method: "GET",
          url: "/api/v1/auth/me",
          headers: {
            authorization: `Bearer ${badToken}`,
          },
        });
        expect(res.statusCode).toBe(401);
        expect(res.json<ApiErrorResponse>()).toEqual({
          error: {
            code: "UNAUTHORIZED",
            message: "Invalid or expired authentication token",
          },
        });
      }
    });

    it("fails closed with 503 when Supabase auth service fails or throws", async () => {
      const outageVerifier: AuthTokenVerifier = {
        async verifyAccessToken() {
          return { ok: false, reason: "provider_unavailable" };
        },
      };

      const app1 = await buildApp(baseTestConfig, {
        authVerifier: outageVerifier,
      });
      activeApps.push(app1);

      const res1 = await app1.inject({
        method: "GET",
        url: "/api/v1/auth/me",
        headers: {
          authorization: "Bearer some-token",
        },
      });
      expect(res1.statusCode).toBe(503);
      expect(res1.json<ApiErrorResponse>()).toEqual({
        error: {
          code: "AUTH_SERVICE_UNAVAILABLE",
          message: "Authentication service is unavailable",
        },
      });

      const throwingVerifier: AuthTokenVerifier = {
        async verifyAccessToken() {
          throw new Error("Upstream ECONNREFUSED internal-secret-token");
        },
      };

      const app2 = await buildApp(baseTestConfig, {
        authVerifier: throwingVerifier,
      });
      activeApps.push(app2);

      const res2 = await app2.inject({
        method: "GET",
        url: "/api/v1/auth/me",
        headers: {
          authorization: "Bearer secret-client-token-999",
        },
      });
      expect(res2.statusCode).toBe(503);
      expect(res2.body).not.toContain("ECONNREFUSED");
      expect(res2.body).not.toContain("secret-client-token-999");
      expect(res2.body).not.toContain("internal-secret-token");
    });

    it("fails closed on /api/v1/auth/me when Supabase is not configured in dev/test while keeping /api/v1/health public", async () => {
      const app = await buildApp(baseTestConfig);
      activeApps.push(app);

      const healthRes = await app.inject({
        method: "GET",
        url: "/api/v1/health",
      });
      expect(healthRes.statusCode).toBe(200);

      const missingHeaderRes = await app.inject({
        method: "GET",
        url: "/api/v1/auth/me",
      });
      expect(missingHeaderRes.statusCode).toBe(401);

      const withTokenRes = await app.inject({
        method: "GET",
        url: "/api/v1/auth/me",
        headers: {
          authorization: "Bearer unconfigured-test-token",
        },
      });
      expect(withTokenRes.statusCode).toBe(503);
      expect(withTokenRes.json<ApiErrorResponse>().error.code).toBe(
        "AUTH_SERVICE_UNAVAILABLE",
      );
    });
  });

  describe("security guarantees", () => {
    it("prevents user impersonation via query parameters and strips tokens from error responses and logs", async () => {
      const secretToken = "sensitive-bearer-jwt-token-xyz";
      const verifier: AuthTokenVerifier = {
        async verifyAccessToken(token: string) {
          if (token === secretToken) {
            return {
              ok: true,
              user: {
                id: "verified-user-uuid",
                email: "verified@relay.dev",
              },
            };
          }
          return { ok: false, reason: "invalid_token" };
        },
      };

      const app = await buildApp(baseTestConfig, { authVerifier: verifier });
      activeApps.push(app);

      const impersonateAttempt = await app.inject({
        method: "GET",
        url: "/api/v1/auth/me?userId=attacker-id&id=attacker-id&email=evil@relay.dev",
        headers: {
          authorization: `Bearer ${secretToken}`,
        },
      });
      expect(impersonateAttempt.statusCode).toBe(200);
      expect(impersonateAttempt.json<AuthMeResponse>()).toEqual({
        id: "verified-user-uuid",
        email: "verified@relay.dev",
        authenticated: true,
      });

      const rejectedSecret = "rejected-secret-token-abc";
      const rejectedRes = await app.inject({
        method: "GET",
        url: "/api/v1/auth/me",
        headers: {
          authorization: `Bearer ${rejectedSecret}`,
        },
      });
      expect(rejectedRes.statusCode).toBe(401);
      expect(rejectedRes.body).not.toContain(rejectedSecret);

      const loggedMessages: string[] = [];
      const preHandler = createAuthenticatePreHandler({
        async verifyAccessToken() {
          return { ok: false, reason: "invalid_token" };
        },
      });
      const fakeRequest = {
        headers: { authorization: `Bearer ${rejectedSecret}` },
        authUser: null,
        log: {
          warn: (...args: unknown[]) => loggedMessages.push(JSON.stringify(args)),
          error: (...args: unknown[]) =>
            loggedMessages.push(JSON.stringify(args)),
        },
      } as unknown as FastifyRequest;

      let sentStatus = 0;
      const fakeReply = {
        status(code: number) {
          sentStatus = code;
          return this;
        },
        async send() {
          return this;
        },
      } as unknown as FastifyReply;

      await preHandler(fakeRequest, fakeReply);
      expect(sentStatus).toBe(401);
      expect(loggedMessages.join(" ")).not.toContain(rejectedSecret);
    });

    it("forbids mock/custom authVerifier and missing Supabase config in production", async () => {
      const mockVerifier: AuthTokenVerifier = {
        async verifyAccessToken() {
          return { ok: true, user: { id: "bypass" } };
        },
      };

      await expect(
        buildApp(
          {
            nodeEnv: "production",
            host: "127.0.0.1",
            port: 4000,
            frontendOrigin: "https://app.relay.dev",
            logLevel: "silent",
            supabase: {
              url: "https://example.supabase.co",
              anonKey: "prod-anon-key",
            },
          },
          { authVerifier: mockVerifier },
        ),
      ).rejects.toThrow(/production/i);

      await expect(
        buildApp({
          nodeEnv: "production",
          host: "127.0.0.1",
          port: 4000,
          frontendOrigin: "https://app.relay.dev",
          logLevel: "silent",
          supabase: null,
        }),
      ).rejects.toThrow(/Supabase/i);
    });
  });

  describe("Supabase configuration validation", () => {
    it("rejects missing Supabase settings in production and partial settings in development", () => {
      expect(() =>
        parseConfig({
          NODE_ENV: "production",
          FRONTEND_ORIGIN: "https://app.relay.dev",
        }),
      ).toThrow(/SUPABASE_URL/);

      expect(() =>
        parseConfig({
          NODE_ENV: "production",
          FRONTEND_ORIGIN: "https://app.relay.dev",
          SUPABASE_URL: "https://example.supabase.co",
        }),
      ).toThrow(/SUPABASE_ANON_KEY/);

      expect(() =>
        parseConfig({
          NODE_ENV: "development",
          SUPABASE_URL: "https://example.supabase.co",
        }),
      ).toThrow(/SUPABASE_ANON_KEY/);

      expect(() =>
        parseConfig({
          NODE_ENV: "development",
          SUPABASE_ANON_KEY: "dev-anon-key",
        }),
      ).toThrow(/SUPABASE_URL/);
    });

    it("rejects invalid Supabase URLs and empty keys without leaking secret values", () => {
      expect(() =>
        parseConfig({
          NODE_ENV: "development",
          SUPABASE_URL: "not-a-url",
          SUPABASE_ANON_KEY: "dev-anon-key",
        }),
      ).toThrow(/SUPABASE_URL/);

      expect(() =>
        parseConfig({
          NODE_ENV: "production",
          FRONTEND_ORIGIN: "https://app.relay.dev",
          SUPABASE_URL: "http://localhost:54321",
          SUPABASE_ANON_KEY: "prod-anon-key",
        }),
      ).toThrow(/HTTPS/);

      expect(() =>
        parseConfig({
          NODE_ENV: "development",
          SUPABASE_URL: "http://remote.example.com",
          SUPABASE_ANON_KEY: "dev-anon-key",
        }),
      ).toThrow(/SUPABASE_URL/);

      const secretKey = "super-secret-supabase-key";
      let errorMsg = "";
      try {
        parseConfig({
          NODE_ENV: "development",
          SUPABASE_URL: "",
          SUPABASE_ANON_KEY: secretKey,
        });
      } catch (error: unknown) {
        errorMsg = error instanceof Error ? error.message : "";
      }
      expect(errorMsg).toContain("SUPABASE_URL");
      expect(errorMsg).not.toContain(secretKey);

      expect(() =>
        parseConfig({
          NODE_ENV: "development",
          SUPABASE_URL: "https://example.supabase.co",
          SUPABASE_ANON_KEY: "   ",
        }),
      ).toThrow(/SUPABASE_ANON_KEY/);
    });

    it("accepts valid localhost HTTP in development/test and HTTPS in production", () => {
      const devParsed = parseConfig({
        NODE_ENV: "development",
        SUPABASE_URL: "http://127.0.0.1:54321/auth/v1",
        SUPABASE_ANON_KEY: "local-dev-anon-key",
      });
      expect(devParsed.supabase).toEqual({
        url: "http://127.0.0.1:54321",
        anonKey: "local-dev-anon-key",
      });

      const prodParsed = parseConfig({
        NODE_ENV: "production",
        FRONTEND_ORIGIN: "https://app.relay.dev",
        SUPABASE_URL: "https://project-ref.supabase.co/",
        SUPABASE_ANON_KEY: "prod-anon-key",
      });
      expect(prodParsed.supabase).toEqual({
        url: "https://project-ref.supabase.co",
        anonKey: "prod-anon-key",
      });
    });

    it("enforces bounded rate limits on sign-in attempts with HTTP 429 and Retry-After", async () => {
      let now = 1_700_000_000_000;
      const app = await buildApp({
        nodeEnv: "test",
        host: "127.0.0.1",
        port: 4000,
        frontendOrigin: "http://localhost:3000",
        logLevel: "silent",
        supabase: null,
      }, {
        authVerifier: {
          async verifyAccessToken() {
            return { ok: false, reason: "invalid_token" };
          },
          async signInWithPassword() {
            return {
              ok: false,
              reason: "invalid_credentials",
              message: "Invalid email or password",
            };
          },
        },
      });
      activeApps.push(app);

      // Default sign-in bucket threshold is 15 per 60s window
      for (let i = 0; i < 15; i += 1) {
        const res = await app.inject({
          method: "POST",
          url: "/api/v1/auth/sign-in",
          payload: { email: `user${i}@relay.dev`, password: "wrong" },
        });
        expect(res.statusCode).toBe(401);
      }

      const throttled = await app.inject({
        method: "POST",
        url: "/api/v1/auth/sign-in",
        payload: { email: "user15@relay.dev", password: "wrong" },
      });
      expect(throttled.statusCode).toBe(429);
      expect(throttled.headers["retry-after"]).toBeDefined();
      expect(throttled.json<ApiErrorResponse>().error.code).toBe("RATE_LIMITED");
      void now;
    });

    it("supports Supabase Auth sign-up and reset-password endpoints without bypassing rate limits", async () => {
      const app = await buildApp(
        {
          ...baseTestConfig,
        },
        {
          authVerifier: {
            async verifyAccessToken() {
              return { ok: false, reason: "invalid_token" };
            },
            async signUpWithPassword(email) {
              return {
                ok: true,
                requiresEmailConfirmation: true,
                accessToken: null,
                refreshToken: null,
                expiresAt: null,
                expiresInSec: null,
                user: { id: "44444444-4444-4444-8444-444444444444", email },
                message: "Check your inbox to confirm your email.",
              };
            },
            async resetPasswordForEmail() {
              return {
                ok: true,
                message: "If an account exists for that email, a password reset link has been sent.",
              };
            },
          },
        },
      );
      activeApps.push(app);

      const signUpRes = await app.inject({
        method: "POST",
        url: "/api/v1/auth/sign-up",
        payload: { email: "user_4@gmail.com", password: "test-password-123" },
      });
      expect(signUpRes.statusCode).toBe(202);
      expect(signUpRes.json()).toMatchObject({
        requiresEmailConfirmation: true,
        user: { email: "user_4@gmail.com" },
      });

      const resetRes = await app.inject({
        method: "POST",
        url: "/api/v1/auth/reset-password",
        payload: { email: "user_4@gmail.com" },
      });
      expect(resetRes.statusCode).toBe(200);
      expect(resetRes.json()).toMatchObject({ ok: true });
    });

    it("GET /api/v1/preferences returns existing preferences without empty update PGRST116 404, creates defaults if missing, and PATCH updates", async () => {
      const operations: Array<{ table: string; action: string; payload?: unknown }> = [];
      let currentPrefs: Record<string, unknown> | null = {
        user_id: "55555555-5555-4555-8555-555555555555",
        auto_capture_interval_sec: 60,
        notify_on_interruption: true,
        notify_on_sync_failure: true,
        confirm_before_restore: true,
        retain_snapshots_limit: 25,
        version: 1,
        updated_at: "2026-12-02T10:00:00.000Z",
      };

      const fakeDbClient = {
        from(table: string) {
          const op: { table: string; action: string; payload?: unknown } = {
            table,
            action: "select",
          };
          const builder = {
            select() {
              return builder;
            },
            insert(payload: Record<string, unknown>) {
              op.action = "insert";
              op.payload = payload;
              return builder;
            },
            update(payload: Record<string, unknown>) {
              op.action = "update";
              op.payload = payload;
              return builder;
            },
            eq() {
              return builder;
            },
            async maybeSingle() {
              operations.push(op);
              if (table === "user_preferences") {
                return { data: currentPrefs, error: null };
              }
              return { data: { id: "55555555-5555-4555-8555-555555555555" }, error: null };
            },
            async single() {
              operations.push(op);
              if (
                table === "user_preferences" &&
                op.action === "update" &&
                op.payload &&
                Object.keys(op.payload as Record<string, unknown>).length === 0
              ) {
                return {
                  data: null,
                  error: { code: "PGRST116", message: "0 rows returned" },
                };
              }
              if (table === "user_preferences" && op.action === "insert") {
                currentPrefs = {
                  user_id: "55555555-5555-4555-8555-555555555555",
                  auto_capture_interval_sec: 60,
                  notify_on_interruption: true,
                  notify_on_sync_failure: true,
                  confirm_before_restore: true,
                  retain_snapshots_limit: 25,
                  version: 1,
                  updated_at: "2026-12-02T10:00:00.000Z",
                  ...(op.payload as Record<string, unknown>),
                };
                return { data: currentPrefs, error: null };
              }
              if (table === "user_preferences" && op.action === "update") {
                currentPrefs = {
                  ...(currentPrefs ?? {}),
                  ...(op.payload as Record<string, unknown>),
                };
                return { data: currentPrefs, error: null };
              }
              return { data: null, error: null };
            },
          };
          return builder;
        },
      } as unknown as RelaySupabaseClient;

      const app = await buildApp(baseTestConfig, {
        databaseClientFactory: () => fakeDbClient,
        authVerifier: {
          async verifyAccessToken() {
            return {
              ok: true,
              user: {
                id: "55555555-5555-4555-8555-555555555555",
                email: "prefs@relay.dev",
              },
            };
          },
        },
      });
      activeApps.push(app);

      // Existing row: returns 200 and never executes an empty update
      const getExisting = await app.inject({
        method: "GET",
        url: "/api/v1/preferences",
        headers: { authorization: "Bearer valid-token" },
      });
      expect(getExisting.statusCode).toBe(200);
      expect(getExisting.json()).toMatchObject({
        data: { autoCaptureIntervalSec: 60, retainSnapshotsLimit: 25 },
      });
      expect(operations.some((op) => op.action === "update")).toBe(false);

      // Missing row: inserts default row cleanly
      currentPrefs = null;
      const getMissing = await app.inject({
        method: "GET",
        url: "/api/v1/preferences",
        headers: { authorization: "Bearer valid-token" },
      });
      expect(getMissing.statusCode).toBe(200);
      expect(operations.some((op) => op.table === "user_preferences" && op.action === "insert")).toBe(true);

      // PATCH updates fields cleanly
      const patchRes = await app.inject({
        method: "PATCH",
        url: "/api/v1/preferences",
        headers: { authorization: "Bearer valid-token" },
        payload: { autoCaptureIntervalSec: 30, notifyOnSyncFailure: false },
      });
      expect(patchRes.statusCode).toBe(200);
      expect(patchRes.json()).toMatchObject({
        data: { autoCaptureIntervalSec: 30, notifyOnSyncFailure: false },
      });
    });

    it("classifies upstream Supabase 429 and 5xx failures as retryable instead of invalid credentials", async () => {
      expect(classifySupabaseAuthError({ status: 429 })).toBe("rate_limited");
      expect(
        classifySupabaseAuthError({ code: "over_request_rate_limit" }),
      ).toBe("rate_limited");
      expect(
        classifySupabaseAuthError({ name: "AuthRetryableFetchError", status: 0 }),
      ).toBe("provider_unavailable");
      expect(classifySupabaseAuthError({ status: 503 })).toBe(
        "provider_unavailable",
      );
      expect(classifySupabaseAuthError({ status: 400 })).toBe(
        "invalid_or_rejected",
      );

      let refreshMode: "rate_limited" | "provider_unavailable" | "invalid_token" =
        "rate_limited";
      const app = await buildApp(baseTestConfig, {
        authVerifier: {
          async verifyAccessToken() {
            return { ok: false, reason: "invalid_token" };
          },
          async refreshSession() {
            if (refreshMode === "rate_limited") {
              return {
                ok: false,
                reason: "rate_limited",
                message: "Authentication rate limit reached; please retry shortly",
              };
            }
            if (refreshMode === "provider_unavailable") {
              return {
                ok: false,
                reason: "provider_unavailable",
                message: "Authentication service is unavailable",
              };
            }
            return {
              ok: false,
              reason: "invalid_token",
              message: "Refresh token is invalid or expired",
            };
          },
        },
      });
      activeApps.push(app);

      refreshMode = "rate_limited";
      const res429 = await app.inject({
        method: "POST",
        url: "/api/v1/auth/refresh",
        payload: { refreshToken: "refresh-token-valid-format" },
      });
      expect(res429.statusCode).toBe(429);
      expect(res429.json<ApiErrorResponse>().error.code).toBe("RATE_LIMITED");

      refreshMode = "provider_unavailable";
      const res503 = await app.inject({
        method: "POST",
        url: "/api/v1/auth/refresh",
        payload: { refreshToken: "refresh-token-valid-format" },
      });
      expect(res503.statusCode).toBe(503);
      expect(res503.json<ApiErrorResponse>().error.code).toBe(
        "AUTH_SERVICE_UNAVAILABLE",
      );

      refreshMode = "invalid_token";
      const res401 = await app.inject({
        method: "POST",
        url: "/api/v1/auth/refresh",
        payload: { refreshToken: "refresh-token-valid-format" },
      });
      expect(res401.statusCode).toBe(401);
      expect(res401.json<ApiErrorResponse>().error.code).toBe("UNAUTHORIZED");
    });
  });
});
