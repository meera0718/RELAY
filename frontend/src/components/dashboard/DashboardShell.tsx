"use client";

import {
  useCallback,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
} from "react";
import { AlertTriangle, CheckCircle2, Info, LogOut, RefreshCw, X, XCircle } from "lucide-react";
import Link from "next/link";
import type {
  RecoveryIntelligenceReport,
  SnapshotComparisonDiff,
} from "../../../../features/time-travel-recovery/types.js";
import { compareCanonicalSnapshots } from "../../../../features/time-travel-recovery/timeline";
import { analyzeRecoveryIntelligence } from "../../../../features/time-travel-recovery/intelligence";
import type { PersistedSnapshotRecord } from "../../../../features/local-persistence/types.js";
import {
  DEFAULT_EXTENSION_BRIDGE_TIMEOUT_MS,
  DEFAULT_LOCAL_TAB_HISTORY_PREFERENCES,
  deriveDashboardUploadQueueCounts,
  loadLocalTabHistoryPreferences,
  notifyExtensionRemoteUpdate,
  probeRelayExtension,
  reconcileCaptureActivitiesWithSnapshots,
  resolveDashboardNetworkStatusLabel,
  resolveDashboardSavedSnapshotCount,
  saveLocalTabHistoryPreferences,
  validateChromeExtensionId,
  type ExtensionBridgeResult,
  type LocalTabHistoryPreferences,
} from "@/lib/extensionBridge";
import {
  createRelayApiClient,
  RelayApiError,
  sanitizeSnapshotTabsForInspection,
  type InspectedSnapshotPayloadState,
  type LiveConflictDto,
  type LiveDeviceDto,
  type LiveSnapshotPayloadDto,
} from "@/lib/relayApi";
import {
  clearStoredAuthSession,
  getConfiguredExtensionId,
  loadStoredAuthSession,
  setConfiguredExtensionId,
  signOutWithRelayBackend,
  type RelayLiveAuthSession,
} from "@/lib/relayAuth";
import {
  haveSameSerializedState,
  subscribeToRelayRealtime,
  type LiveConnectionState,
  type RealtimeTransportMode,
} from "@/lib/relayRealtime";
import {
  buildLiveRecoveryIntelligence,
  compareBackendSnapshots,
} from "@/lib/timeTravelAdapter";
import {
  getToastDurationMs,
  resolveRestoreSnapshotRequest,
  type TimeTravelRestoreNotice,
} from "@/lib/timeTravelRestore";
import { ActionModals } from "./ActionModals";
import { ContinuityTimeline } from "./ContinuityTimeline";
import { HeroSection } from "./HeroSection";
import { demoUser, initialDashboardState } from "./mockData";
import { RecentCaptures } from "./RecentCaptures";
import { RecoveryPanels } from "./RecoveryPanels";
import { RecoveryView } from "./RecoveryView";
import { SessionsView } from "./SessionsView";
import { SettingsView } from "./SettingsView";
import { Sidebar } from "./Sidebar";
import { SnapshotsView } from "./SnapshotsView";
import { StatsGrid } from "./StatsGrid";
import { SyncActivityPanel } from "./SyncActivityPanel";
import { SyncActivityView } from "./SyncActivityView";
import { TabHistoryView } from "./TabHistoryView";
import { TopNav } from "./TopNav";
import type {
  DashboardAction,
  DashboardMetrics,
  DashboardModalState,
  DashboardSection,
  DashboardState,
  DemoUser,
  NotificationType,
  RecoveryPoint,
  Session,
  Snapshot,
  SyncActivity,
  ToastMessage,
  Workspace,
} from "./types";

function assertNever(action: never): never {
  throw new Error(`Unhandled DashboardAction: ${JSON.stringify(action)}`);
}

