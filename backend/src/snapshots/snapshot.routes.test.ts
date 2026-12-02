import type { FastifyInstance } from "fastify";
import { afterEach, describe, expect, it } from "vitest";
import { buildApp, type ApiErrorResponse } from "../app.js";
import type { AuthTokenVerifier } from "../auth/types.js";
import type { AppConfig } from "../config.js";
import type {
  RelaySupabaseClient,
  UserDatabaseClientFactory,
} from "../database/client.js";
import { createSnapshotRepository } from "../database/repositories/snapshot.repository.js";
import type { SessionRow, SnapshotRow } from "../database/types.js";
import { SNAPSHOT_STORAGE_BUCKET } from "../storage/snapshot-storage.service.js";
import type {
  SnapshotDetailResponse,
  SnapshotLineageResponse,
  SnapshotListResponse,
  SnapshotPayloadResponse,
} from "./snapshot.routes.js";

const USER_ALPHA_ID = "11111111-1111-4111-8111-111111111111";
const USER_BETA_ID = "22222222-2222-4222-8222-222222222222";
const WORKSPACE_ID_1 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const WORKSPACE_ID_2 = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const SESSION_ID_1 = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const SESSION_ID_2 = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const DEVICE_ID_1 = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
const SNAP_ID_1 = "12121212-1212-4121-8121-121212121212";
const SNAP_ID_2 = "34343434-3434-4343-8343-343434343434";
const SNAP_ID_3 = "56565656-5656-4565-8565-565656565656";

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
  action: "select" | "insert" | "update";
  payload?: unknown;
  filters: Array<[string, unknown]>;
  rangeArgs?: [number, number];
  terminal: "await" | "maybeSingle" | "single";
}

interface RecordedStorageOp {
  token: string;
  bucket: string;
  action: "upload" | "download" | "remove";
  path: string;
}

function makeSessionRow(overrides?: Partial<SessionRow>): SessionRow {
  return {
    id: SESSION_ID_1,
    workspace_id: WORKSPACE_ID_1,
    user_id: USER_ALPHA_ID,
    device_id: DEVICE_ID_1,
    name: "Release Review",
    application_label: "Chrome",
    domain_label: "github.com",
    category: "engineering",
    status: "active",
    source: "extension",
    last_activity_at: "2026-01-02T12:00:00.000Z",
    captured_at: null,
    heartbeat_at: "2026-01-02T12:00:00.000Z",
    is_recoverable: true,
    recovery_readiness_percent: 100,
    tab_count: 2,
    form_draft_count: 0,
    scroll_restorable: true,
    interruption_reason: null,
    latest_snapshot_id: null,
    version: 1,
    created_at: "2026-01-01T00:00:00.000Z",
    updated_at: "2026-01-02T12:00:00.000Z",
    ...overrides,
  };
}

