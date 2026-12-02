import { createClient, type RealtimeChannel, type SupabaseClient } from "@supabase/supabase-js";
import { getSupabasePublicConfig } from "./relayAuth";

export type LiveConnectionState =
  | "LIVE"
  | "CONNECTING"
  | "OFFLINE"
  | "RECONNECTING";

export type RealtimeTransportMode =
  | "supabase_ws"
  | "polling_fallback"
  | "offline";

export interface RealtimeSubscriptionOptions {
  accessToken: string;
  userId: string;
  workspaceId: string;
  onChange: (table: string) => void | boolean | Promise<void | boolean>;
  onStateChange: (
    state: LiveConnectionState,
    transport: RealtimeTransportMode,
  ) => void;
  pollIntervalMs?: number;
  maxBackoffMs?: number;
  isOnline?: () => boolean;
  isDocumentVisible?: () => boolean;
  publicConfigOverride?: { url: string; anonKey: string } | null;
  createRealtimeClient?: (
    url: string,
    anonKey: string,
    options: Parameters<typeof createClient>[2],
  ) => SupabaseClient;
}

export function haveSameSerializedState(prev: unknown, next: unknown): boolean {
  if (Object.is(prev, next)) {
    return true;
  }
  try {
    return JSON.stringify(prev) === JSON.stringify(next);
  } catch {
    return false;
  }
}

export function resolveSelectedSnapshotId(
  orderedNewestFirst: ReadonlyArray<{ id: string }>,
  selectedSnapshotId: string | null,
): string | null {
  if (orderedNewestFirst.length === 0) {
    return null;
  }
  if (
    selectedSnapshotId &&
    orderedNewestFirst.some((item) => item.id === selectedSnapshotId)
  ) {
    return selectedSnapshotId;
  }
  return orderedNewestFirst[0]!.id;
}

export function resolveActiveConflictId(
  openConflicts: ReadonlyArray<{ id: string }>,
  selectedConflictId: string | null,
): string | null {
  if (
    selectedConflictId &&
    openConflicts.some((conflict) => conflict.id === selectedConflictId)
  ) {
    return selectedConflictId;
  }
  return null;
}

export function computePollDelayMs(
  baseIntervalMs: number,
  consecutiveFailures: number,
  maxBackoffMs = 120_000,
): number {
  if (consecutiveFailures <= 0) {
    return baseIntervalMs;
  }
  const exponent = Math.min(consecutiveFailures, 4);
  return Math.min(maxBackoffMs, baseIntervalMs * 2 ** exponent);
}

