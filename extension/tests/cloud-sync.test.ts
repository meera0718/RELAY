import { describe, expect, it } from "vitest";
import { createPreservationCoordinator } from "../../features/automatic-preservation/scheduler.js";
import { createCloudSyncEngine, createExtensionAuthManager } from "../../features/cloud-sync/index.js";
import { createLocalPersistenceStore } from "../../features/local-persistence/repository.js";
import { serializeCapturedState } from "../../features/state-serialization/index.js";
import { createMockIndexedDbFactory } from "./mock-idb.js";

async function sha256(text: string): Promise<string> {
  const bytes = new TextEncoder().encode(text);
  const digest = await globalThis.crypto.subtle.digest("SHA-256", bytes.buffer);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

function createMemoryStorage() {
  const map = new Map<string, unknown>();
  return {
    async get(key: string | string[]) {
      const k = Array.isArray(key) ? key[0]! : key;
      return { [k]: map.get(k) };
    },
    async set(items: Record<string, unknown>) {
      for (const [k, v] of Object.entries(items)) {
        map.set(k, v);
      }
    },
    map,
  };
}

function createBrowserMock(url = "https://docs.relay.dev/guide") {
  return {
    tabs: { async query() { return []; } },
    windows: {
      async getAll() {
        return [
          {
            id: 1,
            focused: true,
            type: "normal",
            state: "normal",
            tabs: [
              {
                id: 11,
                windowId: 1,
                index: 0,
                url,
                title: "Guide",
                active: true,
                pinned: false,
                status: "complete",
                discarded: false,
              },
            ],
          },
        ] as chrome.windows.Window[];
      },
    },
  };
}

describe("Stage 24: Reliable Cloud Sync Engine, Auth Lifecycle & Incremental Download", () => {
  it("authenticates, refreshes expired tokens automatically, handles 401/offline, and drains outbox after restart", async () => {
    const idb = createMockIndexedDbFactory();
    const storage = createMemoryStorage();
    const nowValue = { ms: Date.parse("2026-11-30T12:00:00.000Z") };
    let online = true;
    let refreshCount = 0;
    let uploadedSnapshots = 0;
    let activeValidToken = "token-1";

    const mockFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      if (url.endsWith("/api/v1/auth/sign-in")) {
        return new Response(
          JSON.stringify({
            accessToken: activeValidToken,
            refreshToken: "refresh-1",
            expiresAt: new Date(nowValue.ms + 5 * 60_000).toISOString(),
            user: { id: "11111111-1111-4111-8111-111111111111", email: "user@relay.dev" },
          }),
          { status: 200 },
        );
      }
      if (url.endsWith("/api/v1/auth/refresh")) {
        refreshCount += 1;
        activeValidToken = "token-2";
        return new Response(
          JSON.stringify({
            accessToken: activeValidToken,
            refreshToken: "refresh-2",
            expiresAt: new Date(nowValue.ms + 60 * 60_000).toISOString(),
            user: { id: "11111111-1111-4111-8111-111111111111", email: "user@relay.dev" },
          }),
          { status: 200 },
        );
      }
      if (url.endsWith("/api/v1/auth/me")) {
        return new Response(null, { status: 401 });
      }
      if (url.includes("/api/v1/sessions/") && url.endsWith("/snapshots")) {
        const auth = (init?.headers as Record<string, string>)?.Authorization ?? "";
        if (auth !== `Bearer ${activeValidToken}`) {
          return new Response(JSON.stringify({ error: { code: "UNAUTHORIZED" } }), { status: 401 });
        }
        uploadedSnapshots += 1;
        return new Response(
          JSON.stringify({ data: { id: `cloud-snap-${uploadedSnapshots}` } }),
          { status: 201 },
        );
      }
      return new Response(JSON.stringify({ data: [], sync: { hasMore: false } }), { status: 200 });
    };

    const localStore = createLocalPersistenceStore({ indexedDbFactory: idb.factory });
    await localStore.initialize();

    const authManager = createExtensionAuthManager({
      storage,
      localStore,
      fetchFn: mockFetch,
      nowMs: () => nowValue.ms,
    });

    // Rejects unverified token (never fakes authentication success)
    const badToken = await authManager.connectWithToken({
      apiBaseUrl: "http://localhost:4000",
      accessToken: "invalid-token",
    });
    expect(badToken.ok).toBe(false);

    // Null/unauthenticated before sign-in
    expect(await authManager.getValidAccessToken()).toBeNull();

    // Sign in with credentials -> never stores password in storage
    const signedIn = await authManager.connectWithCredentials({
      apiBaseUrl: "http://localhost:4000",
      email: "user@relay.dev",
      password: "super-secret-password",
    });
    expect(signedIn.ok).toBe(true);
    expect(JSON.stringify(Array.from(storage.map.entries()))).not.toContain("super-secret-password");

    const coordinator = createPreservationCoordinator({
      browserApi: createBrowserMock(),
      storage,
      localStore,
      fetchFn: mockFetch,
      getAccessToken: () => authManager.getValidAccessToken(),
      refreshAccessToken: () => authManager.refreshAccessToken(),
      isOnline: () => online,
      nowMs: () => nowValue.ms,
    });
    await coordinator.updateCloudTarget({
      enabled: true,
      apiBaseUrl: "http://localhost:4000",
      sessionId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
    });

    // Offline capture queues durably in outbox
    online = false;
    const offlineCapture = await coordinator.triggerManualCapture();
    expect(offlineCapture.status).toBe("cloud_failed");
    expect(offlineCapture.cloudOutcome).toBe("offline");
    expect(offlineCapture.localSnapshotId).not.toBeNull();

    // Advance time past token expiration & simulate reconnect after SW restart
    nowValue.ms += 10 * 60_000;
    online = true;

    const syncEngine = createCloudSyncEngine({
      localStore,
      coordinator,
      authManager,
      fetchFn: mockFetch,
      isOnline: () => online,
      nowMs: () => nowValue.ms,
    });

    // Run concurrent sync calls -> single-flight coalesces into 1 execution
    const [syncA, syncB] = await Promise.all([
      syncEngine.runFullSync(),
      syncEngine.runFullSync(),
    ]);
    expect(syncA).toEqual(syncB);
    expect(syncA.ok).toBe(true);
    expect(syncA.uploadedCount).toBe(1);
    expect(refreshCount).toBe(1);

    const localSnap = await localStore.getSnapshotById(offlineCapture.localSnapshotId!);
    expect(localSnap?.localStatus).toBe("synced");
    expect(localSnap?.cloudSnapshotId).toBe("cloud-snap-1");
  });

  it("supports paginated incremental download, duplicate skipping, and rejects tampered or malformed payloads", async () => {
    const idb = createMockIndexedDbFactory();
    const storage = createMemoryStorage();
    const localStore = createLocalPersistenceStore({ indexedDbFactory: idb.factory });
    await localStore.initialize();

    const workspaceId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const sessionId = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
    const snapValidId = "12121212-1212-4121-8121-121212121212";
    const snapTamperedId = "34343434-3434-4343-8343-343434343434";

    const validStoragePayload = {
      schemaVersion: 1 as const,
      workspaceId,
      sessionId,
      parentSnapshotId: null,
      name: "Remote Snapshot 1",
      description: "",
      trigger: "manual" as const,
      tabCount: 1,
      formDraftCount: 0,
      scrollPositionSaved: false,
      preservedTabs: [
        {
          url: "https://github.com/relay/pulls",
          title: "PRs",
          active: true,
          pinned: true,
          windowId: "1",
        },
      ],
    };
    const validChecksum = await sha256(JSON.stringify(validStoragePayload));

    const mockFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url.endsWith("/api/v1/auth/me")) {
        return new Response(
          JSON.stringify({ id: "11111111-1111-4111-8111-111111111111", authenticated: true }),
          { status: 200 },
        );
      }
      if (url.includes("/api/v1/sync/snapshots")) {
        const parsed = new URL(url);
        const offset = Number(parsed.searchParams.get("offset") ?? "0");
        if (offset === 0) {
          return new Response(
            JSON.stringify({
              data: [
                {
                  id: snapValidId,
                  workspaceId,
                  sessionId,
                  userId: "11111111-1111-4111-8111-111111111111",
                  deviceId: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
                  deviceLabel: "Remote Laptop",
                  parentSnapshotId: null,
                  name: "Remote Snapshot 1",
                  description: "",
                  status: "available",
                  syncStatus: "synced",
                  trigger: "manual",
                  tabCount: 1,
                  formDraftCount: 0,
                  scrollPositionSaved: false,
                  sizeBytes: 300,
                  checksumSha256: validChecksum,
                  idempotencyKey: "remote-idem-1",
                  createdAt: "2026-11-30T10:00:00.000Z",
                },
                {
                  id: snapTamperedId,
                  workspaceId,
                  sessionId,
                  userId: "11111111-1111-4111-8111-111111111111",
                  deviceId: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
                  deviceLabel: "Remote Laptop",
                  parentSnapshotId: null,
                  name: "Tampered",
                  description: "",
                  status: "available",
                  syncStatus: "synced",
                  trigger: "manual",
                  tabCount: 1,
                  formDraftCount: 0,
                  scrollPositionSaved: false,
                  sizeBytes: 300,
                  checksumSha256: "f".repeat(64),
                  idempotencyKey: "remote-idem-tampered",
                  createdAt: "2026-11-30T10:05:00.000Z",
                },
              ],
              sync: { hasMore: false, nextCursor: "2026-11-30T10:05:00.000Z" },
            }),
            { status: 200 },
          );
        }
      }
      if (url.endsWith(`/api/v1/snapshots/${snapValidId}/payload`)) {
        return new Response(
          JSON.stringify({
            data: {
              ...validStoragePayload,
              snapshotId: snapValidId,
              sizeBytes: 300,
              checksumSha256: validChecksum,
              capturedAt: "2026-11-30T10:00:00.000Z",
            },
          }),
          { status: 200 },
        );
      }
      if (url.endsWith(`/api/v1/snapshots/${snapTamperedId}/payload`)) {
        return new Response(
          JSON.stringify({
            data: {
              ...validStoragePayload,
              snapshotId: snapTamperedId,
              checksumSha256: validChecksum,
              sizeBytes: 300,
              capturedAt: "2026-11-30T10:05:00.000Z",
            },
          }),
          { status: 200 },
        );
      }
      return new Response(null, { status: 404 });
    };

    const authManager = createExtensionAuthManager({ storage, localStore, fetchFn: mockFetch });
    await authManager.connectWithToken({
      apiBaseUrl: "http://localhost:4000",
      accessToken: "valid-token",
    });

    const coordinator = createPreservationCoordinator({
      browserApi: createBrowserMock(),
      storage,
      localStore,
      fetchFn: mockFetch,
      getAccessToken: () => authManager.getValidAccessToken(),
    });

    const syncEngine = createCloudSyncEngine({
      localStore,
      coordinator,
      authManager,
      fetchFn: mockFetch,
    });

    const firstRun = await syncEngine.runFullSync({ currentDeviceId: "ffffffff-ffff-4fff-8fff-ffffffffffff" });
    expect(firstRun.downloadedCount).toBe(1);
    expect(firstRun.rejectedPayloadCount).toBe(1);

    // Second run with same metadata skips already-imported snapshot
    const secondRun = await syncEngine.runFullSync({ currentDeviceId: "ffffffff-ffff-4fff-8fff-ffffffffffff" });
    expect(secondRun.downloadedCount).toBe(0);
    expect(secondRun.skippedDuplicateCount).toBeGreaterThanOrEqual(1);
  });

  it("classifies 429 rate limits for retry and marks permanent 413/403 as non-retryable dead_letter", async () => {
    const idb = createMockIndexedDbFactory();
    const storage = createMemoryStorage();
    const localStore = createLocalPersistenceStore({ indexedDbFactory: idb.factory });
    await localStore.initialize();

    let mode: "429" | "413" = "429";
    const mockFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url.endsWith("/api/v1/auth/me")) {
        return new Response(
          JSON.stringify({ id: "11111111-1111-4111-8111-111111111111", authenticated: true }),
          { status: 200 },
        );
      }
      return new Response(
        JSON.stringify({ error: { code: mode === "413" ? "PAYLOAD_TOO_LARGE" : "RATE_LIMITED" } }),
        { status: mode === "413" ? 413 : 429 },
      );
    };

    const authManager = createExtensionAuthManager({ storage, localStore, fetchFn: mockFetch });
    await authManager.connectWithToken({ apiBaseUrl: "http://localhost:4000", accessToken: "t" });

    const coordinator = createPreservationCoordinator({
      browserApi: createBrowserMock(),
      storage,
      localStore,
      fetchFn: mockFetch,
      getAccessToken: () => authManager.getValidAccessToken(),
    });
    await coordinator.updateCloudTarget({
      enabled: true,
      apiBaseUrl: "http://localhost:4000",
      sessionId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
    });

    const rateRes = await coordinator.triggerManualCapture();
    expect(rateRes.cloudOutcome).toBe("rate_limited");
    expect((await localStore.getOutboxSummary()).retryScheduledCount).toBe(1);

    mode = "413";
    const tooLargeRes = await coordinator.triggerManualCapture();
    expect(tooLargeRes.cloudOutcome).toBe("payload_too_large");
    expect((await localStore.getOutboxSummary()).deadLetterCount).toBe(1);
  });

  it("normalizes Postgres +00:00 and non-UTC offset cursors and succeeds across repeated sync runs", async () => {
    const idb = createMockIndexedDbFactory();
    const storage = createMemoryStorage();
    const localStore = createLocalPersistenceStore({ indexedDbFactory: idb.factory });
    await localStore.initialize();

    const workspaceId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
    const sessionId = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
    const snapId = "12121212-1212-4121-8121-121212121212";
    const remoteCreatedAtOffset = "2026-12-01T12:00:00.123456+00:00";

    const storagePayloadObj = {
      schemaVersion: 1 as const,
      workspaceId,
      sessionId,
      parentSnapshotId: null,
      name: "Offset Cursor Snapshot",
      description: "",
      trigger: "manual" as const,
      tabCount: 1,
      formDraftCount: 0,
      scrollPositionSaved: false,
      preservedTabs: [
        {
          url: "https://docs.relay.dev/offset",
          title: "Offset Doc",
          active: true,
          pinned: false,
          windowId: "1",
        },
      ],
    };
    const checksum = await sha256(JSON.stringify(storagePayloadObj));
    const requestedCursors: Array<string | null> = [];

    const mockFetch: typeof fetch = async (input) => {
      const url = new URL(String(input));
      if (url.pathname === "/api/v1/auth/me") {
        return new Response(
          JSON.stringify({ id: "11111111-1111-4111-8111-111111111111", authenticated: true }),
          { status: 200 },
        );
      }
      if (url.pathname === "/api/v1/sync/snapshots") {
        const cursor = url.searchParams.get("cursor");
        requestedCursors.push(cursor);
        // Simulate strict Z-only server check to verify normalization as well.
        if (cursor && !cursor.endsWith("Z")) {
          return new Response(
            JSON.stringify({ error: { code: "VALIDATION_ERROR", message: "cursor must use Z" } }),
            { status: 400 },
          );
        }
        return new Response(
          JSON.stringify({
            data: cursor
              ? []
              : [
                  {
                    id: snapId,
                    workspaceId,
                    sessionId,
                    userId: "11111111-1111-4111-8111-111111111111",
                    deviceId: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
                    deviceLabel: "Profile 1",
                    parentSnapshotId: null,
                    name: "Offset Cursor Snapshot",
                    description: "",
                    status: "available",
                    syncStatus: "synced",
                    trigger: "manual",
                    tabCount: 1,
                    formDraftCount: 0,
                    scrollPositionSaved: false,
                    sizeBytes: 256,
                    checksumSha256: checksum,
                    idempotencyKey: "idem-offset-1",
                    createdAt: remoteCreatedAtOffset,
                  },
                ],
            sync: { hasMore: false, nextCursor: remoteCreatedAtOffset },
          }),
          { status: 200 },
        );
      }
      if (url.pathname === `/api/v1/snapshots/${snapId}/payload`) {
        return new Response(
          JSON.stringify({
            data: {
              ...storagePayloadObj,
              snapshotId: snapId,
              sizeBytes: 256,
              checksumSha256: checksum,
              capturedAt: remoteCreatedAtOffset,
            },
          }),
          { status: 200 },
        );
      }
      return new Response(null, { status: 404 });
    };

    const authManager = createExtensionAuthManager({ storage, localStore, fetchFn: mockFetch });
    await authManager.connectWithToken({ apiBaseUrl: "http://localhost:4000", accessToken: "tok" });
    const coordinator = createPreservationCoordinator({
      browserApi: createBrowserMock(),
      storage,
      localStore,
      fetchFn: mockFetch,
      getAccessToken: () => authManager.getValidAccessToken(),
    });
    const syncEngine = createCloudSyncEngine({ localStore, coordinator, authManager, fetchFn: mockFetch });

    const first = await syncEngine.runFullSync({ currentDeviceId: "ffffffff-ffff-4fff-8fff-ffffffffffff" });
    expect(first.ok).toBe(true);
    expect(first.status).toBe("synced");
    expect(first.downloadedCount).toBe(1);
    expect(first.cursor).toBe("2026-12-01T12:00:00.123456Z");

    const second = await syncEngine.runFullSync({ currentDeviceId: "ffffffff-ffff-4fff-8fff-ffffffffffff" });
    expect(second.ok).toBe(true);
    expect(second.status).toBe("synced");
    expect(second.downloadedCount).toBe(0);
    expect(requestedCursors).toEqual([null, "2026-12-01T12:00:00.123456Z"]);

    // Legacy persisted non-UTC offset cursor is normalized before querying.
    const cursorMeta = await syncEngine.getSyncStatus();
    await localStore.setSyncMeta({
      ...cursorMeta,
      cursor: "2026-12-01T17:30:00+05:30",
      lastSyncStatus: "error",
      lastSyncMessage: "Cloud discovery failed (400)",
    });

    const third = await syncEngine.runFullSync({ currentDeviceId: "ffffffff-ffff-4fff-8fff-ffffffffffff" });
    expect(third.ok).toBe(true);
    expect(third.status).toBe("synced");
    expect(third.cursor).toBe("2026-12-01T12:00:00.000Z");
    expect(requestedCursors[2]).toBe("2026-12-01T12:00:00.000Z");
  });

  it("preserves refresh tokens across transient 429/408/5xx, network errors, and malformed responses; handles rotation, concurrency, 401, and outbox recovery", async () => {
    const idb = createMockIndexedDbFactory();
    const storage = createMemoryStorage();
    const localStore = createLocalPersistenceStore({ indexedDbFactory: idb.factory });
    await localStore.initialize();

    const nowValue = { ms: Date.parse("2026-12-03T03:00:00.000Z") };
    let online = true;
    let refreshMode:
      | "rotate"
      | "429"
      | "408"
      | "503"
      | "502"
      | "network"
      | "malformed_json"
      | "malformed_missing_token"
      | "401" = "rotate";
    let refreshHttpCalls = 0;
    let currentAccessToken = "access-1";
    let currentRefreshToken = "refresh-1";
    let uploadedCount = 0;

    const mockFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      if (url.endsWith("/api/v1/auth/sign-in")) {
        return new Response(
          JSON.stringify({
            accessToken: "access-1",
            refreshToken: "refresh-1",
            expiresAt: new Date(nowValue.ms + 5 * 60_000).toISOString(),
            user: { id: "11111111-1111-4111-8111-111111111111", email: "user@relay.dev" },
          }),
          { status: 200 },
        );
      }

      if (url.endsWith("/api/v1/auth/refresh")) {
        refreshHttpCalls += 1;
        const reqBody = JSON.parse(String(init?.body ?? "{}")) as { refreshToken?: string };
        expect(reqBody.refreshToken).toBe(currentRefreshToken);

        if (refreshMode === "network") {
          throw new TypeError("Network connection dropped");
        }
        if (refreshMode === "429") {
          return new Response(JSON.stringify({ error: { code: "RATE_LIMITED" } }), { status: 429 });
        }
        if (refreshMode === "408") {
          return new Response(JSON.stringify({ error: { code: "TIMEOUT" } }), { status: 408 });
        }
        if (refreshMode === "503") {
          return new Response(JSON.stringify({ error: { code: "AUTH_SERVICE_UNAVAILABLE" } }), { status: 503 });
        }
        if (refreshMode === "502") {
          return new Response("Bad Gateway", { status: 502 });
        }
        if (refreshMode === "malformed_json") {
          return new Response("<html>unexpected proxy body</html>", { status: 200 });
        }
        if (refreshMode === "malformed_missing_token") {
          return new Response(JSON.stringify({ ok: true }), { status: 200 });
        }
        if (refreshMode === "401") {
          return new Response(
            JSON.stringify({ error: { code: "UNAUTHORIZED", message: "Refresh token is invalid or expired" } }),
            { status: 401 },
          );
        }

        const step = refreshHttpCalls;
        currentAccessToken = `access-rotated-${step}`;
        currentRefreshToken = `refresh-rotated-${step}`;
        return new Response(
          JSON.stringify({
            accessToken: currentAccessToken,
            refreshToken: currentRefreshToken,
            expiresAt: new Date(nowValue.ms + 60 * 60_000).toISOString(),
            user: { id: "11111111-1111-4111-8111-111111111111", email: "user@relay.dev" },
          }),
          { status: 200 },
        );
      }

      if (url.includes("/api/v1/sessions/") && url.endsWith("/snapshots")) {
        const authHeader = (init?.headers as Record<string, string>)?.Authorization ?? "";
        if (authHeader !== `Bearer ${currentAccessToken}`) {
          return new Response(JSON.stringify({ error: { code: "UNAUTHORIZED" } }), { status: 401 });
        }
        uploadedCount += 1;
        return new Response(
          JSON.stringify({ data: { id: `snap-cloud-${uploadedCount}`, syncStatus: "synced" } }),
          { status: 201 },
        );
      }

      return new Response(JSON.stringify({ data: [], sync: { hasMore: false } }), { status: 200 });
    };

    const authManager = createExtensionAuthManager({
      storage,
      localStore,
      fetchFn: mockFetch,
      nowMs: () => nowValue.ms,
    });

    await authManager.connectWithCredentials({
      apiBaseUrl: "http://localhost:4000",
      email: "user@relay.dev",
      password: "valid-password",
    });

    // Advance past token expiry so automatic refresh runs.
    nowValue.ms += 10 * 60_000;

    // 1. Transient HTTP failures (429, 408, 503, 502), network errors, and malformed 200 responses
    // must preserve refreshToken and keep needsReauth = false.
    for (const mode of ["429", "408", "503", "502", "network", "malformed_json", "malformed_missing_token"] as const) {
      refreshMode = mode;
      expect(await authManager.getValidAccessToken()).toBeNull();
      const statusAfter = await authManager.getStatus();
      expect(statusAfter.needsReauth).toBe(false);
      expect(statusAfter.email).toBe("user@relay.dev");
      const rawWrapper = storage.map.get("relayCloudAuthSession") as { session?: { refreshToken?: string | null } };
      expect(rawWrapper.session?.refreshToken).toBe("refresh-1");
    }

    // 2. Concurrent refresh calls share one HTTP request (single-flight) and persist rotated token.
    refreshMode = "rotate";
    const callsBeforeConcurrent = refreshHttpCalls;
    const [tokA, tokB, tokC] = await Promise.all([
      authManager.getValidAccessToken(),
      authManager.refreshAccessToken(),
      authManager.getValidAccessToken(),
    ]);
    expect(refreshHttpCalls).toBe(callsBeforeConcurrent + 1);
    expect(tokA).toBe(currentAccessToken);
    expect(tokB).toBe(tokA);
    expect(tokC).toBe(tokA);

    const rotatedWrapper = storage.map.get("relayCloudAuthSession") as {
      session?: { refreshToken?: string | null; accessToken?: string };
      needsReauth?: boolean;
    };
    expect(rotatedWrapper.session?.refreshToken).toBe(currentRefreshToken);
    expect(rotatedWrapper.needsReauth).toBe(false);

    // 3. Even if accessToken is empty in storage while refreshToken exists and !needsReauth, refresh succeeds.
    await storage.set({
      relayCloudAuthSession: {
        session: {
          userId: "11111111-1111-4111-8111-111111111111",
          email: "user@relay.dev",
          accessToken: "",
          refreshToken: currentRefreshToken,
          expiresAt: new Date(nowValue.ms + 60 * 60_000).toISOString(),
          apiBaseUrl: "http://localhost:4000",
          authenticatedAt: new Date(nowValue.ms).toISOString(),
        },
        needsReauth: false,
      },
    });
    const recoveredEmptyAccess = await authManager.getValidAccessToken();
    expect(recoveredEmptyAccess).toBe(currentAccessToken);

    // 4. Genuine 401 pauses uploads cleanly in outbox without losing local snapshots; re-auth resumes them.
    const coordinator = createPreservationCoordinator({
      browserApi: createBrowserMock(),
      storage,
      localStore,
      fetchFn: mockFetch,
      getAccessToken: () => authManager.getValidAccessToken(),
      refreshAccessToken: () => authManager.refreshAccessToken(),
      isOnline: () => online,
      nowMs: () => nowValue.ms,
    });
    await coordinator.updateCloudTarget({
      enabled: true,
      apiBaseUrl: "http://localhost:4000",
      sessionId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
    });

    nowValue.ms += 120 * 60_000;
    refreshMode = "401";
    const captureDuring401 = await coordinator.triggerManualCapture();
    expect(captureDuring401.cloudOutcome).toBe("auth_required");

    const status401 = await authManager.getStatus();
    expect(status401.authenticated).toBe(false);
    expect(status401.needsReauth).toBe(true);
    expect(status401.email).toBe("user@relay.dev");

    const outboxAfter401 = await localStore.getOutboxSummary();
    expect(outboxAfter401.authPausedCount).toBe(1);

    // Sign back in -> resumePausedOutboxOnAuth requeues auth_paused items and retry uploads them.
    currentAccessToken = "access-1";
    currentRefreshToken = "refresh-1";
    refreshMode = "rotate";
    const reAuth = await authManager.connectWithCredentials({
      apiBaseUrl: "http://localhost:4000",
      email: "user@relay.dev",
      password: "valid-password",
    });
    expect(reAuth.ok).toBe(true);

    const retryRes = await coordinator.retryOutboxQueue();
    expect(retryRes.succeeded).toBe(1);
    const outboxAfterRecovery = await localStore.getOutboxSummary();
    expect(outboxAfterRecovery.authPausedCount).toBe(0);
    expect(outboxAfterRecovery.completedCount).toBe(1);
  });

  it("resolves queued snapshot upload destination from the active authenticated environment (Local Dev and Production) even with stale item.apiBaseUrl", async () => {
    const idb = createMockIndexedDbFactory();
    const storage = createMemoryStorage();
    const localStore = createLocalPersistenceStore({ indexedDbFactory: idb.factory });
    await localStore.initialize();

    let nowMs = Date.parse("2026-12-03T05:00:00.000Z");
    let online = false;
    const sessionId = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
    const postedRequests: Array<{ url: string; idempotencyKey: string | null }> = [];

    const mockFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      if (url.endsWith("/api/v1/auth/sign-in")) {
        const isProd = url.startsWith("https://relay-backend-onmf.onrender.com");
        return new Response(
          JSON.stringify({
            accessToken: isProd ? "prod-token" : "local-token",
            refreshToken: isProd ? "prod-refresh" : "local-refresh",
            expiresAt: new Date(nowMs + 60 * 60_000).toISOString(),
            user: { id: "11111111-1111-4111-8111-111111111111", email: "user@relay.dev" },
          }),
          { status: 200 },
        );
      }
      if (url.includes("/api/v1/sessions/") && url.endsWith("/snapshots")) {
        const headers = init?.headers as Record<string, string> | undefined;
        postedRequests.push({
          url,
          idempotencyKey: headers?.["Idempotency-Key"] ?? null,
        });
        return new Response(
          JSON.stringify({ data: { id: `cloud-${postedRequests.length}`, syncStatus: "synced" } }),
          { status: 201 },
        );
      }
      if (url.includes("/api/v1/sync/snapshots")) {
        return new Response(JSON.stringify({ data: [], sync: { hasMore: false } }), { status: 200 });
      }
      return new Response(null, { status: 404 });
    };

    const authManager = createExtensionAuthManager({
      storage,
      localStore,
      fetchFn: mockFetch,
      nowMs: () => nowMs,
    });

    const coordinator = createPreservationCoordinator({
      browserApi: createBrowserMock("https://docs.relay.dev/prod-switch"),
      storage,
      localStore,
      fetchFn: mockFetch,
      getAccessToken: () => authManager.getValidAccessToken(),
      refreshAccessToken: () => authManager.refreshAccessToken(),
      getApiBaseUrl: async () => {
        const status = await authManager.getStatus();
        return status.authenticated ? status.apiBaseUrl : null;
      },
      isOnline: () => online,
      nowMs: () => nowMs,
    });

    // 1. Capture while offline on localhost:4000 -> queues outbox item with stale item.apiBaseUrl = http://localhost:4000.
    await coordinator.updateCloudTarget({
      enabled: true,
      apiBaseUrl: "http://localhost:4000",
      sessionId,
    });
    const offlineCapture1 = await coordinator.triggerManualCapture();
    expect(offlineCapture1.localSnapshotId).not.toBeNull();
    const initialQueue = await localStore.listOutboxItems();
    expect(initialQueue).toHaveLength(1);
    const staleItem = initialQueue[0]!;
    expect(staleItem.apiBaseUrl).toBe("http://localhost:4000");

    // Switch to authenticated Production session -> uploads queued localhost item to Render preserving queue/snapshot/idempotency metadata.
    online = true;
    await authManager.connectWithCredentials({
      apiBaseUrl: "https://relay-backend-onmf.onrender.com",
      email: "user@relay.dev",
      password: "valid-password",
    });

    const prodRetry = await coordinator.retryOutboxQueue();
    expect(prodRetry.succeeded).toBe(1);
    expect(postedRequests[0]).toEqual({
      url: `https://relay-backend-onmf.onrender.com/api/v1/sessions/${sessionId}/snapshots`,
      idempotencyKey: staleItem.idempotencyKey,
    });
    const completedProdItem = (await localStore.listOutboxItems()).find(
      (item) => item.queueId === staleItem.queueId,
    );
    expect(completedProdItem?.status).toBe("completed");
    expect(completedProdItem?.snapshotId).toBe(staleItem.snapshotId);

    // 2. Disconnect & queue a new item while cloudTarget had Render URL, then sign into Local Development -> routes to localhost:4000.
    await authManager.disconnect();
    online = false;
    nowMs += 60_000;
    await coordinator.updateCloudTarget({
      enabled: true,
      apiBaseUrl: "https://relay-backend-onmf.onrender.com",
      sessionId,
    });
    const offlineCapture2 = await coordinator.triggerManualCapture();
    expect(offlineCapture2.localSnapshotId).not.toBeNull();
    const secondItem = (await localStore.listOutboxItems()).find(
      (i) => i.queueId !== staleItem.queueId,
    )!;
    expect(secondItem.apiBaseUrl).toBe("https://relay-backend-onmf.onrender.com");

    online = true;
    await authManager.connectWithCredentials({
      apiBaseUrl: "http://localhost:4000",
      email: "user@relay.dev",
      password: "valid-password",
    });
    const localRetry = await coordinator.retryOutboxQueue();
    expect(localRetry.succeeded).toBe(1);
    expect(postedRequests[1]).toEqual({
      url: `http://localhost:4000/api/v1/sessions/${sessionId}/snapshots`,
      idempotencyKey: secondItem.idempotencyKey,
    });
  });

  it("preserves dead-letter snapshots during retention, verifies deterministic payload checksums, recovers valid or already-remote outbox items, and avoids false sync_failed for archived evicted tombstones", async () => {
    const idb = createMockIndexedDbFactory();
    const storage = createMemoryStorage();
    const localStore = createLocalPersistenceStore({
      indexedDbFactory: idb.factory,
      retentionPolicy: {
        maxSnapshots: 2,
        maxTotalBytes: 2 * 1024 * 1024,
        preserveRecentCount: 1,
      },
    });
    await localStore.initialize();

    const sessionId = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
    const workspaceId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

    const buildArtifact = async (nonce: string, domain: string) => {
      const outcome = await serializeCapturedState(
        {
          capturedAt: "2026-12-03T10:00:00.000Z",
          captureMode: "full",
          partialCapture: false,
          partialReasons: [],
          windowCount: 1,
          tabCount: 1,
          omittedTabCount: 0,
          redactedUrlCount: 0,
          activeWindowId: 1,
          activeTabId: 10,
          windows: [
            {
              windowId: 1,
              type: "normal",
              focused: true,
              state: "normal",
              activeTabId: 10,
              tabCount: 1,
              tabs: [
                {
                  tabId: 10,
                  windowId: 1,
                  index: 0,
                  url: `https://${domain}/page-${nonce}`,
                  title: `Page ${nonce}`,
                  active: true,
                  pinned: false,
                  status: "complete",
                  discarded: false,
                  openerTabId: null,
                },
              ],
            },
          ],
        },
        { trigger: "manual", idempotencyNonce: nonce },
      );
      expect(outcome.ok).toBe(true);
      if (!outcome.ok) throw new Error("Serialization failed");
      return outcome.artifact;
    };

    // 1. Dead-lettered snapshot must NOT be evicted even when newer snapshots exceed maxSnapshots=2.
    const a1 = await buildArtifact("01", "keep.relay.dev");
    const saved1 = await localStore.saveSnapshotLocalFirst({
      artifact: a1,
      sessionId,
      isProtectedRecoveryPoint: false,
      nowIso: "2026-12-03T10:00:00.000Z",
    });
    const q1 = await localStore.enqueueUpload({
      snapshotId: saved1.id,
      idempotencyKey: saved1.idempotencyKey,
      sessionId,
      apiBaseUrl: "http://localhost:4000",
      nowIso: "2026-12-03T10:00:00.000Z",
    });
    await localStore.recordOutboxAttemptResult({
      queueId: q1.queueId,
      outcome: "dead_letter",
      errorCategory: "error",
      errorMessage: "Simulated pre-fix failure",
    });

    const a2 = await buildArtifact("02", "newer1.relay.dev");
    await localStore.saveSnapshotLocalFirst({
      artifact: a2,
      sessionId,
      isProtectedRecoveryPoint: false,
      nowIso: "2026-12-03T10:01:00.000Z",
    });
    const a3 = await buildArtifact("03", "newer2.relay.dev");
    await localStore.saveSnapshotLocalFirst({
      artifact: a3,
      sessionId,
      isProtectedRecoveryPoint: false,
      nowIso: "2026-12-03T10:02:00.000Z",
    });

    // Simulate property-order shuffle on backendPayload in IDB; deterministic verification still passes.
    const fetched1 = await localStore.getSnapshotById(saved1.id);
    expect(fetched1).not.toBeNull();
    if (fetched1) {
      fetched1.backendPayload = {
        scrollPositionSaved: fetched1.backendPayload.scrollPositionSaved,
        formDraftCount: fetched1.backendPayload.formDraftCount,
        preservedTabs: fetched1.backendPayload.preservedTabs.map((t) => ({
          windowId: t.windowId,
          pinned: t.pinned,
          active: t.active,
          title: t.title,
          url: t.url,
        })),
        trigger: fetched1.backendPayload.trigger,
        description: fetched1.backendPayload.description,
        name: fetched1.backendPayload.name,
      };
      const verifiedShuffled = await localStore.getSnapshotById(saved1.id);
      expect(verifiedShuffled?.id).toBe(saved1.id);
    }

    // 2. Simulate two historical missing-local items: one already uploaded on Render, one absent everywhere.
    const qRemoteAlready = await localStore.enqueueUpload({
      snapshotId: "00000000-0000-4000-8000-0000000000aa",
      idempotencyKey: "idem-already-on-render",
      sessionId,
      apiBaseUrl: "http://localhost:4000",
      nowIso: "2026-12-03T09:50:00.000Z",
    });
    await localStore.recordOutboxAttemptResult({
      queueId: qRemoteAlready.queueId,
      outcome: "dead_letter",
      errorCategory: "error",
      errorMessage: "Local snapshot missing or failed integrity verification",
    });

    const qEvictedHistory = await localStore.enqueueUpload({
      snapshotId: "00000000-0000-4000-8000-0000000000bb",
      idempotencyKey: "idem-evicted-before-fix",
      sessionId,
      apiBaseUrl: "http://localhost:4000",
      nowIso: "2026-12-03T09:55:00.000Z",
    });
    await localStore.recordOutboxAttemptResult({
      queueId: qEvictedHistory.queueId,
      outcome: "dead_letter",
      errorCategory: "error",
      errorMessage: "Local snapshot missing or failed integrity verification",
    });

    const authManager = createExtensionAuthManager({
      storage,
      localStore,
      fetchFn: async () =>
        new Response(
          JSON.stringify({
            accessToken: "prod-access-token",
            refreshToken: "prod-refresh-token",
            expiresAt: new Date(Date.now() + 60 * 60_000).toISOString(),
            user: { id: "11111111-1111-4111-8111-111111111111", email: "user@relay.dev" },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
    });
    const authRes = await authManager.connectWithCredentials({
      apiBaseUrl: "https://relay-backend-onmf.onrender.com",
      email: "user@relay.dev",
      password: "valid-password",
    });
    expect(authRes.ok).toBe(true);

    const uploadedUrls: string[] = [];
    const storageObj = {
      schemaVersion: 1 as const,
      workspaceId,
      sessionId,
      parentSnapshotId: null,
      name: "Remote Existing",
      description: "",
      trigger: "manual" as const,
      tabCount: 1,
      formDraftCount: 0,
      scrollPositionSaved: false,
      preservedTabs: [
        {
          url: "https://docs.relay.dev/existing",
          title: "Existing",
          active: true,
          pinned: false,
          windowId: "1",
        },
      ],
    };
    const remoteExistingChecksum = await sha256(JSON.stringify(storageObj));
    const mockFetch: typeof fetch = async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.endsWith(`/api/v1/sessions/${sessionId}/snapshots`) && init?.method === "POST") {
        uploadedUrls.push(url);
        return new Response(
          JSON.stringify({ data: { id: "cloud-snap-recovered-1", syncStatus: "synced" } }),
          { status: 201, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.includes("/api/v1/sync/snapshots")) {
        return new Response(
          JSON.stringify({
            data: [
              {
                id: "cloud-snap-already-remote",
                workspaceId,
                sessionId,
                deviceId: "dev-1",
                deviceLabel: "Primary",
                parentSnapshotId: null,
                idempotencyKey: "idem-already-on-render",
                name: "Remote Existing",
                description: "",
                trigger: "manual",
                tabCount: 1,
                formDraftCount: 0,
                scrollPositionSaved: false,
                sizeBytes: 120,
                checksumSha256: remoteExistingChecksum,
                syncStatus: "synced",
                createdAt: "2026-12-03T09:50:00.000Z",
              },
            ],
            sync: { hasMore: false, totalCount: 1 },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.includes("/api/v1/snapshots/cloud-snap-already-remote/payload")) {
        return new Response(
          JSON.stringify({
            data: {
              snapshotId: "cloud-snap-already-remote",
              ...storageObj,
              sizeBytes: 256,
              checksumSha256: remoteExistingChecksum,
              capturedAt: "2026-12-03T09:50:00.000Z",
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response("{}", { status: 404 });
    };

    const coordinator = createPreservationCoordinator({
      browserApi: {
        windows: {
          WINDOW_ID_NONE: -1,
          getAll: async () => [],
        },
      } as unknown as Parameters<typeof createPreservationCoordinator>[0]["browserApi"],
      storage,
      localStore,
      fetchFn: mockFetch,
      getAccessToken: () => authManager.getValidAccessToken(),
      getApiBaseUrl: () => authManager.getApiBaseUrl(),
    });
    const syncEngine = createCloudSyncEngine({
      localStore,
      coordinator,
      authManager,
      fetchFn: mockFetch,
    });

    const report = await syncEngine.runFullSync({ currentDeviceId: "dev-1", workspaceId });
    expect(report).toMatchObject({
      ok: true,
      status: "synced",
      uploadedCount: 1,
      uploadFailedCount: 0,
    });
    expect(report.uploadFailedCount).toBe(0);
    expect(uploadedUrls).toEqual([
      `https://relay-backend-onmf.onrender.com/api/v1/sessions/${sessionId}/snapshots`,
    ]);

    const itemsAfter = await localStore.listOutboxItems();
    expect(itemsAfter.find((i) => i.queueId === q1.queueId)?.status).toBe("completed");
    expect(itemsAfter.find((i) => i.queueId === qRemoteAlready.queueId)?.status).toBe("completed");
    const archivedItem = itemsAfter.find((i) => i.queueId === qEvictedHistory.queueId);
    expect(archivedItem?.status).toBe("dead_letter");
    expect(archivedItem?.lastErrorCategory).toBe("local_snapshot_missing");

    const summaryAfter = await localStore.getOutboxSummary();
    expect(summaryAfter.unrecoverableCount).toBe(1);
    expect(summaryAfter.deadLetterCount - (summaryAfter.unrecoverableCount ?? 0)).toBe(0);
  });
});