function buildDeterministicHex(seed: string): string {
  let hash = 2166136261;
  for (let i = 0; i < seed.length; i += 1) {
    hash ^= seed.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

function createNextId(prefix: string, existingIds: readonly string[], seed: string): string {
  const used = new Set(existingIds);
  let index = existingIds.length + 1;
  let candidate = `${prefix}-${String(index).padStart(2, "0")}-${buildDeterministicHex(seed).slice(0, 4)}`;
  while (used.has(candidate)) {
    index += 1;
    candidate = `${prefix}-${String(index).padStart(2, "0")}-${buildDeterministicHex(`${seed}-${index}`).slice(0, 4)}`;
  }
  return candidate;
}

function relayReducer(
  state: DashboardState,
  action: DashboardAction,
): DashboardState {
  switch (action.type) {
    case "CAPTURE_STATE": {
      const { workspaceId, sessionId, snapshotName, timestamp } = action.payload;
      const workspaceExists = state.workspaces.some((w) => w.id === workspaceId);
      if (!workspaceExists) {
        return state;
      }

      const workspaceSessions = state.sessions.filter(
        (s) => s.workspaceId === workspaceId,
      );
      const targetSession = sessionId
        ? workspaceSessions.find((s) => s.id === sessionId)
        : workspaceSessions[0];

      if (!targetSession) {
        return state;
      }

      const isOnline = state.connectionStatus === "online";
      const nextSyncStatus = isOnline ? "synced" : "pending";
      const label =
        snapshotName?.trim() || `${targetSession.name} Checkpoint`;

      const snapshotId = createNextId(
        "snap",
        state.snapshots.map((s) => s.id),
        `${workspaceId}-${targetSession.id}-${timestamp}`,
      );
      const activityId = createNextId(
        "act",
        state.syncActivities.map((a) => a.id),
        `${snapshotId}-${timestamp}`,
      );
      const recoveryId = createNextId(
        "rp",
        state.recoveryPoints.map((r) => r.id),
        `${snapshotId}-rp`,
      );

      const newSnapshot: Snapshot = {
        id: snapshotId,
        workspaceId,
        sessionId: targetSession.id,
        name: label,
        description: `Manual state capture of ${targetSession.name} (${targetSession.tabCount} tabs, ${targetSession.formDraftCount} form drafts) in local demo memory.`,
        status: "available",
        syncStatus: nextSyncStatus,
        createdAt: timestamp,
        sizeBytes: Math.max(
          163840,
          targetSession.tabCount * 48128 + targetSession.formDraftCount * 16384,
        ),
        tabCount: targetSession.tabCount,
        preservedTabs: [
          `/${targetSession.category}/${targetSession.id}`,
          "/workspace/active-context",
        ],
        formDraftCount: targetSession.formDraftCount,
        scrollPositionSaved: targetSession.scrollRestorable,
        checksum: `sha256:${buildDeterministicHex(`${snapshotId}-${label}`)}`,
        trigger: "manual",
        deviceLabel: targetSession.deviceLabel,
        browserLabel: targetSession.browserLabel,
      };

      const newActivity: SyncActivity = {
        id: activityId,
        workspaceId,
        sessionId: targetSession.id,
        snapshotId,
        category: "capture",
        title: isOnline
          ? "Manual checkpoint captured"
          : "Offline checkpoint queued",
        description: `Captured "${label}" (${targetSession.tabCount} tabs) in local demo state.`,
        timestamp,
        status: nextSyncStatus,
        payloadBytes: newSnapshot.sizeBytes,
        retryCount: 0,
      };

      const newRecoveryPoint: RecoveryPoint = {
        id: recoveryId,
        workspaceId,
        sessionId: targetSession.id,
        snapshotId,
        title: `Restore ${label}`,
        description: `Manual checkpoint for ${targetSession.name} (${targetSession.tabCount} tabs preserved).`,
        createdAt: timestamp,
        priority: targetSession.status === "interrupted" ? "warning" : "healthy",
        readinessPercent: Math.max(targetSession.recoveryReadinessPercent, 95),
        status: "available",
        isRecommended: true,
      };

      const updatedSessions = state.sessions.map((session) =>
        session.id === targetSession.id
          ? {
            ...session,
            capturedAt: timestamp,
            lastActivityAt: timestamp,
            snapshotCount: session.snapshotCount + 1,
            isRecoverable: true,
            latestSnapshotId: snapshotId,
          }
          : session,
      );

      return {
        ...state,
        sessions: updatedSessions,
        snapshots: [newSnapshot, ...state.snapshots],
        recoveryPoints: [newRecoveryPoint, ...state.recoveryPoints],
        syncActivities: [newActivity, ...state.syncActivities],
        lastSyncAt: isOnline ? timestamp : state.lastSyncAt,
      };
    }

    case "RESTORE_SNAPSHOT": {
      const { snapshotId, timestamp } = action.payload;
      const targetSnapshot = state.snapshots.find((s) => s.id === snapshotId);
      if (!targetSnapshot || targetSnapshot.status === "expired") {
        return state;
      }

      const targetSession = state.sessions.find(
        (s) =>
          s.id === targetSnapshot.sessionId &&
          s.workspaceId === targetSnapshot.workspaceId,
      );
      if (!targetSession) {
        return state;
      }

      const isOnline = state.connectionStatus === "online";
      const activityId = createNextId(
        "act",
        state.syncActivities.map((a) => a.id),
        `restore-${snapshotId}-${timestamp}`,
      );

      const restoreActivity: SyncActivity = {
        id: activityId,
        workspaceId: targetSnapshot.workspaceId,
        sessionId: targetSession.id,
        snapshotId: targetSnapshot.id,
        category: "restore",
        title: "Snapshot state restored",
        description: `Restored "${targetSnapshot.name}" onto ${targetSession.name} in local demo state.`,
        timestamp,
        status: isOnline ? "synced" : "pending",
        payloadBytes: targetSnapshot.sizeBytes,
        retryCount: 0,
      };

      return {
        ...state,
        sessions: state.sessions.map((session) =>
          session.id === targetSession.id
            ? {
              ...session,
              status: "restored",
              lastActivityAt: timestamp,
              interruptionReason: undefined,
              recoveryReadinessPercent: Math.max(
                session.recoveryReadinessPercent,
                96,
              ),
              latestSnapshotId: targetSnapshot.id,
            }
            : session,
        ),
        snapshots: state.snapshots.map((snapshot) =>
          snapshot.id === targetSnapshot.id
            ? { ...snapshot, status: "restored" }
            : snapshot,
        ),
        recoveryPoints: state.recoveryPoints.map((point) =>
          point.snapshotId === targetSnapshot.id
            ? { ...point, status: "restored", priority: "healthy" }
            : point,
        ),
        syncActivities: [restoreActivity, ...state.syncActivities],
        lastSyncAt: isOnline ? timestamp : state.lastSyncAt,
      };
    }

    case "RESTORE_SESSION": {
      const { sessionId, snapshotId, timestamp } = action.payload;
      const targetSession = state.sessions.find((s) => s.id === sessionId);
      if (!targetSession) {
        return state;
      }

      const resolvedSnapshotId = snapshotId ?? targetSession.latestSnapshotId;
      const targetSnapshot = resolvedSnapshotId
        ? state.snapshots.find(
          (s) =>
            s.id === resolvedSnapshotId &&
            s.sessionId === targetSession.id &&
            s.workspaceId === targetSession.workspaceId &&
            s.status !== "expired",
        )
        : undefined;

      if (!targetSnapshot) {
        return state;
      }

      const isOnline = state.connectionStatus === "online";
      const activityId = createNextId(
        "act",
        state.syncActivities.map((a) => a.id),
        `restore-sess-${sessionId}-${timestamp}`,
      );

      const restoreActivity: SyncActivity = {
        id: activityId,
        workspaceId: targetSession.workspaceId,
        sessionId: targetSession.id,
        snapshotId: targetSnapshot.id,
        category: "restore",
        title: "Session workflow recovered",
        description: `Recovered ${targetSession.name} using "${targetSnapshot.name}" in local demo state.`,
        timestamp,
        status: isOnline ? "synced" : "pending",
        payloadBytes: targetSnapshot.sizeBytes,
        retryCount: 0,
      };

      return {
        ...state,
        sessions: state.sessions.map((session) =>
          session.id === targetSession.id
            ? {
              ...session,
              status: "restored",
              lastActivityAt: timestamp,
              interruptionReason: undefined,
              recoveryReadinessPercent: Math.max(
                session.recoveryReadinessPercent,
                96,
              ),
              latestSnapshotId: targetSnapshot.id,
            }
            : session,
        ),
        snapshots: state.snapshots.map((snapshot) =>
          snapshot.id === targetSnapshot.id
            ? { ...snapshot, status: "restored" }
            : snapshot,
        ),
        recoveryPoints: state.recoveryPoints.map((point) =>
          point.snapshotId === targetSnapshot.id
            ? { ...point, status: "restored", priority: "healthy" }
            : point,
        ),
        syncActivities: [restoreActivity, ...state.syncActivities],
        lastSyncAt: isOnline ? timestamp : state.lastSyncAt,
      };
    }

    case "SWITCH_WORKSPACE": {
      const exists = state.workspaces.some(
        (w) => w.id === action.payload.workspaceId,
      );
      if (!exists || state.activeWorkspaceId === action.payload.workspaceId) {
        return state;
      }
      return {
        ...state,
        activeWorkspaceId: action.payload.workspaceId,
      };
    }

    case "GO_OFFLINE": {
      if (state.connectionStatus === "offline") {
        return state;
      }
      const activityId = createNextId(
        "act",
        state.syncActivities.map((a) => a.id),
        `offline-${action.payload.timestamp}`,
      );
      const connectionEvent: SyncActivity = {
        id: activityId,
        workspaceId: state.activeWorkspaceId,
        category: "connection",
        title: "Simulated offline mode enabled",
        description:
          "New captures and updates stay queued in local demo memory until reconnected.",
        timestamp: action.payload.timestamp,
        status: "synced",
        retryCount: 0,
      };
      return {
        ...state,
        connectionStatus: "offline",
        syncActivities: [connectionEvent, ...state.syncActivities],
      };
    }

    case "GO_ONLINE": {
      if (state.connectionStatus === "online") {
        return state;
      }
      const activityId = createNextId(
        "act",
        state.syncActivities.map((a) => a.id),
        `online-${action.payload.timestamp}`,
      );
      const connectionEvent: SyncActivity = {
        id: activityId,
        workspaceId: state.activeWorkspaceId,
        category: "connection",
        title: "Simulated connection restored",
        description:
          "Online demo state restored. Queued operations remain pending until flushed.",
        timestamp: action.payload.timestamp,
        status: "synced",
        retryCount: 0,
      };
      return {
        ...state,
        connectionStatus: "online",
        syncActivities: [connectionEvent, ...state.syncActivities],
      };
    }

    case "FLUSH_PENDING_SYNC": {
      if (state.connectionStatus === "offline") {
        return state;
      }
      const { workspaceId, timestamp } = action.payload;
      const flushedSnapshotIds = new Set<string>();
      let changed = false;

      const updatedActivities = state.syncActivities.map((activity) => {
        const matchesScope = !workspaceId || activity.workspaceId === workspaceId;
        if (
          matchesScope &&
          (activity.status === "pending" || activity.status === "syncing")
        ) {
          changed = true;
          if (activity.snapshotId) {
            flushedSnapshotIds.add(activity.snapshotId);
          }
          return {
            ...activity,
            status: "synced" as const,
            timestamp,
          };
        }
        return activity;
      });

      if (!changed) {
        return state;
      }

      const updatedSnapshots = state.snapshots.map((snapshot) => {
        const matchesScope = !workspaceId || snapshot.workspaceId === workspaceId;
        if (
          matchesScope &&
          (flushedSnapshotIds.has(snapshot.id) ||
            snapshot.syncStatus === "pending" ||
            snapshot.syncStatus === "syncing")
        ) {
          return { ...snapshot, syncStatus: "synced" as const };
        }
        return snapshot;
      });

      return {
        ...state,
        snapshots: updatedSnapshots,
        syncActivities: updatedActivities,
        lastSyncAt: timestamp,
      };
    }

    case "RETRY_SYNC_ACTIVITY": {
      if (state.connectionStatus === "offline") {
        return state;
      }
      const { activityId, timestamp } = action.payload;
      const targetActivity = state.syncActivities.find(
        (item) => item.id === activityId,
      );
      if (!targetActivity || targetActivity.status !== "failed") {
        return state;
      }

      const updatedActivities = state.syncActivities.map((activity) =>
        activity.id === activityId
          ? {
            ...activity,
            status: "synced" as const,
            retryCount: activity.retryCount + 1,
            errorMessage: undefined,
            timestamp,
          }
          : activity,
      );

      const updatedSnapshots = targetActivity.snapshotId
        ? state.snapshots.map((snapshot) =>
          snapshot.id === targetActivity.snapshotId &&
            snapshot.syncStatus === "failed"
            ? { ...snapshot, syncStatus: "synced" as const }
            : snapshot,
        )
        : state.snapshots;

      return {
        ...state,
        snapshots: updatedSnapshots,
        syncActivities: updatedActivities,
        lastSyncAt: timestamp,
      };
    }

    case "ADD_NOTIFICATION": {
      const exists = state.notifications.some(
        (item) => item.id === action.payload.notification.id,
      );
      if (exists) {
        return state;
      }
      return {
        ...state,
        notifications: [action.payload.notification, ...state.notifications],
      };
    }

    case "MARK_NOTIFICATION_READ":
      return {
        ...state,
        notifications: state.notifications.map((item) =>
          item.id === action.payload.notificationId
            ? { ...item, read: true }
            : item,
        ),
      };

    case "MARK_ALL_NOTIFICATIONS_READ":
      return {
        ...state,
        notifications: state.notifications.map((item) =>
          !action.payload?.workspaceId ||
            item.workspaceId === action.payload.workspaceId
            ? { ...item, read: true }
            : item,
        ),
      };

    case "DISMISS_NOTIFICATION":
      return {
        ...state,
        notifications: state.notifications.filter(
          (item) => item.id !== action.payload.notificationId,
        ),
      };

    case "UPDATE_SESSION_STATUS":
      return {
        ...state,
        sessions: state.sessions.map((session) =>
          session.id === action.payload.sessionId
            ? {
              ...session,
              status: action.payload.status,
              lastActivityAt: action.payload.timestamp,
              interruptionReason:
                action.payload.status === "active" ||
                  action.payload.status === "restored"
                  ? undefined
                  : session.interruptionReason,
            }
            : session,
        ),
      };

    case "UPDATE_SNAPSHOT_STATUS":
      return {
        ...state,
        snapshots: state.snapshots.map((snapshot) =>
          snapshot.id === action.payload.snapshotId
            ? {
              ...snapshot,
              status: action.payload.status,
              syncStatus: action.payload.syncStatus ?? snapshot.syncStatus,
            }
            : snapshot,
        ),
      };

    case "UPDATE_PREFERENCES":
      return {
        ...state,
        preferences: {
          ...state.preferences,
          ...action.payload,
        },
      };

    default:
      return assertNever(action);
  }
}

export interface DashboardShellProps {
  initialSection?: DashboardSection;
}

export function DashboardShell({
  initialSection = "overview",
}: DashboardShellProps) {
  const [state, dispatch] = useReducer(relayReducer, initialDashboardState);
  const [activeSection, setActiveSection] =
    useState<DashboardSection>(initialSection);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [modalState, setModalState] = useState<DashboardModalState>(null);
  const [isCapturing, setIsCapturing] = useState(false);
  const [isRestoring, setIsRestoring] = useState(false);
  const [isSyncing, setIsSyncing] = useState(false);
  const [toasts, setToasts] = useState<ToastMessage[]>([]);

  // Stage 29: Live backend & extension integration state
  const [liveSession, setLiveSession] = useState<RelayLiveAuthSession | null>(null);
  const [runtimeMode, setRuntimeMode] = useState<"demo" | "live">("demo");
  const [liveLoading, setLiveLoading] = useState(false);
  const [isManualRefreshing, setIsManualRefreshing] = useState(false);
  const [liveError, setLiveError] = useState<string | null>(null);
  const [liveWorkspaces, setLiveWorkspaces] = useState<Workspace[]>([]);
  const [liveActiveWorkspaceId, setLiveActiveWorkspaceId] = useState<string>("");
  const [liveSessions, setLiveSessions] = useState<Session[]>([]);
  const [liveSnapshots, setLiveSnapshots] = useState<Snapshot[]>([]);
  const [liveRemoteSnapshotTotal, setLiveRemoteSnapshotTotal] = useState<number | null>(null);
  const [liveRecoveryPoints, setLiveRecoveryPoints] = useState<RecoveryPoint[]>([]);
  const [liveActivities, setLiveActivities] = useState<SyncActivity[]>([]);
  const [liveDevices, setLiveDevices] = useState<LiveDeviceDto[]>([]);
  const [liveConflicts, setLiveConflicts] = useState<LiveConflictDto[]>([]);
  const [extensionId, setExtensionIdState] = useState<string>("");
  const [extensionBridge, setExtensionBridge] = useState<ExtensionBridgeResult | null>(null);
  const [isTestingExtension, setIsTestingExtension] = useState<boolean>(false);
  const [browserOnline, setBrowserOnline] = useState<boolean>(true);
  const [tabHistoryPrefs, setTabHistoryPrefs] = useState<LocalTabHistoryPreferences>(
    DEFAULT_LOCAL_TAB_HISTORY_PREFERENCES,
  );
  const [isComparing, setIsComparing] = useState(false);
  const [comparisonDiff, setComparisonDiff] = useState<SnapshotComparisonDiff | null>(null);
  const [comparisonError, setComparisonError] = useState<string | null>(null);
  const [timeTravelNotice, setTimeTravelNotice] = useState<TimeTravelRestoreNotice | null>(null);
  const [intelligenceReport, setIntelligenceReport] = useState<RecoveryIntelligenceReport | null>(null);
  const [resolvingConflictId, setResolvingConflictId] = useState<string | null>(null);
  const [liveConnectionState, setLiveConnectionState] = useState<LiveConnectionState>("CONNECTING");
  const [realtimeTransport, setRealtimeTransport] = useState<RealtimeTransportMode>("polling_fallback");
  const [liveLastSyncedAt, setLiveLastSyncedAt] = useState<string | null>(null);
  const [livePreferences, setLivePreferences] = useState<DashboardState["preferences"] | null>(null);

  const timeoutsRef = useRef<number[]>([]);
  const toastSeqRef = useRef(0);
  const isRestoringRef = useRef(false);

  useEffect(() => {
    const activeTimeouts = timeoutsRef.current;
    return () => {
      activeTimeouts.forEach((id) => window.clearTimeout(id));
    };
  }, []);

  const scheduleTimeout = useCallback((fn: () => void, delayMs: number) => {
    const id = window.setTimeout(() => {
      timeoutsRef.current = timeoutsRef.current.filter((item) => item !== id);
      fn();
    }, delayMs);
    timeoutsRef.current.push(id);
  }, []);

  const pushToast = useCallback(
    (
      type: NotificationType,
      title: string,
      description?: string,
      options?: { durationMs?: number },
    ) => {
      toastSeqRef.current += 1;
      const id = `toast-${toastSeqRef.current}`;
      const durationMs = getToastDurationMs(type, options?.durationMs);
      setToasts((prev) => [{ id, type, title, description }, ...prev].slice(0, 4));
      scheduleTimeout(() => {
        setToasts((prev) => prev.filter((item) => item.id !== id));
      }, durationMs);
    },
    [scheduleTimeout],
  );

  const dismissToast = useCallback((id: string) => {
    setToasts((prev) => prev.filter((item) => item.id !== id));
  }, []);

  const isLiveMode = runtimeMode === "live" && liveSession !== null;

  const activeUser = useMemo<DemoUser>(() => {
    if (!isLiveMode || !liveSession) {
      return demoUser;
    }
    const label = liveSession.user.email ?? liveSession.user.id;
    return {
      id: liveSession.user.id,
      name: label.split("@")[0] || "Authenticated User",
      email: label,
      role: "Authenticated Member",
      initials: label.slice(0, 2).toUpperCase(),
      storageModeLabel: "Live Supabase Backend",
    };
  }, [isLiveMode, liveSession]);

  const liveSessionRef = useRef<RelayLiveAuthSession | null>(liveSession);
  const liveActiveWorkspaceIdRef = useRef<string>(liveActiveWorkspaceId);
  const extensionIdRef = useRef<string>(extensionId);
  const isLiveModeRef = useRef<boolean>(isLiveMode);
  const hasInitialLiveLoadRef = useRef<boolean>(false);
  const initialUserLoadedRef = useRef<string | null>(null);
  const inFlightLiveRefreshRef = useRef<Promise<boolean> | null>(null);
  const inFlightBridgeProbeRef = useRef<Promise<ExtensionBridgeResult> | null>(null);
  const lastExtSyncMarkerRef = useRef<string | null>(null);
  const inspectedPayloadCacheRef = useRef<Map<string, InspectedSnapshotPayloadState>>(new Map());
  const [inspectedPayload, setInspectedPayload] = useState<InspectedSnapshotPayloadState | null>(null);
  const livePreferencesRef = useRef<DashboardState["preferences"] | null>(livePreferences);
  const apiClientRef = useRef<ReturnType<typeof createRelayApiClient> | null>(null);

  const getApiClient = useCallback(() => {
    if (!apiClientRef.current) {
      apiClientRef.current = createRelayApiClient({
        getSession: () => liveSessionRef.current,
        onSessionUpdated: (next) => {
          liveSessionRef.current = next;
          setLiveSession((prev) => {
            if (
              prev &&
              next &&
              prev.accessToken === next.accessToken &&
              prev.refreshToken === next.refreshToken &&
              prev.expiresAt === next.expiresAt &&
              prev.user.id === next.user.id
            ) {
              return prev;
            }
            return next;
          });
          if (!next) {
            hasInitialLiveLoadRef.current = false;
            initialUserLoadedRef.current = null;
            setRuntimeMode("demo");
            setLiveError("Authentication expired; sign in again for live continuity.");
          }
        },
      });
    }
    return apiClientRef.current;
  }, []);

  const refreshExtensionBridge = useCallback(
    async (
      targetId: string,
      options?: { userInitiated?: boolean },
    ): Promise<ExtensionBridgeResult> => {
      if (inFlightBridgeProbeRef.current !== null) {
        return inFlightBridgeProbeRef.current;
      }

      if (options?.userInitiated) {
        setIsTestingExtension(true);
      }

      const task = (async (): Promise<ExtensionBridgeResult> => {
        const res = await probeRelayExtension(targetId, {
          strictIdFormat: true,
          includeTabHistory: true,
          timeoutMs: DEFAULT_EXTENSION_BRIDGE_TIMEOUT_MS,
          isOnline:
            typeof navigator !== "undefined" ? navigator.onLine !== false : true,
        });
        setExtensionBridge((prev) =>
          haveSameSerializedState(prev, res) ? prev : res,
        );
        return res;
      })();

      inFlightBridgeProbeRef.current = task;
      try {
        return await task;
      } finally {
        inFlightBridgeProbeRef.current = null;
        if (options?.userInitiated) {
          setIsTestingExtension(false);
        }
      }
    },
    [],
  );

  const refreshLiveWorkspaceData = useCallback(
    async (
      explicitWorkspaceId?: string,
      options?: { background?: boolean },
    ): Promise<boolean> => {
      const currentSession = liveSessionRef.current;
      if (!currentSession) {
        return false;
      }

      if (inFlightLiveRefreshRef.current !== null) {
        if (options?.background) {
          return inFlightLiveRefreshRef.current;
        }
        await inFlightLiveRefreshRef.current;
      }

      const isBackground = Boolean(options?.background);
      const isInitialLoad = !hasInitialLiveLoadRef.current;
      if (!isBackground && isInitialLoad) {
        setLiveLoading(true);
      } else if (!isBackground) {
        setIsManualRefreshing(true);
      }

      const run = (async (): Promise<boolean> => {
        try {
          const client = getApiClient();
          let workspaces = await client.listWorkspaces();
          if (workspaces.length === 0) {
            const boot = await client.bootstrapWorkspace().catch(() => null);
            if (boot?.workspace) {
              workspaces = [boot.workspace];
            }
          }
          setLiveWorkspaces((prev) =>
            haveSameSerializedState(prev, workspaces) ? prev : workspaces,
          );

          const activeWsId = liveActiveWorkspaceIdRef.current;
          const chosenWorkspace =
            (explicitWorkspaceId
              ? workspaces.find((w) => w.id === explicitWorkspaceId)
              : workspaces.find((w) => w.id === activeWsId)) ??
            workspaces[0];

          if (!chosenWorkspace) {
            setLiveSessions((prev) => (prev.length === 0 ? prev : []));
            setLiveSnapshots((prev) => (prev.length === 0 ? prev : []));
            setLiveRemoteSnapshotTotal(null);
            setLiveRecoveryPoints((prev) => (prev.length === 0 ? prev : []));
            setLiveActivities((prev) => (prev.length === 0 ? prev : []));
            setLiveConflicts((prev) => (prev.length === 0 ? prev : []));
            const devs = await client.listDevices().catch(() => []);
            setLiveDevices((prev) =>
              haveSameSerializedState(prev, devs) ? prev : devs,
            );
            hasInitialLiveLoadRef.current = true;
            setLiveError((prev) => (prev === null ? prev : null));
            return true;
          }

          setLiveActiveWorkspaceId((prev) =>
            prev === chosenWorkspace.id ? prev : chosenWorkspace.id,
          );
          const shouldFetchPreferences =
            !isBackground || livePreferencesRef.current === null;
          const [
            sessionsRes,
            snapRes,
            rpRes,
            actRes,
            devsRes,
            conflictsRes,
            prefsRes,
          ] = await Promise.all([
            client.listSessions(chosenWorkspace.id),
            client.listWorkspaceSnapshots(chosenWorkspace.id, 100, 0, {
              maxPages: 5,
              order: "desc",
            }),
            client.listRecoveryPoints(chosenWorkspace.id),
            client.listSyncActivities(chosenWorkspace.id).catch(() => null),
            client.listDevices().catch(() => null),
            client.listConflicts(chosenWorkspace.id).catch(() => null),
            shouldFetchPreferences
              ? client.getPreferences().catch(() => null)
              : Promise.resolve(null),
          ]);

          setLiveSessions((prev) =>
            haveSameSerializedState(prev, sessionsRes) ? prev : sessionsRes,
          );
          setLiveSnapshots((prev) =>
            haveSameSerializedState(prev, snapRes.snapshots)
              ? prev
              : snapRes.snapshots,
          );
          setLiveRemoteSnapshotTotal((prev) =>
            prev === snapRes.totalCount ? prev : snapRes.totalCount,
          );
          setLiveRecoveryPoints((prev) =>
            haveSameSerializedState(prev, rpRes) ? prev : rpRes,
          );
          if (actRes !== null) {
            setLiveActivities((prev) =>
              haveSameSerializedState(prev, actRes) ? prev : actRes,
            );
          }
          if (devsRes !== null) {
            setLiveDevices((prev) =>
              haveSameSerializedState(prev, devsRes) ? prev : devsRes,
            );
          }
          if (conflictsRes !== null) {
            setLiveConflicts((prev) =>
              haveSameSerializedState(prev, conflictsRes) ? prev : conflictsRes,
            );
          }
          if (prefsRes) {
            setLivePreferences((prev) =>
              haveSameSerializedState(prev, prefsRes) ? prev : prefsRes,
            );
          }

          const intel = await buildLiveRecoveryIntelligence({
            snapshotItems: snapRes.rawItems,
            downloadedPayloads: new Map<string, LiveSnapshotPayloadDto>(),
            conflicts: conflictsRes ?? [],
            targetSessionId: sessionsRes[0]?.id ?? null,
          });
          setIntelligenceReport((prev) =>
            haveSameSerializedState(prev, intel) ? prev : intel,
          );
          hasInitialLiveLoadRef.current = true;
          setLiveLastSyncedAt(new Date().toISOString());
          setLiveError((prev) => (prev === null ? prev : null));
          return true;
        } catch (err) {
          const message =
            err instanceof RelayApiError
              ? err.message
              : "Failed to load live continuity data.";
          setLiveError((prev) => (prev === message ? prev : message));
          return false;
        } finally {
          if (!isBackground && isInitialLoad) {
            setLiveLoading(false);
          } else if (!isBackground) {
            setIsManualRefreshing(false);
          }
        }
      })();

      inFlightLiveRefreshRef.current = run;
      try {
        return await run;
      } finally {
        inFlightLiveRefreshRef.current = null;
      }
    },
    [getApiClient],
  );

  const refreshLiveWorkspaceDataRef = useRef(refreshLiveWorkspaceData);

  useEffect(() => {
    liveSessionRef.current = liveSession;
    liveActiveWorkspaceIdRef.current = liveActiveWorkspaceId;
    extensionIdRef.current = extensionId;
    isLiveModeRef.current = isLiveMode;
    livePreferencesRef.current = livePreferences;
    refreshLiveWorkspaceDataRef.current = refreshLiveWorkspaceData;
  }, [
    liveSession,
    liveActiveWorkspaceId,
    extensionId,
    isLiveMode,
    livePreferences,
    refreshLiveWorkspaceData,
  ]);

  useEffect(() => {
    if (!extensionBridge?.connected) {
      return;
    }
    const nextMarker = [
      extensionBridge.telemetry.lastCaptureAt ?? "",
      extensionBridge.telemetry.sync.lastSyncAt ?? "",
      String(extensionBridge.telemetry.outbox.completedCount ?? 0),
      String(extensionBridge.telemetry.storageUsage.snapshotCount),
    ].join("|");
    const prevMarker = lastExtSyncMarkerRef.current;
    lastExtSyncMarkerRef.current = nextMarker;
    if (
      prevMarker !== null &&
      prevMarker !== nextMarker &&
      isLiveModeRef.current &&
      liveActiveWorkspaceIdRef.current
    ) {
      void refreshLiveWorkspaceDataRef.current(liveActiveWorkspaceIdRef.current, {
        background: true,
      });
    }
  }, [extensionBridge]);

  useEffect(() => {
    const timerId = window.setTimeout(() => {
      setBrowserOnline(
        typeof navigator !== "undefined" ? navigator.onLine !== false : true,
      );
      setTabHistoryPrefs(loadLocalTabHistoryPreferences());
      const storedExtId = getConfiguredExtensionId();
      setExtensionIdState(storedExtId);
      extensionIdRef.current = storedExtId;
      void refreshExtensionBridge(storedExtId);

      const params = new URLSearchParams(window.location.search);
      const requestedMode = params.get("mode");
      const storedSession = loadStoredAuthSession();
      if (requestedMode !== "demo" && storedSession) {
        setLiveSession(storedSession);
        setRuntimeMode("live");
      }
    }, 0);
    return () => {
      window.clearTimeout(timerId);
    };
  }, [refreshExtensionBridge]);

  useEffect(() => {
    const handleOnline = () => {
      setBrowserOnline(true);
      const currentExtId = extensionIdRef.current;
      if (currentExtId) {
        void refreshExtensionBridge(currentExtId);
      }
      if (isLiveModeRef.current && liveActiveWorkspaceIdRef.current) {
        void refreshLiveWorkspaceDataRef.current(liveActiveWorkspaceIdRef.current, {
          background: true,
        });
      }
    };
    const handleOffline = () => {
      setBrowserOnline(false);
    };
    window.addEventListener("online", handleOnline);
    window.addEventListener("offline", handleOffline);
    return () => {
      window.removeEventListener("online", handleOnline);
      window.removeEventListener("offline", handleOffline);
    };
  }, [refreshExtensionBridge]);

  useEffect(() => {
    if (!extensionId) {
      return;
    }
    const handleFocusOrVisible = () => {
      if (
        typeof document !== "undefined" &&
        document.visibilityState === "hidden"
      ) {
        return;
      }
      void refreshExtensionBridge(extensionId);
    };
    window.addEventListener("focus", handleFocusOrVisible);
    document.addEventListener("visibilitychange", handleFocusOrVisible);
    const bridgePollId = window.setInterval(() => {
      if (
        typeof document === "undefined" ||
        document.visibilityState !== "hidden"
      ) {
        void refreshExtensionBridge(extensionId);
      }
    }, 10_000);
    return () => {
      window.clearInterval(bridgePollId);
      window.removeEventListener("focus", handleFocusOrVisible);
      document.removeEventListener("visibilitychange", handleFocusOrVisible);
    };
  }, [extensionId, refreshExtensionBridge]);

  const liveSessionUserId = liveSession?.user.id ?? null;

  useEffect(() => {
    if (runtimeMode !== "live" || !liveSessionUserId) {
      initialUserLoadedRef.current = null;
      return;
    }
    if (initialUserLoadedRef.current === liveSessionUserId) {
      return;
    }
    initialUserLoadedRef.current = liveSessionUserId;
    const timerId = window.setTimeout(() => {
      void refreshLiveWorkspaceDataRef.current(undefined, { background: false });
    }, 0);
    return () => {
      window.clearTimeout(timerId);
    };
  }, [runtimeMode, liveSessionUserId]);

  useEffect(() => {
    if (!isLiveMode || !liveSessionUserId || !liveActiveWorkspaceId) {
      return;
    }
    const currentAccessToken = liveSessionRef.current?.accessToken ?? "";
    const unsubscribe = subscribeToRelayRealtime({
      accessToken: currentAccessToken,
      userId: liveSessionUserId,
      workspaceId: liveActiveWorkspaceId,
      onChange: () =>
        refreshLiveWorkspaceDataRef.current(liveActiveWorkspaceId, {
          background: true,
        }),
      onStateChange: (nextState, nextTransport) => {
        setLiveConnectionState((prev) => (prev === nextState ? prev : nextState));
        setRealtimeTransport((prev) =>
          prev === nextTransport ? prev : nextTransport,
        );
      },
    });
    return () => {
      unsubscribe();
    };
  }, [isLiveMode, liveSessionUserId, liveActiveWorkspaceId]);

  useEffect(() => {
    if (!isLiveMode || modalState?.type !== "inspect-snapshot") {
      return;
    }
    const targetSnapshotId = modalState.snapshotId;
    const cached = inspectedPayloadCacheRef.current.get(targetSnapshotId);
    let cancelled = false;
    const timerId = window.setTimeout(() => {
      if (cancelled) return;
      if (cached && !cached.error) {
        setInspectedPayload(cached);
        return;
      }
      setInspectedPayload({
        snapshotId: targetSnapshotId,
        loading: true,
        error: null,
        tabs: [],
      });
      void getApiClient()
        .getSnapshotPayload(targetSnapshotId)
        .then((payload) => {
          if (cancelled) return;
          const nextState: InspectedSnapshotPayloadState = {
            snapshotId: targetSnapshotId,
            loading: false,
            error: null,
            tabs: sanitizeSnapshotTabsForInspection(payload.preservedTabs),
          };
          inspectedPayloadCacheRef.current.set(targetSnapshotId, nextState);
          setInspectedPayload(nextState);
        })
        .catch((err) => {
          if (cancelled) return;
          setInspectedPayload({
            snapshotId: targetSnapshotId,
            loading: false,
            error:
              err instanceof Error
                ? err.message
                : "Unable to load preserved tabs from backend storage.",
            tabs: [],
          });
        });
    }, 0);

    return () => {
      cancelled = true;
      window.clearTimeout(timerId);
    };
  }, [isLiveMode, modalState, getApiClient]);

  const activeWorkspace = useMemo(() => {
    if (isLiveMode && liveWorkspaces.length > 0) {
      return (
        liveWorkspaces.find((w) => w.id === liveActiveWorkspaceId) ??
        liveWorkspaces[0]!
      );
    }
    return (
      state.workspaces.find((w) => w.id === state.activeWorkspaceId) ??
      state.workspaces[0]
    );
  }, [
    isLiveMode,
    liveWorkspaces,
    liveActiveWorkspaceId,
    state.workspaces,
    state.activeWorkspaceId,
  ]);

  const workspaceSessions = useMemo(
    () =>
      isLiveMode
        ? liveSessions
        : state.sessions.filter((s) => s.workspaceId === activeWorkspace.id),
    [isLiveMode, liveSessions, state.sessions, activeWorkspace.id],
  );

  const workspaceSnapshots = useMemo(
    () =>
      isLiveMode
        ? liveSnapshots
        : state.snapshots.filter((s) => s.workspaceId === activeWorkspace.id),
    [isLiveMode, liveSnapshots, state.snapshots, activeWorkspace.id],
  );

  const workspaceRecoveryPoints = useMemo(
    () =>
      isLiveMode
        ? liveRecoveryPoints
        : state.recoveryPoints.filter((r) => r.workspaceId === activeWorkspace.id),
    [isLiveMode, liveRecoveryPoints, state.recoveryPoints, activeWorkspace.id],
  );

  const workspaceActivities = useMemo(
    () =>
      isLiveMode
        ? liveActivities
        : state.syncActivities.filter((a) => a.workspaceId === activeWorkspace.id),
    [isLiveMode, liveActivities, state.syncActivities, activeWorkspace.id],
  );

  const reconciledWorkspaceActivities = useMemo(
    () =>
      isLiveMode
        ? reconcileCaptureActivitiesWithSnapshots(
            workspaceActivities,
            workspaceSnapshots,
          )
        : workspaceActivities,
    [isLiveMode, workspaceActivities, workspaceSnapshots],
  );

  const workspaceNotifications = useMemo(
    () =>
      isLiveMode
        ? []
        : state.notifications.filter((n) => n.workspaceId === activeWorkspace.id),
    [isLiveMode, state.notifications, activeWorkspace.id],
  );

  useEffect(() => {
    if (isLiveMode) return;
    let active = true;
    const demoRecords: PersistedSnapshotRecord[] = workspaceSnapshots.map((s) => ({
      id: s.id,
      schemaVersion: 1,
      canonical: {
        schemaVersion: 1,
        capturedAt: s.createdAt,
        trigger: s.trigger === "auto" ? "periodic" : "manual",
        backendTrigger: s.trigger === "auto" ? "auto" : "manual",
        captureMode: "full",
        activeWindowId: 1,
        activeTabId: 1,
        summary: {
          windowCount: 1,
          tabCount: s.tabCount,
          omittedTabCount: 0,
          redactedUrlCount: 0,
          primaryDomain: "relay-demo.local",
          primaryTitle: s.name,
        },
        windows: [
          {
            windowId: 1,
            type: "normal",
            focused: true,
            state: "normal",
            activeTabId: 1,
            tabCount: s.preservedTabs.length,
            tabs: s.preservedTabs.map((path, idx) => ({
              tabId: idx + 1,
              windowId: 1,
              index: idx,
              url: `https://relay-demo.local${path.startsWith("/") ? path : `/${path}`}`,
              title: path,
              active: idx === 0,
              pinned: false,
              status: "complete",
              discarded: false,
              openerTabId: null,
            })),
          },
        ],
      },
      backendPayload: {
        name: s.name,
        description: s.description,
        trigger: s.trigger === "auto" ? "auto" : "manual",
        preservedTabs: [],
        formDraftCount: s.formDraftCount,
        scrollPositionSaved: s.scrollPositionSaved,
      },
      canonicalByteLength: s.sizeBytes,
      backendPayloadByteLength: s.sizeBytes,
      checksumSha256: s.checksum,
      stateFingerprint: s.checksum,
      idempotencyKey: s.id,
      workspaceId: s.workspaceId,
      sessionId: s.sessionId,
      trigger: s.trigger === "auto" ? "periodic" : "manual",
      localStatus: s.syncStatus === "synced" ? "synced" : "stored",
      isProtectedRecoveryPoint: true,
      createdAt: s.createdAt,
      updatedAt: s.createdAt,
      cloudSnapshotId: null,
      sourceDeviceLabel: s.deviceLabel,
    }));

    void (async () => {
      // Build authentic Stage 28 candidate scores for demo mode too (with checksum verified skipped only via timeline status)
      const intel = await analyzeRecoveryIntelligence({
        localSnapshots: [],
        remoteSnapshots: demoRecords.map((d) => ({
          id: d.id,
          workspaceId: d.workspaceId ?? activeWorkspace.id,
          sessionId: d.sessionId ?? "",
          userId: demoUser.id,
          deviceId: "demo-dev",
          deviceLabel: d.sourceDeviceLabel ?? "Demo Browser",
          parentSnapshotId: null,
          name: d.backendPayload.name,
          description: d.backendPayload.description,
          status: "available",
          syncStatus: "synced",
          trigger: "manual",
          tabCount: d.canonical.summary.tabCount,
          formDraftCount: d.backendPayload.formDraftCount,
          scrollPositionSaved: d.backendPayload.scrollPositionSaved,
          sizeBytes: d.canonicalByteLength,
          checksumSha256: "a".repeat(64),
          idempotencyKey: d.idempotencyKey,
          createdAt: d.createdAt,
        })),
        targetSessionId: workspaceSessions[0]?.id ?? null,
      });
      if (active) {
        setIntelligenceReport(intel);
      }
    })();
    return () => {
      active = false;
    };
  }, [isLiveMode, workspaceSnapshots, workspaceSessions, activeWorkspace.id]);

  const metrics = useMemo<DashboardMetrics>(() => {
    const activeSessionsCount = workspaceSessions.filter(
      (s) => s.status === "active",
    ).length;
    const recoverableSessionsCount = workspaceSessions.filter(
      (s) => s.isRecoverable,
    ).length;
    const interruptedSessionsCount = workspaceSessions.filter(
      (s) => s.status === "interrupted",
    ).length;
    const savedSnapshotsCount = resolveDashboardSavedSnapshotCount({
      isLiveMode,
      liveWorkspaceSnapshotCount: workspaceSnapshots.length,
      liveWorkspaceTotalCount: liveRemoteSnapshotTotal,
      extensionRemoteSnapshotCount: extensionBridge?.connected
        ? extensionBridge.telemetry.remoteSnapshotCount
        : undefined,
    });
    const queueCounts = deriveDashboardUploadQueueCounts({
      isLiveMode,
      extensionTelemetry: extensionBridge?.connected
        ? extensionBridge.telemetry
        : null,
      activities: reconciledWorkspaceActivities,
    });
    const pendingSyncCount = queueCounts.pendingCount;
    const failedSyncCount = queueCounts.failedCount;

    const avgSessionReadiness =
      workspaceSessions.length > 0
        ? workspaceSessions.reduce(
          (sum, s) => sum + s.recoveryReadinessPercent,
          0,
        ) / workspaceSessions.length
        : 100;
    const recoveryHealthPercent = Math.max(
      0,
      Math.min(100, Math.round(avgSessionReadiness - failedSyncCount * 3)),
    );

    const latestCaptureAt =
      workspaceSnapshots.length > 0
        ? [...workspaceSnapshots].sort(
          (a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt),
        )[0].createdAt
        : null;

    return {
      activeSessionsCount,
      recoverableSessionsCount,
      interruptedSessionsCount,
      savedSnapshotsCount,
      pendingSyncCount,
      failedSyncCount,
      recoveryHealthPercent,
      latestCaptureAt,
    };
  }, [
    workspaceSessions,
    workspaceSnapshots,
    reconciledWorkspaceActivities,
    extensionBridge,
    isLiveMode,
    liveRemoteSnapshotTotal,
  ]);

  // Overview-scoped global search filtering (dedicated views combine globalSearchQuery + local filters themselves)
  const overviewFilteredActivities = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) {
      return reconciledWorkspaceActivities;
    }
    const sessionsById = new Map(workspaceSessions.map((s) => [s.id, s]));
    return reconciledWorkspaceActivities.filter((item) => {
      const session = item.sessionId ? sessionsById.get(item.sessionId) : undefined;
      return [
        item.title,
        item.description,
        item.category,
        item.errorMessage ?? "",
        session?.name ?? "",
      ]
        .join(" ")
        .toLowerCase()
        .includes(q);
    });
  }, [reconciledWorkspaceActivities, workspaceSessions, searchQuery]);

  const overviewFilteredSnapshots = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) {
      return workspaceSnapshots;
    }
    const sessionsById = new Map(workspaceSessions.map((s) => [s.id, s]));
    return workspaceSnapshots.filter((snap) => {
      const session = sessionsById.get(snap.sessionId);
      return [
        snap.name,
        snap.description,
        snap.checksum,
        snap.deviceLabel,
        session?.name ?? "",
      ]
        .join(" ")
        .toLowerCase()
        .includes(q);
    });
  }, [workspaceSnapshots, workspaceSessions, searchQuery]);

  const sidebarBadgeCounts = useMemo<
    Partial<Record<DashboardSection, number>>
  >(() => {
    const attentionRecoveryCount = workspaceRecoveryPoints.filter(
      (rp) => rp.priority === "critical" || rp.priority === "warning",
    ).length;
    return {
      sessions: metrics.interruptedSessionsCount,
      recovery: attentionRecoveryCount,
      sync: metrics.pendingSyncCount + metrics.failedSyncCount,
    };
  }, [workspaceRecoveryPoints, metrics]);

  const handleSelectWorkspace = useCallback(
    (workspaceId: string) => {
      if (isLiveMode) {
        const nextLive = liveWorkspaces.find((w) => w.id === workspaceId);
        if (!nextLive) {
          pushToast("error", "Workspace unavailable", "Selected workspace could not be found.");
          return;
        }
        setLiveActiveWorkspaceId(workspaceId);
        void refreshLiveWorkspaceData(workspaceId);
        return;
      }
      const next = state.workspaces.find((w) => w.id === workspaceId);
      if (!next) {
        pushToast("error", "Workspace unavailable", "Selected workspace could not be found.");
        return;
      }
      dispatch({ type: "SWITCH_WORKSPACE", payload: { workspaceId } });
      pushToast("info", `Switched to ${next.name}`, `${next.environment} demo workspace active.`);
    },
    [isLiveMode, liveWorkspaces, refreshLiveWorkspaceData, state.workspaces, pushToast],
  );

  const handleToggleConnection = useCallback(() => {
    const timestamp = new Date().toISOString();
    if (state.connectionStatus === "online") {
      dispatch({ type: "GO_OFFLINE", payload: { timestamp } });
      pushToast(
        "warning",
        "Simulated offline mode enabled",
        "New captures will remain queued locally until reconnected.",
      );
    } else {
      dispatch({ type: "GO_ONLINE", payload: { timestamp } });
      pushToast(
        "success",
        "Simulated connection restored",
        "You can now flush pending operations or retry failed items.",
      );
    }
  }, [state.connectionStatus, pushToast]);

  const handleConfirmCapture = useCallback(
    async ({ sessionId, snapshotName }: { sessionId: string; snapshotName: string }) => {
      const validSession = workspaceSessions.find((s) => s.id === sessionId);
      if (!validSession) {
        pushToast("error", "Capture failed", "Selected session does not belong to the active workspace.");
        return;
      }

      if (isLiveMode) {
        setIsCapturing(true);
        try {
          await getApiClient().createSnapshot({
            sessionId: validSession.id,
            idempotencyKey: `dash-${validSession.id.slice(0, 8)}-${Date.now()}`,
            name: snapshotName.trim(),
            description: `Dashboard checkpoint for ${validSession.name}`,
            preservedTabs: [
              {
                url: `https://${validSession.domainLabel || "relay.dev"}`,
                title: validSession.name,
                active: true,
                pinned: false,
                windowId: "1",
              },
            ],
          });
          setModalState(null);
          pushToast("success", "Cloud snapshot created", `"${snapshotName}" persisted to backend storage.`);
          await refreshLiveWorkspaceData(activeWorkspace.id);
          if (extensionId) {
            void notifyExtensionRemoteUpdate(extensionId).then(() =>
              refreshExtensionBridge(extensionId),
            );
          }
        } catch (err) {
          pushToast(
            "error",
            "Live capture failed",
            err instanceof Error ? err.message : "Backend rejected snapshot creation.",
          );
        } finally {
          setIsCapturing(false);
        }
        return;
      }

      setIsCapturing(true);
      scheduleTimeout(() => {
        const timestamp = new Date().toISOString();
        dispatch({
          type: "CAPTURE_STATE",
          payload: {
            workspaceId: activeWorkspace.id,
            sessionId: validSession.id,
            snapshotName,
            timestamp,
          },
        });
        setIsCapturing(false);
        setModalState(null);
        pushToast(
          state.connectionStatus === "online" ? "success" : "warning",
          state.connectionStatus === "online"
            ? "Snapshot captured (Demo)"
            : "Snapshot queued offline (Demo)",
          `"${snapshotName}" recorded for ${validSession.name}.`,
        );
      }, 280);
    },
    [
      workspaceSessions,
      isLiveMode,
      getApiClient,
      refreshLiveWorkspaceData,
      extensionId,
      refreshExtensionBridge,
      activeWorkspace.id,
      state.connectionStatus,
      scheduleTimeout,
      pushToast,
    ],
  );

  const executeRestoreSnapshot = useCallback(
    (snapshotId: string) => {
      const resolution = resolveRestoreSnapshotRequest({
        snapshotId,
        snapshots: workspaceSnapshots,
        isLiveMode,
        isRestoring: isRestoringRef.current,
      });

      if (!resolution.ok) {
        if (resolution.reason === "already_in_progress") {
          return;
        }
        setTimeTravelNotice({
          tone: "error",
          title: resolution.title,
          description: resolution.message,
          snapshotId,
        });
        pushToast("error", resolution.title, resolution.message, { durationMs: 9000 });
        return;
      }

      if (resolution.mode === "live_extension_required") {
        if (extensionId) {
          void notifyExtensionRemoteUpdate(extensionId).then(() =>
            refreshExtensionBridge(extensionId),
          );
        }
        setModalState(null);
        setTimeTravelNotice({
          tone: "info",
          title: resolution.title,
          description: resolution.message,
          snapshotId: resolution.snapshot.id,
        });
        pushToast("info", resolution.title, resolution.message, { durationMs: 10000 });
        return;
      }

      isRestoringRef.current = true;
      setIsRestoring(true);
      scheduleTimeout(() => {
        const timestamp = new Date().toISOString();
        dispatch({
          type: "RESTORE_SNAPSHOT",
          payload: { snapshotId: resolution.snapshot.id, timestamp },
        });
        isRestoringRef.current = false;
        setIsRestoring(false);
        setModalState(null);
        setTimeTravelNotice({
          tone: "success",
          title: resolution.title,
          description: resolution.message,
          snapshotId: resolution.snapshot.id,
        });
        pushToast("success", resolution.title, resolution.message);
      }, 300);
    },
    [
      workspaceSnapshots,
      isLiveMode,
      extensionId,
      refreshExtensionBridge,
      scheduleTimeout,
      pushToast,
    ],
  );

  const executeRestoreSession = useCallback(
    (sessionId: string, snapshotId?: string) => {
      const targetSession = workspaceSessions.find((s) => s.id === sessionId);
      const resolvedId = snapshotId ?? targetSession?.latestSnapshotId;
      const targetSnapshot = resolvedId
        ? workspaceSnapshots.find(
          (s) =>
            s.id === resolvedId &&
            s.sessionId === sessionId &&
            s.status !== "expired",
        )
        : undefined;

      if (!targetSession || !targetSnapshot) {
        pushToast(
          "error",
          "Recovery unavailable",
          "No valid restore checkpoint was found for that session.",
        );
        return;
      }

      setIsRestoring(true);
      scheduleTimeout(() => {
        const timestamp = new Date().toISOString();
        dispatch({
          type: "RESTORE_SESSION",
          payload: {
            sessionId: targetSession.id,
            snapshotId: targetSnapshot.id,
            timestamp,
          },
        });
        setIsRestoring(false);
        setModalState(null);
        pushToast(
          "success",
          "Session recovered (Demo)",
          `${targetSession.name} restored from "${targetSnapshot.name}".`,
        );
      }, 300);
    },
    [workspaceSessions, workspaceSnapshots, scheduleTimeout, pushToast],
  );

  const handleRequestRestoreSnapshot = useCallback(
    (snapshotId: string) => {
      const target = workspaceSnapshots.find((s) => s.id === snapshotId);
      if (!target || target.status === "expired") {
        pushToast(
          "error",
          "Snapshot cannot be restored",
          "This snapshot is missing or expired.",
        );
        return;
      }
      if (state.preferences.confirmBeforeRestore) {
        setModalState({ type: "restore-snapshot", snapshotId: target.id });
      } else {
        executeRestoreSnapshot(target.id);
      }
    },
    [
      workspaceSnapshots,
      state.preferences.confirmBeforeRestore,
      executeRestoreSnapshot,
      pushToast,
    ],
  );

  const handleRequestRestoreSession = useCallback(
    (sessionId: string, snapshotId?: string) => {
      const targetSession = workspaceSessions.find((s) => s.id === sessionId);
      const resolvedId = snapshotId ?? targetSession?.latestSnapshotId;
      const targetSnapshot = resolvedId
        ? workspaceSnapshots.find(
          (s) =>
            s.id === resolvedId &&
            s.sessionId === sessionId &&
            s.status !== "expired",
        )
        : undefined;

      if (!targetSession || !targetSnapshot) {
        pushToast(
          "error",
          "No recoverable checkpoint",
          "Capture a snapshot before recovering this session.",
        );
        return;
      }
      if (state.preferences.confirmBeforeRestore) {
        setModalState({
          type: "restore-session",
          sessionId: targetSession.id,
          snapshotId: targetSnapshot.id,
        });
      } else {
        executeRestoreSession(targetSession.id, targetSnapshot.id);
      }
    },
    [
      workspaceSessions,
      workspaceSnapshots,
      state.preferences.confirmBeforeRestore,
      executeRestoreSession,
      pushToast,
    ],
  );

  const handleRetrySync = useCallback(
    async (activityId: string) => {
      if (!browserOnline || (!isLiveMode && state.connectionStatus === "offline")) {
        pushToast(
          "warning",
          isLiveMode ? "Offline — saving locally" : "Offline simulation active",
          "Reconnect online before retrying failed sync operations.",
        );
        return;
      }
      if (isLiveMode) {
        setIsSyncing(true);
        try {
          if (extensionId) {
            await notifyExtensionRemoteUpdate(extensionId);
          }
          await refreshLiveWorkspaceData(activeWorkspace.id);
          if (extensionId) {
            await refreshExtensionBridge(extensionId);
          }
          pushToast(
            "success",
            "Live sync refreshed",
            "Reconciled workspace and extension sync telemetry.",
          );
        } finally {
          setIsSyncing(false);
        }
        return;
      }
      const target = workspaceActivities.find((a) => a.id === activityId);
      if (!target || target.status !== "failed") {
        pushToast(
          "error",
          "Retry unavailable",
          "Selected sync activity is not in a failed state.",
        );
        return;
      }

      setIsSyncing(true);
      scheduleTimeout(() => {
        dispatch({
          type: "RETRY_SYNC_ACTIVITY",
          payload: { activityId: target.id, timestamp: new Date().toISOString() },
        });
        setIsSyncing(false);
        pushToast(
          "success",
          "Sync retry succeeded (Demo)",
          `"${target.title}" is now marked synced in local memory.`,
        );
      }, 260);
    },
    [
      browserOnline,
      isLiveMode,
      state.connectionStatus,
      workspaceActivities,
      activeWorkspace.id,
      extensionId,
      refreshLiveWorkspaceData,
      refreshExtensionBridge,
      scheduleTimeout,
      pushToast,
    ],
  );

  const handleFlushPendingSync = useCallback(async () => {
    if (!browserOnline || (!isLiveMode && state.connectionStatus === "offline")) {
      pushToast(
        "warning",
        isLiveMode ? "Offline — saving locally" : "Offline simulation active",
        "Reconnect online before synchronizing.",
      );
      return;
    }
    if (isLiveMode) {
      setIsSyncing(true);
      try {
        if (extensionId) {
          await notifyExtensionRemoteUpdate(extensionId);
        }
        await refreshLiveWorkspaceData(activeWorkspace.id);
        if (extensionId) {
          await refreshExtensionBridge(extensionId);
        }
        pushToast(
          "success",
          "Cloud sync refreshed",
          "Workspace metadata and extension continuity state updated.",
        );
      } finally {
        setIsSyncing(false);
      }
      return;
    }
    if (metrics.pendingSyncCount === 0) {
      pushToast("info", "Queue already clear", "No pending sync operations to flush.");
      return;
    }

    setIsSyncing(true);
    scheduleTimeout(() => {
      dispatch({
        type: "FLUSH_PENDING_SYNC",
        payload: {
          workspaceId: activeWorkspace.id,
          timestamp: new Date().toISOString(),
        },
      });
      setIsSyncing(false);
      pushToast(
        "success",
        "Pending queue flushed (Demo)",
        `Synchronized ${metrics.pendingSyncCount} queued operation(s) in local state.`,
      );
    }, 300);
  }, [
    browserOnline,
    isLiveMode,
    state.connectionStatus,
    metrics.pendingSyncCount,
    activeWorkspace.id,
    extensionId,
    refreshLiveWorkspaceData,
    refreshExtensionBridge,
    scheduleTimeout,
    pushToast,
  ]);

  const handleCompareSnapshots = useCallback(
    async (olderId: string, newerId: string) => {
      setComparisonError(null);
      setIsComparing(true);
      try {
        if (isLiveMode) {
          const client = getApiClient();
          const [olderPayload, newerPayload] = await Promise.all([
            client.getSnapshotPayload(olderId),
            client.getSnapshotPayload(newerId),
          ]);
          setComparisonDiff(compareBackendSnapshots(olderPayload, newerPayload));
          return;
        }
        const olderSnap = workspaceSnapshots.find((s) => s.id === olderId);
        const newerSnap = workspaceSnapshots.find((s) => s.id === newerId);
        if (!olderSnap || !newerSnap) {
          setComparisonError("Selected snapshots were not found.");
          return;
        }
        const toCanonical = (snap: Snapshot) => ({
          schemaVersion: 1 as const,
          capturedAt: snap.createdAt,
          trigger: (snap.trigger === "auto" ? "periodic" : "manual") as "periodic" | "manual",
          backendTrigger: (snap.trigger === "auto" ? "auto" : "manual") as "auto" | "manual",
          captureMode: "full" as const,
          activeWindowId: 1,
          activeTabId: 1,
          summary: {
            windowCount: 1,
            tabCount: snap.preservedTabs.length,
            omittedTabCount: 0,
            redactedUrlCount: 0,
            primaryDomain: "relay-demo.local",
            primaryTitle: snap.name,
          },
          windows: [
            {
              windowId: 1,
              type: "normal" as const,
              focused: true,
              state: "normal" as const,
              activeTabId: 1,
              tabCount: snap.preservedTabs.length,
              tabs: snap.preservedTabs.map((p, idx) => ({
                tabId: idx + 1,
                windowId: 1,
                index: idx,
                url: `https://relay-demo.local${p.startsWith("/") ? p : `/${p}`}`,
                title: p,
                active: idx === 0,
                pinned: false,
                status: "complete" as const,
                discarded: false,
                openerTabId: null,
              })),
            },
          ],
        });
        setComparisonDiff(
          compareCanonicalSnapshots({
            olderSnapshotId: olderSnap.id,
            olderCanonical: toCanonical(olderSnap),
            olderSessionId: olderSnap.sessionId,
            newerSnapshotId: newerSnap.id,
            newerCanonical: toCanonical(newerSnap),
            newerSessionId: newerSnap.sessionId,
          }),
        );
      } catch (err) {
        setComparisonError(
          err instanceof Error ? err.message : "Unable to compare selected snapshots.",
        );
      } finally {
        setIsComparing(false);
      }
    },
    [isLiveMode, getApiClient, workspaceSnapshots],
  );

  const handleResolveConflict = useCallback(
    async (
      conflict: LiveConflictDto,
      strategy: "keep_local" | "keep_remote" | "keep_both" | "dismissed",
    ) => {
      if (!isLiveMode) return;
      setResolvingConflictId(conflict.id);
      try {
        await getApiClient().resolveConflict({
          conflictId: conflict.id,
          expectedVersion: conflict.version,
          strategy,
          resolvedSnapshotId:
            strategy === "keep_local"
              ? conflict.localSnapshotId
              : (conflict.remoteSnapshotId ?? conflict.localSnapshotId),
          confirmed: true,
        });
        pushToast("success", "Conflict resolved", `Recorded "${strategy}" on backend conflict log.`);
        await refreshLiveWorkspaceData(activeWorkspace.id);
        if (extensionId) {
          void notifyExtensionRemoteUpdate(extensionId).then(() =>
            refreshExtensionBridge(extensionId),
          );
        }
      } catch (err) {
        pushToast(
          "error",
          "Conflict resolution failed",
          err instanceof Error ? err.message : "Failed to update conflict.",
        );
      } finally {
        setResolvingConflictId(null);
      }
    },
    [
      isLiveMode,
      getApiClient,
      pushToast,
      refreshLiveWorkspaceData,
      extensionId,
      refreshExtensionBridge,
      activeWorkspace.id,
    ],
  );

  const handleRenameDevice = useCallback(
    async (deviceId: string, label: string) => {
      if (!isLiveMode) return;
      try {
        await getApiClient().renameDevice(deviceId, label);
        pushToast("success", "Device renamed", `Updated label to "${label}".`);
        await refreshLiveWorkspaceData(activeWorkspace.id);
        if (extensionId) {
          void notifyExtensionRemoteUpdate(extensionId).then(() =>
            refreshExtensionBridge(extensionId),
          );
        }
      } catch (err) {
        pushToast("error", "Rename failed", err instanceof Error ? err.message : "Request failed.");
      }
    },
    [
      isLiveMode,
      getApiClient,
      pushToast,
      refreshLiveWorkspaceData,
      extensionId,
      refreshExtensionBridge,
      activeWorkspace.id,
    ],
  );

  const handleRevokeDevice = useCallback(
    async (deviceId: string) => {
      if (!isLiveMode) return;
      try {
        await getApiClient().revokeDevice(deviceId);
        pushToast("warning", "Device revoked", "Revoked device can no longer upload snapshots.");
        await refreshLiveWorkspaceData(activeWorkspace.id);
        if (extensionId) {
          void notifyExtensionRemoteUpdate(extensionId).then(() =>
            refreshExtensionBridge(extensionId),
          );
        }
      } catch (err) {
        pushToast("error", "Revocation failed", err instanceof Error ? err.message : "Request failed.");
      }
    },
    [
      isLiveMode,
      getApiClient,
      pushToast,
      refreshLiveWorkspaceData,
      extensionId,
      refreshExtensionBridge,
      activeWorkspace.id,
    ],
  );

  const handleSaveExtensionId = useCallback(
    async (id: string) => {
      const check = validateChromeExtensionId(id);
      if (!check.valid) {
        const failure: ExtensionBridgeResult = {
          connected: false,
          reason: check.reason,
          message: check.message,
          extensionId: id.trim(),
        };
        setExtensionBridge(failure);
        pushToast("error", "Invalid Extension ID", check.message);
        return;
      }

      setConfiguredExtensionId(check.normalizedId);
      setExtensionIdState(check.normalizedId);
      extensionIdRef.current = check.normalizedId;
      const result = await refreshExtensionBridge(check.normalizedId, {
        userInitiated: true,
      });
      if (result.connected) {
        pushToast(
          "success",
          "Chrome Extension Connected",
          `Verified extension v${result.telemetry.extensionVersion} (${result.tabHistory?.totalOpenings ?? result.telemetry.tabHistory?.totalOpenings ?? 0} tab openings).`,
        );
      } else {
        pushToast("warning", "Extension ID Saved", result.message);
      }
    },
    [pushToast, refreshExtensionBridge],
  );

  const handleTestExtensionConnection = useCallback(
    async (candidateId?: string) => {
      const idToTest = (candidateId ?? extensionIdRef.current).trim();
      const result = await refreshExtensionBridge(idToTest, {
        userInitiated: true,
      });
      if (result.connected) {
        if (result.tabHistoryError) {
          pushToast(
            "warning",
            "Extension Reachable, Tab History Error",
            result.tabHistoryError,
          );
        } else {
          pushToast(
            "success",
            "Extension Connection Verified",
            `Connected to RELAY v${result.telemetry.extensionVersion}.`,
          );
        }
      } else {
        pushToast("error", "Extension Connection Failed", result.message);
      }
    },
    [pushToast, refreshExtensionBridge],
  );

  const handleResetExtensionId = useCallback(async () => {
    setConfiguredExtensionId("");
    const fallbackId = getConfiguredExtensionId();
    setExtensionIdState(fallbackId);
    extensionIdRef.current = fallbackId;
    await refreshExtensionBridge(fallbackId, { userInitiated: true });
    pushToast(
      "info",
      "Extension ID Reset",
      fallbackId
        ? `Restored environment Extension ID (${fallbackId}).`
        : "Cleared saved Extension ID override.",
    );
  }, [pushToast, refreshExtensionBridge]);

  const handleCloseModal = useCallback(() => {
    setModalState(null);
  }, []);

  const handleSignOut = useCallback(() => {
    const previousSession = liveSession;
    clearStoredAuthSession();
    void signOutWithRelayBackend(previousSession);
    hasInitialLiveLoadRef.current = false;
    initialUserLoadedRef.current = null;
    setLiveSession(null);
    setLivePreferences(null);
    setLiveRemoteSnapshotTotal(null);
    setLiveLastSyncedAt(null);
    setRuntimeMode("demo");
    setLiveError(null);
    pushToast("info", "Signed out", "Cleared live tokens and switched to Demo Simulation Mode.");
  }, [liveSession, pushToast]);

  const handleUpdatePreferences = useCallback(
    async (patch: Partial<DashboardState["preferences"]>) => {
      if (isLiveMode) {
        try {
          await getApiClient().updatePreferences(patch);
          setLivePreferences((prev) => ({
            ...(prev ?? state.preferences),
            ...patch,
          }));
          pushToast("success", "Preferences saved", "Settings persisted to your Supabase profile.");
        } catch (err) {
          pushToast(
            "error",
            "Failed to save preferences",
            err instanceof Error ? err.message : "Backend update rejected.",
          );
        }
        return;
      }
      dispatch({ type: "UPDATE_PREFERENCES", payload: patch });
      pushToast("success", "Preferences updated", "Demo session settings saved in memory.");
    },
    [isLiveMode, getApiClient, state.preferences, pushToast],
  );

  const handleUpdateTabHistoryPrefs = useCallback(
    (patch: Partial<LocalTabHistoryPreferences>) => {
      setTabHistoryPrefs((prev) => {
        const next = { ...prev, ...patch };
        saveLocalTabHistoryPreferences(next);
        return next;
      });
      pushToast(
        "success",
        "Privacy & history preferences updated",
        "Saved locally; also update extension settings in the RELAY popup if needed.",
      );
    },
    [pushToast],
  );

  const handleClearLocalTabHistory = useCallback(() => {
    if (typeof window !== "undefined") {
      try {
        window.localStorage.removeItem("relay_tab_history_cache_v1");
      } catch {
        // Ignore cleanly.
      }
    }
    pushToast(
      "info",
      "Dashboard cache cleared",
      "Use 'Clear History' in the RELAY extension popup to delete IndexedDB tab history.",
    );
  }, [pushToast]);

  const dashboardNetworkStatusLabel = useMemo(
    () =>
      resolveDashboardNetworkStatusLabel({
        browserOnline,
        isLiveMode,
        isSyncing,
        liveLoading,
        liveError,
        extensionBridge,
        pendingSyncCount: metrics.pendingSyncCount,
      }),
    [
      browserOnline,
      isLiveMode,
      isSyncing,
      liveLoading,
      liveError,
      extensionBridge,
      metrics.pendingSyncCount,
    ],
  );

  const renderActiveSection = () => {
    switch (activeSection) {
      case "overview":
        return (
          <div className="space-y-6">
            <HeroSection
              workspace={activeWorkspace}
              metrics={metrics}
              connectionStatus={!browserOnline || (isLiveMode && liveError) ? "offline" : state.connectionStatus}
              lastSyncAt={isLiveMode ? liveLastSyncedAt : state.lastSyncAt}
              extensionLastSyncAt={extensionBridge?.connected ? extensionBridge.telemetry.sync.lastSyncAt : null}
              isLiveMode={isLiveMode}
              networkStatusLabel={dashboardNetworkStatusLabel}
              isCapturing={isCapturing}
              onCaptureState={() => setModalState({ type: "capture" })}
              onNavigateSessions={() => setActiveSection("sessions")}
            />

            <StatsGrid
              metrics={metrics}
              remoteSnapshotTotal={isLiveMode && liveRemoteSnapshotTotal !== null ? liveRemoteSnapshotTotal : undefined}
              connectionStatus={!browserOnline ? "offline" : isLiveMode && liveError ? "offline" : state.connectionStatus}
              extensionBridge={extensionBridge}
              browserOnline={browserOnline}
              isLiveMode={isLiveMode}
              lastSyncAt={isLiveMode ? liveLastSyncedAt : state.lastSyncAt}
              lastSyncError={liveError ?? (extensionBridge?.connected ? extensionBridge.telemetry.lastSyncError ?? extensionBridge.telemetry.outbox.lastErrorMessage ?? null : null)}
              networkStatusLabel={dashboardNetworkStatusLabel}
              onNavigateSection={setActiveSection}
            />

            <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
              <div className="lg:col-span-7">
                <ContinuityTimeline
                  activities={overviewFilteredActivities}
                  sessions={workspaceSessions}
                  searchQuery={searchQuery}
                  onViewAllActivity={() => setActiveSection("sync")}
                  onResetSearch={() => setSearchQuery("")}
                />
              </div>
              <div className="lg:col-span-5">
                <RecentCaptures
                  snapshots={overviewFilteredSnapshots}
                  sessions={workspaceSessions}
                  searchQuery={searchQuery}
                  onInspectSnapshot={(snapshotId) =>
                    setModalState({ type: "inspect-snapshot", snapshotId })
                  }
                  onRestoreSnapshot={handleRequestRestoreSnapshot}
                  onViewAllSnapshots={() => setActiveSection("snapshots")}
                  onResetSearch={() => setSearchQuery("")}
                />
              </div>
            </div>

            <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
              <div className="lg:col-span-5">
                <SyncActivityPanel
                  activities={reconciledWorkspaceActivities}
                  connectionStatus={!browserOnline || (isLiveMode && liveError) ? "offline" : state.connectionStatus}
                  lastSyncAt={isLiveMode ? liveLastSyncedAt : state.lastSyncAt}
                  extensionBridge={extensionBridge}
                  isSyncing={isSyncing || liveLoading}
                  isLiveMode={isLiveMode}
                  onRetrySync={handleRetrySync}
                  onViewSyncActivity={() => setActiveSection("sync")}
                />
              </div>
              <div className="lg:col-span-7">
                <RecoveryPanels
                  metrics={metrics}
                  recoveryPoints={workspaceRecoveryPoints}
                  sessions={workspaceSessions}
                  onInspectRecoveryPoint={(rp) =>
                    setModalState({
                      type: "inspect-snapshot",
                      snapshotId: rp.snapshotId,
                    })
                  }
                  onRestoreRecoveryPoint={(rp) =>
                    handleRequestRestoreSnapshot(rp.snapshotId)
                  }
                  onOpenRecoveryCenter={() => setActiveSection("recovery")}
                />
              </div>
            </div>
          </div>
        );

      case "sessions":
        return (
          <SessionsView
            workspace={activeWorkspace}
            sessions={workspaceSessions}
            snapshots={workspaceSnapshots}
            isLiveMode={isLiveMode}
            globalSearchQuery={searchQuery}
            onInspectSession={(sessionId) =>
              setModalState({ type: "inspect-session", sessionId })
            }
            onRestoreSession={handleRequestRestoreSession}
            onCaptureSession={(sessionId) =>
              setModalState({ type: "capture", sessionId })
            }
            onClearGlobalSearch={() => setSearchQuery("")}
          />
        );

      case "snapshots":
        return (
          <SnapshotsView
            workspace={activeWorkspace}
            snapshots={workspaceSnapshots}
            sessions={workspaceSessions}
            globalSearchQuery={searchQuery}
            isCapturing={isCapturing}
            isLiveMode={isLiveMode}
            isComparing={isComparing}
            comparisonDiff={comparisonDiff}
            comparisonError={comparisonError}
            restoreNotice={timeTravelNotice}
            onDismissRestoreNotice={() => setTimeTravelNotice(null)}
            onCompareSnapshots={handleCompareSnapshots}
            onCaptureState={() => setModalState({ type: "capture" })}
            onInspectSnapshot={(snapshotId) =>
              setModalState({ type: "inspect-snapshot", snapshotId })
            }
            onRestoreSnapshot={handleRequestRestoreSnapshot}
            onClearGlobalSearch={() => setSearchQuery("")}
          />
        );

      case "recovery":
        return (
          <RecoveryView
            workspace={activeWorkspace}
            metrics={metrics}
            recoveryPoints={workspaceRecoveryPoints}
            sessions={workspaceSessions}
            snapshots={workspaceSnapshots}
            activities={reconciledWorkspaceActivities}
            globalSearchQuery={searchQuery}
            isLiveMode={isLiveMode}
            intelligence={intelligenceReport}
            conflicts={isLiveMode ? liveConflicts : []}
            isResolvingConflictId={resolvingConflictId}
            onResolveConflict={handleResolveConflict}
            onInspectRecoveryPoint={(rp) =>
              setModalState({
                type: "inspect-snapshot",
                snapshotId: rp.snapshotId,
              })
            }
            onRestoreRecoveryPoint={(rp) =>
              handleRequestRestoreSnapshot(rp.snapshotId)
            }
            onInspectSession={(sessionId) =>
              setModalState({ type: "inspect-session", sessionId })
            }
            onRestoreSession={handleRequestRestoreSession}
            onClearGlobalSearch={() => setSearchQuery("")}
          />
        );

      case "tab-history":
        return (
          <TabHistoryView
            extensionId={extensionId}
            extensionBridge={extensionBridge}
            isTestingExtension={isTestingExtension}
            browserOnline={browserOnline}
            trackingEnabled={tabHistoryPrefs.tabHistoryEnabled}
            onRefreshExtension={() =>
              void refreshExtensionBridge(extensionId, { userInitiated: true })
            }
            onOpenSettings={() => setActiveSection("settings")}
          />
        );

      case "sync":
        return (
          <SyncActivityView
            workspace={activeWorkspace}
            activities={reconciledWorkspaceActivities}
            sessions={workspaceSessions}
            snapshots={workspaceSnapshots}
            remoteSnapshotTotal={isLiveMode && liveRemoteSnapshotTotal !== null ? liveRemoteSnapshotTotal : undefined}
            connectionStatus={!browserOnline || (isLiveMode && liveError) ? "offline" : state.connectionStatus}
            lastSyncAt={isLiveMode ? liveLastSyncedAt : state.lastSyncAt}
            isSyncing={isSyncing || liveLoading}
            isLiveMode={isLiveMode}
            networkStatusLabel={dashboardNetworkStatusLabel}
            lastSyncError={liveError ?? (extensionBridge?.connected ? extensionBridge.telemetry.lastSyncError ?? extensionBridge.telemetry.outbox.lastErrorMessage ?? null : null)}
            devices={isLiveMode ? liveDevices : []}
            extensionBridge={extensionBridge}
            globalSearchQuery={searchQuery}
            onToggleConnection={handleToggleConnection}
            onRetrySync={handleRetrySync}
            onFlushPendingSync={handleFlushPendingSync}
            onRenameDevice={handleRenameDevice}
            onRevokeDevice={handleRevokeDevice}
            onRefreshExtension={() => void refreshExtensionBridge(extensionId)}
            onInspectSnapshot={(snapshotId) =>
              setModalState({ type: "inspect-snapshot", snapshotId })
            }
            onClearGlobalSearch={() => setSearchQuery("")}
          />
        );

      case "settings":
        return (
          <SettingsView
            workspace={activeWorkspace}
            user={activeUser}
            preferences={isLiveMode && livePreferences ? livePreferences : state.preferences}
            isLiveMode={isLiveMode}
            extensionId={extensionId}
            extensionBridge={extensionBridge}
            isTestingExtension={isTestingExtension}
            tabHistoryPrefs={tabHistoryPrefs}
            onUpdateTabHistoryPrefs={handleUpdateTabHistoryPrefs}
            onClearLocalTabHistory={handleClearLocalTabHistory}
            onSaveExtensionId={(id) => void handleSaveExtensionId(id)}
            onTestExtensionConnection={(id) =>
              void handleTestExtensionConnection(id)
            }
            onResetExtensionId={() => void handleResetExtensionId()}
            onSignOut={handleSignOut}
            onUpdatePreferences={handleUpdatePreferences}
          />
        );
    }
  };

  return (
    <div className="flex min-h-dvh bg-background text-foreground">
      <a
        href="#relay-main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-50 focus:rounded-lg focus:bg-accent-solid focus:px-4 focus:py-2 focus:text-sm focus:font-medium focus:text-accent-foreground"
      >
        Skip to main content
      </a>

      <Sidebar
        activeSection={activeSection}
        onSelectSection={setActiveSection}
        collapsed={sidebarCollapsed}
        onToggleCollapse={() => setSidebarCollapsed((prev) => !prev)}
        mobileOpen={mobileNavOpen}
        onCloseMobile={() => setMobileNavOpen(false)}
        activeWorkspace={activeWorkspace}
        user={activeUser}
        badgeCounts={sidebarBadgeCounts}
        onOpenHelp={() => setModalState({ type: "help" })}
      />

      <div className="flex min-w-0 flex-1 flex-col">
        <TopNav
          activeSection={activeSection}
          workspaces={isLiveMode && liveWorkspaces.length > 0 ? liveWorkspaces : state.workspaces}
          activeWorkspace={activeWorkspace}
          onSelectWorkspace={handleSelectWorkspace}
          searchQuery={searchQuery}
          onSearchChange={setSearchQuery}
          connectionStatus={!browserOnline || (isLiveMode && liveError) ? "offline" : state.connectionStatus}
          isLiveMode={isLiveMode}
          connectionLabel={dashboardNetworkStatusLabel}
          onToggleConnection={isLiveMode ? undefined : handleToggleConnection}
          notifications={workspaceNotifications}
          onMarkNotificationRead={(notificationId) =>
            dispatch({
              type: "MARK_NOTIFICATION_READ",
              payload: { notificationId },
            })
          }
          onMarkAllNotificationsRead={() =>
            dispatch({
              type: "MARK_ALL_NOTIFICATIONS_READ",
              payload: { workspaceId: activeWorkspace.id },
            })
          }
          onDismissNotification={(notificationId) =>
            dispatch({
              type: "DISMISS_NOTIFICATION",
              payload: { notificationId },
            })
          }
          user={activeUser}
          onOpenMobileNav={() => setMobileNavOpen(true)}
          onNavigateSection={setActiveSection}
        />

        <main
          id="relay-main-content"
          className="mx-auto w-full max-w-[1440px] flex-1 p-4 md:p-6 space-y-4"
        >
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border bg-surface px-4 py-2.5 text-xs">
            {isLiveMode ? (
              <>
                <span className="flex flex-wrap items-center gap-2 font-medium text-foreground">
                  <span
                    className={`inline-flex items-center rounded-full px-2 py-0.5 text-[10px] font-semibold tracking-wide ${liveConnectionState === "LIVE"
                      ? "bg-success/15 text-success border border-success/30"
                      : liveConnectionState === "OFFLINE"
                        ? "bg-error/15 text-error border border-error/30"
                        : "bg-warning/15 text-warning border border-warning/30"
                      }`}
                  >
                    {liveConnectionState}
                  </span>
                  <span>
                    Live Supabase · {activeUser.email}
                    {realtimeTransport === "supabase_ws" ? " (Realtime WS)" : realtimeTransport === "polling_fallback" ? " (Polling)" : ""}
                    {liveLastSyncedAt ? ` · REFRESHED ${liveLastSyncedAt.slice(11, 19)} UTC` : ""}
                    {liveLoading ? " · Initializing..." : isManualRefreshing ? " · Refreshing..." : ""}
                    {liveError ? ` · Error: ${liveError}` : ""}
                  </span>
                </span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={isManualRefreshing}
                    onClick={() => void refreshLiveWorkspaceData(activeWorkspace.id, { background: false })}
                    className="inline-flex items-center gap-1 rounded border border-border px-2.5 py-1 text-foreground disabled:opacity-60"
                  >
                    <RefreshCw
                      size={12}
                      aria-hidden="true"
                      className={isManualRefreshing ? "animate-spin motion-reduce:animate-none" : undefined}
                    />
                    <span>{isManualRefreshing ? "Refreshing" : "Refresh"}</span>
                  </button>
                  <button
                    type="button"
                    onClick={handleSignOut}
                    className="inline-flex items-center gap-1 rounded border border-error/30 bg-error/10 px-2.5 py-1 text-error"
                  >
                    <LogOut size={12} aria-hidden="true" />
                    <span>Sign Out</span>
                  </button>
                </div>
              </>
            ) : (
              <>
                <span className="text-muted">
                  <strong className="font-semibold text-foreground">
                    {!browserOnline ? "Offline — Saving Locally" : "Demo Simulation Mode"}
                  </strong>{" "}
                  —{" "}
                  {!browserOnline
                    ? "Local capture, snapshots, tab history, and offline restoration remain active."
                    : "Synthetic data in browser memory."}
                  {liveError ? ` (${liveError})` : ""}
                </span>
                <Link
                  href="/login"
                  className="rounded bg-accent-solid px-2.5 py-1 font-medium text-accent-foreground"
                >
                  Sign In for Live Sync
                </Link>
              </>
            )}
          </div>
          {renderActiveSection()}
        </main>
      </div>

      <ActionModals
        modalState={modalState}
        activeWorkspace={activeWorkspace}
        sessions={workspaceSessions}
        snapshots={workspaceSnapshots}
        connectionStatus={state.connectionStatus}
        isLiveMode={isLiveMode}
        isBusy={isCapturing || isRestoring}
        inspectedSnapshotPayload={inspectedPayload}
        onClose={handleCloseModal}
        onConfirmCapture={handleConfirmCapture}
        onConfirmRestoreSnapshot={executeRestoreSnapshot}
        onConfirmRestoreSession={executeRestoreSession}
        onSwitchModal={setModalState}
      />

      {/* Accessible ephemeral toast stack */}
      {toasts.length > 0 ? (
        <div
          aria-live="polite"
          aria-label="Interaction feedback notifications"
          className="pointer-events-none fixed bottom-4 right-4 z-50 flex w-[calc(100vw-2rem)] max-w-sm flex-col gap-2"
        >
          {toasts.map((toast) => {
            const isError = toast.type === "error";
            const Icon =
              toast.type === "success"
                ? CheckCircle2
                : toast.type === "warning"
                  ? AlertTriangle
                  : toast.type === "error"
                    ? XCircle
                    : Info;
            const iconClass =
              toast.type === "success"
                ? "text-success"
                : toast.type === "warning"
                  ? "text-warning"
                  : toast.type === "error"
                    ? "text-error"
                    : "text-info";

            return (
              <div
                key={toast.id}
                role={isError ? "alert" : "status"}
                className="pointer-events-auto flex items-start gap-2.5 rounded-xl border border-border bg-surface-elevated p-3.5 text-xs shadow-elevated"
              >
                <Icon
                  size={16}
                  strokeWidth={2}
                  aria-hidden="true"
                  className={`mt-0.5 shrink-0 ${iconClass}`}
                />
                <div className="min-w-0 flex-1">
                  <p className="font-semibold text-foreground">{toast.title}</p>
                  {toast.description ? (
                    <p className="mt-0.5 text-muted">{toast.description}</p>
                  ) : null}
                </div>
                <button
                  type="button"
                  onClick={() => dismissToast(toast.id)}
                  aria-label="Dismiss feedback"
                  className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-muted hover:bg-surface-hover hover:text-foreground"
                >
                  <X size={14} aria-hidden="true" />
                </button>
              </div>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}
