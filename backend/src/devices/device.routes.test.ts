import { afterEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { buildApp, type ApiErrorResponse } from "../app.js";
import type { AuthTokenVerifier } from "../auth/types.js";
import type { AppConfig } from "../config.js";
import type {
  RelaySupabaseClient,
  UserDatabaseClientFactory,
} from "../database/client.js";
import type { DeviceRow, SnapshotRow } from "../database/types.js";

const USER_A = "11111111-1111-4111-8111-111111111111";
const USER_B = "22222222-2222-4222-8222-222222222222";
const DEVICE_A = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";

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
    async signInWithPassword(email, password) {
      if (email === "a@relay.dev" && password === "valid-pass") {
        return {
          ok: true,
          accessToken: "token-a",
          refreshToken: "refresh-token-a",
          expiresAt: "2026-12-01T00:00:00.000Z",
          expiresInSec: 3600,
          user: { id: USER_A, email },
        };
      }
      return {
        ok: false,
        reason: "invalid_credentials",
        message: "Invalid email or password",
      };
    },
    async refreshSession(refreshToken) {
      if (refreshToken === "refresh-token-a") {
        return {
          ok: true,
          accessToken: "token-a-refreshed",
          refreshToken: "refresh-token-a-2",
          expiresAt: "2026-12-01T01:00:00.000Z",
          expiresInSec: 3600,
          user: { id: USER_A, email: "a@relay.dev" },
        };
      }
      return {
        ok: false,
        reason: "invalid_token",
        message: "Refresh token is invalid or expired",
      };
    },
  };
}

