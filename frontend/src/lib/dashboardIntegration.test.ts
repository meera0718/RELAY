import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  computeAuthoritativeOutboxCounts,
  DEFAULT_LOCAL_TAB_HISTORY_PREFERENCES,
  deriveDashboardExtensionStripState,
  deriveDashboardUploadQueueCounts,
  deriveTabHistoryViewState,
  describeUnavailableChromeMessaging,
  fetchExtensionTabHistory,
  isValidChromeExtensionId,
  loadLocalTabHistoryPreferences,
  normalizeExtensionIdInput,
  notifyExtensionRemoteUpdate,
  probeRelayExtension,
  reconcileCaptureActivitiesWithSnapshots,
  resolveDashboardLastSyncError,
  resolveDashboardNetworkStatusLabel,
  resolveDashboardRemoteSnapshotCount,
  resolveDashboardSavedSnapshotCount,
  resolveHeroPresentation,
  saveLocalTabHistoryPreferences,
  validateChromeExtensionId,
} from "./extensionBridge";
import {
  createRelayApiClient,
  RelayApiError,
  sanitizeSnapshotTabsForInspection,
} from "./relayApi";
import {
  clearStoredAuthSession,
  getConfiguredExtensionId,
  getDefaultApiBaseUrl,
  isAuthSessionExpired,
  loadStoredAuthSession,
  LOCAL_DEV_API_BASE_URL,
  PRODUCTION_API_BASE_URL,
  PRODUCTION_DASHBOARD_ORIGIN,
  PRODUCTION_EXTENSION_ID,
  refreshStoredAuthSession,
  RelayAuthTransientError,
  resetPasswordWithRelayBackend,
  resolveFrontendApiBaseUrl,
  saveStoredAuthSession,
  setConfiguredExtensionId,
  signInWithRelayBackend,
  signOutWithRelayBackend,
  signUpWithRelayBackend,
  type RelayLiveAuthSession,
} from "./relayAuth";
import {
  buildLiveRecoveryIntelligence,
  compareBackendSnapshots,
} from "./timeTravelAdapter";
import {
  getToastDurationMs,
  resolveRestoreSnapshotRequest,
  resolveTimeTravelCheckpointSelection,
} from "./timeTravelRestore";
import {
  computePollDelayMs,
  haveSameSerializedState,
  resolveActiveConflictId,
  resolveSelectedSnapshotId,
  subscribeToRelayRealtime,
  type LiveConnectionState,
  type RealtimeTransportMode,
} from "./relayRealtime";