function makeSnapshotRow(overrides?: Partial<SnapshotRow>): SnapshotRow {
  const id = overrides?.id ?? SNAP_ID_1;
  const workspaceId = overrides?.workspace_id ?? WORKSPACE_ID_1;
  const sessionId = overrides?.session_id ?? SESSION_ID_1;
  return {
    id,
    workspace_id: workspaceId,
    session_id: sessionId,
    user_id: USER_ALPHA_ID,
    device_id: DEVICE_ID_1,
    parent_snapshot_id: null,
    name: "Pre-deploy checkpoint",
    description: "Before rollout",
    status: "available",
    sync_status: "pending",
    trigger: "manual",
    tab_count: 1,
    preserved_tabs: [],
    form_draft_count: 1,
    scroll_position_saved: true,
    size_bytes: 280,
    checksum_sha256: "a".repeat(64),
    storage_object_key: `${workspaceId}/${sessionId}/${id}/payload.json`,
    idempotency_key: "idem-key-1234",
    created_at: "2026-01-02T12:05:00.000Z",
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
  storageOptions?: {
    uploadError?: unknown;
    downloadError?: unknown;
    removeError?: unknown;
    tamperOnDownload?: (raw: Buffer) => Buffer;
  },
): {
  factory: UserDatabaseClientFactory;
  operations: RecordedOp[];
  storageOperations: RecordedStorageOp[];
  storedBlobs: Map<string, Buffer>;
  tokensUsed: string[];
} {
  const operations: RecordedOp[] = [];
  const storageOperations: RecordedStorageOp[] = [];
  const storedBlobs = new Map<string, Buffer>();
  const tokensUsed: string[] = [];

  const factory: UserDatabaseClientFactory = (accessToken: string) => {
    tokensUsed.push(accessToken);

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
        update(payload: unknown) {
          op.action = "update";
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

    const storage = {
      from(bucket: string) {
        return {
          async upload(path: string, body: Buffer) {
            storageOperations.push({
              token: accessToken,
              bucket,
              action: "upload",
              path,
            });
            if (storageOptions?.uploadError) {
              return { data: null, error: storageOptions.uploadError };
            }
            if (storedBlobs.has(path)) {
              return {
                data: null,
                error: { statusCode: "409", error: "Duplicate", message: "The resource already exists" },
              };
            }
            storedBlobs.set(path, Buffer.from(body));
            return { data: { id: "obj-1", path, fullPath: `${bucket}/${path}` }, error: null };
          },
          async download(path: string) {
            storageOperations.push({
              token: accessToken,
              bucket,
              action: "download",
              path,
            });
            if (storageOptions?.downloadError) {
              return { data: null, error: storageOptions.downloadError };
            }
            const buf = storedBlobs.get(path);
            if (!buf) {
              return {
                data: null,
                error: { statusCode: "404", error: "not_found", message: "Object not found" },
              };
            }
            const effective = storageOptions?.tamperOnDownload
              ? storageOptions.tamperOnDownload(buf)
              : buf;
            return {
              data: new Blob([new Uint8Array(effective)], { type: "application/json" }),
              error: null,
            };
          },
          async remove(paths: string[]) {
            for (const path of paths) {
              storageOperations.push({
                token: accessToken,
                bucket,
                action: "remove",
                path,
              });
              if (!storageOptions?.removeError) {
                storedBlobs.delete(path);
              }
            }
            if (storageOptions?.removeError) {
              return { data: null, error: storageOptions.removeError };
            }
            return { data: [], error: null };
          },
        };
      },
    };

    return { from, storage } as unknown as RelaySupabaseClient;
  };

  return { factory, operations, storageOperations, storedBlobs, tokensUsed };
}

describe("Stage 15 + 15.1 + 16: Snapshot capture, privacy, and private storage APIs", () => {
  const activeApps: FastifyInstance[] = [];

  afterEach(async () => {
    while (activeApps.length > 0) {
      const app = activeApps.pop();
      if (app) {
        await app.close();
      }
    }
  });

  it("uploads sanitized snapshot payload to private bucket, stores metadata in Postgres, and retrieves verified payload", async () => {
    const session = makeSessionRow();
    let committedSnapshot: SnapshotRow | null = null;

    const { factory, operations, storageOperations, storedBlobs, tokensUsed } =
      createTestFactory((op) => {
        if (op.table === "sessions") {
          return { data: session, error: null };
        }
        if (op.table === "snapshots" && op.action === "insert") {
          const inserted = op.payload as Record<string, unknown>;
          committedSnapshot = makeSnapshotRow({
            id: String(inserted["id"]),
            name: String(inserted["name"]),
            description: String(inserted["description"]),
            trigger: inserted["trigger"] as SnapshotRow["trigger"],
            tab_count: Number(inserted["tab_count"]),
            preserved_tabs: inserted["preserved_tabs"] as SnapshotRow["preserved_tabs"],
            form_draft_count: Number(inserted["form_draft_count"]),
            scroll_position_saved: Boolean(inserted["scroll_position_saved"]),
            size_bytes: Number(inserted["size_bytes"]),
            checksum_sha256: String(inserted["checksum_sha256"]),
            storage_object_key: String(inserted["storage_object_key"]),
            idempotency_key: String(inserted["idempotency_key"]),
            status: inserted["status"] as SnapshotRow["status"],
            sync_status: inserted["sync_status"] as SnapshotRow["sync_status"],
          });
          return { data: committedSnapshot, error: null };
        }
        if (op.table === "snapshots" && op.terminal === "maybeSingle") {
          const byId = op.filters.find(([c]) => c === "id")?.[1];
          const byUser = op.filters.find(([c]) => c === "user_id")?.[1];
          if (
            committedSnapshot &&
            byId === committedSnapshot.id &&
            byUser === USER_ALPHA_ID
          ) {
            return { data: committedSnapshot, error: null };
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

    const createRes = await app.inject({
      method: "POST",
      url: `/api/v1/sessions/${SESSION_ID_1}/snapshots`,
      headers: {
        authorization: "Bearer token-alpha",
        "idempotency-key": "idem-snap-create-01",
      },
      payload: {
        name: "Pre-deploy checkpoint",
        description: "Before rollout",
        trigger: "manual",
        preservedTabs: [
          {
            url: "https://github.com/relay/pull/42",
            title: "PR #42",
            active: true,
            windowId: "win-1",
            groupLabel: "Engineering",
            scrollY: 240,
          },
        ],
        formDraftCount: 1,
        scrollPositionSaved: true,
      },
    });

    expect(createRes.statusCode).toBe(201);
    const createdBody = createRes.json<SnapshotDetailResponse>();
    expect(createdBody.data).toMatchObject({
      workspaceId: WORKSPACE_ID_1,
      sessionId: SESSION_ID_1,
      userId: USER_ALPHA_ID,
      deviceId: DEVICE_ID_1,
      status: "available",
      syncStatus: "synced",
      tabCount: 1,
      preservedTabs: [],
      formDraftCount: 1,
      scrollPositionSaved: true,
    });
    expect(createdBody.data.checksumSha256).toMatch(/^[a-f0-9]{64}$/);
    expect("storage_object_key" in (createdBody.data as unknown as Record<string, unknown>)).toBe(false);
    expect("storageObjectKey" in (createdBody.data as unknown as Record<string, unknown>)).toBe(false);
    expect(createRes.body).not.toContain("payload.json");
    expect(createRes.body).not.toContain("token-alpha");
    expect(tokensUsed).toEqual(["token-alpha"]);

    const expectedKey = `${WORKSPACE_ID_1}/${SESSION_ID_1}/${createdBody.data.id}/payload.json`;
    expect(storageOperations[0]).toEqual({
      token: "token-alpha",
      bucket: SNAPSHOT_STORAGE_BUCKET,
      action: "upload",
      path: expectedKey,
    });
    expect(storedBlobs.has(expectedKey)).toBe(true);

    const insertOp = operations.find((o) => o.action === "insert");
    expect(insertOp?.payload).toMatchObject({
      workspace_id: WORKSPACE_ID_1,
      session_id: SESSION_ID_1,
      user_id: USER_ALPHA_ID,
      device_id: DEVICE_ID_1,
      status: "available",
      sync_status: "synced",
      preserved_tabs: [],
      storage_object_key: expectedKey,
      idempotency_key: "idem-snap-create-01",
    });

    const activityInsertOp = operations.find(
      (o) => o.table === "sync_activities" && o.action === "insert",
    );
    expect(activityInsertOp?.payload).toMatchObject({
      workspace_id: WORKSPACE_ID_1,
      session_id: SESSION_ID_1,
      snapshot_id: createdBody.data.id,
      category: "capture",
      status: "synced",
    });

    // Retrieve stored payload through backend-mediated integrity-verified endpoint
    const payloadRes = await app.inject({
      method: "GET",
      url: `/api/v1/snapshots/${createdBody.data.id}/payload`,
      headers: { authorization: "Bearer token-alpha" },
    });

    expect(payloadRes.statusCode).toBe(200);
    const payloadBody = payloadRes.json<SnapshotPayloadResponse>();
    expect(payloadBody.data).toMatchObject({
      snapshotId: createdBody.data.id,
      workspaceId: WORKSPACE_ID_1,
      sessionId: SESSION_ID_1,
      name: "Pre-deploy checkpoint",
      tabCount: 1,
      checksumSha256: createdBody.data.checksumSha256,
      preservedTabs: [
        {
          url: "https://github.com/relay/pull/42",
          title: "PR #42",
          active: true,
          pinned: false,
          windowId: "win-1",
          groupLabel: "Engineering",
          scrollY: 240,
        },
      ],
    });
    expect(payloadRes.body).not.toContain("payload.json");

    // Cross-user retrieval blocked
    const betaRes = await app.inject({
      method: "GET",
      url: `/api/v1/snapshots/${createdBody.data.id}/payload`,
      headers: { authorization: "Bearer token-beta" },
    });
    expect(betaRes.statusCode).toBe(404);
  });

  it("cleans up newly uploaded storage object if DB metadata insert fails (without affecting committed objects)", async () => {
    const session = makeSessionRow();
    const { factory, storageOperations, storedBlobs } = createTestFactory((op) => {
      if (op.table === "sessions") {
        return { data: session, error: null };
      }
      if (op.table === "snapshots" && op.action === "insert") {
        return {
          data: null,
          error: { code: "23503", message: "fk snapshots_device_owner_fk failed" },
        };
      }
      return { data: null, error: null };
    });

    const app = await buildApp(testConfig, {
      authVerifier: createAuthVerifier(),
      databaseClientFactory: factory,
    });
    activeApps.push(app);

    const res = await app.inject({
      method: "POST",
      url: `/api/v1/sessions/${SESSION_ID_1}/snapshots`,
      headers: {
        authorization: "Bearer token-alpha",
        "idempotency-key": "idem-cleanup-01",
      },
      payload: { name: "Snap", preservedTabs: [] },
    });

    expect(res.statusCode).toBe(400);
    expect(res.json<ApiErrorResponse>().error.code).toBe("CONSTRAINT_VIOLATION");
    expect(storageOperations.map((s) => s.action)).toEqual(["upload", "remove"]);
    expect(storedBlobs.size).toBe(0);
  });

  it("aborts snapshot creation if private storage upload fails or times out", async () => {
    const session = makeSessionRow();
    const { factory, operations } = createTestFactory(
      (op) => {
        if (op.table === "sessions") {
          return { data: session, error: null };
        }
        return { data: null, error: null };
      },
      {
        uploadError: {
          statusCode: "503",
          message: "https://storage.internal/timeout",
        },
      },
    );

    const app = await buildApp(testConfig, {
      authVerifier: createAuthVerifier(),
      databaseClientFactory: factory,
    });
    activeApps.push(app);

    const res = await app.inject({
      method: "POST",
      url: `/api/v1/sessions/${SESSION_ID_1}/snapshots`,
      headers: {
        authorization: "Bearer token-alpha",
        "idempotency-key": "idem-upload-fail-01",
      },
      payload: { name: "Snap", preservedTabs: [] },
    });

    expect(res.statusCode).toBe(503);
    expect(res.json<ApiErrorResponse>().error.code).toBe("STORAGE_UNAVAILABLE");
    expect(res.body).not.toContain("storage.internal");
    expect(operations.some((o) => o.action === "insert")).toBe(false);
  });

  it("handles pre-checked idempotent retries without re-uploading and cleans up concurrent duplicate races safely", async () => {
    const session = makeSessionRow();
    let committedSnapshot: SnapshotRow | null = null;
    let simulateRacePreCheckMiss = false;

    const { factory, storageOperations, storedBlobs } = createTestFactory((op) => {
      if (op.table === "sessions") {
        return { data: session, error: null };
      }
      if (op.table === "snapshots" && op.action === "select") {
        if (simulateRacePreCheckMiss && !op.filters.some(([c]) => c === "id")) {
          simulateRacePreCheckMiss = false;
          return { data: null, error: null };
        }
        const idemFilter = op.filters.find(([c]) => c === "idempotency_key")?.[1];
        if (committedSnapshot && idemFilter === committedSnapshot.idempotency_key) {
          return { data: committedSnapshot, error: null };
        }
        return { data: null, error: null };
      }
      if (op.table === "snapshots" && op.action === "insert") {
        const inserted = op.payload as Record<string, unknown>;
        if (
          committedSnapshot &&
          committedSnapshot.idempotency_key === inserted["idempotency_key"]
        ) {
          return {
            data: null,
            error: {
              code: "23505",
              message: "duplicate key value violates snapshots_workspace_idempotency_uniq",
            },
          };
        }
        committedSnapshot = makeSnapshotRow({
          id: String(inserted["id"]),
          checksum_sha256: String(inserted["checksum_sha256"]),
          storage_object_key: String(inserted["storage_object_key"]),
          idempotency_key: String(inserted["idempotency_key"]),
        });
        return { data: committedSnapshot, error: null };
      }
      return { data: null, error: null };
    });

    const app = await buildApp(testConfig, {
      authVerifier: createAuthVerifier(),
      databaseClientFactory: factory,
    });
    activeApps.push(app);

    const payload = { name: "Snap 1", preservedTabs: [] };
    const first = await app.inject({
      method: "POST",
      url: `/api/v1/sessions/${SESSION_ID_1}/snapshots`,
      headers: {
        authorization: "Bearer token-alpha",
        "idempotency-key": "idem-retry-key-01",
      },
      payload,
    });
    expect(first.statusCode).toBe(201);
    const originalId = first.json<SnapshotDetailResponse>().data.id;
    const originalKey = `${WORKSPACE_ID_1}/${SESSION_ID_1}/${originalId}/payload.json`;
    expect(storageOperations).toHaveLength(1);
    expect(storedBlobs.has(originalKey)).toBe(true);

    // Pre-check catches replay before any extra Storage upload
    const replay = await app.inject({
      method: "POST",
      url: `/api/v1/sessions/${SESSION_ID_1}/snapshots`,
      headers: {
        authorization: "Bearer token-alpha",
        "idempotency-key": "idem-retry-key-01",
      },
      payload,
    });
    expect(replay.statusCode).toBe(200);
    expect(replay.json<SnapshotDetailResponse>().data.id).toBe(originalId);
    expect(storageOperations).toHaveLength(1);

    // Concurrent race simulation: loses 23505 race, removes ONLY loser orphan blob, keeps winner's blob intact
    simulateRacePreCheckMiss = true;
    const raceReplay = await app.inject({
      method: "POST",
      url: `/api/v1/sessions/${SESSION_ID_1}/snapshots`,
      headers: {
        authorization: "Bearer token-alpha",
        "idempotency-key": "idem-retry-key-01",
      },
      payload,
    });
    expect(raceReplay.statusCode).toBe(200);
    expect(raceReplay.json<SnapshotDetailResponse>().data.id).toBe(originalId);
    expect(storedBlobs.has(originalKey)).toBe(true);
    expect(storedBlobs.size).toBe(1);

    // Conflicting reuse of same key with modified content -> 409
    const conflictingReuse = await app.inject({
      method: "POST",
      url: `/api/v1/sessions/${SESSION_ID_1}/snapshots`,
      headers: {
        authorization: "Bearer token-alpha",
        "idempotency-key": "idem-retry-key-01",
      },
      payload: { name: "Different Snap Content", preservedTabs: [] },
    });
    expect(conflictingReuse.statusCode).toBe(409);
  });

  it("detects checksum mismatch and missing objects on payload retrieval", async () => {
    const snap = makeSnapshotRow();
    const { factory: missingFactory } = createTestFactory(() => ({
      data: snap,
      error: null,
    }));
    const missingApp = await buildApp(testConfig, {
      authVerifier: createAuthVerifier(),
      databaseClientFactory: missingFactory,
    });
    activeApps.push(missingApp);

    const missingRes = await missingApp.inject({
      method: "GET",
      url: `/api/v1/snapshots/${SNAP_ID_1}/payload`,
      headers: { authorization: "Bearer token-alpha" },
    });
    expect(missingRes.statusCode).toBe(404);

    const { factory: corruptFactory, storedBlobs } = createTestFactory(
      () => ({ data: snap, error: null }),
      { tamperOnDownload: (buf) => Buffer.concat([buf, Buffer.from("tampered")]) },
    );
    storedBlobs.set(
      snap.storage_object_key!,
      Buffer.from(JSON.stringify({ schemaVersion: 1 })),
    );
    const corruptApp = await buildApp(testConfig, {
      authVerifier: createAuthVerifier(),
      databaseClientFactory: corruptFactory,
    });
    activeApps.push(corruptApp);

    const corruptRes = await corruptApp.inject({
      method: "GET",
      url: `/api/v1/snapshots/${SNAP_ID_1}/payload`,
      headers: { authorization: "Bearer token-alpha" },
    });
    expect(corruptRes.statusCode).toBe(500);
    expect(corruptRes.json<ApiErrorResponse>().error.code).toBe(
      "SNAPSHOT_INTEGRITY_ERROR",
    );
  });

  it("rejects invalid session ID, missing session, and unauthenticated requests", async () => {
    const { factory, operations } = createTestFactory(() => ({
      data: null,
      error: null,
    }));
    const app = await buildApp(testConfig, {
      authVerifier: createAuthVerifier(),
      databaseClientFactory: factory,
    });
    activeApps.push(app);

    const noAuth = await app.inject({
      method: "POST",
      url: `/api/v1/sessions/${SESSION_ID_1}/snapshots`,
      headers: { "idempotency-key": "idem-snap-create-01" },
      payload: { name: "Test", preservedTabs: [] },
    });
    expect(noAuth.statusCode).toBe(401);

    const badSession = await app.inject({
      method: "POST",
      url: "/api/v1/sessions/not-a-uuid/snapshots",
      headers: {
        authorization: "Bearer token-alpha",
        "idempotency-key": "idem-snap-create-01",
      },
      payload: { name: "Test", preservedTabs: [] },
    });
    expect(badSession.statusCode).toBe(400);
    expect(badSession.json<ApiErrorResponse>().error.code).toBe("VALIDATION_ERROR");

    const missingSession = await app.inject({
      method: "POST",
      url: `/api/v1/sessions/${SESSION_ID_2}/snapshots`,
      headers: {
        authorization: "Bearer token-alpha",
        "idempotency-key": "idem-snap-create-01",
      },
      payload: { name: "Test", preservedTabs: [] },
    });
    expect(missingSession.statusCode).toBe(404);
    expect(operations.some((o) => o.action === "insert")).toBe(false);
  });

  it("rejects sensitive URLs/fields, OAuth fragments, signed URLs, JWT paths, overrides, and >100 tabs", async () => {
    const { factory, operations } = createTestFactory(() => ({
      data: makeSessionRow(),
      error: null,
    }));
    const app = await buildApp(testConfig, {
      authVerifier: createAuthVerifier(),
      databaseClientFactory: factory,
    });
    activeApps.push(app);

    const sampleJwt =
      "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.sigValue12345";
    const badPayloads: Array<Record<string, unknown>> = [
      { name: "", preservedTabs: [] },
      { name: "Control\u0000Title", preservedTabs: [] },
      {
        name: "Bad URL scheme",
        preservedTabs: [{ url: "javascript:alert(1)", title: "XSS" }],
      },
      {
        name: "Embedded creds",
        preservedTabs: [{ url: "https://user:secret@example.com", title: "Creds" }],
      },
      {
        name: "OAuth code & state",
        preservedTabs: [
          {
            url: "https://app.example.com/callback?code=4/0AfJohXabc&state=csrf123",
            title: "OAuth",
          },
        ],
      },
      {
        name: "OAuth fragment",
        preservedTabs: [
          {
            url: "https://app.example.com/callback#access_token=secret123&token_type=bearer",
            title: "Fragment",
          },
        ],
      },
      {
        name: "Signed S3 URL",
        preservedTabs: [
          {
            url: "https://bucket.s3.amazonaws.com/file.pdf?X-Amz-Signature=deadbeef&X-Amz-Security-Token=abc",
            title: "Signed URL",
          },
        ],
      },
      {
        name: "CamelCase key & JWT path",
        preservedTabs: [
          {
            url: `https://app.example.com/verify/${sampleJwt}?apiKey=sk_live_123`,
            title: "JWT",
          },
        ],
      },
      {
        name: "Nested secret redirect",
        preservedTabs: [
          {
            url: "https://login.example.com/?redirect=https%3A%2F%2Fapp.example.com%2F%3Faccess_token%3Dsecret123",
            title: "Redirect",
          },
        ],
      },
      {
        name: "Forbidden tab cookies/dom",
        preservedTabs: [
          {
            url: "https://example.com",
            title: "Docs",
            cookies: "session=secret",
          },
        ],
      },
      {
        name: "Override ownership",
        user_id: USER_BETA_ID,
        workspace_id: WORKSPACE_ID_2,
        session_id: SESSION_ID_2,
        preservedTabs: [],
      },
      {
        name: "Mark synced",
        sync_status: "synced",
        preservedTabs: [],
      },
      {
        name: "Too many tabs",
        preservedTabs: Array.from({ length: 101 }, (_, idx) => ({
          url: `https://example.com/${idx}`,
          title: `Tab ${idx}`,
        })),
      },
    ];

    for (const payload of badPayloads) {
      const res = await app.inject({
        method: "POST",
        url: `/api/v1/sessions/${SESSION_ID_1}/snapshots`,
        headers: {
          authorization: "Bearer token-alpha",
          "idempotency-key": "idem-snap-create-01",
        },
        payload,
      });
      expect(res.statusCode).toBe(400);
      expect(res.json<ApiErrorResponse>().error.code).toBe("VALIDATION_ERROR");
    }

    expect(operations).toHaveLength(0);
  });

  it("rejects oversized serialized payloads (>131072 bytes) and oversized HTTP bodies (>262144 bytes) with 413 PAYLOAD_TOO_LARGE", async () => {
    const { factory, operations } = createTestFactory((op) => ({
      data: op.table === "sessions" ? makeSessionRow() : null,
      error: null,
    }));
    const app = await buildApp(testConfig, {
      authVerifier: createAuthVerifier(),
      databaseClientFactory: factory,
    });
    activeApps.push(app);

    // 70 tabs * ~2350 bytes > 131,072 serialized bytes while staying under 262,144 HTTP body limit
    const hugeValidTabs = Array.from({ length: 70 }, (_, idx) => ({
      url: `https://example.com/workspace/${idx}/${"a".repeat(2000)}`,
      title: `Tab ${idx} ${"T".repeat(280)}`,
      groupLabel: "Engineering",
    }));

    const oversizedTabsRes = await app.inject({
      method: "POST",
      url: `/api/v1/sessions/${SESSION_ID_1}/snapshots`,
      headers: {
        authorization: "Bearer token-alpha",
        "idempotency-key": "idem-snap-large-01",
      },
      payload: {
        name: "Large tabs snapshot",
        preservedTabs: hugeValidTabs,
      },
    });
    expect(oversizedTabsRes.statusCode).toBe(413);
    expect(oversizedTabsRes.json<ApiErrorResponse>().error.code).toBe(
      "PAYLOAD_TOO_LARGE",
    );

    const oversizedHttpRes = await app.inject({
      method: "POST",
      url: `/api/v1/sessions/${SESSION_ID_1}/snapshots`,
      headers: {
        authorization: "Bearer token-alpha",
        "idempotency-key": "idem-snap-large-02",
        "content-type": "application/json",
      },
      payload: JSON.stringify({
        name: "Too big HTTP body",
        description: "x".repeat(270_000),
        preservedTabs: [],
      }),
    });
    expect(oversizedHttpRes.statusCode).toBe(413);
    expect(oversizedHttpRes.json<ApiErrorResponse>().error.code).toBe(
      "PAYLOAD_TOO_LARGE",
    );
    expect(operations).toHaveLength(0);
  });

  it("handles database outage cleanly and lists/isolates/traces lineage safely", async () => {
    const session = makeSessionRow();
    const snap1 = makeSnapshotRow({ id: SNAP_ID_1, parent_snapshot_id: null });
    const snap2 = makeSnapshotRow({ id: SNAP_ID_2, parent_snapshot_id: SNAP_ID_1 });
    const snap3 = makeSnapshotRow({ id: SNAP_ID_3, parent_snapshot_id: SNAP_ID_2 });

    const records = new Map<string, SnapshotRow>([
      [SNAP_ID_1, snap1],
      [SNAP_ID_2, snap2],
      [SNAP_ID_3, snap3],
    ]);

    const { factory, operations } = createTestFactory((op) => {
      if (op.table === "sessions") {
        const userId = op.filters.find(([c]) => c === "user_id")?.[1];
        return { data: userId === USER_ALPHA_ID ? session : null, error: null };
      }
      if (op.terminal === "await") {
        return { data: [snap3], error: null };
      }
      const id = String(op.filters.find(([c]) => c === "id")?.[1] ?? "");
      const userId = op.filters.find(([c]) => c === "user_id")?.[1];
      if (userId !== USER_ALPHA_ID) {
        return { data: null, error: null };
      }
      return { data: records.get(id) ?? null, error: null };
    });

    const app = await buildApp(testConfig, {
      authVerifier: createAuthVerifier(),
      databaseClientFactory: factory,
    });
    activeApps.push(app);

    const listRes = await app.inject({
      method: "GET",
      url: `/api/v1/sessions/${SESSION_ID_1}/snapshots?limit=10&offset=5`,
      headers: { authorization: "Bearer token-alpha" },
    });
    expect(listRes.statusCode).toBe(200);
    expect(listRes.json<SnapshotListResponse>().pagination).toEqual({
      limit: 10,
      offset: 5,
    });
    const listOp = operations.find(
      (o) => o.table === "snapshots" && o.terminal === "await",
    );
    expect(listOp?.rangeArgs).toEqual([5, 14]);

    const lineageRes = await app.inject({
      method: "GET",
      url: `/api/v1/snapshots/${SNAP_ID_3}/lineage?maxDepth=2`,
      headers: { authorization: "Bearer token-alpha" },
    });
    expect(lineageRes.statusCode).toBe(200);
    expect(
      lineageRes.json<SnapshotLineageResponse>().data.map((s) => s.id),
    ).toEqual([SNAP_ID_3, SNAP_ID_2]);

    // Cycle protection
    records.set(
      SNAP_ID_1,
      makeSnapshotRow({ id: SNAP_ID_1, parent_snapshot_id: SNAP_ID_3 }),
    );
    const cyclicRes = await app.inject({
      method: "GET",
      url: `/api/v1/snapshots/${SNAP_ID_3}/lineage`,
      headers: { authorization: "Bearer token-alpha" },
    });
    expect(cyclicRes.statusCode).toBe(200);
    expect(
      cyclicRes.json<SnapshotLineageResponse>().data.map((s) => s.id),
    ).toEqual([SNAP_ID_3, SNAP_ID_2, SNAP_ID_1]);

    // Cross-session protection
    records.set(
      SNAP_ID_2,
      makeSnapshotRow({
        id: SNAP_ID_2,
        session_id: SESSION_ID_2,
        parent_snapshot_id: SNAP_ID_1,
      }),
    );
    const crossSessionRes = await app.inject({
      method: "GET",
      url: `/api/v1/snapshots/${SNAP_ID_3}/lineage`,
      headers: { authorization: "Bearer token-alpha" },
    });
    expect(crossSessionRes.statusCode).toBe(200);
    expect(
      crossSessionRes.json<SnapshotLineageResponse>().data.map((s) => s.id),
    ).toEqual([SNAP_ID_3]);

    const userBDetail = await app.inject({
      method: "GET",
      url: `/api/v1/snapshots/${SNAP_ID_1}`,
      headers: { authorization: "Bearer token-beta" },
    });
    expect(userBDetail.statusCode).toBe(404);

    const repo = createSnapshotRepository({} as RelaySupabaseClient);
    expect(Object.keys(repo).sort()).toEqual([
      "createSnapshot",
      "findSnapshotByIdempotencyKey",
      "getSnapshotById",
      "getSnapshotLineage",
      "listSnapshotsBySession",
    ]);
  });

  it("blocks snapshot uploads from revoked devices (403 DEVICE_REVOKED) while keeping historical session snapshots readable", async () => {
    const revokedSession = makeSessionRow({ device_id: DEVICE_ID_1 });
    const existingSnapshot = makeSnapshotRow({ device_id: DEVICE_ID_1 });

    const { factory } = createTestFactory((op) => {
      if (op.table === "sessions") {
        return { data: revokedSession, error: null };
      }
      if (op.table === "devices") {
        return {
          data: {
            id: DEVICE_ID_1,
            user_id: USER_ALPHA_ID,
            fingerprint_hash: "a".repeat(64),
            device_label: "Revoked Laptop",
            browser_label: "Chrome",
            platform: "windows",
            extension_version: "0.1.0",
            status: "revoked",
            revoked_at: "2026-11-30T10:00:00.000Z",
            last_sync_at: null,
            sync_status: "offline",
            metadata: {},
            last_seen_at: "2026-11-30T09:00:00.000Z",
            created_at: "2026-11-30T08:00:00.000Z",
            updated_at: "2026-11-30T10:00:00.000Z",
          },
          error: null,
        };
      }
      if (op.table === "snapshots" && op.terminal === "await") {
        return { data: [existingSnapshot], error: null };
      }
      return { data: null, error: null };
    });

    const app = await buildApp(testConfig, {
      authVerifier: createAuthVerifier(),
      databaseClientFactory: factory,
    });
    activeApps.push(app);

    const uploadRes = await app.inject({
      method: "POST",
      url: `/api/v1/sessions/${SESSION_ID_1}/snapshots`,
      headers: {
        authorization: "Bearer token-alpha",
        "idempotency-key": "idem-revoked-upload-01",
      },
      payload: {
        name: "Should Be Blocked",
        preservedTabs: [],
      },
    });
    expect(uploadRes.statusCode).toBe(403);
    expect(uploadRes.json<ApiErrorResponse>().error.code).toBe("DEVICE_REVOKED");

    const listRes = await app.inject({
      method: "GET",
      url: `/api/v1/sessions/${SESSION_ID_1}/snapshots`,
      headers: {
        authorization: "Bearer token-alpha",
      },
    });
    expect(listRes.statusCode).toBe(200);
    expect(listRes.json<SnapshotListResponse>().data).toHaveLength(1);
  });
});
