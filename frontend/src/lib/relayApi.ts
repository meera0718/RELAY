import type {
  RecoveryPoint,
  Session,
  Snapshot,
  SyncActivity,
  Workspace,
} from "@/components/dashboard/types";
import {
  clearStoredAuthSession,
  isAuthSessionExpired,
  refreshStoredAuthSession,
  RelayAuthTransientError,
  resolveFrontendApiBaseUrl,
  type RelayLiveAuthSession,
} from "./relayAuth";

export class RelayApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly isUnauthorized: boolean;
  readonly isOffline: boolean;

  constructor(options: {
    message: string;
    status: number;
    code: string;
    isUnauthorized?: boolean;
    isOffline?: boolean;
  }) {
    super(options.message);
    this.name = "RelayApiError";
    this.status = options.status;
    this.code = options.code;
    this.isUnauthorized = Boolean(options.isUnauthorized);
    this.isOffline = Boolean(options.isOffline);
  }
}

export interface LiveDeviceDto {
  id: string;
  userId: string;
  deviceLabel: string;
  browserLabel: string;
  platform: string;
  extensionVersion: string;
  status: "active" | "revoked";
  revokedAt: string | null;
  lastSyncAt: string | null;
  syncStatus: "idle" | "syncing" | "synced" | "error" | "offline";
  lastSeenAt: string;
  snapshotCount?: number;
}

export interface LiveConflictDto {
  id: string;
  workspaceId: string;
  sessionId: string;
  conflictKey: string;
  classification: string;
  localSnapshotId: string | null;
  remoteSnapshotId: string | null;
  localDeviceId: string | null;
  remoteDeviceId: string | null;
  localSummary: { windowCount?: number; tabCount?: number; pinnedCount?: number };
  remoteSummary: { windowCount?: number; tabCount?: number; pinnedCount?: number };
  resolutionStatus: "open" | "resolved" | "dismissed";
  resolutionStrategy:
    | "keep_local"
    | "keep_remote"
    | "keep_both"
    | "restore_checkpoint"
    | "dismissed"
    | null;
  resolvedSnapshotId: string | null;
  resolvedAt: string | null;
  version: number;
  createdAt: string;
  updatedAt: string;
}

export interface LiveSnapshotPayloadDto {
  snapshotId: string;
  workspaceId: string;
  sessionId: string;
  parentSnapshotId: string | null;
  name: string;
  description: string;
  trigger: "auto" | "manual" | "pre-crash";
  tabCount: number;
  formDraftCount: number;
  scrollPositionSaved: boolean;
  sizeBytes: number;
  checksumSha256: string;
  capturedAt: string;
  preservedTabs: Array<{
    url: string;
    title: string;
    active: boolean;
    pinned: boolean;
    windowId?: string;
  }>;
}

export interface InspectedPreservedTab {
  url: string;
  title: string;
  active: boolean;
  pinned: boolean;
  windowId?: string;
  redacted: boolean;
}

export interface InspectedSnapshotPayloadState {
  snapshotId: string;
  loading: boolean;
  error: string | null;
  tabs: InspectedPreservedTab[];
}

const REDACTED_QUERY_KEYS = new Set([
  "password",
  "passwd",
  "pwd",
  "secret",
  "token",
  "accesstoken",
  "idtoken",
  "refreshtoken",
  "authtoken",
  "apikey",
  "authorization",
  "code",
  "sessionid",
  "sid",
  "sig",
  "signature",
  "state",
]);

function normalizeSensitiveKey(rawKey: string): string {
  return rawKey.toLowerCase().replace(/[_-]/g, "");
}