export function subscribeToRelayRealtime(
  options: RealtimeSubscriptionOptions,
): () => void {
  const pollIntervalMs = options.pollIntervalMs ?? 15_000;
  const maxBackoffMs = options.maxBackoffMs ?? 120_000;
  const checkOnline =
    options.isOnline ??
    (() => (typeof navigator === "undefined" ? true : navigator.onLine !== false));
  const checkVisible =
    options.isDocumentVisible ??
    (() => (typeof document === "undefined" ? true : document.visibilityState !== "hidden"));

  let disposed = false;
  let channel: RealtimeChannel | null = null;
  let client: SupabaseClient | null = null;
  let pollTimer: ReturnType<typeof globalThis.setTimeout> | null = null;
  let refreshDebounce: ReturnType<typeof globalThis.setTimeout> | null = null;
  let inFlightRefresh: Promise<boolean> | null = null;
  let pollingActive = false;
  let consecutiveFailures = 0;
  let hasSuccessfulPoll = false;
  let lastEmittedState: LiveConnectionState | null = null;
  let lastEmittedTransport: RealtimeTransportMode | null = null;

  const emitStateChange = (
    nextState: LiveConnectionState,
    nextTransport: RealtimeTransportMode,
  ) => {
    if (disposed) return;
    if (lastEmittedState === nextState && lastEmittedTransport === nextTransport) {
      return;
    }
    lastEmittedState = nextState;
    lastEmittedTransport = nextTransport;
    options.onStateChange(nextState, nextTransport);
  };

  const stopPolling = () => {
    pollingActive = false;
    if (pollTimer !== null) {
      globalThis.clearTimeout(pollTimer);
      pollTimer = null;
    }
  };

  const scheduleNextPoll = () => {
    if (disposed || !pollingActive) {
      return;
    }
    if (pollTimer !== null) {
      globalThis.clearTimeout(pollTimer);
      pollTimer = null;
    }
    const delayMs = computePollDelayMs(
      pollIntervalMs,
      consecutiveFailures,
      maxBackoffMs,
    );
    pollTimer = globalThis.setTimeout(() => {
      pollTimer = null;
      if (disposed || !pollingActive) {
        return;
      }
      if (!checkOnline()) {
        emitStateChange("OFFLINE", "offline");
        scheduleNextPoll();
        return;
      }
      if (!checkVisible()) {
        scheduleNextPoll();
        return;
      }
      void triggerSingleFlightRefresh("poll");
    }, delayMs);
  };

  const triggerSingleFlightRefresh = async (source: string): Promise<boolean> => {
    if (disposed) {
      return false;
    }
    if (!checkOnline()) {
      emitStateChange("OFFLINE", "offline");
      if (pollingActive) {
        scheduleNextPoll();
      }
      return false;
    }
    // Single-flight guarantee: skip overlapping poll or debounce ticks while a request is active.
    if (inFlightRefresh !== null) {
      return inFlightRefresh;
    }

    const run = (async (): Promise<boolean> => {
      let ok = true;
      try {
        const result = await options.onChange(source);
        if (result === false) {
          ok = false;
        }
      } catch {
        ok = false;
      }

      if (disposed) {
        return ok;
      }

      if (ok) {
        consecutiveFailures = 0;
        hasSuccessfulPoll = true;
        if (pollingActive) {
          emitStateChange("LIVE", "polling_fallback");
        }
      } else {
        consecutiveFailures += 1;
        if (pollingActive) {
          emitStateChange(
            checkOnline() ? "RECONNECTING" : "OFFLINE",
            checkOnline() ? "polling_fallback" : "offline",
          );
        }
      }

      return ok;
    })();

    inFlightRefresh = run;
    try {
      return await run;
    } finally {
      inFlightRefresh = null;
      if (!disposed && pollingActive) {
        scheduleNextPoll();
      }
    }
  };

  const scheduleChangeRefresh = (table: string) => {
    if (disposed) return;
    if (refreshDebounce !== null) {
      globalThis.clearTimeout(refreshDebounce);
    }
    refreshDebounce = globalThis.setTimeout(() => {
      refreshDebounce = null;
      if (!disposed) {
        void triggerSingleFlightRefresh(table);
      }
    }, 250);
  };

  const startPollingFallback = (initialState: LiveConnectionState) => {
    if (disposed) return;
    if (!checkOnline()) {
      emitStateChange("OFFLINE", "offline");
      return;
    }
    // Avoid overwriting an already-healthy polling fallback indicator with RECONNECTING on noisy WS retries.
    if (pollingActive) {
      if (hasSuccessfulPoll && consecutiveFailures === 0) {
        emitStateChange("LIVE", "polling_fallback");
      }
      return;
    }
    pollingActive = true;
    emitStateChange(
      hasSuccessfulPoll && consecutiveFailures === 0 ? "LIVE" : initialState,
      "polling_fallback",
    );
    scheduleNextPoll();
  };

  const publicCfg =
    options.publicConfigOverride !== undefined
      ? options.publicConfigOverride
      : getSupabasePublicConfig();

  if (!checkOnline()) {
    emitStateChange("OFFLINE", "offline");
  } else if (!publicCfg) {
    // Public anon key is not configured on frontend: fall back safely to authenticated polling.
    hasSuccessfulPoll = true;
    startPollingFallback("LIVE");
  } else {
    emitStateChange("CONNECTING", "supabase_ws");
    const clientFactory = options.createRealtimeClient ?? createClient;
    client = clientFactory(publicCfg.url, publicCfg.anonKey, {
      auth: {
        persistSession: false,
        autoRefreshToken: false,
        detectSessionInUrl: false,
      },
    });
    void client.realtime.setAuth(options.accessToken);

    channel = client
      .channel(`relay-live-${options.workspaceId}`)
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "sessions",
          filter: `workspace_id=eq.${options.workspaceId}`,
        },
        () => scheduleChangeRefresh("sessions"),
      )
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "snapshots",
          filter: `workspace_id=eq.${options.workspaceId}`,
        },
        () => scheduleChangeRefresh("snapshots"),
      )
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "recovery_points",
          filter: `workspace_id=eq.${options.workspaceId}`,
        },
        () => scheduleChangeRefresh("recovery_points"),
      )
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "sync_activities",
          filter: `workspace_id=eq.${options.workspaceId}`,
        },
        () => scheduleChangeRefresh("sync_activities"),
      )
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "snapshot_conflicts",
          filter: `workspace_id=eq.${options.workspaceId}`,
        },
        () => scheduleChangeRefresh("snapshot_conflicts"),
      )
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "devices",
          filter: `user_id=eq.${options.userId}`,
        },
        () => scheduleChangeRefresh("devices"),
      )
      .subscribe((status) => {
        if (disposed) return;
        if (status === "SUBSCRIBED") {
          stopPolling();
          consecutiveFailures = 0;
          emitStateChange("LIVE", "supabase_ws");
        } else if (status === "TIMED_OUT" || status === "CHANNEL_ERROR") {
          startPollingFallback("RECONNECTING");
        } else if (status === "CLOSED") {
          if (!checkOnline()) {
            emitStateChange("OFFLINE", "offline");
          } else {
            startPollingFallback("RECONNECTING");
          }
        }
      });
  }

  const handleOnline = () => {
    if (disposed) return;
    consecutiveFailures = 0;
    if (pollingActive || !publicCfg) {
      pollingActive = true;
      emitStateChange("LIVE", "polling_fallback");
    } else {
      emitStateChange("RECONNECTING", "supabase_ws");
    }
    void triggerSingleFlightRefresh("reconnect");
  };

  const handleOffline = () => {
    if (disposed) return;
    emitStateChange("OFFLINE", "offline");
  };

  const handleVisibilityChange = () => {
    if (disposed || !checkVisible() || !checkOnline()) return;
    if (pollingActive && pollTimer === null && inFlightRefresh === null) {
      scheduleNextPoll();
    }
  };

  if (typeof window !== "undefined") {
    window.addEventListener("online", handleOnline);
    window.addEventListener("offline", handleOffline);
  }
  if (typeof document !== "undefined") {
    document.addEventListener("visibilitychange", handleVisibilityChange);
  }

  return () => {
    disposed = true;
    stopPolling();
    if (refreshDebounce !== null) {
      globalThis.clearTimeout(refreshDebounce);
      refreshDebounce = null;
    }
    if (typeof window !== "undefined") {
      window.removeEventListener("online", handleOnline);
      window.removeEventListener("offline", handleOffline);
    }
    if (typeof document !== "undefined") {
      document.removeEventListener("visibilitychange", handleVisibilityChange);
    }
    if (client && channel) {
      void client.removeChannel(channel);
    }
  };
}
