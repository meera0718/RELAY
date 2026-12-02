import type { FastifyInstance } from "fastify";
import { afterEach, describe, expect, it } from "vitest";
import {
  buildApp,
  type ApiErrorResponse,
  type HealthResponse,
} from "../app.js";
import type { AuthMeResponse } from "../auth/routes.js";
import type { AuthTokenVerifier } from "../auth/types.js";
import type { AppConfig } from "../config.js";
import type {
  RelaySupabaseClient,
  UserDatabaseClientFactory,
} from "../database/client.js";
import type { SessionRow } from "../database/types.js";
import type {
  SessionDetailResponse,
  SessionListResponse,
} from "./session.routes.js";

const USER_ALPHA_ID = "11111111-1111-4111-8111-111111111111";
const USER_BETA_ID = "22222222-2222-4222-8222-222222222222";
const WORKSPACE_ID_1 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const SESSION_ID_1 = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const SESSION_ID_2 = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const DEVICE_ID_1 = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";

const testConfig: AppConfig = {
  nodeEnv: "test",
  host: "127.0.0.1",
  port: 4000,
  frontendOrigin: "http://localhost:3000",
  logLevel: "silent",
  supabase: null,
};

interface RecordedOp {
  token: string;
  table: string;
  filters: Array<[string, unknown]>;
  rangeArgs?: [number, number];
  limitValue?: number;
  terminal: "await" | "maybeSingle" | "single";
}

function makeSessionRow(overrides?: Partial<SessionRow>): SessionRow {
  return {
    id: SESSION_ID_1,
    workspace_id: WORKSPACE_ID_1,
    user_id: USER_ALPHA_ID,
    device_id: DEVICE_ID_1,
    name: "Release Review Tabs",
    application_label: "Chrome",
    domain_label: "github.com",
    category: "engineering",
    status: "active",
    source: "extension",
    last_activity_at: "2026-01-02T12:00:00.000Z",
    captured_at: "2026-01-02T11:55:00.000Z",
    heartbeat_at: "2026-01-02T12:00:00.000Z",
    is_recoverable: true,
    recovery_readiness_percent: 96,
    tab_count: 14,
    form_draft_count: 2,
    scroll_restorable: true,
    interruption_reason: null,
    latest_snapshot_id: null,
    version: 3,
    created_at: "2026-01-01T00:00:00.000Z",
    updated_at: "2026-01-02T12:00:00.000Z",
    ...overrides,
  };
}

function createAuthVerifier(): AuthTokenVerifier {
  return {
    async verifyAccessToken(token: string) {
      if (token === "token-alpha") {
        return { ok: true, user: { id: USER_ALPHA_ID, email: "alpha@relay.dev" } };
      }
      if (token === "token-beta") {
        return { ok: true, user: { id: USER_BETA_ID, email: "beta@relay.dev" } };
      }
      return { ok: false, reason: "invalid_token" };
    },
  };
}

function createTestFactory(
  handler: (op: RecordedOp) => { data: unknown; error: unknown } | Promise<{ data: unknown; error: unknown }>,
): {
  factory: UserDatabaseClientFactory;
  operations: RecordedOp[];
  tokensUsed: string[];
} {
  const operations: RecordedOp[] = [];
  const tokensUsed: string[] = [];

  const factory: UserDatabaseClientFactory = (accessToken: string) => {
    tokensUsed.push(accessToken);

    const from = (table: string) => {
      const op: RecordedOp = {
        token: accessToken,
        table,
        filters: [],
        terminal: "await",
      };

      const builder = {
        select() {
          return builder;
        },
        eq(col: string, val: unknown) {
          op.filters.push([col, val]);
          return builder;
        },
        order() {
          return builder;
        },
        limit(n: number) {
          op.limitValue = n;
          return builder;
        },
        range(fromIdx: number, toIdx: number) {
          op.rangeArgs = [fromIdx, toIdx];
          return builder;
        },
        async maybeSingle() {
          op.terminal = "maybeSingle";
          operations.push(op);
          return handler(op);
        },
        async single() {
          op.terminal = "single";
          operations.push(op);
          return handler(op);
        },
        then<TResult1 = unknown, TResult2 = never>(
          onfulfilled?: ((value: { data: unknown; error: unknown }) => TResult1 | PromiseLike<TResult1>) | null,
          onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null,
        ) {
          op.terminal = "await";
          operations.push(op);
          return Promise.resolve(handler(op)).then(onfulfilled, onrejected);
        },
      };

      return builder;
    };

    return { from } as unknown as RelaySupabaseClient;
  };

  return { factory, operations, tokensUsed };
}

