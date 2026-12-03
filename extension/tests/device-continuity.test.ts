import { describe, expect, it } from "vitest";
import { createPreservationCoordinator } from "../../features/automatic-preservation/scheduler.js";
import { createCloudSyncEngine, createExtensionAuthManager } from "../../features/cloud-sync/index.js";
import { createDeviceContinuityManager } from "../../features/device-continuity/index.js";
import { createLocalPersistenceStore } from "../../features/local-persistence/repository.js";
import { executeSnapshotRestore } from "../../features/session-restoration/restorer.js";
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
  };
}

describe("Stage 25: Cross-Device Continuity, Device Registration & Revocation", () => {
  it("registers devices cleanly, transfers Device A snapshot to Device B, imports/previews/restores, and enforces revocation", async () => {
    const workspaceId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const sessionA = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
    const deviceAId = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
    const deviceBId = "ffffffff-ffff-4fff-8fff-ffffffffffff";
    const remoteSnapId = "12121212-1212-4121-8121-121212121212";

    const deviceACapture = {
      schemaVersion: 1 as const,
      workspaceId,
      sessionId: sessionA,
      parentSnapshotId: null,
      name: "Laptop Research Tabs",
      description: "",
      trigger: "manual" as const,
      tabCount: 2,
      formDraftCount: 0,
      scrollPositionSaved: false,
      preservedTabs: [
        { url: "https://relay.dev/docs", title: "RELAY Docs", active: true, pinned: true, windowId: "1" },
        { url: "https://github.com/relay/core", title: "Core Repo", active: false, pinned: false, windowId: "1" },
      ],
    };
    const checksum = await sha256(JSON.stringify(deviceACapture));

    const revokedDevices = new Set<string>();
    const renamedLabels = new Map<string, string>([
      [deviceAId, "Laptop A"],
      [deviceBId, "Workstation B"],
    ]);

    const mockFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      if (url.endsWith("/api/v1/auth/me")) {
        return new Response(
          JSON.stringify({ id: "11111111-1111-4111-8111-111111111111", authenticated: true }),
          { status: 200 },
        );
      }
      if (url.endsWith("/api/v1/sync/bootstrap")) {
        if (revokedDevices.has(deviceBId)) {
          return new Response(JSON.stringify({ error: { code: "DEVICE_REVOKED" } }), { status: 403 });
        }
        return new Response(
          JSON.stringify({
            data: {
              device: { id: deviceBId, deviceLabel: renamedLabels.get(deviceBId) },
              workspaceId,
              sessionId: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
            },
          }),
          { status: 200 },
        );
      }
      if (url.endsWith("/api/v1/devices")) {
        return new Response(
          JSON.stringify({
            data: [
              {
                id: deviceAId,
                deviceLabel: renamedLabels.get(deviceAId),
                browserLabel: "Chrome",
                platform: "win32",
                extensionVersion: "0.1.0",
                status: revokedDevices.has(deviceAId) ? "revoked" : "active",
                revokedAt: null,
                syncStatus: "synced",
                lastSeenAt: "2026-11-30T11:00:00.000Z",
                lastSyncAt: "2026-11-30T11:00:00.000Z",
                snapshotCount: 1,
              },
              {
                id: deviceBId,
                deviceLabel: renamedLabels.get(deviceBId),
                browserLabel: "Chrome",
                platform: "linux",
                extensionVersion: "0.1.0",
                status: revokedDevices.has(deviceBId) ? "revoked" : "active",
                revokedAt: null,
                syncStatus: "idle",
                lastSeenAt: "2026-11-30T12:00:00.000Z",
                lastSyncAt: null,
                snapshotCount: 0,
              },
            ],
          }),
          { status: 200 },
        );
      }
      if (url.endsWith(`/api/v1/devices/${deviceBId}`) && init?.method === "PATCH") {
        const body = JSON.parse(String(init.body)) as { deviceLabel: string };
        renamedLabels.set(deviceBId, body.deviceLabel);
        return new Response(JSON.stringify({ data: { id: deviceBId, deviceLabel: body.deviceLabel } }), { status: 200 });
      }
      if (url.endsWith(`/api/v1/devices/${deviceBId}/revoke`)) {
        revokedDevices.add(deviceBId);
        return new Response(JSON.stringify({ data: { id: deviceBId, status: "revoked" } }), { status: 200 });
      }
      if (url.includes("/api/v1/sync/snapshots")) {
        return new Response(
          JSON.stringify({
            data: [
              {
                id: remoteSnapId,
                workspaceId,
                sessionId: sessionA,
                userId: "11111111-1111-4111-8111-111111111111",
                deviceId: deviceAId,
                deviceLabel: "Laptop A",
                parentSnapshotId: null,
                name: "Laptop Research Tabs",
                description: "",
                status: "available",
                syncStatus: "synced",
                trigger: "manual",
                tabCount: 2,
                formDraftCount: 0,
                scrollPositionSaved: false,
                sizeBytes: 350,
                checksumSha256: checksum,
                idempotencyKey: "snap-device-a-1",
                createdAt: "2026-11-30T11:00:00.000Z",
              },
            ],
            sync: { hasMore: false },
          }),
          { status: 200 },
        );
      }
      if (url.endsWith(`/api/v1/snapshots/${remoteSnapId}/payload`)) {
        return new Response(
          JSON.stringify({
            data: {
              ...deviceACapture,
              snapshotId: remoteSnapId,
              sizeBytes: 350,
              checksumSha256: checksum,
              capturedAt: "2026-11-30T11:00:00.000Z",
            },
          }),
          { status: 200 },
        );
      }
      return new Response(null, { status: 404 });
    };

    const idb = createMockIndexedDbFactory();
    const storage = createMemoryStorage();
    const localStore = createLocalPersistenceStore({ indexedDbFactory: idb.factory });
    await localStore.initialize();

    const authManager = createExtensionAuthManager({ storage, localStore, fetchFn: mockFetch });
    await authManager.connectWithToken({ apiBaseUrl: "http://localhost:4000", accessToken: "t-b" });

    const coordinator = createPreservationCoordinator({
      browserApi: { tabs: { async query() { return []; } }, windows: { async getAll() { return []; } } },
      storage,
      localStore,
      fetchFn: mockFetch,
      getAccessToken: () => authManager.getValidAccessToken(),
    });
    const syncEngine = createCloudSyncEngine({ localStore, coordinator, authManager, fetchFn: mockFetch });
    const deviceManager = createDeviceContinuityManager({
      storage,
      localStore,
      authManager,
      coordinator,
      syncEngine,
      fetchFn: mockFetch,
    });

    // Device B generates stable 64-hex hash and registers cleanly
    const identity = await deviceManager.getOrCreateIdentity();
    expect(identity.fingerprintHash).toMatch(/^[a-f0-9]{64}$/);
    const boot = await deviceManager.bootstrapAndRegister({ deviceLabel: "Workstation B" });
    expect(boot.ok).toBe(true);
    expect(boot.deviceId).toBe(deviceBId);

    // Discover Device A recovery points and download/import/preview on Device B
    const remotePoints = await deviceManager.discoverRemoteRecoveryPoints();
    expect(remotePoints).toHaveLength(1);
    const previewRes = await deviceManager.prepareCrossDeviceRestorePreview(remotePoints[0]!, "new_window");
    expect(previewRes.ok).toBe(true);
    if (previewRes.ok) {
      expect(previewRes.imported).toBe(true);
      expect(previewRes.preview.tabCount).toBe(2);
      expect(previewRes.preview.pinnedTabCount).toBe(1);

      // Re-requesting cross-device preview prevents duplicate IDB import
      const secondPreview = await deviceManager.prepareCrossDeviceRestorePreview(remotePoints[0]!, "new_window");
      expect(secondPreview.ok && secondPreview.imported).toBe(false);

      // Execute actual Stage 23 restoration on Device B
      const openedUrls: string[] = [];
      const restore = await executeSnapshotRestore(
        { snapshotId: previewRes.localSnapshotId, mode: "new_window", confirmed: true },
        {
          localStore,
          browserRestoreApi: {
            windows: {
              async create(d) {
                if (typeof d.url === "string") openedUrls.push(d.url);
                return { id: 90, focused: true, type: "normal", state: "normal", tabs: [{ id: 901 }] } as chrome.windows.Window;
              },
            },
            tabs: {
              async create(p) {
                if (p.url) openedUrls.push(p.url);
                return { id: 902 } as chrome.tabs.Tab;
              },
              async update() { return undefined; },
            },
          },
        },
      );
      expect(restore.ok).toBe(true);
      expect(openedUrls).toEqual(["https://relay.dev/docs", "https://github.com/relay/core"]);
    }

    // Send heartbeat while Device B is active (first sends, immediate second hits rate limit cleanly)
    const hb1 = await deviceManager.sendHeartbeat({ minIntervalMs: 30_000, syncStatus: "synced" });
    expect(hb1).toMatchObject({ ok: true, deviceId: deviceBId });
    const hb2 = await deviceManager.sendHeartbeat({ minIntervalMs: 30_000, syncStatus: "synced" });
    expect(hb2).toMatchObject({ ok: true, deviceId: deviceBId, skippedRateLimit: true });

    // Rename & Revoke Device B -> disables cloud target and blocks heartbeats
    const renamed = await deviceManager.renameDevice(deviceBId, "Dev Desktop B");
    expect(renamed.ok).toBe(true);
    const revoke = await deviceManager.revokeDevice(deviceBId);
    expect(revoke.ok).toBe(true);

    const postRevokeIdentity = await deviceManager.getOrCreateIdentity();
    expect(postRevokeIdentity.status).toBe("revoked");
    const postBoot = await deviceManager.bootstrapAndRegister();
    expect(postBoot.status).toBe("revoked");
    const postHb = await deviceManager.sendHeartbeat({ minIntervalMs: 0 });
    expect(postHb).toEqual({ ok: false, status: "revoked" });
  });

  it("paginates remote discovery past 30 snapshots, sorts newest-first, and handles offline/error safely", async () => {
    const workspaceId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const totalSnapshots = 60;
    const allSnapshots = Array.from({ length: totalSnapshots }, (_, idx) => {
      const seq = String(idx + 1).padStart(4, "0");
      return {
        id: `00000000-0000-4000-8000-00000000${seq}`,
        workspaceId,
        sessionId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
        userId: "11111111-1111-4111-8111-111111111111",
        deviceId: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
        deviceLabel: "Laptop A",
        parentSnapshotId: null,
        name: `Snap ${seq}`,
        description: "",
        status: "available" as const,
        syncStatus: "synced" as const,
        trigger: "auto" as const,
        tabCount: 1,
        formDraftCount: 0,
        scrollPositionSaved: false,
        sizeBytes: 120,
        checksumSha256: "a".repeat(64),
        idempotencyKey: `idem-${seq}`,
        createdAt: new Date(Date.parse("2026-12-01T00:00:00.000Z") + idx * 60_000).toISOString(),
      };
    });

    let online = true;
    let simulateServerError = false;
    const requestedUrls: string[] = [];
    const mockFetch: typeof fetch = async (input) => {
      const url = String(input);
      requestedUrls.push(url);
      if (url.endsWith("/api/v1/auth/me")) {
        return new Response(
          JSON.stringify({ id: "11111111-1111-4111-8111-111111111111", authenticated: true }),
          { status: 200 },
        );
      }
      if (simulateServerError) {
        return new Response(JSON.stringify({ error: { code: "BACKEND_ERROR" } }), { status: 500 });
      }
      const parsed = new URL(url);
      const limit = Number(parsed.searchParams.get("limit") ?? "50");
      const offset = Number(parsed.searchParams.get("offset") ?? "0");
      const slice = allSnapshots.slice(offset, offset + limit);
      const hasMore = offset + slice.length < allSnapshots.length;
      return new Response(
        JSON.stringify({ data: slice, sync: { hasMore } }),
        { status: 200 },
      );
    };

    const idb = createMockIndexedDbFactory();
    const storage = createMemoryStorage();
    const localStore = createLocalPersistenceStore({ indexedDbFactory: idb.factory });
    await localStore.initialize();
    const authManager = createExtensionAuthManager({ storage, localStore, fetchFn: mockFetch });
    await authManager.connectWithToken({ apiBaseUrl: "http://localhost:4000", accessToken: "t-page" });

    const coordinator = createPreservationCoordinator({
      browserApi: { tabs: { async query() { return []; } }, windows: { async getAll() { return []; } } },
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
    const deviceManager = createDeviceContinuityManager({
      storage,
      localStore,
      authManager,
      coordinator,
      syncEngine,
      fetchFn: mockFetch,
      isOnline: () => online,
    });

    const discovered = await deviceManager.discoverRemoteRecoveryPoints({ workspaceId });
    expect(discovered).toHaveLength(60);
    expect(discovered[0]!.name).toBe("Snap 0060");
    expect(discovered[59]!.name).toBe("Snap 0001");
    expect(requestedUrls.some((u) => u.includes("offset=50"))).toBe(true);

    const capped = await deviceManager.discoverRemoteRecoveryPoints({ workspaceId, maxPages: 1 });
    expect(capped).toHaveLength(50);

    online = false;
    const offlineRes = await deviceManager.fetchRemoteRecoveryPoints({ workspaceId });
    expect(offlineRes).toEqual({ ok: false, reason: "offline" });

    online = true;
    simulateServerError = true;
    const errRes = await deviceManager.fetchRemoteRecoveryPoints({ workspaceId });
    expect(errRes).toEqual({ ok: false, reason: "error" });
  });

  it("automatically rotates, re-registers, adopts a fresh device identity, and reassigns queued uploads on device_revoked", async () => {
    const workspaceId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const oldDeviceId = "11111111-1111-4111-8111-11111111111a";
    const newDeviceId = "22222222-2222-4222-8222-22222222222b";
    const oldSessionId = "cccccccc-cccc-4ccc-8ccc-ccccccccccc1";
    const newSessionId = "cccccccc-cccc-4ccc-8ccc-ccccccccccc2";
    const uploadedToSessions: string[] = [];

    let bootstrapCalls = 0;
    const mockFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url.endsWith("/api/v1/auth/me")) {
        return new Response(
          JSON.stringify({ id: "11111111-1111-4111-8111-111111111111", authenticated: true }),
          { status: 200 },
        );
      }
      if (url.endsWith("/api/v1/sync/bootstrap")) {
        bootstrapCalls += 1;
        const activeId = bootstrapCalls === 1 ? oldDeviceId : newDeviceId;
        const activeSession = bootstrapCalls === 1 ? oldSessionId : newSessionId;
        return new Response(
          JSON.stringify({
            data: {
              device: { id: activeId, deviceLabel: "Workstation" },
              workspaceId,
              sessionId: activeSession,
            },
          }),
          { status: 200 },
        );
      }
      if (url.endsWith(`/api/v1/sessions/${oldSessionId}/snapshots`)) {
        uploadedToSessions.push(oldSessionId);
        return new Response(
          JSON.stringify({ error: { code: "DEVICE_REVOKED", message: "Revoked" } }),
          { status: 403 },
        );
      }
      if (url.endsWith(`/api/v1/sessions/${newSessionId}/snapshots`)) {
        uploadedToSessions.push(newSessionId);
        return new Response(
          JSON.stringify({ data: { id: "cloud-snap-rotated", syncStatus: "synced" } }),
          { status: 201 },
        );
      }
      return new Response("{}", { status: 404 });
    };

    const idb = createMockIndexedDbFactory();
    const storage = createMemoryStorage();
    const localStore = createLocalPersistenceStore({ indexedDbFactory: idb.factory });
    await localStore.initialize();

    const authManager = createExtensionAuthManager({ storage, localStore, fetchFn: mockFetch });
    await authManager.connectWithToken({
      apiBaseUrl: "https://relay-backend-onmf.onrender.com",
      accessToken: "prod-token",
    });

    let deviceManagerRef: ReturnType<typeof createDeviceContinuityManager>;
    const coordinator = createPreservationCoordinator({
      browserApi: {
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
                    id: 10,
                    windowId: 1,
                    index: 0,
                    url: "https://relay-zh6r.vercel.app/",
                    title: "RELAY Dashboard",
                    active: true,
                    pinned: false,
                    status: "complete",
                    discarded: false,
                  },
                ],
              } as chrome.windows.Window,
            ];
          },
        },
      },
      storage,
      localStore,
      fetchFn: mockFetch,
      getAccessToken: () => authManager.getValidAccessToken(),
      getApiBaseUrl: () => authManager.getApiBaseUrl(),
      onDeviceRevoked: async () => {
        await deviceManagerRef.markCurrentIdentityRevoked();
      },
      onRecoverRevokedDevice: async () => {
        const res = await deviceManagerRef.ensureActiveIdentity({ recoverRevoked: true });
        return res.ok && res.sessionId
          ? { sessionId: res.sessionId, apiBaseUrl: "https://relay-backend-onmf.onrender.com" }
          : null;
      },
    });
    const syncEngine = createCloudSyncEngine({ localStore, coordinator, authManager, fetchFn: mockFetch });
    deviceManagerRef = createDeviceContinuityManager({
      storage,
      localStore,
      authManager,
      coordinator,
      syncEngine,
      fetchFn: mockFetch,
    });

    const initialBoot = await deviceManagerRef.ensureActiveIdentity({ recoverRevoked: true });
    expect(initialBoot.ok).toBe(true);
    expect(initialBoot.deviceId).toBe(oldDeviceId);
    expect(initialBoot.sessionId).toBe(oldSessionId);

    // Capturing hits 403 DEVICE_REVOKED on oldSessionId -> auto-rotates -> registers newDeviceId -> uploads to newSessionId.
    const capRes = await coordinator.triggerManualCapture();
    expect(capRes.status).toBe("cloud_preserved");
    expect(capRes.cloudOutcome).toBe("preserved");
    expect(capRes.snapshotId).toBe("cloud-snap-rotated");
    expect(uploadedToSessions).toEqual([oldSessionId, newSessionId]);

    const updatedIdentity = await deviceManagerRef.getOrCreateIdentity();
    expect(updatedIdentity.status).toBe("active");
    expect(updatedIdentity.registeredDeviceId).toBe(newDeviceId);
    expect(updatedIdentity.sessionId).toBe(newSessionId);
  });
});
