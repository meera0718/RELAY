import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createPreservationCoordinator,
  RELAY_PERIODIC_ALARM_NAME,
  validateAutoPreservationSettings,
  type AlarmsApiLike,
} from "../../features/automatic-preservation/index.js";

function createInMemoryStorage() {
  const map = new Map<string, unknown>();
  return {
    async get(key: string | string[]) {
      const k = Array.isArray(key) ? key[0]! : key;
      return { [k]: map.get(k) };
    },
    async set(items: Record<string, unknown>) {
      for (const [k, v] of Object.entries(items)) {
        map.set(k, structuredClone(v));
      }
    },
  };
}

function createMockAlarms(nowFn: () => number): AlarmsApiLike & {
  createdCalls: Array<{ name: string; periodInMinutes: number }>;
  clearedCalls: string[];
} {
  const alarms = new Map<
    string,
    { name: string; periodInMinutes?: number; scheduledTime: number }
  >();
  const createdCalls: Array<{ name: string; periodInMinutes: number }> = [];
  const clearedCalls: string[] = [];

  return {
    createdCalls,
    clearedCalls,
    async create(name, info) {
      const period = info.periodInMinutes ?? 0;
      createdCalls.push({ name, periodInMinutes: period });
      alarms.set(name, {
        name,
        periodInMinutes: period,
        scheduledTime: nowFn() + (info.delayInMinutes ?? period) * 60_000,
      });
    },
    async clear(name) {
      clearedCalls.push(name);
      return alarms.delete(name);
    },
    async get(name) {
      return alarms.get(name);
    },
  };
}