describe("Stage 14: Session API endpoints", () => {
  const activeApps: FastifyInstance[] = [];

  afterEach(async () => {
    while (activeApps.length > 0) {
      const app = activeApps.pop();
      if (app) {
        await app.close();
      }
    }
  });

  it("lists authenticated user sessions scoped by userId and omits internal metadata", async () => {
    const row = makeSessionRow();
    const { factory, operations, tokensUsed } = createTestFactory(() => ({
      data: [row],
      error: null,
    }));

    const app = await buildApp(testConfig, {
      authVerifier: createAuthVerifier(),
      databaseClientFactory: factory,
    });
    activeApps.push(app);

    const res = await app.inject({
      method: "GET",
      url: "/api/v1/sessions",
      headers: { authorization: "Bearer token-alpha" },
    });

    expect(res.statusCode).toBe(200);
    const body = res.json<SessionListResponse>();
    expect(body).toEqual({
      data: [
        {
          id: SESSION_ID_1,
          workspaceId: WORKSPACE_ID_1,
          userId: USER_ALPHA_ID,
          deviceId: DEVICE_ID_1,
          name: "Release Review Tabs",
          applicationLabel: "Chrome",
          domainLabel: "github.com",
          category: "engineering",
          status: "active",
          source: "extension",
          lastActivityAt: "2026-01-02T12:00:00.000Z",
          capturedAt: "2026-01-02T11:55:00.000Z",
          heartbeatAt: "2026-01-02T12:00:00.000Z",
          isRecoverable: true,
          recoveryReadinessPercent: 96,
          tabCount: 14,
          formDraftCount: 2,
          scrollRestorable: true,
          interruptionReason: null,
          latestSnapshotId: null,
          createdAt: "2026-01-01T00:00:00.000Z",
          updatedAt: "2026-01-02T12:00:00.000Z",
        },
      ],
      pagination: { limit: 20, offset: 0 },
    });
    expect("version" in (body.data[0] as unknown as Record<string, unknown>)).toBe(
      false,
    );
    expect(tokensUsed).toEqual(["token-alpha"]);
    expect(operations[0]).toMatchObject({
      table: "sessions",
      filters: [["user_id", USER_ALPHA_ID]],
      rangeArgs: [0, 19],
    });
  });

  it("returns empty session list cleanly", async () => {
    const { factory } = createTestFactory(() => ({ data: [], error: null }));
    const app = await buildApp(testConfig, {
      authVerifier: createAuthVerifier(),
      databaseClientFactory: factory,
    });
    activeApps.push(app);

    const res = await app.inject({
      method: "GET",
      url: "/api/v1/sessions",
      headers: { authorization: "Bearer token-alpha" },
    });

    expect(res.statusCode).toBe(200);
    expect(res.json<SessionListResponse>()).toEqual({
      data: [],
      pagination: { limit: 20, offset: 0 },
    });
  });

  it("supports workspaceId filtering and pagination query validation", async () => {
    const { factory, operations } = createTestFactory(() => ({
      data: [],
      error: null,
    }));
    const app = await buildApp(testConfig, {
      authVerifier: createAuthVerifier(),
      databaseClientFactory: factory,
    });
    activeApps.push(app);

    const okRes = await app.inject({
      method: "GET",
      url: `/api/v1/sessions?workspaceId=${WORKSPACE_ID_1}&limit=15&offset=30`,
      headers: { authorization: "Bearer token-alpha" },
    });
    expect(okRes.statusCode).toBe(200);
    expect(okRes.json<SessionListResponse>().pagination).toEqual({
      limit: 15,
      offset: 30,
    });
    expect(operations[0]).toMatchObject({
      filters: [
        ["user_id", USER_ALPHA_ID],
        ["workspace_id", WORKSPACE_ID_1],
      ],
      rangeArgs: [30, 44],
    });

    for (const badUrl of [
      "/api/v1/sessions?workspaceId=invalid",
      "/api/v1/sessions?limit=0",
      "/api/v1/sessions?limit=101",
      "/api/v1/sessions?offset=-1",
      "/api/v1/sessions?limit=abc",
    ]) {
      const badRes = await app.inject({
        method: "GET",
        url: badUrl,
        headers: { authorization: "Bearer token-alpha" },
      });
      expect(badRes.statusCode).toBe(400);
      expect(badRes.json<ApiErrorResponse>().error.code).toBe("VALIDATION_ERROR");
    }
  });

  it("returns session detail scoped by userId and 404 for missing or other users' sessions", async () => {
    const row = makeSessionRow({ id: SESSION_ID_1, user_id: USER_ALPHA_ID });
    const { factory, operations } = createTestFactory((op) => {
      const id = op.filters.find(([col]) => col === "id")?.[1];
      const userId = op.filters.find(([col]) => col === "user_id")?.[1];
      if (id === SESSION_ID_1 && userId === USER_ALPHA_ID) {
        return { data: row, error: null };
      }
      return { data: null, error: null };
    });

    const app = await buildApp(testConfig, {
      authVerifier: createAuthVerifier(),
      databaseClientFactory: factory,
    });
    activeApps.push(app);

    const okRes = await app.inject({
      method: "GET",
      url: `/api/v1/sessions/${SESSION_ID_1}`,
      headers: { authorization: "Bearer token-alpha" },
    });
    expect(okRes.statusCode).toBe(200);
    expect(okRes.json<SessionDetailResponse>().data.id).toBe(SESSION_ID_1);
    expect(operations[0]?.filters).toEqual([
      ["id", SESSION_ID_1],
      ["user_id", USER_ALPHA_ID],
    ]);

    const otherUserRes = await app.inject({
      method: "GET",
      url: `/api/v1/sessions/${SESSION_ID_1}`,
      headers: { authorization: "Bearer token-beta" },
    });
    expect(otherUserRes.statusCode).toBe(404);
    expect(otherUserRes.json<ApiErrorResponse>()).toEqual({
      error: {
        code: "NOT_FOUND",
        message: "Session not found",
      },
    });

    const missingRes = await app.inject({
      method: "GET",
      url: `/api/v1/sessions/${SESSION_ID_2}`,
      headers: { authorization: "Bearer token-alpha" },
    });
    expect(missingRes.statusCode).toBe(404);
  });

  it("rejects invalid session IDs and unauthorized requests", async () => {
    const { factory, operations } = createTestFactory(() => ({
      data: [],
      error: null,
    }));
    const app = await buildApp(testConfig, {
      authVerifier: createAuthVerifier(),
      databaseClientFactory: factory,
    });
    activeApps.push(app);

    for (const url of [
      "/api/v1/sessions/not-a-uuid",
      "/api/v1/sessions/%20%20",
    ]) {
      const res = await app.inject({
        method: "GET",
        url,
        headers: { authorization: "Bearer token-alpha" },
      });
      expect(res.statusCode).toBe(400);
      expect(res.json<ApiErrorResponse>().error.code).toBe("VALIDATION_ERROR");
    }

    for (const url of ["/api/v1/sessions", `/api/v1/sessions/${SESSION_ID_1}`]) {
      const noAuth = await app.inject({ method: "GET", url });
      expect(noAuth.statusCode).toBe(401);

      const badAuth = await app.inject({
        method: "GET",
        url,
        headers: { authorization: "Bearer invalid-token" },
      });
      expect(badAuth.statusCode).toBe(401);
    }

    expect(operations).toHaveLength(0);
  });

  it("blocks identity impersonation, isolates tokens across requests, and hides raw DB errors", async () => {
    const { factory, operations, tokensUsed } = createTestFactory(() => ({
      data: [],
      error: null,
    }));
    const app = await buildApp(testConfig, {
      authVerifier: createAuthVerifier(),
      databaseClientFactory: factory,
    });
    activeApps.push(app);

    const querySpoof = await app.inject({
      method: "GET",
      url: `/api/v1/sessions?userId=${USER_BETA_ID}`,
      headers: { authorization: "Bearer token-alpha" },
    });
    expect(querySpoof.statusCode).toBe(400);

    const bodySpoof = await app.inject({
      method: "GET",
      url: "/api/v1/sessions",
      headers: { authorization: "Bearer token-alpha" },
      payload: { userId: USER_BETA_ID },
    });
    expect(bodySpoof.statusCode).toBe(200);
    expect(operations[0]?.filters).toEqual([["user_id", USER_ALPHA_ID]]);

    await app.inject({
      method: "GET",
      url: "/api/v1/sessions",
      headers: { authorization: "Bearer token-beta" },
    });
    expect(tokensUsed).toEqual(["token-alpha", "token-beta"]);
    expect(operations[1]?.filters).toEqual([["user_id", USER_BETA_ID]]);

    const { factory: errFactory } = createTestFactory(() => ({
      data: null,
      error: { code: "08006", message: "internal tcp socket 10.0.0.5 timeout" },
    }));
    const errApp = await buildApp(testConfig, {
      authVerifier: createAuthVerifier(),
      databaseClientFactory: errFactory,
    });
    activeApps.push(errApp);

    const unavailableRes = await errApp.inject({
      method: "GET",
      url: `/api/v1/sessions/${SESSION_ID_1}`,
      headers: { authorization: "Bearer token-alpha" },
    });
    expect(unavailableRes.statusCode).toBe(503);
    expect(unavailableRes.json<ApiErrorResponse>()).toEqual({
      error: {
        code: "DATABASE_UNAVAILABLE",
        message: "Database service is unavailable",
      },
    });
    expect(unavailableRes.body).not.toContain("10.0.0.5");
  });

  it("keeps /api/v1/health and /api/v1/auth/me operational", async () => {
    const { factory } = createTestFactory(() => ({ data: [], error: null }));
    const app = await buildApp(testConfig, {
      authVerifier: createAuthVerifier(),
      databaseClientFactory: factory,
    });
    activeApps.push(app);

    const healthRes = await app.inject({
      method: "GET",
      url: "/api/v1/health",
    });
    expect(healthRes.statusCode).toBe(200);
    expect(healthRes.json<HealthResponse>().status).toBe("ok");

    const authMeRes = await app.inject({
      method: "GET",
      url: "/api/v1/auth/me",
      headers: { authorization: "Bearer token-alpha" },
    });
    expect(authMeRes.statusCode).toBe(200);
    expect(authMeRes.json<AuthMeResponse>()).toEqual({
      id: USER_ALPHA_ID,
      email: "alpha@relay.dev",
      authenticated: true,
    });
  });
});