function createStatefulDatabaseFactory() {
  const devices = new Map<string, DeviceRow>();
  const snapshots: SnapshotRow[] = [];

  const factory: UserDatabaseClientFactory = (accessToken: string) => {
    const callerId = accessToken.startsWith("token-a") ? USER_A : USER_B;

    const from = (table: string) => {
      let action: "select" | "insert" | "update" = "select";
      let payload: Record<string, unknown> = {};
      const filters: Array<{ op: string; col: string; val: unknown }> = [];

      const applyFilters = () => {
        if (table === "devices") {
          let rows = Array.from(devices.values()).filter((d) => d.user_id === callerId);
          for (const f of filters) {
            rows = rows.filter((r) => (r as Record<string, unknown>)[f.col] === f.val);
          }
          return rows;
        }
        if (table === "snapshots") {
          return snapshots.filter((s) => s.user_id === callerId);
        }
        return [];
      };

      const execute = () => {
        if (table === "devices") {
          if (action === "insert") {
            const p = payload as Partial<DeviceRow>;
            const row: DeviceRow = {
              id: p.id ?? DEVICE_A,
              user_id: String(p.user_id),
              fingerprint_hash: String(p.fingerprint_hash),
              device_label: String(p.device_label),
              browser_label: String(p.browser_label),
              platform: String(p.platform ?? "windows"),
              extension_version: String(p.extension_version ?? "0.1.0"),
              status: p.status ?? "active",
              revoked_at: p.revoked_at ?? null,
              last_sync_at: p.last_sync_at ?? null,
              sync_status: p.sync_status ?? "idle",
              metadata: (p.metadata as DeviceRow["metadata"]) ?? {},
              last_seen_at: p.last_seen_at ?? "2026-11-30T12:00:00.000Z",
              created_at: "2026-11-30T12:00:00.000Z",
              updated_at: "2026-11-30T12:00:00.000Z",
            };
            const dup = Array.from(devices.values()).find(
              (d) => d.user_id === row.user_id && d.fingerprint_hash === row.fingerprint_hash,
            );
            if (dup) {
              return { data: null, error: { code: "23505", message: "duplicate" } };
            }
            devices.set(row.id, row);
            return { data: row, error: null };
          }
          if (action === "update") {
            const matches = applyFilters().filter((r): r is DeviceRow => "fingerprint_hash" in r);
            if (matches.length === 0) {
              return { data: null, error: null };
            }
            const next: DeviceRow = {
              ...matches[0]!,
              ...(payload as Partial<DeviceRow>),
              updated_at: "2026-11-30T12:10:00.000Z",
            };
            devices.set(next.id, next);
            return { data: next, error: null };
          }
          return { data: applyFilters(), error: null };
        }
        return { data: applyFilters(), error: null };
      };

      const builder = {
        select() {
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
        order() {
          return builder;
        },
        limit() {
          return builder;
        },
        range() {
          return builder;
        },
        async maybeSingle() {
          const res = execute();
          if (res.error) return res;
          const arr = Array.isArray(res.data) ? res.data : res.data ? [res.data] : [];
          return { data: arr[0] ?? null, error: null };
        },
        async single() {
          const res = execute();
          if (res.error) return res;
          const row = Array.isArray(res.data) ? res.data[0] : res.data;
          return { data: row ?? null, error: null };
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

  return { factory, devices };
}

describe("Stage 24/25 Auth Exchange & Device Continuity APIs", () => {
  const apps: FastifyInstance[] = [];

  afterEach(async () => {
    await Promise.all(apps.map((app) => app.close()));
    apps.length = 0;
  });

  it("supports auth password exchange & token refresh cleanly without exposing privileged keys", async () => {
    const db = createStatefulDatabaseFactory();
    const app = await buildApp(testConfig, {
      authVerifier: createAuthVerifier(),
      databaseClientFactory: db.factory,
    });
    apps.push(app);

    const signInBad = await app.inject({
      method: "POST",
      url: "/api/v1/auth/sign-in",
      payload: { email: "a@relay.dev", password: "wrong" },
    });
    expect(signInBad.statusCode).toBe(401);

    const signInOk = await app.inject({
      method: "POST",
      url: "/api/v1/auth/sign-in",
      payload: { email: "a@relay.dev", password: "valid-pass" },
    });
    expect(signInOk.statusCode).toBe(200);
    expect(signInOk.json()).toMatchObject({
      accessToken: "token-a",
      refreshToken: "refresh-token-a",
      user: { id: USER_A },
    });

    const refreshed = await app.inject({
      method: "POST",
      url: "/api/v1/auth/refresh",
      payload: { refreshToken: "refresh-token-a" },
    });
    expect(refreshed.statusCode).toBe(200);
    expect(refreshed.json()).toMatchObject({
      accessToken: "token-a-refreshed",
      refreshToken: "refresh-token-a-2",
    });
  });

  it("registers, deduplicates, renames, isolates ownership, and revokes devices", async () => {
    const db = createStatefulDatabaseFactory();
    const app = await buildApp(testConfig, {
      authVerifier: createAuthVerifier(),
      databaseClientFactory: db.factory,
    });
    apps.push(app);

    const fingerprint = "a".repeat(64);

    const reg1 = await app.inject({
      method: "POST",
      url: "/api/v1/devices/register",
      headers: { authorization: "Bearer token-a" },
      payload: {
        fingerprintHash: fingerprint,
        deviceLabel: "Work Laptop",
        browserLabel: "Chrome 131",
        platform: "win32",
        extensionVersion: "0.1.0",
      },
    });
    expect(reg1.statusCode).toBe(201);
    expect(reg1.json()).toMatchObject({
      created: true,
      data: { id: DEVICE_A, deviceLabel: "Work Laptop", status: "active" },
    });

    // Duplicate registration with same fingerprint touches existing record instead of duplicating
    const reg2 = await app.inject({
      method: "POST",
      url: "/api/v1/devices/register",
      headers: { authorization: "Bearer token-a" },
      payload: {
        fingerprintHash: fingerprint,
        deviceLabel: "Work Laptop",
        browserLabel: "Chrome 132",
        platform: "win32",
        extensionVersion: "0.1.0",
      },
    });
    expect(reg2.statusCode).toBe(200);
    expect(reg2.json()).toMatchObject({ created: false });
    expect(db.devices.size).toBe(1);

    // User B cannot rename or see User A's device
    const foreignRename = await app.inject({
      method: "PATCH",
      url: `/api/v1/devices/${DEVICE_A}`,
      headers: { authorization: "Bearer token-b" },
      payload: { deviceLabel: "Hijacked" },
    });
    expect(foreignRename.statusCode).toBe(404);

    // Owner renames device
    const renamed = await app.inject({
      method: "PATCH",
      url: `/api/v1/devices/${DEVICE_A}`,
      headers: { authorization: "Bearer token-a" },
      payload: { deviceLabel: "Studio Desktop" },
    });
    expect(renamed.statusCode).toBe(200);
    expect(renamed.json()).toMatchObject({
      data: { deviceLabel: "Studio Desktop" },
    });

    // Owner revokes device -> re-registering same revoked fingerprint fails with 403
    const revoked = await app.inject({
      method: "POST",
      url: `/api/v1/devices/${DEVICE_A}/revoke`,
      headers: { authorization: "Bearer token-a" },
    });
    expect(revoked.statusCode).toBe(200);
    expect(revoked.json()).toMatchObject({ data: { status: "revoked" } });

    const reregisterRevoked = await app.inject({
      method: "POST",
      url: "/api/v1/devices/register",
      headers: { authorization: "Bearer token-a" },
      payload: {
        fingerprintHash: fingerprint,
        deviceLabel: "Work Laptop",
        browserLabel: "Chrome 132",
        platform: "win32",
        extensionVersion: "0.1.0",
      },
    });
    expect(reregisterRevoked.statusCode).toBe(403);
    expect((reregisterRevoked.json() as ApiErrorResponse).error.code).toBe("PERMISSION_DENIED");
  });
});