describe("Stage 29: Real Dashboard Integration (Auth, API, Extension Bridge, Time Travel & Recovery Intelligence)", () => {
  it("authenticates against backend /sign-in cleanly, handles 401 refresh, offline errors, and real API operations", async () => {
    const signInFail = await signInWithRelayBackend({
      apiBaseUrl: "http://localhost:4000",
      email: "bad@relay.dev",
      password: "wrong",
      rememberSession: false,
      fetchFn: async () =>
        new Response(JSON.stringify({ error: { message: "Invalid credentials" } }), {
          status: 401,
        }),
    });
    assert.equal(signInFail.ok, false);

    let session: RelayLiveAuthSession | null = {
      accessToken: "expired-access",
      refreshToken: "refresh-1",
      expiresAt: new Date(Date.now() - 60_000).toISOString(),
      apiBaseUrl: "http://localhost:4000",
      user: { id: "u-1", email: "op@relay.dev" },
    };
    assert.equal(isAuthSessionExpired(session), true);

    const mockFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      if (url.endsWith("/api/v1/auth/refresh")) {
        return new Response(
          JSON.stringify({
            accessToken: "fresh-access",
            refreshToken: "refresh-2",
            expiresAt: new Date(Date.now() + 3600_000).toISOString(),
            user: { id: "u-1", email: "op@relay.dev" },
          }),
          { status: 200 },
        );
      }
      const auth = (init?.headers as Record<string, string>)?.Authorization ?? "";
      if (auth !== "Bearer fresh-access") {
        return new Response(null, { status: 401 });
      }
      if (url.includes("/api/v1/workspaces")) {
        return new Response(
          JSON.stringify({
            data: [
              {
                id: "ws-1",
                name: "Live Ops",
                slug: "live-ops",
                description: "",
                initials: "LO",
                accentToken: "accent",
                environment: "Production",
                createdAt: "2026-11-30T10:00:00.000Z",
                updatedAt: "2026-11-30T10:00:00.000Z",
              },
            ],
          }),
          { status: 200 },
        );
      }
      if (url.endsWith("/api/v1/devices")) {
        return new Response(JSON.stringify({ data: [] }), { status: 200 });
      }
      return new Response(null, { status: 404 });
    };

    const api = createRelayApiClient({
      getSession: () => session,
      onSessionUpdated: (next) => {
        session = next;
      },
      fetchFn: mockFetch,
    });

    const workspaces = await api.listWorkspaces();
    assert.equal(workspaces.length, 1);
    assert.equal(workspaces[0]?.name, "Live Ops");
    assert.equal(session?.accessToken, "fresh-access");

    const offlineApi = createRelayApiClient({
      getSession: () => session,
      fetchFn: async () => {
        throw new TypeError("Failed to fetch");
      },
    });
    await assert.rejects(offlineApi.listDevices(), (err: unknown) => err instanceof RelayApiError && err.isOffline);

    const unauthApi = createRelayApiClient({ getSession: () => null });
    await assert.rejects(
      unauthApi.listWorkspaces(),
      (err: unknown) => err instanceof RelayApiError && err.isUnauthorized && err.status === 401,
    );

    saveStoredAuthSession(session!, false);
    clearStoredAuthSession();
  });

  it("bridges safely to Chrome externally_connectable API and handles unavailable extension honestly", async () => {
    const missingId = await probeRelayExtension("");
    assert.equal(missingId.connected, false);
    if (!missingId.connected) {
      assert.equal(missingId.reason, "missing_extension_id");
    }

    const noChrome = await probeRelayExtension("ext-123", {});
    assert.equal(noChrome.connected, false);
    if (!noChrome.connected) {
      assert.equal(noChrome.reason, "not_chrome_browser");
    }

    const connected = await probeRelayExtension("ext-123", {
      runtime: {
        sendMessage(_id, msg, cb) {
          assert.deepEqual(msg, { protocolVersion: 1, type: "relay:get-status" });
          cb({
            ok: true,
            data: {
              connectionState: "cloud_target_configured",
              cloudSyncEnabled: true,
              extensionVersion: "0.1.0",
              lastCaptureAt: "2026-11-30T12:00:00.000Z",
              lastCapturedTabCount: 5,
              lastOmittedTabCount: 0,
              lastRedactedUrlCount: 0,
              storageUsage: {
                available: true,
                snapshotCount: 3,
                totalBytes: 1024,
                health: "healthy",
                pendingUploadCount: 0,
                failedOrPausedQueueCount: 0,
              },
              outbox: {
                pendingCount: 0,
                retryScheduledCount: 0,
                authPausedCount: 0,
                deadLetterCount: 0,
              },
              sync: {
                lastSyncAt: "2026-11-30T12:01:00.000Z",
                lastSyncStatus: "synced",
                lastSyncMessage: "Up to date",
              },
              lastInterruptionClassification: "normal_startup",
            },
          });
        },
      },
    });
    assert.equal(connected.connected, true);
    if (connected.connected) {
      assert.equal(connected.telemetry.storageUsage.snapshotCount, 3);
      assert.deepEqual(
        computeAuthoritativeOutboxCounts(connected.telemetry.outbox),
        {
          activePendingCount: 0,
          pausedOrFailedCount: 0,
          totalActionableCount: 0,
          completedCount: 0,
        },
      );
    }
    assert.deepEqual(
      computeAuthoritativeOutboxCounts({
        pendingCount: 1,
        retryScheduledCount: 2,
        inFlightCount: 1,
        authPausedCount: 1,
        deadLetterCount: 1,
        completedCount: 4,
      }),
      {
        activePendingCount: 4,
        pausedOrFailedCount: 2,
        totalActionableCount: 6,
        completedCount: 4,
      },
    );

    assert.equal(
      resolveDashboardRemoteSnapshotCount({
        isLiveMode: true,
        liveWorkspaceSnapshotCount: 3,
        extensionRemoteSnapshotCount: 0,
      }),
      3,
    );
    assert.equal(
      resolveDashboardRemoteSnapshotCount({
        isLiveMode: true,
        liveWorkspaceSnapshotCount: 0,
        extensionRemoteSnapshotCount: 2,
      }),
      2,
    );
    assert.equal(
      resolveDashboardRemoteSnapshotCount({
        isLiveMode: false,
        liveWorkspaceSnapshotCount: 12,
        extensionRemoteSnapshotCount: 4,
      }),
      4,
    );
    assert.equal(
      resolveDashboardRemoteSnapshotCount({
        isLiveMode: false,
        liveWorkspaceSnapshotCount: 12,
        extensionRemoteSnapshotCount: undefined,
      }),
      0,
    );
  });

  it("computes real Stage 27 comparison diffs and Stage 28 recovery intelligence from live backend snapshot DTOs", async () => {
    const diff = compareBackendSnapshots(
      {
        snapshotId: "snap-1",
        workspaceId: "ws-1",
        sessionId: "sess-1",
        parentSnapshotId: null,
        name: "Older",
        description: "",
        trigger: "manual",
        tabCount: 1,
        formDraftCount: 0,
        scrollPositionSaved: false,
        sizeBytes: 100,
        checksumSha256: "a".repeat(64),
        capturedAt: "2026-11-30T10:00:00.000Z",
        preservedTabs: [
          { url: "https://relay.dev/docs", title: "Docs", active: true, pinned: false, windowId: "1" },
        ],
      },
      {
        snapshotId: "snap-2",
        workspaceId: "ws-1",
        sessionId: "sess-1",
        parentSnapshotId: "snap-1",
        name: "Newer",
        description: "",
        trigger: "manual",
        tabCount: 2,
        formDraftCount: 0,
        scrollPositionSaved: false,
        sizeBytes: 180,
        checksumSha256: "b".repeat(64),
        capturedAt: "2026-11-30T10:15:00.000Z",
        preservedTabs: [
          { url: "https://relay.dev/docs", title: "Docs", active: false, pinned: true, windowId: "1" },
          { url: "https://github.com/relay", title: "GitHub", active: true, pinned: false, windowId: "1" },
        ],
      },
    );

    assert.equal(diff.lineageRelation, "direct_parent");
    assert.equal(diff.addedTabs.length, 1);
    assert.equal(diff.pinnedTabChanges.length, 1);

    const intel = await buildLiveRecoveryIntelligence({
      snapshotItems: [
        {
          id: "snap-2",
          workspaceId: "ws-1",
          sessionId: "sess-1",
          userId: "u-1",
          deviceId: "dev-1",
          deviceLabel: "Laptop",
          parentSnapshotId: "snap-1",
          name: "Newer",
          description: "",
          status: "available",
          syncStatus: "synced",
          trigger: "manual",
          tabCount: 2,
          formDraftCount: 0,
          scrollPositionSaved: false,
          sizeBytes: 180,
          checksumSha256: "b".repeat(64),
          idempotencyKey: "idem-2",
          createdAt: "2026-11-30T10:15:00.000Z",
        },
      ],
      downloadedPayloads: new Map(),
      conflicts: [],
      targetSessionId: "sess-1",
    });

    assert.equal(intel.recommendedCandidate?.candidateId, "snap-2");
    assert.equal(intel.recommendedCandidate?.readinessState, "remote_download_required");

    const signUpEmailConfirm = await signUpWithRelayBackend({
      apiBaseUrl: "http://localhost:4000",
      email: "user_4@gmail.com",
      password: "user-entered-only-in-test",
      rememberSession: false,
      fetchFn: async () =>
        new Response(
          JSON.stringify({
            requiresEmailConfirmation: true,
            accessToken: null,
            refreshToken: null,
            user: { id: "u-4", email: "user_4@gmail.com" },
            message: "Check your email to confirm your account.",
          }),
          { status: 202 },
        ),
    });
    assert.equal(signUpEmailConfirm.ok, true);
    if (signUpEmailConfirm.ok) {
      assert.equal(signUpEmailConfirm.requiresEmailConfirmation, true);
    }

    const resetRes = await resetPasswordWithRelayBackend({
      apiBaseUrl: "http://localhost:4000",
      email: "user_4@gmail.com",
      fetchFn: async () =>
        new Response(JSON.stringify({ ok: true, message: "Reset link sent." }), { status: 200 }),
    });
    assert.equal(resetRes.ok, true);

    const savedPrefs = loadLocalTabHistoryPreferences();
    assert.deepEqual(savedPrefs, DEFAULT_LOCAL_TAB_HISTORY_PREFERENCES);
    saveLocalTabHistoryPreferences({
      tabHistoryEnabled: true,
      tabHistoryRetentionDays: 90,
      excludedDomains: ["mail.google.com"],
      syncTabHistoryToCloud: false,
      offlineAutoQueueEnabled: true,
    });

    const connectedTelemetry = await probeRelayExtension("abcdefabcdefabcdefabcdefabcdefab", {
      runtime: {
        sendMessage: (_id, _msg, cb) =>
          cb({
            ok: true,
            data: {
              connectionState: "foundation_local_only",
              cloudSyncEnabled: false,
              extensionVersion: "0.1.0",
              lastCaptureAt: "2026-12-01T10:00:00.000Z",
              lastCapturedTabCount: 4,
              lastOmittedTabCount: 3,
              lastRedactedUrlCount: 1,
              networkSyncStatus: {
                state: "offline_local",
                label: "Offline — saving locally",
                detail: "Local preservation active",
                online: false,
              },
              tabHistory: {
                enabled: true,
                totalOpenings: 5,
                uniquePages: 3,
                currentSessionId: "bsess-1",
                topWebsite: { domain: "github.com", siteLabel: "GitHub", openCount: 3 },
                websites: [],
                pages: [],
                sessionStats: [],
                recentActivity: [],
              },
              storageUsage: {
                available: true,
                snapshotCount: 2,
                totalBytes: 2048,
                health: "healthy",
                pendingUploadCount: 1,
                failedOrPausedQueueCount: 0,
              },
              outbox: {
                pendingCount: 1,
                retryScheduledCount: 0,
                authPausedCount: 0,
                deadLetterCount: 0,
              },
              sync: {
                lastSyncAt: null,
                lastSyncStatus: "offline",
                lastSyncMessage: "Offline",
              },
              lastInterruptionClassification: null,
            },
          }),
      },
    });
    assert.equal(connectedTelemetry.connected, true);
    if (connectedTelemetry.connected) {
      assert.equal(connectedTelemetry.telemetry.tabHistory?.topWebsite?.siteLabel, "GitHub");
      assert.equal(connectedTelemetry.telemetry.networkSyncStatus?.state, "offline_local");
    }
  });

  it("prevents overlapping polling ticks, applies bounded backoff on failures, and stabilizes WS fallback indicator", async () => {
    let inFlight = 0;
    let maxInFlight = 0;
    let calls = 0;
    let shouldFail = false;
    const pollGate: { resolve: (() => void) | null } = { resolve: null };
    const states: Array<{ state: LiveConnectionState; transport: RealtimeTransportMode }> = [];

    const unsubscribe = subscribeToRelayRealtime({
      accessToken: "tok",
      userId: "u-1",
      workspaceId: "ws-1",
      pollIntervalMs: 25,
      maxBackoffMs: 100,
      publicConfigOverride: null,
      isOnline: () => true,
      isDocumentVisible: () => true,
      onStateChange: (state, transport) => {
        states.push({ state, transport });
      },
      onChange: async () => {
        calls += 1;
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        try {
          if (calls === 1) {
            await new Promise<void>((resolve) => {
              pollGate.resolve = resolve;
            });
          }
          return !shouldFail;
        } finally {
          inFlight -= 1;
        }
      },
    });

    // Wait longer than pollIntervalMs while first poll is still in flight -> no overlap allowed.
    await new Promise((r) => setTimeout(r, 70));
    assert.equal(calls, 1);
    assert.equal(maxInFlight, 1);

    pollGate.resolve?.();
    await new Promise((r) => setTimeout(r, 45));
    assert.ok(calls >= 2, "next poll should run after first completes");
    assert.equal(maxInFlight, 1);

    // Failures should transition stably to RECONNECTING and back off instead of tight looping.
    shouldFail = true;
    const callsBeforeFail = calls;
    await new Promise((r) => setTimeout(r, 90));
    assert.ok(calls - callsBeforeFail <= 2);
    assert.equal(states.some((s) => s.state === "RECONNECTING" && s.transport === "polling_fallback"), true);

    unsubscribe();
    const callsAfterDispose = calls;
    await new Promise((r) => setTimeout(r, 60));
    assert.equal(calls, callsAfterDispose);

    // Bounded exponential backoff calculation
    assert.equal(computePollDelayMs(15_000, 0, 120_000), 15_000);
    assert.equal(computePollDelayMs(15_000, 1, 120_000), 30_000);
    assert.equal(computePollDelayMs(15_000, 2, 120_000), 60_000);
    assert.equal(computePollDelayMs(15_000, 3, 120_000), 120_000);
    assert.equal(computePollDelayMs(15_000, 8, 120_000), 120_000);
  });

  it("ignores noisy WS channel errors once polling fallback is active and debounces rapid realtime events", async () => {
    const states: Array<{ state: LiveConnectionState; transport: RealtimeTransportMode }> = [];
    const changedTables: string[] = [];
    const wsHolder: { onStatus: ((status: string) => void) | null } = { onStatus: null };
    const tableHandlers = new Map<string, () => void>();
    let removedChannel = false;

    const fakeClient = {
      realtime: { setAuth: async () => {} },
      channel: () => {
        const ch = {
          on: (_type: string, filter: { table: string }, cb: () => void) => {
            tableHandlers.set(filter.table, cb);
            return ch;
          },
          subscribe: (cb: (status: string) => void) => {
            wsHolder.onStatus = cb;
            return ch;
          },
        };
        return ch;
      },
      removeChannel: async () => {
        removedChannel = true;
      },
    };

    const unsubscribe = subscribeToRelayRealtime({
      accessToken: "tok",
      userId: "u-1",
      workspaceId: "ws-1",
      pollIntervalMs: 30,
      publicConfigOverride: { url: "https://example.supabase.co", anonKey: "anon" },
      createRealtimeClient: () => fakeClient as never,
      isOnline: () => true,
      isDocumentVisible: () => true,
      onChange: (table) => {
        changedTables.push(table);
      },
      onStateChange: (state, transport) => {
        states.push({ state, transport });
      },
    });

    assert.deepEqual(states, [{ state: "CONNECTING", transport: "supabase_ws" }]);

    // WS times out -> transitions to polling fallback, then noisy repeated CHANNEL_ERROR does not reset indicator.
    wsHolder.onStatus?.("TIMED_OUT");
    wsHolder.onStatus?.("CHANNEL_ERROR");
    wsHolder.onStatus?.("TIMED_OUT");
    assert.deepEqual(states, [
      { state: "CONNECTING", transport: "supabase_ws" },
      { state: "RECONNECTING", transport: "polling_fallback" },
    ]);

    // First successful poll stabilizes state to LIVE (polling_fallback); subsequent polls stay LIVE without re-emitting.
    await new Promise((r) => setTimeout(r, 85));
    assert.deepEqual(states, [
      { state: "CONNECTING", transport: "supabase_ws" },
      { state: "RECONNECTING", transport: "polling_fallback" },
      { state: "LIVE", transport: "polling_fallback" },
    ]);

    // Another noisy WS error while polling is healthy does NOT flash RECONNECTING or CONNECTING.
    wsHolder.onStatus?.("CHANNEL_ERROR");
    assert.equal(states.length, 3);

    // Rapid postgres_changes burst collapses into one debounced refresh.
    tableHandlers.get("snapshots")?.();
    tableHandlers.get("sessions")?.();
    tableHandlers.get("recovery_points")?.();
    await new Promise((r) => setTimeout(r, 290));
    assert.equal(changedTables.includes("recovery_points"), true);
    assert.equal(changedTables.includes("sessions"), false);

    unsubscribe();
    assert.equal(removedChannel, true);
  });

  it("preserves auth session across transient refresh failures and preserves UI selection across background data updates", async () => {
    let session: RelayLiveAuthSession | null = {
      accessToken: "expired-access",
      refreshToken: "refresh-1",
      expiresAt: new Date(Date.now() - 60_000).toISOString(),
      apiBaseUrl: "http://localhost:4000",
      user: { id: "u-1", email: "op@relay.dev" },
    };
    let clearedUpdates = 0;

    const transientApi = createRelayApiClient({
      getSession: () => session,
      onSessionUpdated: (next) => {
        if (!next) clearedUpdates += 1;
        session = next;
      },
      fetchFn: async () => {
        throw new TypeError("Network timeout");
      },
    });

    await assert.rejects(
      transientApi.listWorkspaces(),
      (err: unknown) => err instanceof RelayApiError && err.isOffline,
    );
    assert.equal(clearedUpdates, 0);
    assert.notEqual(session, null);

    // State equality avoids resetting child state when background poll returns identical data.
    const snapA = [{ id: "snap-2" }, { id: "snap-1" }];
    const snapACopy = [{ id: "snap-2" }, { id: "snap-1" }];
    const snapB = [{ id: "snap-3" }, { id: "snap-2" }, { id: "snap-1" }];
    assert.equal(haveSameSerializedState(snapA, snapACopy), true);
    assert.equal(haveSameSerializedState(snapA, snapB), false);

    // Selected snapshot checkpoint stays pinned by ID when a newer snapshot arrives at index 0.
    assert.equal(resolveSelectedSnapshotId(snapB, "snap-1"), "snap-1");
    assert.equal(resolveSelectedSnapshotId(snapB, "missing"), "snap-3");

    // Selected conflict stays active across background refresh until resolved/removed.
    assert.equal(resolveActiveConflictId([{ id: "c-1" }, { id: "c-2" }], "c-2"), "c-2");
    assert.equal(resolveActiveConflictId([{ id: "c-1" }], "c-2"), null);
  });

  it("validates Extension IDs, persists them safely, handles timeout/profile errors, fetches relay:get-tab-history, and derives all 10 TabHistory states without fake zeros", async () => {
    const validId = "dbhepchdaadchcnokaogjalfgfoaknop";
    assert.equal(isValidChromeExtensionId(validId), true);
    assert.equal(normalizeExtensionIdInput("  DBHEPCHDAADCHCNOKAOGJALFGFOAKNOP "), validId);
    assert.equal(isValidChromeExtensionId("invalid-id-123"), false);
    assert.equal(validateChromeExtensionId("").valid, false);
    const invalidCheck = validateChromeExtensionId("xyz");
    assert.equal(invalidCheck.valid, false);
    if (!invalidCheck.valid) {
      assert.equal(invalidCheck.reason, "invalid_extension_id");
    }

    // Verify extension ID localStorage persistence & env fallback cleanly in mocked window.
    const origWindow = globalThis.window;
    const lsMap = new Map<string, string>();
    Object.defineProperty(globalThis, "window", {
      configurable: true,
      value: {
        localStorage: {
          getItem: (k: string) => lsMap.get(k) ?? null,
          setItem: (k: string, v: string) => { lsMap.set(k, v); },
          removeItem: (k: string) => { lsMap.delete(k); },
        },
      },
    });
    try {
      setConfiguredExtensionId(validId);
      assert.equal(getConfiguredExtensionId(), validId);
      setConfiguredExtensionId("");
      assert.equal(getConfiguredExtensionId(), "");
    } finally {
      Object.defineProperty(globalThis, "window", {
        configurable: true,
        value: origWindow,
      });
    }

    // Strict probe catches invalid IDs before invoking Chrome runtime.
    const invalidProbe = await probeRelayExtension("not-a-chrome-id", { strictIdFormat: true });
    assert.equal(invalidProbe.connected, false);
    if (!invalidProbe.connected) {
      assert.equal(invalidProbe.reason, "invalid_extension_id");
    }

    // Chrome runtime Receiving end does not exist -> "not_installed" (profile mismatch / disabled).
    const mockRuntimeWithError = (errMsg: string) => {
      const rt: {
        lastError?: { message?: string };
        sendMessage: (_id: string, _msg: unknown, cb: (res: unknown) => void) => void;
      } = {
        sendMessage(_id, _msg, cb) {
          rt.lastError = { message: errMsg };
          cb(undefined);
        },
      };
      return { runtime: rt };
    };

    const notInstalled = await probeRelayExtension(validId, {
      strictIdFormat: true,
      runtimeSource: mockRuntimeWithError("Could not establish connection. Receiving end does not exist."),
    });
    assert.equal(notInstalled.connected, false);
    if (!notInstalled.connected) {
      assert.equal(notInstalled.reason, "not_installed");
    }

    const permDenied = await probeRelayExtension(validId, {
      strictIdFormat: true,
      runtimeSource: mockRuntimeWithError("Sender origin not allowed by externally_connectable"),
    });
    assert.equal(permDenied.connected, false);
    if (!permDenied.connected) {
      assert.equal(permDenied.reason, "permission_denied");
    }

    const offlineFail = await probeRelayExtension(validId, {
      strictIdFormat: true,
      isOnline: false,
      runtimeSource: mockRuntimeWithError("Service worker transport failure"),
    });
    assert.equal(offlineFail.connected, false);
    if (!offlineFail.connected) {
      assert.equal(offlineFail.reason, "offline");
    }

    // Timeout prevents infinite in-flight hang if service worker never invokes callback.
    const timedOut = await probeRelayExtension(validId, {
      strictIdFormat: true,
      timeoutMs: 25,
      runtimeSource: {
        runtime: {
          sendMessage() {
            // Intentionally never invoke callback.
          },
        },
      },
    });
    assert.equal(timedOut.connected, false);
    if (!timedOut.connected) {
      assert.equal(timedOut.reason, "timeout");
    }

    // Full probe retrieves relay:get-status + relay:get-tab-history directly.
    const sampleHistory = {
      enabled: true,
      totalOpenings: 5,
      uniquePages: 2,
      currentSessionId: "bsess-1",
      topWebsite: { domain: "github.com", siteLabel: "GitHub", openCount: 4 },
      websites: [
        {
          domain: "github.com",
          siteLabel: "GitHub",
          openCount: 4,
          uniquePageCount: 1,
          sessionCount: 1,
          firstOpenedAt: "2026-12-02T09:00:00.000Z",
          lastOpenedAt: "2026-12-02T09:10:00.000Z",
        },
      ],
      pages: [
        {
          normalizedUrl: "https://github.com/org/relay",
          domain: "github.com",
          siteLabel: "GitHub",
          title: "RELAY Repo",
          openCount: 4,
          firstOpenedAt: "2026-12-02T09:00:00.000Z",
          lastOpenedAt: "2026-12-02T09:10:00.000Z",
          sessionCount: 1,
          lastSessionId: "bsess-1",
        },
      ],
      sessionStats: [],
      recentActivity: [
        {
          eventId: "ev-1",
          normalizedUrl: "https://github.com/org/relay",
          domain: "github.com",
          siteLabel: "GitHub",
          title: "RELAY Repo",
          source: "created" as const,
          browserSessionId: "bsess-1",
          openedAt: "2026-12-02T09:10:00.000Z",
        },
      ],
    };

    const fullBridge = await probeRelayExtension(validId, {
      strictIdFormat: true,
      includeTabHistory: true,
      runtimeSource: {
        runtime: {
          sendMessage(_id, msg, cb) {
            const payload = msg as { type?: string };
            if (payload.type === "relay:get-status") {
              cb({
                ok: true,
                data: {
                  connectionState: "foundation_local_only",
                  cloudSyncEnabled: false,
                  extensionVersion: "0.1.0",
                  lastCaptureAt: null,
                  lastCapturedTabCount: 0,
                  lastOmittedTabCount: 0,
                  lastRedactedUrlCount: 0,
                  storageUsage: {
                    available: true,
                    snapshotCount: 1,
                    totalBytes: 512,
                    health: "healthy",
                    pendingUploadCount: 0,
                    failedOrPausedQueueCount: 0,
                  },
                  outbox: {
                    pendingCount: 0,
                    retryScheduledCount: 0,
                    authPausedCount: 0,
                    deadLetterCount: 0,
                  },
                  sync: { lastSyncAt: null, lastSyncStatus: "idle", lastSyncMessage: "" },
                  lastInterruptionClassification: null,
                },
              });
              return;
            }
            if (payload.type === "relay:get-tab-history") {
              cb({ ok: true, data: sampleHistory });
              return;
            }
            cb({ ok: false, error: { message: "Unexpected message" } });
          },
        },
      },
    });
    assert.equal(fullBridge.connected, true);
    if (fullBridge.connected) {
      assert.equal(fullBridge.tabHistory?.totalOpenings, 5);
      assert.equal(fullBridge.tabHistoryError, null);
    }

    // Protocol error on relay:get-tab-history surfaces explicit error without faking 0 counts.
    const dataErrorRes = await fetchExtensionTabHistory(validId, {
      strictIdFormat: true,
      runtimeSource: {
        runtime: {
          sendMessage(_id, _msg, cb) {
            cb({ ok: false, error: { code: "INTERNAL_ERROR", message: "IndexedDB unavailable" } });
          },
        },
      },
    });
    assert.equal(dataErrorRes.ok, false);
    if (!dataErrorRes.ok) {
      assert.equal(dataErrorRes.reason, "protocol_error");
    }

    // Verify all 10 TabHistoryView states & ensure zero fake verified counts when disconnected/failed.
    const sNotConfigured = deriveTabHistoryViewState({
      extensionId: "",
      extensionBridge: null,
      trackingEnabled: true,
    });
    assert.equal(sNotConfigured.state, "not_configured");
    assert.equal(sNotConfigured.hasVerifiedSummary, false);

    const sNotInstalled = deriveTabHistoryViewState({
      extensionId: validId,
      extensionBridge: notInstalled,
      trackingEnabled: true,
    });
    assert.equal(sNotInstalled.state, "not_installed");
    assert.equal(sNotInstalled.hasVerifiedSummary, false);

    const sUnavailable = deriveTabHistoryViewState({
      extensionId: validId,
      extensionBridge: { connected: false, reason: "unreachable", message: "SW asleep" },
      trackingEnabled: true,
    });
    assert.equal(sUnavailable.state, "unavailable");
    assert.equal(sUnavailable.hasVerifiedSummary, false);

    const sPermDenied = deriveTabHistoryViewState({
      extensionId: validId,
      extensionBridge: permDenied,
      trackingEnabled: true,
    });
    assert.equal(sPermDenied.state, "permission_denied");
    assert.equal(sPermDenied.hasVerifiedSummary, false);

    const sTesting = deriveTabHistoryViewState({
      extensionId: validId,
      extensionBridge: null,
      isTesting: true,
      trackingEnabled: true,
    });
    assert.equal(sTesting.state, "testing");
    assert.equal(sTesting.hasVerifiedSummary, false);

    const sOffline = deriveTabHistoryViewState({
      extensionId: validId,
      extensionBridge: offlineFail,
      isOnline: false,
      trackingEnabled: true,
    });
    assert.equal(sOffline.state, "offline");
    assert.equal(sOffline.hasVerifiedSummary, false);

    const sTimeout = deriveTabHistoryViewState({
      extensionId: validId,
      extensionBridge: timedOut,
      trackingEnabled: true,
    });
    assert.equal(sTimeout.state, "timeout");
    assert.equal(sTimeout.hasVerifiedSummary, false);

    const sDataError = deriveTabHistoryViewState({
      extensionId: validId,
      extensionBridge: fullBridge.connected
        ? { ...fullBridge, tabHistory: null, tabHistoryError: "IndexedDB unavailable" }
        : fullBridge,
      trackingEnabled: true,
    });
    assert.equal(sDataError.state, "data_error");
    assert.equal(sDataError.hasVerifiedSummary, false);

    const sConnectedEmpty = deriveTabHistoryViewState({
      extensionId: validId,
      extensionBridge: fullBridge.connected
        ? {
            ...fullBridge,
            tabHistory: {
              ...sampleHistory,
              totalOpenings: 0,
              uniquePages: 0,
              topWebsite: null,
              websites: [],
              pages: [],
              recentActivity: [],
            },
          }
        : fullBridge,
      trackingEnabled: true,
    });
    assert.equal(sConnectedEmpty.state, "connected_empty");
    assert.equal(sConnectedEmpty.hasVerifiedSummary, true);
    assert.equal(sConnectedEmpty.summary?.totalOpenings, 0);

    const sConnectedPopulated = deriveTabHistoryViewState({
      extensionId: validId,
      extensionBridge: fullBridge,
      isOnline: false, // Even offline, verified connected local IndexedDB stats render!
      trackingEnabled: true,
    });
    assert.equal(sConnectedPopulated.state, "connected_populated");
    assert.equal(sConnectedPopulated.hasVerifiedSummary, true);
    assert.equal(sConnectedPopulated.summary?.totalOpenings, 5);

    // Unavailable Chrome external messaging diagnostics recognize both Vercel and localhost:3000 while flagging 127.0.0.1 origin, Edge browser, and Chrome reload/profile/Incognito.
    const wrongOriginMsg = describeUnavailableChromeMessaging({
      origin: "http://127.0.0.1:3000",
      userAgent: "Chrome/132.0.0.0",
      hasWindowChrome: true,
    });
    assert.match(wrongOriginMsg, /http:\/\/127\.0\.0\.1:3000/);
    assert.match(wrongOriginMsg, /https:\/\/relay-zh6r\.vercel\.app/);
    assert.match(wrongOriginMsg, /http:\/\/localhost:3000/);

    const vercelChromeMsg = describeUnavailableChromeMessaging({
      origin: "https://relay-zh6r.vercel.app",
      userAgent: "Mozilla/5.0 Chrome/132.0.0.0 Safari/537.36",
      hasWindowChrome: true,
    });
    assert.doesNotMatch(vercelChromeMsg, /only authorizes/);
    assert.match(vercelChromeMsg, /chrome:\/\/extensions/i);

    const edgeMsg = describeUnavailableChromeMessaging({
      origin: "http://localhost:3000",
      userAgent: "Mozilla/5.0 Chrome/132.0.0.0 Edg/132.0.0.0",
      hasWindowChrome: true,
    });
    assert.match(edgeMsg, /Microsoft Edge/i);

    const reloadOrProfileProbe = await probeRelayExtension(validId, {
      strictIdFormat: true,
      environmentHint: {
        origin: "http://localhost:3000",
        userAgent: "Mozilla/5.0 Chrome/132.0.0.0 Safari/537.36",
        hasWindowChrome: true,
      },
      runtimeSource: {},
    });
    assert.equal(reloadOrProfileProbe.connected, false);
    if (!reloadOrProfileProbe.connected) {
      assert.equal(reloadOrProfileProbe.reason, "not_chrome_browser");
      assert.match(reloadOrProfileProbe.message, /chrome:\/\/extensions/i);
      assert.match(reloadOrProfileProbe.message, /Incognito/i);
    }
  });

  it("handles Live vs Demo Time Travel restore, missing/expired snapshots, stale checkpoint explanations, repeated clicks, and toast duration honestly", () => {
    const sampleSnaps = [
      {
        id: "snap-new",
        workspaceId: "ws-1",
        sessionId: "sess-1",
        name: "Latest Checkpoint",
        description: "",
        deviceLabel: "Work Laptop",
        browserLabel: "Chrome",
        createdAt: "2026-12-02T12:00:00.000Z",
        trigger: "manual" as const,
        tabCount: 4,
        formDraftCount: 0,
        scrollPositionSaved: false,
        sizeBytes: 1024,
        checksum: "abc",
        status: "available" as const,
        syncStatus: "synced" as const,
        preservedTabs: [],
      },
      {
        id: "snap-expired",
        workspaceId: "ws-1",
        sessionId: "sess-1",
        name: "Expired Checkpoint",
        description: "",
        deviceLabel: "Work Laptop",
        browserLabel: "Chrome",
        createdAt: "2026-12-01T12:00:00.000Z",
        trigger: "auto" as const,
        tabCount: 2,
        formDraftCount: 0,
        scrollPositionSaved: false,
        sizeBytes: 512,
        checksum: "def",
        status: "expired" as const,
        syncStatus: "synced" as const,
        preservedTabs: [],
      },
    ];

    // Live Mode never pretends browser tabs were restored from web origin.
    const liveRes = resolveRestoreSnapshotRequest({
      snapshotId: "snap-new",
      snapshots: sampleSnaps,
      isLiveMode: true,
      isRestoring: false,
    });
    assert.equal(liveRes.ok, true);
    if (liveRes.ok) {
      assert.equal(liveRes.mode, "live_extension_required");
      assert.match(liveRes.message, /RELAY Chrome Extension/i);
    }

    // Demo Mode explicitly indicates local demo state update only.
    const demoRes = resolveRestoreSnapshotRequest({
      snapshotId: "snap-new",
      snapshots: sampleSnaps,
      isLiveMode: false,
      isRestoring: false,
    });
    assert.equal(demoRes.ok, true);
    if (demoRes.ok) {
      assert.equal(demoRes.mode, "demo_simulated");
      assert.match(demoRes.message, /no live Chrome tabs/i);
    }

    // Missing or expired snapshot fails cleanly.
    const missingRes = resolveRestoreSnapshotRequest({
      snapshotId: "snap-missing",
      snapshots: sampleSnaps,
      isLiveMode: true,
      isRestoring: false,
    });
    assert.equal(missingRes.ok, false);
    if (!missingRes.ok) {
      assert.equal(missingRes.reason, "missing_or_expired");
    }

    const expiredRes = resolveRestoreSnapshotRequest({
      snapshotId: "snap-expired",
      snapshots: sampleSnaps,
      isLiveMode: false,
      isRestoring: false,
    });
    assert.equal(expiredRes.ok, false);
    if (!expiredRes.ok) {
      assert.equal(expiredRes.reason, "missing_or_expired");
    }

    // Repeated clicks while restore is active are blocked by concurrency guard.
    const duplicateClick = resolveRestoreSnapshotRequest({
      snapshotId: "snap-new",
      snapshots: sampleSnaps,
      isLiveMode: false,
      isRestoring: true,
    });
    assert.equal(duplicateClick.ok, false);
    if (!duplicateClick.ok) {
      assert.equal(duplicateClick.reason, "already_in_progress");
    }

    // Stale selection explains fallback to Latest explicitly instead of switching silently.
    const staleSelection = resolveTimeTravelCheckpointSelection(sampleSnaps, "snap-evicted");
    assert.equal(staleSelection.activeEntry?.id, "snap-new");
    assert.equal(staleSelection.isStale, true);
    assert.equal(staleSelection.previousSelectedId, "snap-evicted");
    assert.match(staleSelection.staleMessage ?? "", /no longer in the loaded/i);

    const activeSelection = resolveTimeTravelCheckpointSelection(sampleSnaps, "snap-expired");
    assert.equal(activeSelection.activeEntry?.id, "snap-expired");
    assert.equal(activeSelection.isStale, false);
    assert.equal(activeSelection.staleMessage, null);

    // Actionable toasts stay visible longer than 4.2s.
    assert.equal(getToastDurationMs("info") >= 9000, true);
    assert.equal(getToastDurationMs("error") >= 9000, true);
    assert.equal(getToastDurationMs("success") >= 5500, true);
  });

  it("resolves production backend URL in production builds, honors NEXT_PUBLIC_RELAY_API_URL, and preserves localhost:4000 for local development", () => {
    const env = process.env as Record<string, string | undefined>;
    const origApiUrl = env.NEXT_PUBLIC_RELAY_API_URL;
    const origNodeEnv = env.NODE_ENV;
    try {
      delete env.NEXT_PUBLIC_RELAY_API_URL;
      env.NODE_ENV = "production";
      assert.equal(getDefaultApiBaseUrl(), PRODUCTION_API_BASE_URL);
      assert.equal(getDefaultApiBaseUrl(), "https://relay-backend-onmf.onrender.com");

      env.NODE_ENV = "development";
      assert.equal(getDefaultApiBaseUrl(), LOCAL_DEV_API_BASE_URL);
      assert.equal(getDefaultApiBaseUrl(), "http://localhost:4000");

      env.NEXT_PUBLIC_RELAY_API_URL = "https://custom.relay.example///";
      env.NODE_ENV = "production";
      assert.equal(getDefaultApiBaseUrl(), "https://custom.relay.example");
    } finally {
      if (origApiUrl === undefined) {
        delete env.NEXT_PUBLIC_RELAY_API_URL;
      } else {
        env.NEXT_PUBLIC_RELAY_API_URL = origApiUrl;
      }
      if (origNodeEnv === undefined) {
        delete env.NODE_ENV;
      } else {
        env.NODE_ENV = origNodeEnv;
      }
    }
  });

  it("paginates full workspace snapshot history newest-first and reports accurate remote count", async () => {
    const requestedUrls: string[] = [];
    const totalSnapshots = 109;
    const allItems = Array.from({ length: totalSnapshots }, (_, idx) => {
      const seq = totalSnapshots - idx;
      const iso = new Date(Date.UTC(2026, 11, 1, 0, seq, 0)).toISOString();
      return {
        id: `snap-${seq}`,
        workspaceId: "ws-1",
        sessionId: "sess-1",
        deviceId: "dev-1",
        deviceLabel: "Desktop",
        name: `Checkpoint ${seq}`,
        description: "",
        trigger: "auto",
        tabCount: 3,
        formDraftCount: 0,
        scrollPositionSaved: true,
        checksumSha256: "a".repeat(64),
        syncStatus: "synced",
        capturedAt: iso,
        createdAt: iso,
      };
    });

    const mockFetch: typeof fetch = async (input) => {
      const url = String(input);
      requestedUrls.push(url);
      const parsed = new URL(url);
      const limit = Number(parsed.searchParams.get("limit") ?? "100");
      const offset = Number(parsed.searchParams.get("offset") ?? "0");
      const slice = allItems.slice(offset, offset + limit);
      const hasMore = offset + slice.length < allItems.length;
      return new Response(
        JSON.stringify({
          data: slice,
          sync: {
            hasMore,
            nextCursor: slice.at(-1)?.createdAt ?? null,
            totalCount: totalSnapshots,
          },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    };

    const liveSession: RelayLiveAuthSession = {
      accessToken: "token-1",
      refreshToken: "refresh-1",
      expiresAt: new Date(Date.now() + 3600_000).toISOString(),
      apiBaseUrl: "http://localhost:4000",
      user: { id: "u-1", email: "op@relay.dev" },
    };

    const client = createRelayApiClient({
      getSession: () => liveSession,
      fetchFn: mockFetch,
    });

    const result = await client.listWorkspaceSnapshots("ws-1", 100, 0, {
      maxPages: 5,
      order: "desc",
    });

    assert.equal(requestedUrls.length, 2);
    assert.match(requestedUrls[0] ?? "", /order=desc/);
    assert.match(requestedUrls[0] ?? "", /limit=100/);
    assert.match(requestedUrls[0] ?? "", /offset=0/);
    assert.match(requestedUrls[1] ?? "", /offset=100/);
    assert.equal(result.snapshots.length, 109);
    assert.equal(result.snapshots[0]?.id, "snap-109");
    assert.equal(result.totalCount, 109);
    assert.equal(result.hasMore, false);

    assert.equal(
      resolveDashboardRemoteSnapshotCount({
        isLiveMode: true,
        liveWorkspaceSnapshotCount: 50,
        liveWorkspaceTotalCount: result.totalCount,
        extensionRemoteSnapshotCount: undefined,
      }),
      109,
    );
    assert.equal(
      resolveDashboardRemoteSnapshotCount({
        isLiveMode: true,
        liveWorkspaceSnapshotCount: 109,
        liveWorkspaceTotalCount: 109,
        extensionRemoteSnapshotCount: 109,
      }),
      109,
    );
  });

  it("decouples Live Mode browser upload queue counts from historical cloud sync activity logs", () => {
    const legacyPendingActivities: Array<{ status: string }> = Array.from(
      { length: 40 },
      () => ({
        status: "pending",
      }),
    );

    const disconnectedLive = deriveDashboardUploadQueueCounts({
      isLiveMode: true,
      extensionTelemetry: null,
      activities: legacyPendingActivities,
    });
    assert.equal(disconnectedLive.source, "extension_disconnected");
    assert.equal(disconnectedLive.connected, false);
    assert.equal(disconnectedLive.pendingCount, 0);
    assert.equal(disconnectedLive.failedCount, 0);
    assert.equal(disconnectedLive.syncedCount, 0);

    const connectedLive = deriveDashboardUploadQueueCounts({
      isLiveMode: true,
      extensionTelemetry: {
        connectionState: "cloud_target_configured",
        cloudSyncEnabled: true,
        extensionVersion: "0.1.0",
        lastCaptureAt: "2026-12-01T17:07:00.000Z",
        lastCapturedTabCount: 5,
        lastOmittedTabCount: 0,
        lastRedactedUrlCount: 0,
        storageUsage: {
          available: true,
          snapshotCount: 109,
          totalBytes: 120_000,
          health: "healthy",
          pendingUploadCount: 0,
          failedOrPausedQueueCount: 0,
        },
        outbox: {
          pendingCount: 0,
          inFlightCount: 0,
          retryScheduledCount: 0,
          authPausedCount: 0,
          deadLetterCount: 0,
          completedCount: 109,
        },
        sync: {
          lastSyncAt: "2026-12-01T17:07:00.000Z",
          lastSyncStatus: "synced",
          lastSyncMessage: "Synchronized cleanly.",
        },
        remoteSnapshotCount: 109,
        lastSyncError: null,
        lastInterruptionClassification: null,
      },
      activities: legacyPendingActivities,
    });
    assert.equal(connectedLive.source, "extension_outbox");
    assert.equal(connectedLive.connected, true);
    assert.equal(connectedLive.pendingCount, 0);
    assert.equal(connectedLive.failedCount, 0);
    assert.equal(connectedLive.syncedCount, 109);

    const demoCounts = deriveDashboardUploadQueueCounts({
      isLiveMode: false,
      extensionTelemetry: null,
      activities: [
        { status: "pending" },
        { status: "failed" },
        { status: "synced" },
      ],
    });
    assert.equal(demoCounts.source, "demo_activities");
    assert.equal(demoCounts.pendingCount, 1);
    assert.equal(demoCounts.failedCount, 1);
    assert.equal(demoCounts.syncedCount, 1);
  });

  it("renders honest Live Mode hero labels and timestamps while preserving Demo Mode compatibility", () => {
    const mockDemoSyncIso = "2026-11-28T18:41:00.000Z";
    const liveRefreshIso = "2026-12-02T17:44:32.000Z";
    const extSyncIso = "2026-12-02T17:43:53.624Z";

    const demoHero = resolveHeroPresentation({
      isLiveMode: false,
      workspaceName: "Engineering",
      connectionStatus: "online",
      demoLastSyncAt: mockDemoSyncIso,
      liveLastRefreshedAt: null,
      extensionLastSyncAt: null,
    });
    assert.equal(demoHero.statusLabel, "Online (Demo)");
    assert.equal(demoHero.showDemoNotice, true);
    assert.equal(demoHero.syncTimePrefix, "Last demo sync:");
    assert.equal(demoHero.effectiveSyncAt, mockDemoSyncIso);

    const liveNoExtHero = resolveHeroPresentation({
      isLiveMode: true,
      workspaceName: "Primary Workspace",
      connectionStatus: "online",
      demoLastSyncAt: mockDemoSyncIso,
      liveLastRefreshedAt: liveRefreshIso,
      extensionLastSyncAt: null,
    });
    assert.equal(liveNoExtHero.statusLabel, "Online and synced");
    assert.equal(liveNoExtHero.showDemoNotice, false);
    assert.equal(liveNoExtHero.syncTimePrefix, "Dashboard refreshed:");
    assert.equal(liveNoExtHero.effectiveSyncAt, liveRefreshIso);
    assert.notEqual(liveNoExtHero.effectiveSyncAt, mockDemoSyncIso);

    const liveWithExtHero = resolveHeroPresentation({
      isLiveMode: true,
      workspaceName: "Primary Workspace",
      connectionStatus: "online",
      demoLastSyncAt: mockDemoSyncIso,
      liveLastRefreshedAt: liveRefreshIso,
      extensionLastSyncAt: extSyncIso,
    });
    assert.equal(liveWithExtHero.syncTimePrefix, "Last cloud sync:");
    assert.equal(liveWithExtHero.effectiveSyncAt, extSyncIso);

    const liveNoTimestamps = resolveHeroPresentation({
      isLiveMode: true,
      workspaceName: "Primary Workspace",
      connectionStatus: "online",
      demoLastSyncAt: mockDemoSyncIso,
      liveLastRefreshedAt: null,
      extensionLastSyncAt: null,
    });
    assert.equal(liveNoTimestamps.effectiveSyncAt, null);
  });

  it("reconciles capture sync_activities display status against confirmed synced snapshots without mutating source objects", () => {
    const originalPendingCapture = {
      id: "act-cap-synced",
      workspaceId: "ws-1",
      snapshotId: "snap-1",
      category: "capture",
      status: "pending",
      description: "5 tabs synced",
      timestamp: "2026-12-02T17:43:53.000Z",
    };
    const originalUnmatchedPending = {
      id: "act-cap-missing",
      workspaceId: "ws-1",
      snapshotId: "snap-missing",
      category: "capture",
      status: "pending",
      timestamp: "2026-12-02T17:42:00.000Z",
    };
    const originalFailed = {
      id: "act-cap-failed",
      workspaceId: "ws-1",
      snapshotId: "snap-1",
      category: "capture",
      status: "failed",
      timestamp: "2026-12-02T17:41:00.000Z",
    };
    const originalPendingWithError = {
      id: "act-cap-err",
      workspaceId: "ws-1",
      snapshotId: "snap-1",
      category: "capture",
      status: "pending",
      errorMessage: "Upload retry required",
      timestamp: "2026-12-02T17:40:00.000Z",
    };
    const originalNonCapture = {
      id: "act-sync-pending",
      workspaceId: "ws-1",
      snapshotId: "snap-1",
      category: "sync",
      status: "pending",
      timestamp: "2026-12-02T17:39:00.000Z",
    };

    const sourceActivities: Array<{
      id: string;
      workspaceId: string;
      snapshotId: string;
      category: string;
      status: string;
      description?: string;
      errorMessage?: string;
      timestamp: string;
    }> = [
      originalPendingCapture,
      originalUnmatchedPending,
      originalFailed,
      originalPendingWithError,
      originalNonCapture,
    ];
    const snapshots = [
      { id: "snap-1", workspaceId: "ws-1", syncStatus: "synced" },
      { id: "snap-other-ws", workspaceId: "ws-2", syncStatus: "synced" },
    ];

    const reconciled = reconcileCaptureActivitiesWithSnapshots(
      sourceActivities,
      snapshots,
    );

    assert.equal(reconciled[0]?.status, "synced");
    assert.equal(reconciled[0]?.description, "5 tabs synced");
    assert.equal(reconciled[1]?.status, "pending");
    assert.equal(reconciled[2]?.status, "failed");
    assert.equal(reconciled[3]?.status, "pending");
    assert.equal(reconciled[4]?.status, "pending");
    // Original source records must never be mutated.
    assert.equal(originalPendingCapture.status, "pending");
    assert.notEqual(reconciled[0], originalPendingCapture);
  });

  it("resolves production extension ID safely and distinguishes missing ID, offline, and verified zero counts", () => {
    const env = process.env as Record<string, string | undefined>;
    const origExtId = env.NEXT_PUBLIC_RELAY_EXTENSION_ID;
    const origWindow = globalThis.window;
    const storageMap = new Map<string, string>();
    Object.defineProperty(globalThis, "window", {
      configurable: true,
      writable: true,
      value: {
        localStorage: {
          getItem: (key: string) => storageMap.get(key) ?? null,
          setItem: (key: string, val: string) => {
            storageMap.set(key, val);
          },
          removeItem: (key: string) => {
            storageMap.delete(key);
          },
        },
        location: { origin: "http://localhost:3000" },
      },
    });
    try {
      setConfiguredExtensionId("");
      delete env.NEXT_PUBLIC_RELAY_EXTENSION_ID;

      assert.equal(
        getConfiguredExtensionId({ origin: PRODUCTION_DASHBOARD_ORIGIN }),
        PRODUCTION_EXTENSION_ID,
      );
      assert.equal(
        getConfiguredExtensionId({ origin: "http://localhost:3000" }),
        "",
      );

      env.NEXT_PUBLIC_RELAY_EXTENSION_ID = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
      assert.equal(
        getConfiguredExtensionId({ origin: PRODUCTION_DASHBOARD_ORIGIN }),
        "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      );

      setConfiguredExtensionId("bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb");
      assert.equal(
        getConfiguredExtensionId({ origin: PRODUCTION_DASHBOARD_ORIGIN }),
        "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
      );
      assert.equal(
        getConfiguredExtensionId({ origin: "http://localhost:3000" }),
        "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
      );
    } finally {
      setConfiguredExtensionId("");
      Object.defineProperty(globalThis, "window", {
        configurable: true,
        writable: true,
        value: origWindow,
      });
      if (origExtId === undefined) {
        delete env.NEXT_PUBLIC_RELAY_EXTENSION_ID;
      } else {
        env.NEXT_PUBLIC_RELAY_EXTENSION_ID = origExtId;
      }
    }

    const missingIdStrip = deriveDashboardExtensionStripState({
      isLiveMode: true,
      extensionBridge: {
        connected: false,
        reason: "missing_extension_id",
        message: "Extension ID not set",
      },
      demoSavedSnapshotsCount: 0,
      demoPendingCount: 0,
      demoFailedCount: 0,
    });
    assert.equal(missingIdStrip.localSnapshotsDisplay, "—");
    assert.equal(missingIdStrip.pendingQueueDisplay, "— (Ext ID unset)");
    assert.equal(missingIdStrip.pendingQueueAvailable, false);

    const offlineStrip = deriveDashboardExtensionStripState({
      isLiveMode: true,
      extensionBridge: {
        connected: false,
        reason: "offline",
        message: "Offline",
      },
      demoSavedSnapshotsCount: 0,
      demoPendingCount: 0,
      demoFailedCount: 0,
    });
    assert.equal(offlineStrip.localSnapshotsDisplay, "—");
    assert.equal(offlineStrip.pendingQueueDisplay, "— (Ext offline)");

    const connectedZeroStrip = deriveDashboardExtensionStripState({
      isLiveMode: true,
      extensionBridge: {
        connected: true,
        extensionId: PRODUCTION_EXTENSION_ID,
        telemetry: {
          connectionState: "cloud_target_configured",
          cloudSyncEnabled: true,
          extensionVersion: "0.1.0",
          lastCaptureAt: "2026-12-02T17:43:53.624Z",
          lastCapturedTabCount: 4,
          lastOmittedTabCount: 0,
          lastRedactedUrlCount: 0,
          storageUsage: {
            available: true,
            snapshotCount: 50,
            totalBytes: 88_000,
            health: "healthy",
            pendingUploadCount: 0,
            failedOrPausedQueueCount: 0,
          },
          outbox: {
            pendingCount: 0,
            inFlightCount: 0,
            retryScheduledCount: 0,
            authPausedCount: 0,
            deadLetterCount: 0,
            completedCount: 116,
          },
          sync: {
            lastSyncAt: "2026-12-02T17:43:53.624Z",
            lastSyncStatus: "synced",
            lastSyncMessage: "Synchronized",
          },
          remoteSnapshotCount: 116,
          lastSyncError: null,
          lastInterruptionClassification: null,
        },
      },
      demoSavedSnapshotsCount: 0,
      demoPendingCount: 0,
      demoFailedCount: 0,
    });
    assert.equal(connectedZeroStrip.localSnapshotsDisplay, "50");
    assert.equal(connectedZeroStrip.pendingQueueDisplay, "0");
    assert.equal(connectedZeroStrip.pendingQueueAvailable, true);
    assert.equal(connectedZeroStrip.pendingQueueShortStatus, "Queue clear");
  });

  it("aligns Saved Snapshots and Remote Snapshots above the 500-item cache limit while preserving fallback behavior", () => {
    assert.equal(
      resolveDashboardSavedSnapshotCount({
        isLiveMode: true,
        liveWorkspaceSnapshotCount: 500,
        liveWorkspaceTotalCount: 520,
        extensionRemoteSnapshotCount: 520,
      }),
      520,
    );
    assert.equal(
      resolveDashboardRemoteSnapshotCount({
        isLiveMode: true,
        liveWorkspaceSnapshotCount: 500,
        liveWorkspaceTotalCount: 520,
        extensionRemoteSnapshotCount: 520,
      }),
      520,
    );

    // Partial/missing totalCount safely falls back to loaded snapshot count before extension count.
    assert.equal(
      resolveDashboardSavedSnapshotCount({
        isLiveMode: true,
        liveWorkspaceSnapshotCount: 37,
        liveWorkspaceTotalCount: null,
        extensionRemoteSnapshotCount: 99,
      }),
      37,
    );
    assert.equal(
      resolveDashboardRemoteSnapshotCount({
        isLiveMode: true,
        liveWorkspaceSnapshotCount: 37,
        liveWorkspaceTotalCount: undefined,
        extensionRemoteSnapshotCount: 99,
      }),
      37,
    );

    // Authoritative backend totalCount wins over stale higher or lower extension counts.
    assert.equal(
      resolveDashboardRemoteSnapshotCount({
        isLiveMode: true,
        liveWorkspaceSnapshotCount: 117,
        liveWorkspaceTotalCount: 117,
        extensionRemoteSnapshotCount: 125,
      }),
      117,
    );
    assert.equal(
      resolveDashboardSavedSnapshotCount({
        isLiveMode: true,
        liveWorkspaceSnapshotCount: 117,
        liveWorkspaceTotalCount: 117,
        extensionRemoteSnapshotCount: 125,
      }),
      117,
    );
    assert.equal(
      resolveDashboardRemoteSnapshotCount({
        isLiveMode: true,
        liveWorkspaceSnapshotCount: 0,
        liveWorkspaceTotalCount: 0,
        extensionRemoteSnapshotCount: 12,
      }),
      0,
    );

    // Extension remote count is used only when backend counts are unavailable, with validation.
    assert.equal(
      resolveDashboardRemoteSnapshotCount({
        isLiveMode: true,
        liveWorkspaceSnapshotCount: 0,
        liveWorkspaceTotalCount: null,
        extensionRemoteSnapshotCount: 116,
      }),
      116,
    );
    assert.equal(
      resolveDashboardRemoteSnapshotCount({
        isLiveMode: true,
        liveWorkspaceSnapshotCount: 0,
        liveWorkspaceTotalCount: null,
        extensionRemoteSnapshotCount: Number.NaN,
      }),
      0,
    );
    assert.equal(
      resolveDashboardRemoteSnapshotCount({
        isLiveMode: true,
        liveWorkspaceSnapshotCount: 0,
        liveWorkspaceTotalCount: null,
        extensionRemoteSnapshotCount: -4,
      }),
      0,
    );

    // Demo Mode preserves synthetic workspace snapshot count for Saved Snapshots.
    assert.equal(
      resolveDashboardSavedSnapshotCount({
        isLiveMode: false,
        liveWorkspaceSnapshotCount: 3,
        liveWorkspaceTotalCount: 0,
        extensionRemoteSnapshotCount: undefined,
      }),
      3,
    );
    assert.equal(
      resolveDashboardSavedSnapshotCount({
        isLiveMode: false,
        liveWorkspaceSnapshotCount: Number.NaN,
        liveWorkspaceTotalCount: null,
        extensionRemoteSnapshotCount: 50,
      }),
      0,
    );
  });

  it("prioritizes liveError over healthy extension telemetry while preserving offline and syncing precedence", () => {
    const healthyExtensionBridge = {
      connected: true as const,
      extensionId: PRODUCTION_EXTENSION_ID,
      telemetry: {
        connectionState: "cloud_target_configured" as const,
        cloudSyncEnabled: true,
        extensionVersion: "0.1.0",
        lastCaptureAt: null,
        lastCapturedTabCount: 0,
        lastOmittedTabCount: 0,
        lastRedactedUrlCount: 0,
        networkSyncStatus: {
          state: "online_synced" as const,
          label: "Online and synced",
          detail: "Cloud sync healthy",
          online: true,
        },
        storageUsage: {
          available: true,
          snapshotCount: 50,
          totalBytes: 1024,
          health: "healthy" as const,
          pendingUploadCount: 0,
          failedOrPausedQueueCount: 0,
        },
        outbox: {
          pendingCount: 0,
          retryScheduledCount: 0,
          authPausedCount: 0,
          deadLetterCount: 0,
        },
        sync: {
          lastSyncAt: "2026-12-02T17:43:53.624Z",
          lastSyncStatus: "synced",
          lastSyncMessage: "Synced",
        },
        lastInterruptionClassification: null,
      },
    };

    // liveError is never masked by a healthy extension network status.
    assert.equal(
      resolveDashboardNetworkStatusLabel({
        browserOnline: true,
        isLiveMode: true,
        isSyncing: false,
        liveLoading: false,
        liveError: "Backend returned 503",
        extensionBridge: healthyExtensionBridge,
        pendingSyncCount: 0,
      }),
      "Sync failed",
    );

    // Browser offline takes highest precedence even with liveError or healthy extension.
    assert.equal(
      resolveDashboardNetworkStatusLabel({
        browserOnline: false,
        isLiveMode: true,
        isSyncing: true,
        liveLoading: true,
        liveError: "Backend returned 503",
        extensionBridge: healthyExtensionBridge,
        pendingSyncCount: 0,
      }),
      "Offline — saving locally",
    );

    // Active sync/loading remains next after browser online check.
    assert.equal(
      resolveDashboardNetworkStatusLabel({
        browserOnline: true,
        isLiveMode: true,
        isSyncing: false,
        liveLoading: true,
        liveError: "Previous error",
        extensionBridge: healthyExtensionBridge,
        pendingSyncCount: 0,
      }),
      "Synchronizing...",
    );

    // Extension network status is used cleanly when no dashboard API error exists.
    assert.equal(
      resolveDashboardNetworkStatusLabel({
        browserOnline: true,
        isLiveMode: true,
        isSyncing: false,
        liveLoading: false,
        liveError: null,
        extensionBridge: healthyExtensionBridge,
        pendingSyncCount: 0,
      }),
      "Online and synced",
    );
  });

  it("treats HTTP 429 and 408 as transient failures in dashboard session refresh without clearing stored session", async () => {
    const sampleSession: RelayLiveAuthSession = {
      accessToken: "expired-access",
      refreshToken: "refresh-1",
      expiresAt: new Date(Date.now() - 60_000).toISOString(),
      apiBaseUrl: "http://localhost:4000",
      user: { id: "u-1", email: "op@relay.dev" },
    };

    for (const status of [429, 408, 503]) {
      await assert.rejects(
        refreshStoredAuthSession(
          sampleSession,
          async () => new Response(JSON.stringify({ error: { code: "TRANSIENT" } }), { status }),
        ),
        (err: unknown) => err instanceof RelayAuthTransientError,
      );
    }

    const res401 = await refreshStoredAuthSession(
      sampleSession,
      async () => new Response(JSON.stringify({ error: { code: "UNAUTHORIZED" } }), { status: 401 }),
    );
    assert.equal(res401, null);
  });

  it("forces production Render API URL on non-loopback Vercel host even when env or stored session points to localhost:4000, while keeping localhost:4000 for local development", async () => {
    const env = process.env as Record<string, string | undefined>;
    const origApiUrl = env.NEXT_PUBLIC_RELAY_API_URL;
    const origNodeEnv = env.NODE_ENV;
    const prevWindow = (globalThis as { window?: unknown }).window;
    const sessionStore = new Map<string, string>();
    const localStore = new Map<string, string>();
    const mockStorage = (store: Map<string, string>) => ({
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => {
        store.set(k, v);
      },
      removeItem: (k: string) => {
        store.delete(k);
      },
    });

    try {
      env.NEXT_PUBLIC_RELAY_API_URL = "http://localhost:4000";
      env.NODE_ENV = "development";

      assert.equal(
        getDefaultApiBaseUrl({ hostname: "relay-zh6r.vercel.app" }),
        PRODUCTION_API_BASE_URL,
      );
      assert.equal(
        resolveFrontendApiBaseUrl("http://localhost:4000/", { hostname: "relay-zh6r.vercel.app" }),
        PRODUCTION_API_BASE_URL,
      );
      assert.equal(
        getDefaultApiBaseUrl({ hostname: "localhost" }),
        LOCAL_DEV_API_BASE_URL,
      );
      assert.equal(
        resolveFrontendApiBaseUrl("http://localhost:4000/", { hostname: "localhost" }),
        LOCAL_DEV_API_BASE_URL,
      );

      // Simulate browser running on https://relay-zh6r.vercel.app with a stale stored localhost session.
      (globalThis as { window?: unknown }).window = {
        location: { hostname: "relay-zh6r.vercel.app", origin: PRODUCTION_DASHBOARD_ORIGIN },
        sessionStorage: mockStorage(sessionStore),
        localStorage: mockStorage(localStore),
      };

      const staleSession: RelayLiveAuthSession = {
        accessToken: "token-live",
        refreshToken: "refresh-live",
        expiresAt: new Date(Date.now() + 60 * 60_000).toISOString(),
        apiBaseUrl: LOCAL_DEV_API_BASE_URL,
        user: { id: "user-1", email: "user123@gmail.com" },
      };
      saveStoredAuthSession(staleSession, true);

      const loadedOnVercel = loadStoredAuthSession();
      assert.equal(loadedOnVercel?.apiBaseUrl, PRODUCTION_API_BASE_URL);
      assert.equal(loadedOnVercel?.accessToken, "token-live");
      assert.equal(loadedOnVercel?.refreshToken, "refresh-live");

      const requestedUrls: string[] = [];
      const mockFetch: typeof fetch = async (input) => {
        const url = typeof input === "string" ? input : input.toString();
        requestedUrls.push(url);
        if (url.endsWith("/api/v1/auth/sign-in")) {
          return new Response(
            JSON.stringify({
              accessToken: "signed-in-token",
              refreshToken: "signed-in-refresh",
              expiresAt: new Date(Date.now() + 60 * 60_000).toISOString(),
              user: { id: "user-1", email: "user123@gmail.com" },
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        if (url.endsWith("/api/v1/auth/refresh")) {
          return new Response(
            JSON.stringify({
              accessToken: "rotated-token",
              refreshToken: "rotated-refresh",
              expiresAt: new Date(Date.now() + 60 * 60_000).toISOString(),
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        if (url.includes("/api/v1/sync/snapshots")) {
          return new Response(
            JSON.stringify({ data: [], sync: { hasMore: false, totalCount: 0 } }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        return new Response(JSON.stringify({ data: [] }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      };

      const signInRes = await signInWithRelayBackend({
        email: "user123@gmail.com",
        password: "secret",
        rememberSession: true,
        fetchFn: mockFetch,
      });
      assert.equal(signInRes.ok, true);
      if (signInRes.ok) {
        assert.equal(signInRes.session.apiBaseUrl, PRODUCTION_API_BASE_URL);
      }

      const refreshed = await refreshStoredAuthSession(
        { ...staleSession, expiresAt: new Date(Date.now() - 60_000).toISOString() },
        mockFetch,
      );
      assert.equal(refreshed?.apiBaseUrl, PRODUCTION_API_BASE_URL);

      const client = createRelayApiClient({
        getSession: () => staleSession,
        fetchFn: mockFetch,
      });
      await client.listWorkspaces();
      await client.listSessions("ws-1");
      await client.listWorkspaceSnapshots("ws-1");
      await client.listDevices();
      await client.listConflicts("ws-1");
      await client.listSyncActivities("ws-1");
      await signOutWithRelayBackend(staleSession, mockFetch);

      assert.equal(requestedUrls.length, 9);
      for (const url of requestedUrls) {
        assert.equal(url.startsWith(`${PRODUCTION_API_BASE_URL}/api/v1/`), true, `Expected Render URL, got ${url}`);
      }

      // Local development must continue targeting http://localhost:4000.
      (globalThis as { window?: unknown }).window = {
        location: { hostname: "localhost", origin: "http://localhost:3000" },
        sessionStorage: mockStorage(sessionStore),
        localStorage: mockStorage(localStore),
      };
      requestedUrls.length = 0;
      const localClient = createRelayApiClient({
        getSession: () => staleSession,
        fetchFn: mockFetch,
      });
      await localClient.listWorkspaces();
      assert.equal(requestedUrls[0], `${LOCAL_DEV_API_BASE_URL}/api/v1/workspaces?limit=20`);
    } finally {
      if (prevWindow === undefined) {
        delete (globalThis as { window?: unknown }).window;
      } else {
        (globalThis as { window?: unknown }).window = prevWindow;
      }
      if (origApiUrl === undefined) {
        delete env.NEXT_PUBLIC_RELAY_API_URL;
      } else {
        env.NEXT_PUBLIC_RELAY_API_URL = origApiUrl;
      }
      if (origNodeEnv === undefined) {
        delete env.NODE_ENV;
      } else {
        env.NODE_ENV = origNodeEnv;
      }
    }
  });

  it("sends relay:notify-remote-update cleanly to authorized extension IDs and fails safe when unavailable", async () => {
    const sentPayloads: Array<{ extId: string; payload: unknown }> = [];
    const okResult = await notifyExtensionRemoteUpdate(PRODUCTION_EXTENSION_ID, {
      runtimeSource: {
        runtime: {
          sendMessage: (extId, payload, cb) => {
            sentPayloads.push({ extId, payload });
            cb({ protocolVersion: 1, ok: true, type: "relay:notify-remote-update", data: { scheduled: true } });
          },
        },
      },
    });
    assert.equal(okResult, true);
    assert.deepEqual(sentPayloads, [
      {
        extId: PRODUCTION_EXTENSION_ID,
        payload: { protocolVersion: 1, type: "relay:notify-remote-update" },
      },
    ]);

    const invalidIdResult = await notifyExtensionRemoteUpdate("not-valid-id");
    assert.equal(invalidIdResult, false);
  });

  it("fetches and sanitizes all preserved tab names and URLs for live snapshot inspection with privacy redaction", async () => {
    const sampleSession: RelayLiveAuthSession = {
      accessToken: "token-inspect",
      refreshToken: "refresh-inspect",
      expiresAt: new Date(Date.now() + 60 * 60_000).toISOString(),
      apiBaseUrl: PRODUCTION_API_BASE_URL,
      user: { id: "u-1", email: "user@relay.dev" },
    };

    const client = createRelayApiClient({
      getSession: () => sampleSession,
      fetchFn: async () =>
        new Response(
          JSON.stringify({
            data: {
              snapshotId: "snap-5-tabs",
              workspaceId: "ws-1",
              sessionId: "sess-1",
              parentSnapshotId: null,
              name: "5 Tab Capture",
              description: "Test capture",
              trigger: "manual",
              tabCount: 5,
              formDraftCount: 0,
              scrollPositionSaved: false,
              sizeBytes: 512,
              checksumSha256: "a".repeat(64),
              capturedAt: "2026-12-03T10:00:00.000Z",
              preservedTabs: [
                { url: "https://relay-zh6r.vercel.app/", title: "RELAY Dashboard", active: true, pinned: true, windowId: "1" },
                { url: "https://admin:secret123@github.com/org/repo?access_token=abc&tab=code#section", title: "GitHub Repo", active: false, pinned: false, windowId: "1" },
                { url: "https://docs.example.com/guide?token=jwt123&page=2", title: "Docs Guide", active: false, pinned: false, windowId: "1" },
                { url: "https://mail.example.com/inbox", title: "Inbox\u0000Mail", active: false, pinned: false, windowId: "1" },
                { url: "https://calendar.example.com/week", title: "   ", active: false, pinned: false, windowId: "1" },
              ],
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
    });

    const payload = await client.getSnapshotPayload("snap-5-tabs");
    const inspectedTabs = sanitizeSnapshotTabsForInspection(payload.preservedTabs);
    assert.equal(inspectedTabs.length, 5);
    assert.deepEqual(inspectedTabs[0], {
      url: "https://relay-zh6r.vercel.app/",
      title: "RELAY Dashboard",
      active: true,
      pinned: true,
      windowId: "1",
      redacted: false,
    });
    assert.equal(inspectedTabs[1]?.url, "https://github.com/org/repo?tab=code");
    assert.equal(inspectedTabs[1]?.redacted, true);
    assert.equal(inspectedTabs[1]?.url.includes("secret123"), false);
    assert.equal(inspectedTabs[1]?.url.includes("access_token"), false);
    assert.equal(inspectedTabs[2]?.url, "https://docs.example.com/guide?page=2");
    assert.equal(inspectedTabs[2]?.redacted, true);
    assert.equal(inspectedTabs[3]?.title, "Inbox Mail");
    assert.equal(inspectedTabs[4]?.title, "Untitled tab");
  });

  it("suppresses stale local_snapshot_missing warnings when cloud sync succeeded and preserves real active sync errors", () => {
    const staleMissingBridge = {
      connected: true as const,
      extensionId: PRODUCTION_EXTENSION_ID,
      telemetry: {
        connectionState: "cloud_target_configured" as const,
        cloudSyncEnabled: true,
        extensionVersion: "0.1.0",
        lastCaptureAt: "2026-12-03T10:00:00.000Z",
        lastCapturedTabCount: 5,
        lastOmittedTabCount: 0,
        lastRedactedUrlCount: 0,
        networkSyncStatus: {
          state: "online_synced" as const,
          label: "Online and synced",
          detail: "All local snapshots are preserved and synchronized.",
          online: true,
        },
        storageUsage: {
          available: true,
          snapshotCount: 50,
          totalBytes: 1024,
          health: "healthy" as const,
          pendingUploadCount: 0,
          failedOrPausedQueueCount: 0,
        },
        outbox: {
          pendingCount: 0,
          inFlightCount: 0,
          retryScheduledCount: 0,
          authPausedCount: 0,
          deadLetterCount: 34,
          unrecoverableCount: 34,
          completedCount: 10,
          lastErrorCategory: "local_snapshot_missing",
          lastErrorMessage: "Local snapshot no longer present in local storage",
        },
        sync: {
          lastSyncAt: "2026-12-03T10:05:00.000Z",
          lastSyncStatus: "synced",
          lastSyncMessage: "Cloud sync complete",
        },
        lastSyncError: null,
        lastInterruptionClassification: null,
      },
    };

    assert.equal(
      resolveDashboardLastSyncError({ liveError: null, extensionBridge: staleMissingBridge }),
      null,
    );

    const activeErrorBridge = {
      ...staleMissingBridge,
      telemetry: {
        ...staleMissingBridge.telemetry,
        networkSyncStatus: {
          state: "sync_failed" as const,
          label: "Synchronization failed",
          detail: "1 queued operation(s) require retry.",
          online: true,
        },
        outbox: {
          ...staleMissingBridge.telemetry.outbox,
          deadLetterCount: 1,
          unrecoverableCount: 0,
          lastErrorCategory: "error",
          lastErrorMessage: "Backend unavailable (503)",
        },
        lastSyncError: "Backend unavailable (503)",
      },
    };
    assert.equal(
      resolveDashboardLastSyncError({ liveError: null, extensionBridge: activeErrorBridge }),
      "Backend unavailable (503)",
    );
    assert.equal(
      resolveDashboardLastSyncError({ liveError: "Dashboard API failed", extensionBridge: staleMissingBridge }),
      "Dashboard API failed",
    );
  });
});
