import type { FastifyInstance } from "fastify";
import { afterEach, describe, expect, it } from "vitest";
import { buildApp, type ApiErrorResponse, type HealthResponse } from "./app.js";
import {
  INSTALLED_DEV_EXTENSION_ORIGIN,
  parseConfig,
  resolveAllowedCorsOrigins,
  type AppConfig,
} from "./config.js";

const testConfig: AppConfig = {
  nodeEnv: "test",
  host: "127.0.0.1",
  port: 4000,
  frontendOrigin: "http://localhost:3000",
  logLevel: "silent",
  supabase: null,
};

describe("RELAY backend foundation", () => {
  const activeApps: FastifyInstance[] = [];

  afterEach(async () => {
    while (activeApps.length > 0) {
      const app = activeApps.pop();
      if (app) {
        await app.close();
      }
    }
  });

  it("GET /api/v1/health returns HTTP 200 with process health payload", async () => {
    const app = await buildApp(testConfig);
    activeApps.push(app);

    const response = await app.inject({
      method: "GET",
      url: "/api/v1/health",
    });

    expect(response.statusCode).toBe(200);

    const body = response.json<HealthResponse>();
    expect(body.status).toBe("ok");
    expect(body.service).toBe("relay-backend");
    expect(typeof body.timestamp).toBe("string");

    const parsedDate = Date.parse(body.timestamp);
    expect(Number.isNaN(parsedDate)).toBe(false);
    expect(new Date(parsedDate).toISOString()).toBe(body.timestamp);
  });

  it("includes Helmet security headers on responses", async () => {
    const app = await buildApp(testConfig);
    activeApps.push(app);

    const response = await app.inject({
      method: "GET",
      url: "/api/v1/health",
    });

    expect(response.statusCode).toBe(200);
    expect(response.headers["x-content-type-options"]).toBe("nosniff");
    expect(response.headers["x-frame-options"]).toBe("SAMEORIGIN");
  });

  it("enforces configured CORS origin and credentials on simple and preflight requests", async () => {
    const app = await buildApp(testConfig);
    activeApps.push(app);

    const allowedResponse = await app.inject({
      method: "GET",
      url: "/api/v1/health",
      headers: {
        origin: "http://localhost:3000",
      },
    });
    expect(allowedResponse.statusCode).toBe(200);
    expect(allowedResponse.headers["access-control-allow-origin"]).toBe(
      "http://localhost:3000",
    );
    expect(allowedResponse.headers["access-control-allow-credentials"]).toBe(
      "true",
    );

    const preflightAllowed = await app.inject({
      method: "OPTIONS",
      url: "/api/v1/health",
      headers: {
        origin: "http://localhost:3000",
        "access-control-request-method": "GET",
      },
    });
    expect(preflightAllowed.statusCode).toBe(204);
    expect(preflightAllowed.headers["access-control-allow-origin"]).toBe(
      "http://localhost:3000",
    );
    expect(preflightAllowed.headers["access-control-allow-credentials"]).toBe(
      "true",
    );
    expect(preflightAllowed.headers["access-control-allow-methods"]).toContain(
      "GET",
    );

    const disallowedResponse = await app.inject({
      method: "GET",
      url: "/api/v1/health",
      headers: {
        origin: "https://evil.example",
      },
    });
    // app.ts passes a fixed string origin to @fastify/cors, which emits only the
    // configured origin (never reflecting the unapproved origin or '*').
    expect(disallowedResponse.headers["access-control-allow-origin"]).toBe(
      "http://localhost:3000",
    );
    expect(disallowedResponse.headers["access-control-allow-origin"]).not.toBe(
      "https://evil.example",
    );
    expect(disallowedResponse.headers["access-control-allow-origin"]).not.toBe(
      "*",
    );

    const preflightDisallowed = await app.inject({
      method: "OPTIONS",
      url: "/api/v1/health",
      headers: {
        origin: "https://evil.example",
        "access-control-request-method": "GET",
      },
    });
    expect(preflightDisallowed.statusCode).toBe(204);
    expect(preflightDisallowed.headers["access-control-allow-origin"]).toBe(
      "http://localhost:3000",
    );
    expect(preflightDisallowed.headers["access-control-allow-origin"]).not.toBe(
      "https://evil.example",
    );
  });

  it("returns 404 JSON error response for unknown routes", async () => {
    const app = await buildApp(testConfig);
    activeApps.push(app);

    const response = await app.inject({
      method: "GET",
      url: "/api/v1/unknown-route",
    });

    expect(response.statusCode).toBe(404);

    const body = response.json<ApiErrorResponse>();
    expect(body).toEqual({
      error: {
        code: "NOT_FOUND",
        message: "Route not found",
      },
    });
  });

  it("suppresses internal exception details and stack traces in production error responses", async () => {
    const prodApp = await buildApp({
      nodeEnv: "production",
      host: "127.0.0.1",
      port: 4000,
      frontendOrigin: "https://app.relay.dev",
      logLevel: "silent",
      supabase: {
        url: "https://example.supabase.co",
        anonKey: "test-anon-key",
      },
    });
    activeApps.push(prodApp);

    prodApp.get("/api/v1/__test-internal-error", async () => {
      throw new Error("Database connection string leaked: postgres://secret");
    });

    prodApp.get("/api/v1/__test-client-error", async () => {
      const err = new Error("Internal 400 detail") as Error & {
        statusCode?: number;
      };
      err.statusCode = 400;
      throw err;
    });

    const serverErrRes = await prodApp.inject({
      method: "GET",
      url: "/api/v1/__test-internal-error",
    });
    expect(serverErrRes.statusCode).toBe(500);
    expect(serverErrRes.json<ApiErrorResponse>()).toEqual({
      error: {
        code: "INTERNAL_SERVER_ERROR",
        message: "An internal server error occurred",
      },
    });
    expect(serverErrRes.body).not.toContain("Database connection string");
    expect(serverErrRes.body).not.toContain("postgres://");
    expect(serverErrRes.body).not.toContain("health.test.ts");

    const clientErrRes = await prodApp.inject({
      method: "GET",
      url: "/api/v1/__test-client-error",
    });
    expect(clientErrRes.statusCode).toBe(400);
    expect(clientErrRes.json<ApiErrorResponse>()).toEqual({
      error: {
        code: "REQUEST_ERROR",
        message: "Request could not be processed",
      },
    });
  });

  it("can be created and closed cleanly without starting a network listener", async () => {
    const app = await buildApp(testConfig);
    expect(app.server.listening).toBe(false);
    await expect(app.close()).resolves.toBeUndefined();
  });

  describe("environment configuration validation", () => {
    it("applies safe defaults in development and parses test configuration", () => {
      expect(parseConfig({})).toEqual({
        nodeEnv: "development",
        host: "127.0.0.1",
        port: 4000,
        frontendOrigin: "http://localhost:3000",
        logLevel: "info",
        supabase: null,
      });

      expect(
        parseConfig({
          NODE_ENV: "test",
          LOG_LEVEL: "debug",
          PORT: "4100",
        }),
      ).toEqual({
        nodeEnv: "test",
        host: "127.0.0.1",
        port: 4100,
        frontendOrigin: "http://localhost:3000",
        logLevel: "debug",
        supabase: null,
      });
    });

    it("requires explicit FRONTEND_ORIGIN in production and normalizes valid origins", () => {
      expect(() =>
        parseConfig({
          NODE_ENV: "production",
          SUPABASE_URL: "https://example.supabase.co",
          SUPABASE_ANON_KEY: "test-anon-key",
        }),
      ).toThrow(/FRONTEND_ORIGIN/);

      expect(() =>
        parseConfig({
          NODE_ENV: "production",
          FRONTEND_ORIGIN: "",
          SUPABASE_URL: "https://example.supabase.co",
          SUPABASE_ANON_KEY: "test-anon-key",
        }),
      ).toThrow(/FRONTEND_ORIGIN/);

      expect(
        parseConfig({
          NODE_ENV: "production",
          FRONTEND_ORIGIN: "https://app.relay.dev/workspace?tab=1",
          SUPABASE_URL: "https://example.supabase.co",
          SUPABASE_ANON_KEY: "test-anon-key",
        }),
      ).toEqual({
        nodeEnv: "production",
        host: "127.0.0.1",
        port: 4000,
        frontendOrigin: "https://app.relay.dev",
        logLevel: "info",
        supabase: {
          url: "https://example.supabase.co",
          anonKey: "test-anon-key",
        },
      });

      expect(
        parseConfig({
          FRONTEND_ORIGIN: "http://localhost:3000/",
        }).frontendOrigin,
      ).toBe("http://localhost:3000");
    });

    it("rejects invalid NODE_ENV, LOG_LEVEL, empty HOST, and unsafe FRONTEND_ORIGIN values", () => {
      expect(() => parseConfig({ NODE_ENV: "staging" })).toThrow(/NODE_ENV/);
      expect(() => parseConfig({ LOG_LEVEL: "verbose" })).toThrow(/LOG_LEVEL/);
      expect(() => parseConfig({ HOST: "" })).toThrow(/HOST/);
      expect(() => parseConfig({ HOST: "   " })).toThrow(/HOST/);
      expect(() => parseConfig({ FRONTEND_ORIGIN: "*" })).toThrow(
        /FRONTEND_ORIGIN/,
      );
      expect(() =>
        parseConfig({ FRONTEND_ORIGIN: "ftp://localhost:3000" }),
      ).toThrow(/FRONTEND_ORIGIN/);
      expect(() =>
        parseConfig({ FRONTEND_ORIGIN: "javascript:alert(1)" }),
      ).toThrow(/FRONTEND_ORIGIN/);
      expect(() => parseConfig({ FRONTEND_ORIGIN: "not-a-url" })).toThrow(
        /FRONTEND_ORIGIN/,
      );
    });

    it("validates PORT as canonical decimal integers in 1..65535", () => {
      expect(parseConfig({ PORT: "1" }).port).toBe(1);
      expect(parseConfig({ PORT: "65535" }).port).toBe(65535);
      expect(parseConfig({ PORT: undefined }).port).toBe(4000);

      const invalidPorts = [
        "",
        "   ",
        "0",
        "-1",
        "65536",
        "70000",
        "4000.0",
        "0xfa0",
        "1e3",
        "04000",
        "abc",
      ];

      for (const badPort of invalidPorts) {
        expect(() => parseConfig({ PORT: badPort })).toThrow(/PORT/);
      }
    });

    it("does not expose rejected environment values in error messages", () => {
      const secretLookingValue = "super-secret-origin-value";
      let thrownMessage = "";
      try {
        parseConfig({
          NODE_ENV: "production",
          FRONTEND_ORIGIN: secretLookingValue,
        });
      } catch (error: unknown) {
        thrownMessage = error instanceof Error ? error.message : "";
      }
      expect(thrownMessage).toContain("FRONTEND_ORIGIN");
      expect(thrownMessage).not.toContain(secretLookingValue);
    });

    it("parses explicit CORS_ALLOWED_ORIGINS including chrome-extension origins while rejecting wildcards", async () => {
      const extOrigin = "chrome-extension://abcdefghijklmnopabcdefghijklmnop";
      const parsed = parseConfig({
        FRONTEND_ORIGIN: "http://localhost:3000",
        CORS_ALLOWED_ORIGINS: `${extOrigin}, https://preview.relay.dev/`,
      });
      expect(parsed.additionalCorsOrigins).toEqual([
        extOrigin,
        "https://preview.relay.dev",
      ]);

      expect(() =>
        parseConfig({
          FRONTEND_ORIGIN: "http://localhost:3000",
          CORS_ALLOWED_ORIGINS: "*",
        }),
      ).toThrow(/CORS_ALLOWED_ORIGINS/);

      const app = await buildApp({ ...parsed, logLevel: "silent" });
      activeApps.push(app);
      const extRes = await app.inject({
        method: "OPTIONS",
        url: "/api/v1/health",
        headers: {
          origin: extOrigin,
          "access-control-request-method": "POST",
        },
      });
      expect(extRes.statusCode).toBe(204);
      expect(extRes.headers["access-control-allow-origin"]).toBe(extOrigin);
    });

    it("resolves centralized CORS origins safely across development and production", () => {
      expect(
        resolveAllowedCorsOrigins({
          nodeEnv: "development",
          frontendOrigin: "http://localhost:3000",
          additionalCorsOrigins: [
            INSTALLED_DEV_EXTENSION_ORIGIN,
            "*",
            "https://preview.relay.dev",
          ],
        }),
      ).toEqual([
        "http://localhost:3000",
        INSTALLED_DEV_EXTENSION_ORIGIN,
        "https://preview.relay.dev",
      ]);

      expect(
        resolveAllowedCorsOrigins({
          nodeEnv: "production",
          frontendOrigin: "https://app.relay.dev",
        }),
      ).toEqual(["https://app.relay.dev"]);
    });
  });

  it("allows frontend and installed extension origins on /api/v1/auth/sign-in preflight and POST while rejecting unrelated origins", async () => {
    const devConfig = parseConfig({
      NODE_ENV: "development",
      FRONTEND_ORIGIN: "http://localhost:3000",
      CORS_ALLOWED_ORIGINS: INSTALLED_DEV_EXTENSION_ORIGIN,
      LOG_LEVEL: "silent",
    });

    const app = await buildApp(devConfig, {
      authVerifier: {
        async verifyAccessToken() {
          return { ok: false, reason: "invalid_token" };
        },
        async signInWithPassword(email) {
          return {
            ok: true,
            accessToken: "test-access-token",
            refreshToken: "test-refresh-token",
            expiresAt: "2030-01-01T00:00:00.000Z",
            expiresInSec: 3600,
            user: email ? { id: "user-1", email } : { id: "user-1" },
          };
        },
      },
    });
    activeApps.push(app);

    const frontendPreflight = await app.inject({
      method: "OPTIONS",
      url: "/api/v1/auth/sign-in",
      headers: {
        origin: "http://localhost:3000",
        "access-control-request-method": "POST",
        "access-control-request-headers": "content-type",
      },
    });
    expect(frontendPreflight.statusCode).toBe(204);
    expect(frontendPreflight.headers["access-control-allow-origin"]).toBe(
      "http://localhost:3000",
    );
    expect(frontendPreflight.headers["access-control-allow-credentials"]).toBe(
      "true",
    );

    const extPreflight = await app.inject({
      method: "OPTIONS",
      url: "/api/v1/auth/sign-in",
      headers: {
        origin: INSTALLED_DEV_EXTENSION_ORIGIN,
        "access-control-request-method": "POST",
        "access-control-request-headers": "content-type",
      },
    });
    expect(extPreflight.statusCode).toBe(204);
    expect(extPreflight.headers["access-control-allow-origin"]).toBe(
      "chrome-extension://dbhepchdaadchcnokaogjalfgfoaknop",
    );
    expect(extPreflight.headers["access-control-allow-credentials"]).toBe(
      "true",
    );
    expect(extPreflight.headers["access-control-allow-methods"]).toContain(
      "POST",
    );
    expect(
      String(extPreflight.headers["access-control-allow-headers"] ?? "").toLowerCase(),
    ).toContain("content-type");

    const extSignIn = await app.inject({
      method: "POST",
      url: "/api/v1/auth/sign-in",
      headers: {
        origin: INSTALLED_DEV_EXTENSION_ORIGIN,
        "content-type": "application/json",
      },
      payload: {
        email: "user@example.com",
        password: "valid-password",
      },
    });
    expect(extSignIn.statusCode).toBe(200);
    expect(extSignIn.headers["access-control-allow-origin"]).toBe(
      "chrome-extension://dbhepchdaadchcnokaogjalfgfoaknop",
    );
    expect(extSignIn.headers["access-control-allow-credentials"]).toBe("true");

    for (const unrelatedOrigin of [
      "https://evil.example",
      "chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    ]) {
      const rejectedPreflight = await app.inject({
        method: "OPTIONS",
        url: "/api/v1/auth/sign-in",
        headers: {
          origin: unrelatedOrigin,
          "access-control-request-method": "POST",
          "access-control-request-headers": "content-type",
        },
      });
      expect(
        rejectedPreflight.headers["access-control-allow-origin"],
      ).toBeUndefined();
      expect(rejectedPreflight.headers["access-control-allow-origin"]).not.toBe(
        "*",
      );

      const rejectedPost = await app.inject({
        method: "POST",
        url: "/api/v1/auth/sign-in",
        headers: {
          origin: unrelatedOrigin,
          "content-type": "application/json",
        },
        payload: {
          email: "user@example.com",
          password: "valid-password",
        },
      });
      expect(
        rejectedPost.headers["access-control-allow-origin"],
      ).toBeUndefined();
      expect(rejectedPost.headers["access-control-allow-origin"]).not.toBe("*");
    }

    const defaultDevApp = await buildApp(
      parseConfig({ NODE_ENV: "development", LOG_LEVEL: "silent" }),
    );
    activeApps.push(defaultDevApp);

    const defaultDevExtPreflight = await defaultDevApp.inject({
      method: "OPTIONS",
      url: "/api/v1/auth/sign-in",
      headers: {
        origin: INSTALLED_DEV_EXTENSION_ORIGIN,
        "access-control-request-method": "POST",
        "access-control-request-headers": "content-type",
      },
    });
    expect(defaultDevExtPreflight.statusCode).toBe(204);
    expect(defaultDevExtPreflight.headers["access-control-allow-origin"]).toBe(
      "chrome-extension://dbhepchdaadchcnokaogjalfgfoaknop",
    );

    // Production must stay restrictive and NOT auto-allow the dev extension or arbitrary extensions
    const prodApp = await buildApp(
      parseConfig({
        NODE_ENV: "production",
        FRONTEND_ORIGIN: "https://app.relay.dev",
        SUPABASE_URL: "https://example.supabase.co",
        SUPABASE_ANON_KEY: "test-anon-key",
        LOG_LEVEL: "silent",
      }),
    );
    activeApps.push(prodApp);

    const prodExtPreflight = await prodApp.inject({
      method: "OPTIONS",
      url: "/api/v1/auth/sign-in",
      headers: {
        origin: INSTALLED_DEV_EXTENSION_ORIGIN,
        "access-control-request-method": "POST",
        "access-control-request-headers": "content-type",
      },
    });
    expect(prodExtPreflight.headers["access-control-allow-origin"]).not.toBe(
      INSTALLED_DEV_EXTENSION_ORIGIN,
    );
    expect(prodExtPreflight.headers["access-control-allow-origin"]).not.toBe("*");
  });
});
