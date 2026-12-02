import type { FastifyInstance } from "fastify";
import { afterEach, describe, expect, it } from "vitest";
import { buildApp, type ApiErrorResponse } from "../app.js";
import type { AuthTokenVerifier } from "../auth/types.js";
import type { AppConfig } from "../config.js";
import type {
  RelaySupabaseClient,
  UserDatabaseClientFactory,
} from "../database/client.js";
import { createRecoveryPointRepository } from "../database/repositories/recovery-point.repository.js";
import type {
  RecoveryPointRow,
  SnapshotRow,
  WorkspaceMemberRow,
} from "../database/types.js";
import type {
  RecoveryPointDetailResponse,
  RecoveryPointListResponse,
} from "./recovery-point.routes.js";

const USER_ALPHA_ID = "11111111-1111-4111-8111-111111111111";
const USER_BETA_ID = "22222222-2222-4222-8222-222222222222";
const WORKSPACE_ID_1 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const WORKSPACE_ID_2 = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const SESSION_ID_1 = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const DEVICE_ID_1 = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
const SNAP_ID_1 = "12121212-1212-4121-8121-121212121212";
const SNAP_ID_OTHER_WS = "78787878-7878-4787-8787-787878787878";
const SNAP_ID_OTHER_USER = "90909090-9090-4909-8909-909090909090";
const RP_ID_1 = "45454545-4545-4454-8454-454545454545";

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
  action: "select" | "insert";
  payload?: unknown;
  filters: Array<[string, unknown]>;
  rangeArgs?: [number, number];
  terminal: "await" | "maybeSingle" | "single";
}

function makeMemberRow(
  workspaceId = WORKSPACE_ID_1,
  userId = USER_ALPHA_ID,
): WorkspaceMemberRow {
  return {
    workspace_id: workspaceId,
    user_id: userId,
    role: "owner",
    created_at: "2026-01-01T00:00:00.000Z",
    updated_at: "2026-01-01T00:00:00.000Z",
  };
}

function makeSnapshotRow(overrides?: Partial<SnapshotRow>): SnapshotRow {
  return {
    id: SNAP_ID_1,
    workspace_id: WORKSPACE_ID_1,
    session_id: SESSION_ID_1,
    user_id: USER_ALPHA_ID,
    device_id: DEVICE_ID_1,
    parent_snapshot_id: null,
    name: "Stable Checkpoint",
    description: "",
    status: "available",
    sync_status: "synced",
    trigger: "manual",
    tab_count: 3,
    preserved_tabs: [],
    form_draft_count: 0,
    scroll_position_saved: true,
    size_bytes: 256,
    checksum_sha256: "b".repeat(64),
    storage_object_key: null,
    idempotency_key: "idem-rp-snap-01",
    created_at: "2026-01-02T00:00:00.000Z",
    ...overrides,
  };
}

