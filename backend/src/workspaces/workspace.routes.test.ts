import type { FastifyInstance } from "fastify";
import { afterEach, describe, expect, it } from "vitest";
import { buildApp, type ApiErrorResponse } from "../app.js";
import type { AuthTokenVerifier } from "../auth/types.js";
import type { AppConfig } from "../config.js";
import type {
  RelaySupabaseClient,
  UserDatabaseClientFactory,
} from "../database/client.js";
import type { WorkspaceMemberRow, WorkspaceRow } from "../database/types.js";
import type {
  WorkspaceDetailResponse,
  WorkspaceListResponse,
  WorkspaceMembershipResponse,
} from "./workspace.routes.js";

const USER_ALPHA_ID = "11111111-1111-4111-8111-111111111111";
const USER_BETA_ID = "22222222-2222-4222-8222-222222222222";
const WORKSPACE_ID_1 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const WORKSPACE_ID_2 = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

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

function makeWorkspaceRow(overrides?: Partial<WorkspaceRow>): WorkspaceRow {
  return {
    id: WORKSPACE_ID_1,
    owner_id: USER_ALPHA_ID,
    name: "Engineering Core",
    slug: "engineering-core",
    description: "Primary browser continuity workspace",
    initials: "EC",
    accent_token: "accent",
    environment: "Production",
    version: 7,
    created_at: "2026-01-01T00:00:00.000Z",
    updated_at: "2026-01-02T00:00:00.000Z",
    ...overrides,
  };
}

