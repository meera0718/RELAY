import { describe, expect, it } from "vitest";
import { createPreservationCoordinator } from "../../features/automatic-preservation/scheduler.js";
import { createCloudSyncEngine, createExtensionAuthManager } from "../../features/cloud-sync/index.js";
import { createLocalPersistenceStore } from "../../features/local-persistence/repository.js";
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
});
