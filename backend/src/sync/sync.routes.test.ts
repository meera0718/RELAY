import { afterEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { buildApp, type ApiErrorResponse } from "../app.js";
import type { AuthTokenVerifier } from "../auth/types.js";
import type { AppConfig } from "../config.js";
import type {
  RelaySupabaseClient,
  UserDatabaseClientFactory,
} from "../database/client.js";
import type {
  DeviceRow,
  SessionRow,
  SnapshotConflictRow,
  SnapshotRow,
  WorkspaceMemberRow,
  WorkspaceRow,
} from "../database/types.js";

const USER_A = "11111111-1111-4111-8111-111111111111";
const USER_B = "22222222-2222-4222-8222-222222222222";
const WORKSPACE_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const SESSION_A = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const DEVICE_A = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
const DEVICE_B = "ffffffff-ffff-4fff-8fff-ffffffffffff";
const SNAP_1 = "12121212-1212-4121-8121-121212121212";
const SNAP_2 = "34343434-3434-4343-8343-343434343434";
const CONFLICT_1 = "99999999-9999-4999-8999-999999999999";

const testConfig: AppConfig = {
  nodeEnv: "test",
  host: "127.0.0.1",
  port: 4000,
  frontendOrigin: "http://localhost:3000",
  logLevel: "silent",
  supabase: null,
};

function createAuthVerifier(): AuthTokenVerifier {
  return {
    async verifyAccessToken(token: string) {
      if (token === "token-a") {
        return { ok: true, user: { id: USER_A, email: "a@relay.dev" } };
      }
      if (token === "token-b") {
        return { ok: true, user: { id: USER_B, email: "b@relay.dev" } };
      }
      return { ok: false, reason: "invalid_token" };
    },
  };
}

function createSyncDatabaseFactory() {
  const conflicts = new Map<string, SnapshotConflictRow>();
  const devices: DeviceRow[] = [
    {
      id: DEVICE_A,
      user_id: USER_A,
      fingerprint_hash: "a".repeat(64),
      device_label: "Laptop A",
      browser_label: "Chrome",
      platform: "win32",
      extension_version: "0.1.0",
      status: "active",
      revoked_at: null,
      last_sync_at: null,
      sync_status: "synced",
      metadata: {},
      last_seen_at: "2026-11-30T10:00:00.000Z",
      created_at: "2026-11-30T09:00:00.000Z",
      updated_at: "2026-11-30T10:00:00.000Z",
    },
    {
      id: DEVICE_B,
      user_id: USER_A,
      fingerprint_hash: "b".repeat(64),
      device_label: "Desktop B",
      browser_label: "Chrome",
      platform: "macos",
      extension_version: "0.1.0",
      status: "active",
      revoked_at: null,
      last_sync_at: null,
      sync_status: "synced",
      metadata: {},
      last_seen_at: "2026-11-30T11:00:00.000Z",
      created_at: "2026-11-30T09:00:00.000Z",
      updated_at: "2026-11-30T11:00:00.000Z",
    },
  ];
  const snapshots: SnapshotRow[] = [
    {
      id: SNAP_1,
      workspace_id: WORKSPACE_A,
      session_id: SESSION_A,
      user_id: USER_A,
      device_id: DEVICE_A,
      parent_snapshot_id: null,
      name: "Snap 1",
      description: "",
      status: "available",
      sync_status: "synced",
      trigger: "auto",
      tab_count: 2,
      preserved_tabs: [],
      form_draft_count: 0,
      scroll_position_saved: false,
      size_bytes: 200,
      checksum_sha256: "1".repeat(64),
      storage_object_key: `${WORKSPACE_A}/${SESSION_A}/${SNAP_1}/payload.json`,
      idempotency_key: "idem-snap-0001",
      created_at: "2026-11-30T10:00:00.000Z",
    },
    {
      id: SNAP_2,
      workspace_id: WORKSPACE_A,
      session_id: SESSION_A,
      user_id: USER_A,
      device_id: DEVICE_B,
      parent_snapshot_id: SNAP_1,
      name: "Snap 2",
      description: "",
      status: "available",
      sync_status: "synced",
      trigger: "manual",
      tab_count: 3,
      preserved_tabs: [],
      form_draft_count: 0,
      scroll_position_saved: false,
      size_bytes: 260,
      checksum_sha256: "2".repeat(64),
      storage_object_key: `${WORKSPACE_A}/${SESSION_A}/${SNAP_2}/payload.json`,
      idempotency_key: "idem-snap-0002",
      created_at: "2026-11-30T10:05:00.000Z",
    },
  ];
  const workspaces: WorkspaceRow[] = [
    {
      id: WORKSPACE_A,
      owner_id: USER_A,
      name: "Core",
      slug: "core",
      description: "",
      initials: "CR",
      accent_token: "accent",
      environment: "Production",
      version: 1,
      created_at: "2026-11-30T08:00:00.000Z",
      updated_at: "2026-11-30T08:00:00.000Z",
    },
  ];
  const members: WorkspaceMemberRow[] = [
    {
      workspace_id: WORKSPACE_A,
      user_id: USER_A,
      role: "owner",
      created_at: "2026-11-30T08:00:00.000Z",
      updated_at: "2026-11-30T08:00:00.000Z",
    },
  ];
  const sessions: SessionRow[] = [
    {
      id: SESSION_A,
      workspace_id: WORKSPACE_A,
      user_id: USER_A,
      device_id: DEVICE_A,
      name: "Chrome Extension Continuity",
      application_label: "Chrome",
      domain_label: "github.com",
      category: "engineering",
      status: "active",
      source: "extension",
      last_activity_at: "2026-11-30T10:00:00.000Z",
      captured_at: null,
      heartbeat_at: "2026-11-30T10:00:00.000Z",
      is_recoverable: true,
      recovery_readiness_percent: 100,
      tab_count: 2,
      form_draft_count: 0,
      scroll_restorable: true,
      interruption_reason: null,
      latest_snapshot_id: null,
      version: 1,
      created_at: "2026-11-30T09:00:00.000Z",
      updated_at: "2026-11-30T10:00:00.000Z",
    },
  ];

  const factory: UserDatabaseClientFactory = (accessToken: string) => {
    const callerId = accessToken === "token-a" ? USER_A : USER_B;

    const from = (table: string) => {
      let action: "select" | "insert" | "update" = "select";
      let payload: Record<string, unknown> = {};
      const filters: Array<{ op: "eq" | "gt"; col: string; val: unknown }> = [];
      let limitVal: number | undefined;
      let rangeVal: [number, number] | undefined;
      const orders: Array<{ col: string; ascending: boolean }> = [];
      let selectCountExact = false;
      let selectHead = false;

      const filterRows = <T extends Record<string, unknown>>(rows: T[]): T[] => {
        let out = [...rows];
        for (const f of filters) {
          out = out.filter((r) => {
            if (f.op === "eq") {
              return r[f.col] === f.val;
            }
            const rowMs = Date.parse(String(r[f.col]));
            const valMs = Date.parse(String(f.val));
            if (Number.isFinite(rowMs) && Number.isFinite(valMs)) {
              return rowMs > valMs;
            }
            return String(r[f.col]) > String(f.val);
          });
        }
        return out;
      };

      const execute = () => {
        if (table === "devices") {
          const rows = filterRows(devices.filter((d) => d.user_id === callerId));
          return { data: rows, error: null };
        }
        if (table === "workspaces") {
          const rows = filterRows(workspaces.filter((w) => w.owner_id === callerId));
          return { data: rows, error: null };
        }
        if (table === "workspace_members") {
          const rows = filterRows(members.filter((m) => m.user_id === callerId));
          return { data: rows, error: null };
        }
        if (table === "sessions") {
          const rows = filterRows(sessions.filter((s) => s.user_id === callerId));
          return { data: rows, error: null };
        }
        if (table === "sync_activities") {
          return {
            data: [
              {
                id: "act-1",
                workspace_id: WORKSPACE_A,
                session_id: SESSION_A,
                snapshot_id: SNAP_1,
                actor_user_id: USER_A,
                category: "sync",
                title: "Snapshot synchronized",
                description: "Verified payload stored in private bucket",
                status: "synced",
                payload_bytes: 200,
                retry_count: 0,
                error_message: null,
                idempotency_key: "idem-act-1",
                correlation_id: "corr-1",
                created_at: "2026-11-30T10:01:00.000Z",
                updated_at: "2026-11-30T10:01:00.000Z",
              },
            ],
            error: null,
          };
        }
        if (table === "snapshots") {
          let rows = filterRows(snapshots.filter((s) => s.user_id === callerId));
          if (selectCountExact && selectHead) {
            return { data: null, count: rows.length, error: null };
          }
          if (orders.length > 0) {
            rows = [...rows].sort((a, b) => {
              for (const ord of orders) {
                const av = String((a as unknown as Record<string, unknown>)[ord.col] ?? "");
                const bv = String((b as unknown as Record<string, unknown>)[ord.col] ?? "");
                if (av === bv) continue;
                const cmp = av < bv ? -1 : 1;
                return ord.ascending ? cmp : -cmp;
              }
              return 0;
            });
          }
          if (rangeVal) rows = rows.slice(rangeVal[0], rangeVal[1] + 1);
          else if (limitVal !== undefined) rows = rows.slice(0, limitVal);
          return { data: rows, error: null };
        }
        if (table === "snapshot_conflicts") {
          if (action === "insert") {
            const p = payload as Partial<SnapshotConflictRow>;
            const row: SnapshotConflictRow = {
              id: CONFLICT_1,
              workspace_id: String(p.workspace_id),
              session_id: String(p.session_id),
              user_id: String(p.user_id),
              conflict_key: String(p.conflict_key),
              classification: p.classification!,
              local_snapshot_id: p.local_snapshot_id ?? null,
              remote_snapshot_id: p.remote_snapshot_id ?? null,
              local_device_id: p.local_device_id ?? null,
              remote_device_id: p.remote_device_id ?? null,
              local_fingerprint: p.local_fingerprint ?? null,
              remote_fingerprint: p.remote_fingerprint ?? null,
              local_summary: (p.local_summary as SnapshotConflictRow["local_summary"]) ?? {},
              remote_summary: (p.remote_summary as SnapshotConflictRow["remote_summary"]) ?? {},
              resolution_status: p.resolution_status ?? "open",
              resolution_strategy: p.resolution_strategy ?? null,
              resolved_snapshot_id: p.resolved_snapshot_id ?? null,
              resolved_by_user_id: p.resolved_by_user_id ?? null,
              resolved_at: p.resolved_at ?? null,
              audit_log: p.audit_log ?? [],
              version: 1,
              created_at: p.created_at ?? "2026-11-30T10:10:00.000Z",
              updated_at: p.updated_at ?? "2026-11-30T10:10:00.000Z",
            };
            conflicts.set(row.id, row);
            return { data: row, error: null };
          }
          if (action === "update") {
            const matches = filterRows(
              Array.from(conflicts.values()).filter((c) => c.user_id === callerId),
            );
            if (matches.length === 0) {
              return { data: null, error: null };
            }
            const current = matches[0]!;
            const next: SnapshotConflictRow = {
              ...current,
              ...(payload as Partial<SnapshotConflictRow>),
              version: current.version + 1,
              updated_at: "2026-11-30T10:15:00.000Z",
            };
            conflicts.set(next.id, next);
            return { data: next, error: null };
          }
          const rows = filterRows(
            Array.from(conflicts.values()).filter((c) => c.user_id === callerId),
          );
          return { data: rows, error: null };
        }
        return { data: [], error: null };
      };

      const builder = {
        select(_columns?: string, opts?: { count?: "exact"; head?: boolean }) {
          if (opts?.count === "exact") {
            selectCountExact = true;
          }
          if (opts?.head) {
            selectHead = true;
          }
          return builder;
        },
        insert(p: Record<string, unknown>) {
          action = "insert";
          payload = p;
          return builder;
        },
        update(p: Record<string, unknown>) {
          action = "update";
          payload = p;
          return builder;
        },
        eq(col: string, val: unknown) {
          filters.push({ op: "eq", col, val });
          return builder;
        },
        gt(col: string, val: unknown) {
          filters.push({ op: "gt", col, val });
          return builder;
        },
        order(col: string, opts?: { ascending?: boolean }) {
          orders.push({ col, ascending: opts?.ascending ?? true });
          return builder;
        },
        limit(n: number) {
          limitVal = n;
          return builder;
        },
        range(a: number, b: number) {
          rangeVal = [a, b];
          return builder;
        },
        async maybeSingle() {
          const res = execute();
          const arr = Array.isArray(res.data) ? res.data : res.data ? [res.data] : [];
          return { data: arr[0] ?? null, error: res.error };
        },
        async single() {
          const res = execute();
          const row = Array.isArray(res.data) ? res.data[0] : res.data;
          return { data: row ?? null, error: res.error };
        },
        then<T1 = unknown, T2 = never>(
          onfulfilled?: ((v: { data: unknown; error: unknown }) => T1 | PromiseLike<T1>) | null,
          onrejected?: ((r: unknown) => T2 | PromiseLike<T2>) | null,
        ) {
          return Promise.resolve(execute()).then(onfulfilled, onrejected);
        },
      };
      return builder;
    };

    return { from } as unknown as RelaySupabaseClient;
  };

  return { factory, conflicts };
}

describe("Stage 24/25/26 Sync Bootstrap, Incremental Snapshot Feed & Conflicts API", () => {
  const apps: FastifyInstance[] = [];

  afterEach(async () => {
    await Promise.all(apps.map((app) => app.close()));
    apps.length = 0;
  });

  it("supports paginated incremental snapshot discovery and sync bootstrap across user devices", async () => {
    const db = createSyncDatabaseFactory();
    const app = await buildApp(testConfig, {
      authVerifier: createAuthVerifier(),
      databaseClientFactory: db.factory,
    });
    apps.push(app);

    const bootstrapRes = await app.inject({
      method: "POST",
      url: "/api/v1/sync/bootstrap",
      headers: { authorization: "Bearer token-a" },
      payload: {
        fingerprintHash: "a".repeat(64),
        deviceLabel: "Laptop A",
        browserLabel: "Chrome",
        platform: "win32",
      },
    });
    expect(bootstrapRes.statusCode).toBe(200);
    expect(bootstrapRes.json()).toMatchObject({
      data: {
        workspaceId: WORKSPACE_A,
        sessionId: SESSION_A,
        device: { id: DEVICE_A },
      },
    });

    const page1 = await app.inject({
      method: "GET",
      url: "/api/v1/sync/snapshots?limit=1&offset=0",
      headers: { authorization: "Bearer token-a" },
    });
    expect(page1.statusCode).toBe(200);
    expect(page1.json()).toMatchObject({
      data: [{ id: SNAP_1, deviceLabel: "Laptop A" }],
      sync: { hasMore: true, nextCursor: "2026-11-30T10:00:00.000Z", totalCount: 2 },
    });

    const descPage1 = await app.inject({
      method: "GET",
      url: "/api/v1/sync/snapshots?order=desc&limit=1&offset=0",
      headers: { authorization: "Bearer token-a" },
    });
    expect(descPage1.statusCode).toBe(200);
    expect(descPage1.json()).toMatchObject({
      data: [{ id: SNAP_2, deviceLabel: "Desktop B" }],
      sync: { hasMore: true, totalCount: 2 },
    });

    const incremental = await app.inject({
      method: "GET",
      url: `/api/v1/sync/snapshots?cursor=${encodeURIComponent("2026-11-30T10:00:00.000Z")}`,
      headers: { authorization: "Bearer token-a" },
    });
    expect(incremental.statusCode).toBe(200);
    expect(incremental.json()).toMatchObject({
      data: [{ id: SNAP_2, deviceLabel: "Desktop B" }],
      sync: { hasMore: false },
    });

    const utcOffsetCursor = await app.inject({
      method: "GET",
      url: `/api/v1/sync/snapshots?cursor=${encodeURIComponent("2026-11-30T10:00:00.000000+00:00")}`,
      headers: { authorization: "Bearer token-a" },
    });
    expect(utcOffsetCursor.statusCode).toBe(200);
    expect(utcOffsetCursor.json()).toMatchObject({
      data: [{ id: SNAP_2, deviceLabel: "Desktop B" }],
      sync: { hasMore: false },
    });

    const tzOffsetCursor = await app.inject({
      method: "GET",
      url: `/api/v1/sync/snapshots?cursor=${encodeURIComponent("2026-11-30T15:30:00+05:30")}`,
      headers: { authorization: "Bearer token-a" },
    });
    expect(tzOffsetCursor.statusCode).toBe(200);
    expect(tzOffsetCursor.json()).toMatchObject({
      data: [{ id: SNAP_2, deviceLabel: "Desktop B" }],
      sync: { hasMore: false },
    });
  });

  it("deduplicates conflict records, enforces confirmation & optimistic concurrency, and supports idempotent resolution", async () => {
    const db = createSyncDatabaseFactory();
    const app = await buildApp(testConfig, {
      authVerifier: createAuthVerifier(),
      databaseClientFactory: db.factory,
    });
    apps.push(app);

    const created = await app.inject({
      method: "POST",
      url: "/api/v1/sync/conflicts",
      headers: { authorization: "Bearer token-a" },
      payload: {
        workspaceId: WORKSPACE_A,
        sessionId: SESSION_A,
        conflictKey: "diverge-snap1-snap2",
        classification: "concurrent_device_divergence",
        localSnapshotId: SNAP_1,
        remoteSnapshotId: SNAP_2,
        localDeviceId: DEVICE_A,
        remoteDeviceId: DEVICE_B,
      },
    });
    expect(created.statusCode).toBe(201);
    expect(created.json()).toMatchObject({
      deduplicated: false,
      data: { id: CONFLICT_1, version: 1, resolutionStatus: "open" },
    });

    const deduped = await app.inject({
      method: "POST",
      url: "/api/v1/sync/conflicts",
      headers: { authorization: "Bearer token-a" },
      payload: {
        workspaceId: WORKSPACE_A,
        sessionId: SESSION_A,
        conflictKey: "diverge-snap1-snap2",
        classification: "concurrent_device_divergence",
        localSnapshotId: SNAP_1,
        remoteSnapshotId: SNAP_2,
      },
    });
    expect(deduped.statusCode).toBe(200);
    expect(deduped.json()).toMatchObject({ deduplicated: true });

    // Reject foreign user attempting resolution
    const foreignResolve = await app.inject({
      method: "POST",
      url: `/api/v1/sync/conflicts/${CONFLICT_1}/resolve`,
      headers: { authorization: "Bearer token-b" },
      payload: {
        expectedVersion: 1,
        resolutionStrategy: "keep_remote",
        resolvedSnapshotId: SNAP_2,
        confirmed: true,
      },
    });
    expect(foreignResolve.statusCode).toBe(404);

    // Reject unconfirmed state-changing resolution
    const unconfirmed = await app.inject({
      method: "POST",
      url: `/api/v1/sync/conflicts/${CONFLICT_1}/resolve`,
      headers: { authorization: "Bearer token-a" },
      payload: {
        expectedVersion: 1,
        resolutionStrategy: "keep_remote",
        resolvedSnapshotId: SNAP_2,
        confirmed: false,
      },
    });
    expect(unconfirmed.statusCode).toBe(400);

    // Stale expectedVersion triggers 409 concurrency rejection
    const staleVersion = await app.inject({
      method: "POST",
      url: `/api/v1/sync/conflicts/${CONFLICT_1}/resolve`,
      headers: { authorization: "Bearer token-a" },
      payload: {
        expectedVersion: 99,
        resolutionStrategy: "keep_remote",
        resolvedSnapshotId: SNAP_2,
        confirmed: true,
      },
    });
    expect(staleVersion.statusCode).toBe(409);

    // Valid confirmed resolution advances version and records audit trail
    const resolved = await app.inject({
      method: "POST",
      url: `/api/v1/sync/conflicts/${CONFLICT_1}/resolve`,
      headers: { authorization: "Bearer token-a" },
      payload: {
        expectedVersion: 1,
        resolutionStrategy: "keep_both",
        resolvedSnapshotId: SNAP_2,
        confirmed: true,
      },
    });
    expect(resolved.statusCode).toBe(200);
    expect(resolved.json()).toMatchObject({
      idempotentReplay: false,
      data: {
        resolutionStatus: "resolved",
        resolutionStrategy: "keep_both",
        version: 2,
      },
    });

    // Idempotent replay with same strategy succeeds without overwriting
    const replayed = await app.inject({
      method: "POST",
      url: `/api/v1/sync/conflicts/${CONFLICT_1}/resolve`,
      headers: { authorization: "Bearer token-a" },
      payload: {
        resolutionStrategy: "keep_both",
        resolvedSnapshotId: SNAP_2,
        confirmed: true,
      },
    });
    expect(replayed.statusCode).toBe(200);
    expect(replayed.json()).toMatchObject({ idempotentReplay: true });

    // Conflicting resolution strategy after already resolved is rejected with 409
    const conflictingResolve = await app.inject({
      method: "POST",
      url: `/api/v1/sync/conflicts/${CONFLICT_1}/resolve`,
      headers: { authorization: "Bearer token-a" },
      payload: {
        resolutionStrategy: "keep_local",
        resolvedSnapshotId: SNAP_1,
        confirmed: true,
      },
    });
    expect(conflictingResolve.statusCode).toBe(409);
    expect((conflictingResolve.json() as ApiErrorResponse).error.code).toBe("CONSTRAINT_VIOLATION");

    const activitiesRes = await app.inject({
      method: "GET",
      url: `/api/v1/workspaces/${WORKSPACE_A}/sync-activities`,
      headers: { authorization: "Bearer token-a" },
    });
    expect(activitiesRes.statusCode).toBe(200);
    expect(activitiesRes.json()).toMatchObject({
      data: [{ id: "act-1", category: "sync", status: "synced" }],
    });
  });
});