function makeMemberRow(
  overrides?: Partial<WorkspaceMemberRow>,
): WorkspaceMemberRow {
  return {
    workspace_id: WORKSPACE_ID_1,
    user_id: USER_ALPHA_ID,
    role: "owner",
    created_at: "2026-01-01T00:00:00.000Z",
    updated_at: "2026-01-01T00:00:00.000Z",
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

describe("Stage 14: Workspace API endpoints", () => {
  const activeApps: FastifyInstance[] = [];

  afterEach(async () => {
    while (activeApps.length > 0) {
      const app = activeApps.pop();
      if (app) {
        await app.close();
      }
    }
  });

  it("lists authenticated user workspaces with default pagination and omits internal metadata", async () => {
    const row = makeWorkspaceRow();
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
      url: "/api/v1/workspaces",
      headers: { authorization: "Bearer token-alpha" },
    });

    expect(res.statusCode).toBe(200);
    const body = res.json<WorkspaceListResponse>();
    expect(body).toEqual({
      data: [
        {
          id: WORKSPACE_ID_1,
          ownerId: USER_ALPHA_ID,
          name: "Engineering Core",
          slug: "engineering-core",
          description: "Primary browser continuity workspace",
          initials: "EC",
          accentToken: "accent",
          environment: "Production",
          createdAt: "2026-01-01T00:00:00.000Z",
          updatedAt: "2026-01-02T00:00:00.000Z",
        },
      ],
      pagination: { limit: 20, offset: 0 },
    });
    expect("version" in (body.data[0] as unknown as Record<string, unknown>)).toBe(
      false,
    );
    expect(tokensUsed).toEqual(["token-alpha"]);
    expect(operations[0]).toMatchObject({
      table: "workspaces",
      rangeArgs: [0, 19],
    });
  });

  it("returns empty workspace list cleanly", async () => {
    const { factory } = createTestFactory(() => ({ data: [], error: null }));
    const app = await buildApp(testConfig, {
      authVerifier: createAuthVerifier(),
      databaseClientFactory: factory,
    });
    activeApps.push(app);

    const res = await app.inject({
      method: "GET",
      url: "/api/v1/workspaces",
      headers: { authorization: "Bearer token-alpha" },
    });

    expect(res.statusCode).toBe(200);
    expect(res.json<WorkspaceListResponse>()).toEqual({
      data: [],
      pagination: { limit: 20, offset: 0 },
    });
  });

  it("supports custom pagination and enforces maximum limit of 100", async () => {
    const { factory, operations } = createTestFactory(() => ({
      data: [],
      error: null,
    }));
    const app = await buildApp(testConfig, {
      authVerifier: createAuthVerifier(),
      databaseClientFactory: factory,
    });
    activeApps.push(app);

    const customRes = await app.inject({
      method: "GET",
      url: "/api/v1/workspaces?limit=10&offset=20",
      headers: { authorization: "Bearer token-alpha" },
    });
    expect(customRes.statusCode).toBe(200);
    expect(customRes.json<WorkspaceListResponse>().pagination).toEqual({
      limit: 10,
      offset: 20,
    });
    expect(operations[0]?.rangeArgs).toEqual([20, 29]);

    const maxRes = await app.inject({
      method: "GET",
      url: "/api/v1/workspaces?limit=100&offset=0",
      headers: { authorization: "Bearer token-alpha" },
    });
    expect(maxRes.statusCode).toBe(200);
    expect(operations[1]?.rangeArgs).toEqual([0, 99]);

    const overLimitRes = await app.inject({
      method: "GET",
      url: "/api/v1/workspaces?limit=101",
      headers: { authorization: "Bearer token-alpha" },
    });
    expect(overLimitRes.statusCode).toBe(400);
    expect(overLimitRes.json<ApiErrorResponse>().error.code).toBe(
      "VALIDATION_ERROR",
    );
  });

  it("rejects invalid limits and negative or malformed offsets", async () => {
    const { factory, operations } = createTestFactory(() => ({
      data: [],
      error: null,
    }));
    const app = await buildApp(testConfig, {
      authVerifier: createAuthVerifier(),
      databaseClientFactory: factory,
    });
    activeApps.push(app);

    const badUrls = [
      "/api/v1/workspaces?limit=0",
      "/api/v1/workspaces?limit=-5",
      "/api/v1/workspaces?limit=abc",
      "/api/v1/workspaces?limit=10.5",
      "/api/v1/workspaces?limit=010",
      "/api/v1/workspaces?limit=5&limit=10",
      "/api/v1/workspaces?offset=-1",
      "/api/v1/workspaces?offset=abc",
      "/api/v1/workspaces?offset=01",
    ];

    for (const url of badUrls) {
      const res = await app.inject({
        method: "GET",
        url,
        headers: { authorization: "Bearer token-alpha" },
      });
      expect(res.statusCode).toBe(400);
      expect(res.json<ApiErrorResponse>().error.code).toBe("VALIDATION_ERROR");
    }

    expect(operations).toHaveLength(0);
  });

  it("returns workspace detail for accessible workspace and 404 when missing or inaccessible", async () => {
    const row = makeWorkspaceRow({ id: WORKSPACE_ID_2 });
    const { factory } = createTestFactory((op) => {
      const id = op.filters.find(([col]) => col === "id")?.[1];
      return {
        data: id === WORKSPACE_ID_2 ? row : null,
        error: null,
      };
    });

    const app = await buildApp(testConfig, {
      authVerifier: createAuthVerifier(),
      databaseClientFactory: factory,
    });
    activeApps.push(app);

    const okRes = await app.inject({
      method: "GET",
      url: `/api/v1/workspaces/${WORKSPACE_ID_2}`,
      headers: { authorization: "Bearer token-alpha" },
    });
    expect(okRes.statusCode).toBe(200);
    expect(okRes.json<WorkspaceDetailResponse>().data.id).toBe(WORKSPACE_ID_2);

    const missingRes = await app.inject({
      method: "GET",
      url: `/api/v1/workspaces/${WORKSPACE_ID_1}`,
      headers: { authorization: "Bearer token-alpha" },
    });
    expect(missingRes.statusCode).toBe(404);
    expect(missingRes.json<ApiErrorResponse>()).toEqual({
      error: {
        code: "NOT_FOUND",
        message: "Workspace not found",
      },
    });
  });

  it("rejects invalid workspace IDs on detail and membership endpoints", async () => {
    const { factory, operations } = createTestFactory(() => ({
      data: null,
      error: null,
    }));
    const app = await buildApp(testConfig, {
      authVerifier: createAuthVerifier(),
      databaseClientFactory: factory,
    });
    activeApps.push(app);

    for (const url of [
      "/api/v1/workspaces/not-a-uuid",
      "/api/v1/workspaces/%20%20",
      "/api/v1/workspaces/not-a-uuid/membership",
    ]) {
      const res = await app.inject({
        method: "GET",
        url,
        headers: { authorization: "Bearer token-alpha" },
      });
      expect(res.statusCode).toBe(400);
      expect(res.json<ApiErrorResponse>().error.code).toBe("VALIDATION_ERROR");
    }

    expect(operations).toHaveLength(0);
  });

  it("returns authenticated user membership and 404 when membership is absent", async () => {
    const member = makeMemberRow({ role: "admin" });
    const { factory, operations } = createTestFactory((op) => {
      const wsId = op.filters.find(([col]) => col === "workspace_id")?.[1];
      const userId = op.filters.find(([col]) => col === "user_id")?.[1];
      if (wsId === WORKSPACE_ID_1 && userId === USER_ALPHA_ID) {
        return { data: member, error: null };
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
      url: `/api/v1/workspaces/${WORKSPACE_ID_1}/membership`,
      headers: { authorization: "Bearer token-alpha" },
    });
    expect(okRes.statusCode).toBe(200);
    expect(okRes.json<WorkspaceMembershipResponse>()).toEqual({
      data: {
        workspaceId: WORKSPACE_ID_1,
        userId: USER_ALPHA_ID,
        role: "admin",
        joinedAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
      },
    });
    expect(operations[0]?.filters).toEqual([
      ["workspace_id", WORKSPACE_ID_1],
      ["user_id", USER_ALPHA_ID],
    ]);

    const missingRes = await app.inject({
      method: "GET",
      url: `/api/v1/workspaces/${WORKSPACE_ID_1}/membership`,
      headers: { authorization: "Bearer token-beta" },
    });
    expect(missingRes.statusCode).toBe(404);
    expect(missingRes.json<ApiErrorResponse>()).toEqual({
      error: {
        code: "NOT_FOUND",
        message: "Workspace membership not found",
      },
    });
  });

  it("rejects unauthorized requests across all workspace endpoints", async () => {
    const { factory, tokensUsed } = createTestFactory(() => ({
      data: [],
      error: null,
    }));
    const app = await buildApp(testConfig, {
      authVerifier: createAuthVerifier(),
      databaseClientFactory: factory,
    });
    activeApps.push(app);

    const urls = [
      "/api/v1/workspaces",
      `/api/v1/workspaces/${WORKSPACE_ID_1}`,
      `/api/v1/workspaces/${WORKSPACE_ID_1}/membership`,
    ];

    for (const url of urls) {
      const noHeader = await app.inject({ method: "GET", url });
      expect(noHeader.statusCode).toBe(401);

      const badToken = await app.inject({
        method: "GET",
        url,
        headers: { authorization: "Bearer invalid-token" },
      });
      expect(badToken.statusCode).toBe(401);
    }

    expect(tokensUsed).toHaveLength(0);
  });

  it("prevents impersonation via query/body and isolates per-request tokens", async () => {
    const { factory, operations, tokensUsed } = createTestFactory(() => ({
      data: makeMemberRow(),
      error: null,
    }));

    const app = await buildApp(testConfig, {
      authVerifier: createAuthVerifier(),
      databaseClientFactory: factory,
    });
    activeApps.push(app);

    const spoofQuery = await app.inject({
      method: "GET",
      url: `/api/v1/workspaces?userId=${USER_BETA_ID}`,
      headers: { authorization: "Bearer token-alpha" },
    });
    expect(spoofQuery.statusCode).toBe(400);

    const spoofMembershipQuery = await app.inject({
      method: "GET",
      url: `/api/v1/workspaces/${WORKSPACE_ID_1}/membership?userId=${USER_BETA_ID}`,
      headers: { authorization: "Bearer token-alpha" },
    });
    expect(spoofMembershipQuery.statusCode).toBe(400);

    const spoofBodyRes = await app.inject({
      method: "GET",
      url: `/api/v1/workspaces/${WORKSPACE_ID_1}/membership`,
      headers: { authorization: "Bearer token-alpha" },
      payload: { userId: USER_BETA_ID },
    });
    expect(spoofBodyRes.statusCode).toBe(200);
    expect(operations[0]?.filters).toEqual([
      ["workspace_id", WORKSPACE_ID_1],
      ["user_id", USER_ALPHA_ID],
    ]);

    await app.inject({
      method: "GET",
      url: `/api/v1/workspaces/${WORKSPACE_ID_1}/membership`,
      headers: { authorization: "Bearer token-beta" },
    });
    expect(tokensUsed).toEqual(["token-alpha", "token-beta"]);
  });

  it("maps database failures cleanly without exposing raw internal error text", async () => {
    const errors = [
      {
        raw: { code: "08006", message: "postgres://internal:secret@db:5432 down" },
        expectedStatus: 503,
        expectedCode: "DATABASE_UNAVAILABLE",
        secret: "postgres://internal",
      },
      {
        raw: { code: "42501", message: "permission denied for table private_ws" },
        expectedStatus: 403,
        expectedCode: "PERMISSION_DENIED",
        secret: "private_ws",
      },
      {
        raw: { code: "PGRST116", message: "0 rows returned from workspaces" },
        expectedStatus: 404,
        expectedCode: "NOT_FOUND",
        secret: "0 rows",
      },
      {
        raw: { code: "23505", message: "duplicate key constraint uq_ws_internal" },
        expectedStatus: 409,
        expectedCode: "CONSTRAINT_VIOLATION",
        secret: "uq_ws_internal",
      },
    ];

    for (const tc of errors) {
      const { factory } = createTestFactory(() => ({
        data: null,
        error: tc.raw,
      }));
      const app = await buildApp(testConfig, {
        authVerifier: createAuthVerifier(),
        databaseClientFactory: factory,
      });
      activeApps.push(app);

      const res = await app.inject({
        method: "GET",
        url: "/api/v1/workspaces",
        headers: { authorization: "Bearer token-alpha" },
      });

      expect(res.statusCode).toBe(tc.expectedStatus);
      expect(res.json<ApiErrorResponse>().error.code).toBe(tc.expectedCode);
      expect(res.body).not.toContain(tc.secret);
    }

    const { factory: throwFactory } = createTestFactory(() => {
      throw new Error("unexpected secret driver crash token-alpha");
    });
    const throwApp = await buildApp(testConfig, {
      authVerifier: createAuthVerifier(),
      databaseClientFactory: throwFactory,
    });
    activeApps.push(throwApp);

    const throwRes = await throwApp.inject({
      method: "GET",
      url: "/api/v1/workspaces",
      headers: { authorization: "Bearer token-alpha" },
    });
    expect(throwRes.statusCode).toBe(500);
    expect(throwRes.json<ApiErrorResponse>()).toEqual({
      error: {
        code: "INTERNAL_SERVER_ERROR",
        message: "An internal server error occurred",
      },
    });
    expect(throwRes.body).not.toContain("secret driver crash");
  });
});