function redactTabUrlForDisplay(rawUrl: string): {
  url: string;
  redacted: boolean;
} {
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return { url: "[Redacted non-web URL]", redacted: true };
    }
    let redacted = false;
    if (parsed.username || parsed.password) {
      parsed.username = "";
      parsed.password = "";
      redacted = true;
    }
    if (parsed.hash) {
      parsed.hash = "";
      redacted = true;
    }
    for (const key of Array.from(parsed.searchParams.keys())) {
      const value = parsed.searchParams.get(key) ?? "";
      const normKey = normalizeSensitiveKey(key);
      if (
        REDACTED_QUERY_KEYS.has(normKey) ||
        /^eyJ[A-Za-z0-9_-]{8,}\./.test(value) ||
        /(?:access_token|refresh_token|id_token|secret|password)=/i.test(value)
      ) {
        parsed.searchParams.delete(key);
        redacted = true;
      }
    }
    return { url: parsed.toString(), redacted };
  } catch {
    return { url: "[Redacted invalid URL]", redacted: true };
  }
}

export function sanitizeSnapshotTabsForInspection(
  tabs: LiveSnapshotPayloadDto["preservedTabs"],
): InspectedPreservedTab[] {
  return tabs.map((tab) => {
    const cleanTitle =
      (tab.title ?? "").replace(/[\u0000-\u001F\u007F]/g, " ").trim() ||
      "Untitled tab";
    const safeUrl = redactTabUrlForDisplay(tab.url);
    return {
      url: safeUrl.url,
      title: cleanTitle,
      active: Boolean(tab.active),
      pinned: Boolean(tab.pinned),
      ...(tab.windowId ? { windowId: tab.windowId } : {}),
      redacted: safeUrl.redacted,
    };
  });
}

export interface LiveSyncSnapshotItem {
  id: string;
  workspaceId: string;
  sessionId: string;
  userId: string;
  deviceId: string;
  deviceLabel: string;
  parentSnapshotId: string | null;
  name: string;
  description: string;
  status: "available" | "restoring" | "restored" | "expired";
  syncStatus: "synced" | "pending" | "syncing" | "failed";
  trigger: "auto" | "manual" | "pre-crash";
  tabCount: number;
  formDraftCount: number;
  scrollPositionSaved: boolean;
  sizeBytes: number;
  checksumSha256: string;
  idempotencyKey: string;
  createdAt: string;
}

