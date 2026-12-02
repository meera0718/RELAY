import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import { buildApp } from "../app.js";
import type { AppConfig } from "../config.js";
import {
  createUserDatabaseClientFactory,
  createUserSupabaseClient,
  type RelaySupabaseClient,
} from "./client.js";
import { DatabaseError, mapSupabaseDatabaseError } from "./errors.js";
import { createNotificationRepository } from "./repositories/notification.repository.js";
import { createProfileRepository } from "./repositories/profile.repository.js";
import { createRecoveryPointRepository } from "./repositories/recovery-point.repository.js";
import { createSessionRepository } from "./repositories/session.repository.js";
import { createSnapshotRepository } from "./repositories/snapshot.repository.js";
import { createSyncActivityRepository } from "./repositories/sync-activity.repository.js";
import { createWorkspaceRepository } from "./repositories/workspace.repository.js";
import type {
  NotificationRow,
  ProfileRow,
  RecoveryPointRow,
  SessionRow,
  SnapshotRow,
  SyncActivityRow,
  UserPreferencesRow,
  WorkspaceMemberRow,
  WorkspaceRow,
} from "./types.js";

interface RecordedOperation {
  table: string;
  action: "select" | "insert" | "update";
  columns?: string;
  payload?: unknown;
  filters: Array<[string, unknown]>;
  orders: Array<{ column: string; ascending: boolean }>;
  limitValue?: number;
  terminal: "await" | "single" | "maybeSingle";
}

interface MockResponse {
  data: unknown;
  error: unknown;
}

