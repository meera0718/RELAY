import { describe, expect, it } from "vitest";
import { createPreservationCoordinator } from "../../features/automatic-preservation/scheduler.js";
import { createCloudSyncEngine, createExtensionAuthManager } from "../../features/cloud-sync/index.js";
import {
  createConflictResolutionService,
  detectAndRecordConflicts,
} from "../../features/conflict-resolution/index.js";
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
  };
}

describe("Stage 26: Conflict Detection, Preservation & Safe Resolution", () => {
  it("detects cross-device competing snapshots without false-flagging duplicates and preserves both versions across resolutions", async () => {
    const workspaceId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const sessionA = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
    const remoteSnapId = "12121212-1212-4121-8121-121212121212";
    const remoteConflictId = "99999999-9999-4999-8999-999999999999";

    const remoteStorageObj = {
      schemaVersion: 1 as const,
      workspaceId,
      sessionId: sessionA,
      parentSnapshotId: null,
      name: "Remote Divergence",
      description: "",
      trigger: "manual" as const,
      tabCount: 1,
      formDraftCount: 0,
      scrollPositionSaved: false,
      preservedTabs: [
        { url: "https://remote.relay.dev/tabs", title: "Remote Tab", active: true, pinned: true, windowId: "1" },
      ],
    };
    const remoteChecksum = await sha256(JSON.stringify(remoteStorageObj));
    let remoteConflictVersion = 1;
    let simulateVersionRace = false;

    const mockFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      if (url.endsWith("/api/v1/auth/me")) {
        return new Response(
          JSON.stringify({ id: "11111111-1111-4111-8111-111111111111", authenticated: true }),
          { status: 200 },
        );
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
                deviceId: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
                deviceLabel: "Remote Laptop",
                parentSnapshotId: null,
                name: "Remote Divergence",
                description: "",
                status: "available",
                syncStatus: "synced",
                trigger: "manual",
                tabCount: 1,
                formDraftCount: 0,
                scrollPositionSaved: false,
                sizeBytes: 300,
                checksumSha256: remoteChecksum,
                idempotencyKey: "remote-conflict-idem",
                createdAt: "2026-11-30T12:00:00.000Z",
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
              ...remoteStorageObj,
              snapshotId: remoteSnapId,
              sizeBytes: 300,
              checksumSha256: remoteChecksum,
              capturedAt: "2026-11-30T12:00:00.000Z",
            },
          }),
          { status: 200 },
        );
      }
      if (url.endsWith("/api/v1/sync/conflicts") && init?.method === "POST") {
        return new Response(
          JSON.stringify({
            data: { id: remoteConflictId, version: remoteConflictVersion },
            deduplicated: false,
          }),
          { status: 201 },
        );
      }
      if (url.endsWith(`/api/v1/sync/conflicts/${remoteConflictId}/resolve`)) {
        if (simulateVersionRace) {
          return new Response(JSON.stringify({ error: { code: "CONSTRAINT_VIOLATION" } }), { status: 409 });
        }
        remoteConflictVersion += 1;
        return new Response(
          JSON.stringify({ data: { id: remoteConflictId, version: remoteConflictVersion } }),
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
    await authManager.connectWithToken({ apiBaseUrl: "http://localhost:4000", accessToken: "t-c" });

    // Local device captures a divergent browser state in the same window of time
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
                    id: 77,
                    windowId: 1,
                    index: 0,
                    url: "https://local.relay.dev/editor",
                    title: "Local Editor",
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
      },
      storage,
      localStore,
      fetchFn: mockFetch,
      getAccessToken: () => authManager.getValidAccessToken(),
      nowMs: () => Date.parse("2026-11-30T12:01:00.000Z"),
    });
    const localCapture = await coordinator.triggerManualCapture();
    expect(localCapture.localSnapshotId).not.toBeNull();

    const syncEngine = createCloudSyncEngine({
      localStore,
      coordinator,
      authManager,
      fetchFn: mockFetch,
      onConflictsDetected: async ({ reconciliation, importedSnapshots }) => {
        await detectAndRecordConflicts({
          localStore,
          authManager,
          fetchFn: mockFetch,
          reconciliation,
          importedSnapshots,
          localDeviceId: "ffffffff-ffff-4fff-8fff-ffffffffffff",
          localDeviceLabel: "Desktop Local",
        });
      },
    });

    const syncReport = await syncEngine.runFullSync({
      currentDeviceId: "ffffffff-ffff-4fff-8fff-ffffffffffff",
    });
    expect(syncReport.conflictCount).toBe(1);

    const conflicts = await localStore.listConflictRecords("open");
    expect(conflicts).toHaveLength(1);
    const conflict = conflicts[0]!;
    expect(conflict.classification).toBe("concurrent_device_divergence");

    const resolver = createConflictResolutionService({
      localStore,
      authManager,
      fetchFn: mockFetch,
    });

    // Unconfirmed state-changing resolution is blocked
    const unconfirmed = await resolver.resolveConflict({
      conflictId: conflict.conflictId,
      strategy: "keep_both",
      confirmed: false,
    });
    expect(unconfirmed.ok).toBe(false);

    // Concurrent version mismatch returns CONCURRENCY_CONFLICT cleanly without corrupting state
    simulateVersionRace = true;
    const raceAttempt = await resolver.resolveConflict({
      conflictId: conflict.conflictId,
      strategy: "keep_both",
      confirmed: true,
      expectedVersion: conflict.version,
    });
    expect(raceAttempt).toMatchObject({ ok: false, code: "CONCURRENCY_CONFLICT" });
    simulateVersionRace = false;

    // Confirmed resolution succeeds and preserves BOTH local and remote snapshots
    const resolved = await resolver.resolveConflict({
      conflictId: conflict.conflictId,
      strategy: "keep_both",
      confirmed: true,
      expectedVersion: conflict.version,
    });
    expect(resolved.ok).toBe(true);
    if (resolved.ok) {
      expect(resolved.conflict.resolutionStatus).toBe("resolved");
      expect(resolved.conflict.version).toBe(2);
    }

    // Replaying identical resolution is idempotent
    const replay = await resolver.resolveConflict({
      conflictId: conflict.conflictId,
      strategy: "keep_both",
      confirmed: true,
    });
    expect(replay.ok && replay.idempotentReplay).toBe(true);

    // Conflicting resolution after already resolved fails safely
    const conflictingResolve = await resolver.resolveConflict({
      conflictId: conflict.conflictId,
      strategy: "keep_local",
      confirmed: true,
    });
    expect(conflictingResolve).toMatchObject({ ok: false, code: "CONCURRENCY_CONFLICT" });

    // Both local and remote snapshots still exist safely in IndexedDB
    expect(await localStore.getSnapshotById(conflict.localSnapshotId!)).not.toBeNull();
    expect(await localStore.getSnapshotById(conflict.remoteSnapshotId!)).not.toBeNull();
  });
});