export function createRelayApiClient(options: {
  getSession: () => RelayLiveAuthSession | null;
  onSessionUpdated?: (next: RelayLiveAuthSession | null) => void;
  fetchFn?: typeof fetch;
  timeoutMs?: number;
}) {
  const fetcher = options.fetchFn ?? globalThis.fetch;
  const timeoutMs = options.timeoutMs ?? 10_000;

  async function requestJson<T>(
    path: string,
    init?: RequestInit,
  ): Promise<T> {
    let session = options.getSession();
    if (!session || !session.accessToken.trim()) {
      throw new RelayApiError({
        message: "Authentication required",
        status: 401,
        code: "UNAUTHORIZED",
        isUnauthorized: true,
      });
    }

    async function refreshOrThrow(current: RelayLiveAuthSession): Promise<RelayLiveAuthSession> {
      try {
        const refreshed = await refreshStoredAuthSession(current, fetcher, timeoutMs);
        if (!refreshed) {
          options.onSessionUpdated?.(null);
          throw new RelayApiError({
            message: "Authentication expired; please sign in again.",
            status: 401,
            code: "UNAUTHORIZED",
            isUnauthorized: true,
          });
        }
        options.onSessionUpdated?.(refreshed);
        return refreshed;
      } catch (err) {
        if (err instanceof RelayApiError) {
          throw err;
        }
        throw new RelayApiError({
          message:
            err instanceof RelayAuthTransientError
              ? err.message
              : "Network unavailable or request timed out reaching RELAY backend.",
          status: 0,
          code: "OFFLINE",
          isOffline: true,
        });
      }
    }

    if (isAuthSessionExpired(session)) {
      session = await refreshOrThrow(session);
    }

    const runFetch = async (bearer: string): Promise<Response> => {
      const controller = new AbortController();
      const handle = globalThis.setTimeout(() => controller.abort(), timeoutMs);
      const baseUrl = resolveFrontendApiBaseUrl(session!.apiBaseUrl);
      try {
        return await fetcher(`${baseUrl}${path}`, {
          ...init,
          headers: {
            "Content-Type": "application/json",
            ...(init?.headers ?? {}),
            Authorization: `Bearer ${bearer}`,
          },
          signal: controller.signal,
        });
      } catch {
        throw new RelayApiError({
          message: "Network unavailable or request timed out reaching RELAY backend.",
          status: 0,
          code: "OFFLINE",
          isOffline: true,
        });
      } finally {
        globalThis.clearTimeout(handle);
      }
    };

    let res = await runFetch(session.accessToken);
    if (res.status === 401) {
      const refreshed = await refreshOrThrow(session);
      res = await runFetch(refreshed.accessToken);
    }

    if (!res.ok) {
      const errBody = (await res.json().catch(() => ({}))) as {
        error?: { code?: string; message?: string };
      };
      if (res.status === 401) {
        clearStoredAuthSession();
        options.onSessionUpdated?.(null);
      }
      throw new RelayApiError({
        message: errBody.error?.message ?? `Backend error (${res.status})`,
        status: res.status,
        code: errBody.error?.code ?? "BACKEND_ERROR",
        isUnauthorized: res.status === 401,
      });
    }

    return (await res.json()) as T;
  }

  return {
    async listWorkspaces(): Promise<Workspace[]> {
      const res = await requestJson<{ data: Workspace[] }>("/api/v1/workspaces?limit=20");
      return res.data;
    },

    async bootstrapWorkspace(): Promise<{ workspace: Workspace; created: boolean }> {
      const res = await requestJson<{ data: Workspace; created: boolean }>(
        "/api/v1/workspaces/bootstrap",
        { method: "POST", body: JSON.stringify({}) },
      );
      return { workspace: res.data, created: res.created };
    },

    async getPreferences(): Promise<{
      autoCaptureIntervalSec: 30 | 60 | 180;
      notifyOnInterruption: boolean;
      notifyOnSyncFailure: boolean;
      confirmBeforeRestore: boolean;
      retainSnapshotsLimit: number;
    }> {
      const res = await requestJson<{
        data: {
          autoCaptureIntervalSec: 30 | 60 | 180;
          notifyOnInterruption: boolean;
          notifyOnSyncFailure: boolean;
          confirmBeforeRestore: boolean;
          retainSnapshotsLimit: number;
        };
      }>("/api/v1/preferences");
      return res.data;
    },

    async updatePreferences(patch: {
      autoCaptureIntervalSec?: 30 | 60 | 180;
      notifyOnInterruption?: boolean;
      notifyOnSyncFailure?: boolean;
      confirmBeforeRestore?: boolean;
      retainSnapshotsLimit?: number;
    }): Promise<void> {
      await requestJson<{ data: unknown }>("/api/v1/preferences", {
        method: "PATCH",
        body: JSON.stringify(patch),
      });
    },

    async listSessions(workspaceId: string): Promise<Session[]> {
      const res = await requestJson<{
        data: Array<{
          id: string;
          workspaceId: string;
          deviceId: string;
          name: string;
          applicationLabel: string;
          domainLabel: string;
          category: Session["category"];
          status: Session["status"];
          lastActivityAt: string;
          capturedAt: string | null;
          isRecoverable: boolean;
          recoveryReadinessPercent: number;
          tabCount: number;
          formDraftCount: number;
          scrollRestorable: boolean;
          interruptionReason: string | null;
          latestSnapshotId: string | null;
        }>;
      }>(`/api/v1/sessions?workspaceId=${encodeURIComponent(workspaceId)}&limit=50`);

      return res.data.map((row) => ({
        id: row.id,
        workspaceId: row.workspaceId,
        name: row.name,
        applicationLabel: row.applicationLabel || "Browser Session",
        domainLabel: row.domainLabel || "relay.dev",
        category: row.category,
        status: row.status,
        lastActivityAt: row.lastActivityAt,
        capturedAt: row.capturedAt,
        snapshotCount: 0,
        isRecoverable: row.isRecoverable,
        recoveryReadinessPercent: row.recoveryReadinessPercent,
        tabCount: row.tabCount,
        formDraftCount: row.formDraftCount,
        scrollRestorable: row.scrollRestorable,
        deviceLabel: row.deviceId.slice(0, 8),
        browserLabel: "Chrome",
        ...(row.interruptionReason ? { interruptionReason: row.interruptionReason } : {}),
        ...(row.latestSnapshotId ? { latestSnapshotId: row.latestSnapshotId } : {}),
      }));
    },

    async listWorkspaceSnapshots(
      workspaceId: string,
      limit = 100,
      offset = 0,
      options?: { maxPages?: number; order?: "asc" | "desc" },
    ): Promise<{
      snapshots: Snapshot[];
      rawItems: LiveSyncSnapshotItem[];
      hasMore: boolean;
      totalCount: number;
    }> {
      const pageSize = Math.min(100, Math.max(1, Math.trunc(limit)));
      const maxPages = Math.max(1, Math.min(10, options?.maxPages ?? 5));
      const order = options?.order ?? "desc";

      const seenIds = new Set<string>();
      const rawItems: LiveSyncSnapshotItem[] = [];
      let currentOffset = Math.max(0, Math.trunc(offset));
      let hasMore = false;
      let reportedTotal: number | null = null;

      for (let page = 0; page < maxPages; page += 1) {
        const res = await requestJson<{
          data: LiveSyncSnapshotItem[];
          sync: { hasMore: boolean; totalCount?: number };
        }>(
          `/api/v1/sync/snapshots?workspaceId=${encodeURIComponent(workspaceId)}&limit=${pageSize}&offset=${currentOffset}&order=${order}`,
        );

        if (typeof res.sync?.totalCount === "number" && Number.isFinite(res.sync.totalCount)) {
          reportedTotal = res.sync.totalCount;
        }

        for (const item of res.data) {
          if (!seenIds.has(item.id)) {
            seenIds.add(item.id);
            rawItems.push(item);
          }
        }

        hasMore = Boolean(res.sync?.hasMore) && res.data.length >= pageSize;
        if (!hasMore || res.data.length === 0) {
          break;
        }
        currentOffset += res.data.length;
      }

      const snapshots: Snapshot[] = rawItems.map((row) => ({
        id: row.id,
        workspaceId: row.workspaceId,
        sessionId: row.sessionId,
        name: row.name,
        description: row.description || `Captured on ${row.deviceLabel}`,
        status: row.status,
        syncStatus: row.syncStatus,
        createdAt: row.createdAt,
        sizeBytes: row.sizeBytes,
        tabCount: row.tabCount,
        preservedTabs: [],
        formDraftCount: row.formDraftCount,
        scrollPositionSaved: row.scrollPositionSaved,
        checksum: row.checksumSha256,
        trigger: row.trigger,
        deviceLabel: row.deviceLabel,
        browserLabel: "Chrome",
      }));

      const totalCount =
        reportedTotal !== null
          ? Math.max(reportedTotal, snapshots.length)
          : snapshots.length;

      return { snapshots, rawItems, hasMore, totalCount };
    },

    async getSnapshotPayload(snapshotId: string): Promise<LiveSnapshotPayloadDto> {
      const res = await requestJson<{ data: LiveSnapshotPayloadDto }>(
        `/api/v1/snapshots/${encodeURIComponent(snapshotId)}/payload`,
      );
      return res.data;
    },

    async createSnapshot(input: {
      sessionId: string;
      idempotencyKey: string;
      name: string;
      description: string;
      preservedTabs: Array<{
        url: string;
        title: string;
        active: boolean;
        pinned: boolean;
        windowId?: string;
      }>;
    }) {
      const res = await requestJson<{ data: LiveSyncSnapshotItem }>(
        `/api/v1/sessions/${encodeURIComponent(input.sessionId)}/snapshots`,
        {
          method: "POST",
          headers: { "Idempotency-Key": input.idempotencyKey },
          body: JSON.stringify({
            name: input.name,
            description: input.description,
            trigger: "manual",
            preservedTabs: input.preservedTabs,
            formDraftCount: 0,
            scrollPositionSaved: false,
          }),
        },
      );
      return res.data;
    },

    async listRecoveryPoints(workspaceId: string): Promise<RecoveryPoint[]> {
      const res = await requestJson<{ data: RecoveryPoint[] }>(
        `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/recovery-points?limit=50`,
      );
      return res.data;
    },

    async listDevices(): Promise<LiveDeviceDto[]> {
      const res = await requestJson<{ data: LiveDeviceDto[] }>("/api/v1/devices");
      return res.data;
    },

    async renameDevice(deviceId: string, deviceLabel: string): Promise<LiveDeviceDto> {
      const res = await requestJson<{ data: LiveDeviceDto }>(
        `/api/v1/devices/${encodeURIComponent(deviceId)}`,
        {
          method: "PATCH",
          body: JSON.stringify({ deviceLabel }),
        },
      );
      return res.data;
    },

    async revokeDevice(deviceId: string): Promise<LiveDeviceDto> {
      const res = await requestJson<{ data: LiveDeviceDto }>(
        `/api/v1/devices/${encodeURIComponent(deviceId)}/revoke`,
        { method: "POST", body: JSON.stringify({}) },
      );
      return res.data;
    },

    async listConflicts(workspaceId: string): Promise<LiveConflictDto[]> {
      const res = await requestJson<{ data: LiveConflictDto[] }>(
        `/api/v1/sync/conflicts?workspaceId=${encodeURIComponent(workspaceId)}&limit=50`,
      );
      return res.data;
    },

    async resolveConflict(input: {
      conflictId: string;
      expectedVersion: number;
      strategy: "keep_local" | "keep_remote" | "keep_both" | "dismissed";
      resolvedSnapshotId?: string | null;
      confirmed: boolean;
    }): Promise<LiveConflictDto> {
      const res = await requestJson<{ data: LiveConflictDto }>(
        `/api/v1/sync/conflicts/${encodeURIComponent(input.conflictId)}/resolve`,
        {
          method: "POST",
          body: JSON.stringify({
            expectedVersion: input.expectedVersion,
            resolutionStatus: input.strategy === "dismissed" ? "dismissed" : "resolved",
            resolutionStrategy: input.strategy,
            resolvedSnapshotId: input.resolvedSnapshotId ?? null,
            confirmed: input.confirmed,
          }),
        },
      );
      return res.data;
    },

    async listSyncActivities(workspaceId: string): Promise<SyncActivity[]> {
      const res = await requestJson<{
        data: Array<{
          id: string;
          workspaceId: string;
          sessionId: string | null;
          snapshotId: string | null;
          category: SyncActivity["category"];
          title: string;
          description: string;
          status: SyncActivity["status"];
          payloadBytes: number | null;
          retryCount: number;
          errorMessage: string | null;
          timestamp: string;
        }>;
      }>(`/api/v1/workspaces/${encodeURIComponent(workspaceId)}/sync-activities?limit=40`);

      return res.data.map((row) => ({
        id: row.id,
        workspaceId: row.workspaceId,
        ...(row.sessionId ? { sessionId: row.sessionId } : {}),
        ...(row.snapshotId ? { snapshotId: row.snapshotId } : {}),
        category: row.category,
        title: row.title,
        description: row.description,
        timestamp: row.timestamp,
        status: row.status,
        ...(row.payloadBytes !== null ? { payloadBytes: row.payloadBytes } : {}),
        retryCount: row.retryCount,
        ...(row.errorMessage ? { errorMessage: row.errorMessage } : {}),
      }));
    },
  };
}