function makeRecoveryPointRow(
  overrides?: Partial<RecoveryPointRow>,
): RecoveryPointRow {
  return {
    id: RP_ID_1,
    workspace_id: WORKSPACE_ID_1,
    session_id: SESSION_ID_1,
    snapshot_id: SNAP_ID_1,
    title: "Before Chrome 140 Upgrade",
    description: "Safe restore checkpoint",
    priority: "critical",
    readiness_percent: 99,
    status: "available",
    is_recommended: true,
    created_at: "2026-01-02T01:00:00.000Z",
    updated_at: "2026-01-02T01:00:00.000Z",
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
  handler: (
    op: RecordedOp,
  ) => { data: unknown; error: unknown } | Promise<{ data: unknown; error: unknown }>,
): {
  factory: UserDatabaseClientFactory;
  operations: RecordedOp[];
} {
  const operations: RecordedOp[] = [];

  const factory: UserDatabaseClientFactory = (accessToken: string) => {
    const from = (table: string) => {
      const op: RecordedOp = {
        token: accessToken,
        table,
        action: "select",
        filters: [],
        terminal: "await",
      };

      const builder = {
        select() {
          return builder;
        },
        insert(payload: unknown) {
          op.action = "insert";
          op.payload = payload;
          return builder;
        },
        eq(col: string, val: unknown) {
          op.filters.push([col, val]);
          return builder;
        },
        order() {
          return builder;
        },
        limit() {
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
          onfulfilled?:
            | ((value: { data: unknown; error: unknown }) => TResult1 | PromiseLike<TResult1>)
            | null,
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

  return { factory, operations };
}

describe("Stage 15: Recovery-point APIs", () => {
  const activeApps: FastifyInstance[] = [];

  afterEach(async () => {
    while (activeApps.length > 0) {
      const app = activeApps.pop();
      if (app) {
        await app.close();
      }
    }
  });

  it("creates recovery point with server-derived workspace, session, and available status", async () => {
    const { factory, operations } = createTestFactory((op) => {
      if (op.table === "workspace_members") {
        return { data: makeMemberRow(), error: null };
      }
      if (op.table === "snapshots") {
        return { data: makeSnapshotRow(), error: null };
      }
      const inserted = op.payload as Record<string, unknown>;
      return {
        data: makeRecoveryPointRow({
          title: String(inserted["title"]),
          description: String(inserted["description"]),
          priority: inserted["priority"] as RecoveryPointRow["priority"],
          readiness_percent: Number(inserted["readiness_percent"]),
          is_recommended: Boolean(inserted["is_recommended"]),
        }),
        error: null,
      };
    });

    const app = await buildApp(testConfig, {
      authVerifier: createAuthVerifier(),
      databaseClientFactory: factory,
    });
    activeApps.push(app);

    const res = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${WORKSPACE_ID_1}/recovery-points`,
      headers: { authorization: "Bearer token-alpha" },
      payload: {
        snapshotId: SNAP_ID_1,
        title: "Before Chrome 140 Upgrade",
        description: "Safe restore checkpoint",
        priority: "critical",
        readinessPercent: 99,
        isRecommended: true,
      },
    });

    expect(res.statusCode).toBe(201);
    expect(res.json<RecoveryPointDetailResponse>().data).toEqual({
      id: RP_ID_1,
      workspaceId: WORKSPACE_ID_1,
      sessionId: SESSION_ID_1,
      snapshotId: SNAP_ID_1,
      title: "Before Chrome 140 Upgrade",
      description: "Safe restore checkpoint",
      priority: "critical",
      readinessPercent: 99,
      status: "available",
      isRecommended: true,
      createdAt: "2026-01-02T01:00:00.000Z",
      updatedAt: "2026-01-02T01:00:00.000Z",
    });

    const insertOp = operations.find((o) => o.action === "insert");
    expect(insertOp?.payload).toMatchObject({
      workspace_id: WORKSPACE_ID_1,
      session_id: SESSION_ID_1,
      snapshot_id: SNAP_ID_1,
      status: "available",
    });
  });

  it("blocks invalid workspace/snapshot IDs, missing membership, cross-workspace snapshots, and non-owner creation", async () => {
    const { factory, operations } = createTestFactory((op) => {
      if (op.table === "workspace_members") {
        const wsId = op.filters.find(([c]) => c === "workspace_id")?.[1];
        const userId = op.filters.find(([c]) => c === "user_id")?.[1];
        if (wsId === WORKSPACE_ID_1 && userId === USER_ALPHA_ID) {
          return { data: makeMemberRow(), error: null };
        }
        return { data: null, error: null };
      }
      if (op.table === "snapshots") {
        const snapId = op.filters.find(([c]) => c === "id")?.[1];
        if (snapId === SNAP_ID_OTHER_WS) {
          return {
            data: makeSnapshotRow({
              id: SNAP_ID_OTHER_WS,
              workspace_id: WORKSPACE_ID_2,
            }),
            error: null,
          };
        }
        if (snapId === SNAP_ID_OTHER_USER) {
          return {
            data: makeSnapshotRow({
              id: SNAP_ID_OTHER_USER,
              user_id: USER_BETA_ID,
            }),
            error: null,
          };
        }
        return { data: null, error: null };
      }
      return { data: null, error: null };
    });

    const app = await buildApp(testConfig, {
      authVerifier: createAuthVerifier(),
      databaseClientFactory: factory,
    });
    activeApps.push(app);

    const badWs = await app.inject({
      method: "POST",
      url: "/api/v1/workspaces/bad-ws/recovery-points",
      headers: { authorization: "Bearer token-alpha" },
      payload: { snapshotId: SNAP_ID_1, title: "RP" },
    });
    expect(badWs.statusCode).toBe(400);

    const inaccessibleWs = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${WORKSPACE_ID_2}/recovery-points`,
      headers: { authorization: "Bearer token-alpha" },
      payload: { snapshotId: SNAP_ID_1, title: "RP" },
    });
    expect(inaccessibleWs.statusCode).toBe(404);

    const missingSnap = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${WORKSPACE_ID_1}/recovery-points`,
      headers: { authorization: "Bearer token-alpha" },
      payload: { snapshotId: SNAP_ID_1, title: "RP" },
    });
    expect(missingSnap.statusCode).toBe(404);

    const wrongWorkspaceSnap = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${WORKSPACE_ID_1}/recovery-points`,
      headers: { authorization: "Bearer token-alpha" },
      payload: { snapshotId: SNAP_ID_OTHER_WS, title: "RP" },
    });
    expect(wrongWorkspaceSnap.statusCode).toBe(400);
    expect(wrongWorkspaceSnap.json<ApiErrorResponse>().error.code).toBe(
      "VALIDATION_ERROR",
    );

    const otherUserSnap = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${WORKSPACE_ID_1}/recovery-points`,
      headers: { authorization: "Bearer token-alpha" },
      payload: { snapshotId: SNAP_ID_OTHER_USER, title: "RP" },
    });
    expect(otherUserSnap.statusCode).toBe(403);
    expect(otherUserSnap.json<ApiErrorResponse>().error.code).toBe(
      "PERMISSION_DENIED",
    );

    const maliciousBody = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${WORKSPACE_ID_1}/recovery-points`,
      headers: { authorization: "Bearer token-alpha" },
      payload: {
        snapshotId: SNAP_ID_1,
        title: "Forged",
        user_id: USER_BETA_ID,
        workspace_id: WORKSPACE_ID_2,
        session_id: SESSION_ID_1,
        status: "expired",
      },
    });
    expect(maliciousBody.statusCode).toBe(400);
    expect(operations.some((o) => o.action === "insert")).toBe(false);
  });

  it("lists workspace recovery points with pagination and retrieves detail securely", async () => {
    const rp = makeRecoveryPointRow();
    const { factory, operations } = createTestFactory((op) => {
      if (op.table === "workspace_members") {
        const userId = op.filters.find(([c]) => c === "user_id")?.[1];
        return { data: userId === USER_ALPHA_ID ? makeMemberRow() : null, error: null };
      }
      if (op.table === "recovery_points" && op.terminal === "await") {
        return { data: [rp], error: null };
      }
      if (op.table === "recovery_points") {
        const id = op.filters.find(([c]) => c === "id")?.[1];
        return { data: id === RP_ID_1 ? rp : null, error: null };
      }
      return { data: null, error: null };
    });

    const app = await buildApp(testConfig, {
      authVerifier: createAuthVerifier(),
      databaseClientFactory: factory,
    });
    activeApps.push(app);

    const listRes = await app.inject({
      method: "GET",
      url: `/api/v1/workspaces/${WORKSPACE_ID_1}/recovery-points?limit=5&offset=10&onlyRecommended=true`,
      headers: { authorization: "Bearer token-alpha" },
    });
    expect(listRes.statusCode).toBe(200);
    expect(listRes.json<RecoveryPointListResponse>().pagination).toEqual({
      limit: 5,
      offset: 10,
    });
    const listOp = operations.find(
      (o) => o.table === "recovery_points" && o.terminal === "await",
    );
    expect(listOp?.rangeArgs).toEqual([10, 14]);
    expect(listOp?.filters).toEqual([
      ["workspace_id", WORKSPACE_ID_1],
      ["is_recommended", true],
    ]);

    const detailRes = await app.inject({
      method: "GET",
      url: `/api/v1/recovery-points/${RP_ID_1}`,
      headers: { authorization: "Bearer token-alpha" },
    });
    expect(detailRes.statusCode).toBe(200);
    expect(detailRes.json<RecoveryPointDetailResponse>().data.id).toBe(RP_ID_1);

    const crossUserDetail = await app.inject({
      method: "GET",
      url: `/api/v1/recovery-points/${RP_ID_1}`,
      headers: { authorization: "Bearer token-beta" },
    });
    expect(crossUserDetail.statusCode).toBe(404);

    const repo = createRecoveryPointRepository({} as RelaySupabaseClient);
    expect(Object.keys(repo).sort()).toEqual([
      "createRecoveryPoint",
      "getRecoveryPointById",
      "listRecoveryPointsByWorkspace",
    ]);
  });

  it("maps database outage errors safely without leaking raw internals", async () => {
    const { factory } = createTestFactory(() => ({
      data: null,
      error: { code: "08006", message: "postgres://internal:secret@db down" },
    }));
    const app = await buildApp(testConfig, {
      authVerifier: createAuthVerifier(),
      databaseClientFactory: factory,
    });
    activeApps.push(app);

    const res = await app.inject({
      method: "GET",
      url: `/api/v1/workspaces/${WORKSPACE_ID_1}/recovery-points`,
      headers: { authorization: "Bearer token-alpha" },
    });
    expect(res.statusCode).toBe(503);
    expect(res.json<ApiErrorResponse>()).toEqual({
      error: {
        code: "DATABASE_UNAVAILABLE",
        message: "Database service is unavailable",
      },
    });
    expect(res.body).not.toContain("postgres://");
  });
});