function createMockSupabaseClient(
  handler: (op: RecordedOperation) => MockResponse,
): {
  client: RelaySupabaseClient;
  operations: RecordedOperation[];
} {
  const operations: RecordedOperation[] = [];

  const from = (table: string) => {
    const op: RecordedOperation = {
      table,
      action: "select",
      filters: [],
      orders: [],
      terminal: "await",
    };

    const builder = {
      select(columns = "*") {
        op.columns = columns;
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
      eq(column: string, value: unknown) {
        op.filters.push([column, value]);
        return builder;
      },
      order(column: string, options?: { ascending?: boolean }) {
        op.orders.push({
          column,
          ascending: options?.ascending ?? true,
        });
        return builder;
      },
      limit(count: number) {
        op.limitValue = count;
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
      then<TResult1 = MockResponse, TResult2 = never>(
        onfulfilled?:
          | ((value: MockResponse) => TResult1 | PromiseLike<TResult1>)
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

  return {
    client: { from } as unknown as RelaySupabaseClient,
    operations,
  };
}

function makeConfig(overrides?: Partial<AppConfig>): AppConfig {
  return {
    nodeEnv: "test",
    port: 4000,
    host: "127.0.0.1",
    frontendOrigin: "http://localhost:3000",
    logLevel: "silent",
    supabase: {
      url: "https://example.supabase.co",
      anonKey: "anon-public-key",
    },
    ...overrides,
  };
}

describe("Stage 13: User-scoped Supabase client factory", () => {
  it("throws DATABASE_UNAVAILABLE when Supabase config is null", () => {
    const config = makeConfig({ supabase: null });
    expect(() => createUserSupabaseClient(config, "user-jwt")).toThrowError(
      DatabaseError,
    );

    try {
      createUserSupabaseClient(config, "user-jwt");
    } catch (err) {
      expect(err).toBeInstanceOf(DatabaseError);
      expect((err as DatabaseError).code).toBe("DATABASE_UNAVAILABLE");
      expect((err as DatabaseError).statusCode).toBe(503);
    }
  });

  it("rejects empty or whitespace-containing access tokens", () => {
    const config = makeConfig();
    for (const badToken of ["", "   ", "token with spaces", "tok\nen"]) {
      expect(() => createUserSupabaseClient(config, badToken)).toThrowError(
        DatabaseError,
      );
      try {
        createUserSupabaseClient(config, badToken);
      } catch (err) {
        expect((err as DatabaseError).code).toBe("PERMISSION_DENIED");
        expect((err as DatabaseError).statusCode).toBe(401);
      }
    }
  });

  it("constructs isolated stateless clients without network requests and forwards per-user Bearer tokens", async () => {
    const capturedHeaders: Array<{ url: string; auth: string | null; apikey: string | null }> = [];
    const fetchSpy = vi.fn(
      async (input: string | URL | Request, init?: RequestInit) => {
        const headers = new Headers(
          init?.headers ?? (input instanceof Request ? input.headers : undefined),
        );
        capturedHeaders.push({
          url: typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url,
          auth: headers.get("Authorization"),
          apikey: headers.get("apikey"),
        });
        return new Response(JSON.stringify([]), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      },
    );

    const originalFetch = globalThis.fetch;
    globalThis.fetch = fetchSpy as unknown as typeof fetch;

    try {
      const factory = createUserDatabaseClientFactory(makeConfig());
      const clientA = factory("jwt-user-alpha");
      const clientB = factory("jwt-user-beta");

      expect(clientA).not.toBe(clientB);
      expect(fetchSpy).not.toHaveBeenCalled();

      await clientA.from("workspaces").select("*").limit(1);
      await clientB.from("workspaces").select("*").limit(1);

      expect(fetchSpy).toHaveBeenCalledTimes(2);
      expect(capturedHeaders[0]).toMatchObject({
        auth: "Bearer jwt-user-alpha",
        apikey: "anon-public-key",
      });
      expect(capturedHeaders[1]).toMatchObject({
        auth: "Bearer jwt-user-beta",
        apikey: "anon-public-key",
      });
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});

describe("Stage 13: Database error normalization", () => {
  it("maps PostgREST/PostgreSQL errors cleanly without leaking raw details", () => {
    const notFound = mapSupabaseDatabaseError(
      { code: "PGRST116", message: "Results contain 0 rows in table profiles" },
      "fetching user profile",
    );
    expect(notFound).toMatchObject({ code: "NOT_FOUND", statusCode: 404 });

    const rlsDenied = mapSupabaseDatabaseError(
      { code: "42501", message: "new row violates row-level security policy for table snapshots" },
      "listing snapshots",
    );
    expect(rlsDenied).toMatchObject({ code: "PERMISSION_DENIED", statusCode: 403 });
    expect(rlsDenied.message).not.toContain("row-level security");

    const conflict = mapSupabaseDatabaseError(
      { code: "23505", message: "duplicate key value violates unique constraint uq_secret_col" },
      "creating sync activity",
    );
    expect(conflict).toMatchObject({ code: "CONSTRAINT_VIOLATION", statusCode: 409 });
    expect(conflict.message).not.toContain("uq_secret_col");

    const invalidInput = mapSupabaseDatabaseError(
      { code: "22P02", message: "invalid input syntax for type uuid: \"abc\"" },
      "fetching session",
    );
    expect(invalidInput).toMatchObject({ code: "INVALID_OPERATION", statusCode: 400 });

    const unavailable = mapSupabaseDatabaseError(
      { code: "08006", message: "connection failure internal-db-host:5432" },
      "listing workspaces",
    );
    expect(unavailable).toMatchObject({ code: "DATABASE_UNAVAILABLE", statusCode: 503 });
    expect(unavailable.message).not.toContain("internal-db-host");

    const unexpected = mapSupabaseDatabaseError(
      new Error("some weird uncategorized driver exception"),
      "fetching recovery point",
    );
    expect(unexpected).toMatchObject({ code: "UNEXPECTED_ERROR", statusCode: 500 });
    expect(unexpected.message).not.toContain("driver exception");
  });
});

describe("Stage 13: Repositories", () => {
  it("ProfileRepository fetches profile and preferences scoped by user id", async () => {
    const sampleProfile: ProfileRow = {
      id: "user-1",
      username: "ada_lovelace",
      display_name: "Ada",
      avatar_initials: "AL",
      role_label: "Principal Engineer",
      created_at: "2026-01-01T00:00:00Z",
      updated_at: "2026-01-01T00:00:00Z",
    };
    const samplePrefs: UserPreferencesRow = {
      user_id: "user-1",
      auto_capture_interval_sec: 60,
      notify_on_interruption: true,
      notify_on_sync_failure: true,
      confirm_before_restore: true,
      retain_snapshots_limit: 50,
      version: 1,
      created_at: "2026-01-01T00:00:00Z",
      updated_at: "2026-01-01T00:00:00Z",
    };

    const { client, operations } = createMockSupabaseClient((op) => {
      if (op.table === "profiles") {
        return { data: sampleProfile, error: null };
      }
      return { data: samplePrefs, error: null };
    });

    const repo = createProfileRepository(client);
    await expect(repo.getProfile("user-1")).resolves.toEqual(sampleProfile);
    await expect(repo.getPreferences("user-1")).resolves.toEqual(samplePrefs);

    expect(operations[0]).toMatchObject({
      table: "profiles",
      filters: [["id", "user-1"]],
      terminal: "maybeSingle",
    });
    expect(operations[1]).toMatchObject({
      table: "user_preferences",
      filters: [["user_id", "user-1"]],
      terminal: "maybeSingle",
    });
    await expect(repo.getProfile("  ")).rejects.toMatchObject({
      code: "INVALID_OPERATION",
    });
  });

  it("WorkspaceRepository lists workspaces and fetches workspace + membership", async () => {
    const ws: WorkspaceRow = {
      id: "ws-1",
      owner_id: "user-1",
      name: "Core",
      slug: "core",
      description: "Core engineering workspace",
      initials: "CR",
      accent_token: "accent",
      environment: "Production",
      version: 1,
      created_at: "2026-01-01T00:00:00Z",
      updated_at: "2026-01-02T00:00:00Z",
    };
    const member: WorkspaceMemberRow = {
      workspace_id: "ws-1",
      user_id: "user-1",
      role: "owner",
      created_at: "2026-01-01T00:00:00Z",
      updated_at: "2026-01-01T00:00:00Z",
    };

    const { client, operations } = createMockSupabaseClient((op) => {
      if (op.table === "workspaces" && op.terminal === "await") {
        return { data: [ws], error: null };
      }
      if (op.table === "workspaces") {
        return { data: ws, error: null };
      }
      return { data: member, error: null };
    });

    const repo = createWorkspaceRepository(client);
    await expect(repo.listWorkspaces({ limit: 500 })).resolves.toEqual([ws]);
    await expect(repo.getWorkspaceById("ws-1")).resolves.toEqual(ws);
    await expect(repo.getMembership("ws-1", "user-1")).resolves.toEqual(member);

    expect(operations[0]?.limitValue).toBe(200);
    expect(operations[2]?.filters).toEqual([
      ["workspace_id", "ws-1"],
      ["user_id", "user-1"],
    ]);
  });

  it("SessionRepository lists with filters and fetches by id", async () => {
    const session: SessionRow = {
      id: "sess-1",
      workspace_id: "ws-1",
      user_id: "user-1",
      device_id: "dev-1",
      name: "Design sprint",
      application_label: "Chrome",
      domain_label: "figma.com",
      category: "engineering",
      status: "active",
      source: "extension",
      last_activity_at: "2026-01-02T00:00:00Z",
      captured_at: null,
      heartbeat_at: "2026-01-02T00:00:00Z",
      is_recoverable: true,
      recovery_readiness_percent: 98,
      tab_count: 12,
      form_draft_count: 1,
      scroll_restorable: true,
      interruption_reason: null,
      latest_snapshot_id: "snap-2",
      version: 1,
      created_at: "2026-01-01T00:00:00Z",
      updated_at: "2026-01-02T00:00:00Z",
    };

    const { client, operations } = createMockSupabaseClient((op) => ({
      data: op.terminal === "await" ? [session] : session,
      error: null,
    }));

    const repo = createSessionRepository(client);
    await expect(
      repo.listSessions({ workspaceId: "ws-1", status: "active", limit: 15 }),
    ).resolves.toEqual([session]);
    await expect(repo.getSessionById("sess-1")).resolves.toEqual(session);

    expect(operations[0]?.filters).toEqual([
      ["workspace_id", "ws-1"],
      ["status", "active"],
    ]);
    expect(operations[0]?.limitValue).toBe(15);
    await expect(repo.listSessions({ limit: 0 })).rejects.toMatchObject({
      code: "INVALID_OPERATION",
    });
  });

  it("SnapshotRepository lists, fetches, and builds cycle-safe lineage chains", async () => {
    const makeSnap = (id: string, parent: string | null): SnapshotRow => ({
      id,
      workspace_id: "ws-1",
      session_id: "sess-1",
      user_id: "user-1",
      device_id: "dev-1",
      parent_snapshot_id: parent,
      name: `Snapshot ${id}`,
      description: "",
      status: "available",
      sync_status: "synced",
      trigger: "manual",
      tab_count: 5,
      preserved_tabs: [],
      form_draft_count: 0,
      scroll_position_saved: true,
      size_bytes: 1024,
      checksum_sha256: "a".repeat(64),
      storage_object_key: null,
      idempotency_key: `idem-${id}`,
      created_at: "2026-01-01T00:00:00Z",
    });

    const records = new Map<string, SnapshotRow>([
      ["snap-1", makeSnap("snap-1", "snap-2")],
      ["snap-2", makeSnap("snap-2", "snap-1")], // deliberate cycle to test guard
      ["snap-3", makeSnap("snap-3", "snap-root")],
      ["snap-root", makeSnap("snap-root", null)],
    ]);

    const { client } = createMockSupabaseClient((op) => {
      if (op.terminal === "await") {
        return { data: [records.get("snap-3")], error: null };
      }
      const id = String(op.filters[0]?.[1] ?? "");
      return { data: records.get(id) ?? null, error: null };
    });

    const repo = createSnapshotRepository(client);
    const list = await repo.listSnapshotsBySession("sess-1");
    expect(list).toHaveLength(1);

    const acyclicLineage = await repo.getSnapshotLineage("snap-3");
    expect(acyclicLineage.map((s) => s.id)).toEqual(["snap-3", "snap-root"]);

    const cyclicLineage = await repo.getSnapshotLineage("snap-1");
    expect(cyclicLineage.map((s) => s.id)).toEqual(["snap-1", "snap-2"]);
  });

  it("RecoveryPointRepository queries workspace recovery points", async () => {
    const rp: RecoveryPointRow = {
      id: "rp-1",
      workspace_id: "ws-1",
      session_id: "sess-1",
      snapshot_id: "snap-1",
      title: "Before browser update",
      description: "",
      priority: "critical",
      readiness_percent: 100,
      status: "available",
      is_recommended: true,
      created_at: "2026-01-01T00:00:00Z",
      updated_at: "2026-01-01T00:00:00Z",
    };

    const { client, operations } = createMockSupabaseClient((op) => ({
      data: op.terminal === "await" ? [rp] : rp,
      error: null,
    }));

    const repo = createRecoveryPointRepository(client);
    await expect(
      repo.listRecoveryPointsByWorkspace({
        workspaceId: "ws-1",
        sessionId: "sess-1",
        onlyRecommended: true,
        limit: 10,
      }),
    ).resolves.toEqual([rp]);
    await expect(repo.getRecoveryPointById("rp-1")).resolves.toEqual(rp);

    expect(operations[0]?.filters).toEqual([
      ["workspace_id", "ws-1"],
      ["session_id", "sess-1"],
      ["is_recommended", true],
    ]);
  });

  it("NotificationRepository lists notifications and updates read state scoped to user", async () => {
    const notif: NotificationRow = {
      id: "notif-1",
      workspace_id: "ws-1",
      user_id: "user-1",
      type: "success",
      title: "Recovery available",
      message: "Session recovered",
      read: true,
      read_at: "2026-01-03T00:00:00.000Z",
      created_at: "2026-01-01T00:00:00Z",
      updated_at: "2026-01-03T00:00:00.000Z",
    };

    const { client, operations } = createMockSupabaseClient((op) => ({
      data: op.terminal === "await" ? [notif] : notif,
      error: null,
    }));

    const repo = createNotificationRepository(client);
    await expect(
      repo.listNotifications("user-1", { workspaceId: "ws-1", unreadOnly: true }),
    ).resolves.toEqual([notif]);

    await expect(
      repo.markAsRead("notif-1", "user-1", "2026-01-03T00:00:00.000Z"),
    ).resolves.toEqual(notif);

    expect(operations[0]?.filters).toEqual([
      ["user_id", "user-1"],
      ["workspace_id", "ws-1"],
      ["read", false],
    ]);
    expect(operations[1]).toMatchObject({
      action: "update",
      payload: { read: true, read_at: "2026-01-03T00:00:00.000Z" },
      filters: [
        ["id", "notif-1"],
        ["user_id", "user-1"],
      ],
    });
    await expect(
      repo.markAsRead("notif-1", "user-1", "not-a-timestamp"),
    ).rejects.toMatchObject({ code: "INVALID_OPERATION" });
  });

  it("SyncActivityRepository is strictly append-only and blocks status 'synced'", async () => {
    const created: SyncActivityRow = {
      id: "act-1",
      workspace_id: "ws-1",
      session_id: "sess-1",
      snapshot_id: null,
      actor_user_id: "user-1",
      category: "capture",
      title: "Snapshot queued",
      description: "",
      status: "pending",
      payload_bytes: 2048,
      retry_count: 0,
      error_message: null,
      idempotency_key: "idem-1",
      correlation_id: "corr-1",
      created_at: "2026-01-01T00:00:00Z",
      updated_at: "2026-01-01T00:00:00Z",
    };

    const { client, operations } = createMockSupabaseClient((op) => ({
      data: op.action === "insert" ? created : [created],
      error: null,
    }));

    const repo = createSyncActivityRepository(client);
    expect(Object.keys(repo).sort()).toEqual([
      "createSyncActivity",
      "listSyncActivities",
    ]);

    const result = await repo.createSyncActivity({
      workspaceId: "ws-1",
      actorUserId: "user-1",
      category: "capture",
      title: "Snapshot queued",
      sessionId: "sess-1",
      payloadBytes: 2048,
      idempotencyKey: "idem-1",
    });
    expect(result).toEqual(created);
    expect(operations[0]).toMatchObject({
      table: "sync_activities",
      action: "insert",
      terminal: "single",
    });

    await repo.listSyncActivities({
      workspaceId: "ws-1",
      sessionId: "sess-1",
      status: "pending",
      limit: 10,
    });
    expect(operations[1]?.filters).toEqual([
      ["workspace_id", "ws-1"],
      ["session_id", "sess-1"],
      ["status", "pending"],
    ]);

    await expect(
      repo.createSyncActivity({
        workspaceId: "ws-1",
        actorUserId: "user-1",
        category: "sync",
        title: "Forged sync",
        status: "synced" as never,
      }),
    ).rejects.toMatchObject({ code: "INVALID_OPERATION", statusCode: 400 });
  });
});

describe("Stage 13: App wiring & queue isolation", () => {
  it("rejects custom databaseClientFactory in production mode", async () => {
    const customFactory = () => ({}) as RelaySupabaseClient;
    await expect(
      buildApp(makeConfig({ nodeEnv: "production" }), {
        databaseClientFactory: customFactory,
      }),
    ).rejects.toThrow("Custom databaseClientFactory cannot be enabled in production");
  });

  it("wires databaseClientFactory cleanly in development/test with null supabase config", async () => {
    const app = await buildApp(makeConfig({ supabase: null }));
    try {
      expect(typeof app.databaseClientFactory).toBe("function");
      expect(() => app.databaseClientFactory("jwt-token")).toThrowError(
        DatabaseError,
      );
    } finally {
      await app.close();
    }
  });

  it("ensures no user-facing repository exposes background_jobs or background_job_dlq", () => {
    const currentDir = path.dirname(fileURLToPath(import.meta.url));
    const repoDir = path.join(currentDir, "repositories");
    const files = readdirSync(repoDir);

    for (const file of files) {
      const content = readFileSync(path.join(repoDir, file), "utf8");
      expect(content).not.toContain("background_jobs");
      expect(content).not.toContain("background_job_dlq");
    }
  });

  it("ProfileRepository.upsertPreferences skips empty update calls when preferences row already exists", async () => {
    const samplePrefs: UserPreferencesRow = {
      user_id: "user-1",
      auto_capture_interval_sec: 60,
      notify_on_interruption: true,
      notify_on_sync_failure: true,
      confirm_before_restore: true,
      retain_snapshots_limit: 25,
      version: 1,
      created_at: "2026-12-02T10:00:00Z",
      updated_at: "2026-12-02T10:00:00Z",
    };
    const { client, operations } = createMockSupabaseClient((op) => {
      if (op.action === "select") {
        return { data: samplePrefs, error: null };
      }
      if (op.action === "update") {
        return { data: null, error: { code: "PGRST116", message: "0 rows" } };
      }
      return { data: samplePrefs, error: null };
    });

    const repo = createProfileRepository(client);
    const result = await repo.upsertPreferences("user-1", {});
    expect(result).toEqual(samplePrefs);
    expect(operations.some((op) => op.action === "update")).toBe(false);
  });
});