function makeBrowserApi(urlFn: () => string) {
  return {
    windows: {
      async getAll() {
        return [
          {
            id: 1,
            type: "normal",
            focused: true,
            state: "normal",
            tabs: [
              {
                id: 10,
                windowId: 1,
                index: 0,
                url: urlFn(),
                title: "Active Workspace",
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
    tabs: {
      async query() {
        return [];
      },
    },
  };
}

describe("Stage 19 + 20: Automatic Event & Periodic Snapshot Preservation", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("validates automatic preservation settings strictly and rejects unsafe values", () => {
    expect(
      validateAutoPreservationSettings({
        periodicEnabled: true,
        periodicIntervalMinutes: 10,
        debounceMs: 1500,
      }),
    ).toMatchObject({
      valid: true,
      settings: { periodicIntervalMinutes: 10, debounceMs: 1500 },
    });

    for (const bad of [
      { periodicIntervalMinutes: 0 },
      { periodicIntervalMinutes: 2000 },
      { debounceMs: 100 },
      { minCaptureCooldownMs: 500 },
      { maxAutoCapturesPerHour: 999 },
      { enabledEventTriggers: ["arbitrary_exec"] },
      { unknownField: true },
    ]) {
      expect(validateAutoPreservationSettings(bad).valid).toBe(false);
    }
  });

  it("creates, recreates on startup, and clears periodic alarms when toggled", async () => {
    let clock = Date.parse("2026-11-30T16:00:00.000Z");
    const storage = createInMemoryStorage();
    const alarms = createMockAlarms(() => clock);

    const coordinator = createPreservationCoordinator({
      browserApi: makeBrowserApi(() => "https://github.com/relay"),
      storage,
      alarms,
      nowMs: () => clock,
    });

    const initialState = await coordinator.initialize();
    expect(initialState.settings.periodicEnabled).toBe(true);
    expect(alarms.createdCalls).toEqual([
      { name: RELAY_PERIODIC_ALARM_NAME, periodInMinutes: 5 },
    ]);

    // Simulate updating interval to 15 minutes
    const updated = await coordinator.updateSettings({
      periodicIntervalMinutes: 15,
    });
    expect(updated.ok).toBe(true);
    expect(alarms.createdCalls.at(-1)).toEqual({
      name: RELAY_PERIODIC_ALARM_NAME,
      periodInMinutes: 15,
    });

    // Simulate disabling periodic preservation
    await coordinator.updateSettings({ periodicEnabled: false });
    expect(alarms.clearedCalls).toContain(RELAY_PERIODIC_ALARM_NAME);
    expect(await alarms.get(RELAY_PERIODIC_ALARM_NAME)).toBeUndefined();
  });

  it("debounces, coalesces rapid browser events, and deduplicates unchanged periodic/event captures", async () => {
    let clock = Date.parse("2026-11-30T16:00:00.000Z");
    let currentUrl = "https://github.com/relay/tab-1";
    const storage = createInMemoryStorage();
    const alarms = createMockAlarms(() => clock);
    let captureCount = 0;

    const baseApi = makeBrowserApi(() => currentUrl);
    const coordinator = createPreservationCoordinator({
      browserApi: {
        tabs: baseApi.tabs,
        windows: {
          async getAll() {
            captureCount += 1;
            return baseApi.windows.getAll();
          },
        },
      },
      storage,
      alarms,
      nowMs: () => clock,
    });

    await coordinator.initialize();

    // Burst of 3 rapid browser events within debounce window -> coalesced to 1 capture
    await coordinator.handleBrowserEvent("tab_created");
    await coordinator.handleBrowserEvent("tab_activated");
    await coordinator.handleBrowserEvent("tab_updated");
    await vi.advanceTimersByTimeAsync(2600);
    await vi.waitFor(async () => {
      const s = await coordinator.getState();
      expect(captureCount).toBe(1);
      expect(s.lastStateFingerprint).not.toBeNull();
    });

    // Cooldown window check (advance 25s > 15s default cooldown), unchanged URL -> periodic deduplicates!
    clock += 25_000;
    const periodicSame = await coordinator.handleAlarm(RELAY_PERIODIC_ALARM_NAME);
    expect(periodicSame?.status).toBe("duplicate_skipped");

    // Advance past cooldown & change URL -> real state change captures cleanly
    clock += 25_000;
    currentUrl = "https://github.com/relay/tab-2";
    const periodicChanged = await coordinator.handleAlarm(RELAY_PERIODIC_ALARM_NAME);
    expect(periodicChanged?.status).toBe("captured_local_only");
    expect(periodicChanged?.capture?.windows[0]!.tabs[0]!.url).toBe(currentUrl);
  });

  it("submits serialized snapshot to Stage 16 backend when online & authenticated, and handles failures honestly", async () => {
    let clock = Date.parse("2026-11-30T16:10:00.000Z");
    let currentUrl = "https://relay.dev/board-1";
    let online = true;
    let accessToken: string | null = "user-jwt-token";
    let nextFetchMode: "ok" | "unauth" | "outage" | "timeout" = "ok";

    const uploadedRequests: Array<{ url: string; auth: string | null; idem: string | null }> = [];
    const storage = createInMemoryStorage();
    const alarms = createMockAlarms(() => clock);

    const coordinator = createPreservationCoordinator({
      browserApi: makeBrowserApi(() => currentUrl),
      storage,
      alarms,
      isOnline: () => online,
      getAccessToken: async () => accessToken,
      nowMs: () => clock,
      fetchFn: async (input, init) => {
        const headers = new Headers(init?.headers);
        uploadedRequests.push({
          url: String(input),
          auth: headers.get("Authorization"),
          idem: headers.get("Idempotency-Key"),
        });
        if (nextFetchMode === "timeout") {
          const err = new Error("Aborted");
          err.name = "AbortError";
          throw err;
        }
        if (nextFetchMode === "unauth") {
          return new Response(
            JSON.stringify({ error: { code: "UNAUTHORIZED", message: "Expired" } }),
            { status: 401 },
          );
        }
        if (nextFetchMode === "outage") {
          return new Response(
            JSON.stringify({ error: { code: "STORAGE_UNAVAILABLE", message: "Outage" } }),
            { status: 503 },
          );
        }
        return new Response(
          JSON.stringify({
            data: { id: "12121212-1212-4121-8121-121212121212" },
          }),
          { status: 201 },
        );
      },
    });

    await coordinator.initialize();
    await coordinator.updateCloudTarget({
      enabled: true,
      apiBaseUrl: "http://localhost:4000",
      sessionId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
    });

    // 1. Successful cloud preservation
    const okRes = await coordinator.handleAlarm(RELAY_PERIODIC_ALARM_NAME);
    expect(okRes).toMatchObject({
      status: "cloud_preserved",
      cloudOutcome: "preserved",
      snapshotId: "12121212-1212-4121-8121-121212121212",
    });
    expect(okRes?.state.lastSuccessfulCloudSyncAt).toBe("2026-11-30T16:10:00.000Z");
    expect(uploadedRequests[0]).toMatchObject({
      url: "http://localhost:4000/api/v1/sessions/cccccccc-cccc-4ccc-8ccc-cccccccccccc/snapshots",
      auth: "Bearer user-jwt-token",
    });
    expect(uploadedRequests[0]!.idem).toMatch(/^relay-auto-/);

    // 2. Offline failure -> MUST NOT advance lastSuccessfulCloudSyncAt or falsify success
    clock += 20_000;
    currentUrl = "https://relay.dev/board-2";
    online = false;
    const offlineRes = await coordinator.handleAlarm(RELAY_PERIODIC_ALARM_NAME);
    expect(offlineRes).toMatchObject({
      status: "cloud_failed",
      cloudOutcome: "offline",
      snapshotId: null,
    });
    expect(offlineRes?.state.lastSuccessfulCloudSyncAt).toBe(
      "2026-11-30T16:10:00.000Z",
    );

    // 3. Auth expired (401)
    clock += 20_000;
    online = true;
    nextFetchMode = "unauth";
    const unauthRes = await coordinator.handleAlarm(RELAY_PERIODIC_ALARM_NAME);
    expect(unauthRes).toMatchObject({
      status: "cloud_failed",
      cloudOutcome: "unauthorized",
    });

    // 4. Storage unavailable (503) & Timeout
    clock += 20_000;
    nextFetchMode = "outage";
    const storageErr = await coordinator.handleAlarm(RELAY_PERIODIC_ALARM_NAME);
    expect(storageErr?.cloudOutcome).toBe("storage_unavailable");

    clock += 20_000;
    nextFetchMode = "timeout";
    const timeoutErr = await coordinator.handleAlarm(RELAY_PERIODIC_ALARM_NAME);
    expect(timeoutErr?.cloudOutcome).toBe("timeout");

    // 5. Missing auth token -> auth_required
    clock += 20_000;
    accessToken = null;
    const noTokenRes = await coordinator.handleAlarm(RELAY_PERIODIC_ALARM_NAME);
    expect(noTokenRes?.cloudOutcome).toBe("auth_required");

    // 6. Service worker restart recovery: fresh coordinator reads persisted settings & last sync timestamp
    const restartedCoordinator = createPreservationCoordinator({
      browserApi: makeBrowserApi(() => currentUrl),
      storage,
      alarms,
      nowMs: () => clock,
    });
    const restoredState = await restartedCoordinator.initialize();
    expect(restoredState.cloudTarget.sessionId).toBe(
      "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
    );
    expect(restoredState.lastSuccessfulCloudSyncAt).toBe(
      "2026-11-30T16:10:00.000Z",
    );
  });

  it("prevents concurrent overlapping captures and queues one trailing capture if event arrives mid-flight", async () => {
    let clock = Date.parse("2026-11-30T16:30:00.000Z");
    let currentUrl = "https://relay.dev/initial";
    let releaseFirstCapture!: () => void;
    let callNum = 0;

    const storage = createInMemoryStorage();
    const coordinator = createPreservationCoordinator({
      browserApi: {
        tabs: {
          async query() {
            return [];
          },
        },
        windows: {
          async getAll() {
            callNum += 1;
            if (callNum === 1) {
              await new Promise<void>((resolve) => {
                releaseFirstCapture = resolve;
              });
            }
            return [
              {
                id: 1,
                type: "normal",
                focused: true,
                state: "normal",
                tabs: [
                  {
                    id: 1,
                    windowId: 1,
                    index: 0,
                    url: currentUrl,
                    title: "Tab",
                    active: true,
                    pinned: false,
                  },
                ],
              },
            ] as chrome.windows.Window[];
          },
        },
      },
      storage,
      nowMs: () => clock,
    });

    await coordinator.updateSettings({
      debounceMs: 500,
      minCaptureCooldownMs: 5000,
    });

    const firstPromise = coordinator.triggerManualCapture();
    // Wait a microtask so capture #1 is actively blocked awaiting windows.getAll
    await Promise.resolve();
    await Promise.resolve();

    // Trigger event while capture #1 is in-flight
    currentUrl = "https://relay.dev/changed-mid-flight";
    await coordinator.handleBrowserEvent("tab_updated");
    expect(callNum).toBe(1); // No concurrent second capture started!

    clock += 6000;
    releaseFirstCapture();
    await firstPromise;

    await vi.advanceTimersByTimeAsync(600);
    await vi.waitFor(() => expect(callNum).toBe(2));
  });

  it("enforces maxAutoCapturesPerHour sliding rate limit protection", async () => {
    let clock = Date.parse("2026-11-30T17:00:00.000Z");
    let tabIdx = 1;
    const storage = createInMemoryStorage();
    const coordinator = createPreservationCoordinator({
      browserApi: makeBrowserApi(() => `https://relay.dev/p/${tabIdx}`),
      storage,
      nowMs: () => clock,
    });

    await coordinator.updateSettings({
      minCaptureCooldownMs: 5000,
      maxAutoCapturesPerHour: 2,
    });

    const first = await coordinator.handleAlarm(RELAY_PERIODIC_ALARM_NAME);
    expect(first?.status).toBe("captured_local_only");

    clock += 10_000;
    tabIdx = 2;
    const second = await coordinator.handleAlarm(RELAY_PERIODIC_ALARM_NAME);
    expect(second?.status).toBe("captured_local_only");

    clock += 10_000;
    tabIdx = 3;
    const capped = await coordinator.handleAlarm(RELAY_PERIODIC_ALARM_NAME);
    expect(capped?.cloudOutcome).toBe("rate_limited");

    // Advance > 1 hour -> rate limit window expires and capture resumes
    clock += 3_600_000;
    const recovered = await coordinator.handleAlarm(RELAY_PERIODIC_ALARM_NAME);
    expect(recovered?.status).toBe("captured_local_only");
    expect(recovered?.capture?.windows[0]!.tabs[0]!.url).toBe(
      "https://relay.dev/p/3",
    );
  });
});
