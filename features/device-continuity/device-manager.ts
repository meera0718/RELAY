import type {
  PreservationCoordinator,
  PreservationStorageLike,
} from "../automatic-preservation/scheduler.js";
import type { ExtensionAuthManager } from "../cloud-sync/auth.js";
import type { CloudSyncEngine } from "../cloud-sync/sync-engine.js";
import type { RemoteSyncSnapshotMetadata } from "../cloud-sync/types.js";
import type { LocalPersistenceStore } from "../local-persistence/repository.js";
import type { CachedDeviceRecord } from "../local-persistence/types.js";
import { buildRestorePreview } from "../session-restoration/restorer.js";
import type { RestorePreview } from "../session-restoration/types.js";
import type { RestoreMode } from "../local-persistence/types.js";
import type { BootstrapCloudResult, LocalDeviceIdentity, RemoteDeviceSummary } from "./types.js";

const DEVICE_IDENTITY_STORAGE_KEY = "relayDeviceIdentity";
const DEVICE_IDENTITY_META_KEY = "device_identity";

async function sha256Hex(raw: string): Promise<string> {
  const bytes = new TextEncoder().encode(raw);
  const digest = await globalThis.crypto.subtle.digest("SHA-256", bytes.buffer);
  const view = new Uint8Array(digest);
  let out = "";
  for (let i = 0; i < view.length; i += 1) {
    out += view[i]!.toString(16).padStart(2, "0");
  }
  return out;
}

function detectSafePlatform(): string {
  if (typeof globalThis.navigator !== "undefined") {
    const nav = globalThis.navigator as { platform?: string; userAgent?: string };
    if (typeof nav.platform === "string" && nav.platform.trim()) {
      return nav.platform.trim().slice(0, 64);
    }
  }
  return "desktop";
}

export function createDeviceContinuityManager(deps: {
  storage: PreservationStorageLike;
  localStore: LocalPersistenceStore;
  authManager: ExtensionAuthManager;
  coordinator: PreservationCoordinator;
  syncEngine: CloudSyncEngine;
  fetchFn?: typeof fetch;
  isOnline?: () => boolean;
  nowMs?: () => number;
  browserLabel?: string;
  platform?: string;
  extensionVersion?: string;
}) {
  const fetcher = deps.fetchFn ?? globalThis.fetch;
  const checkOnline =
    deps.isOnline ??
    (() =>
      typeof globalThis.navigator !== "undefined"
        ? globalThis.navigator.onLine !== false
        : true);
  const getNowMs = deps.nowMs ?? (() => Date.now());
  const defaultBrowserLabel = deps.browserLabel ?? "Chrome Extension";
  const defaultPlatform = deps.platform ?? detectSafePlatform();
  const defaultExtensionVersion = deps.extensionVersion ?? "0.1.0";

  async function saveIdentity(identity: LocalDeviceIdentity): Promise<void> {
    await deps.storage.set({ [DEVICE_IDENTITY_STORAGE_KEY]: identity });
    try {
      await deps.localStore.setSyncMeta(identity);
    } catch {
      // Ignore if IDB temporarily unavailable.
    }
  }

  async function getOrCreateIdentity(): Promise<LocalDeviceIdentity> {
    try {
      const raw = await deps.storage.get(DEVICE_IDENTITY_STORAGE_KEY);
      const existing = raw[DEVICE_IDENTITY_STORAGE_KEY] as Partial<LocalDeviceIdentity> | undefined;
      if (
        existing &&
        typeof existing.installationId === "string" &&
        typeof existing.fingerprintHash === "string" &&
        /^[a-f0-9]{64}$/.test(existing.fingerprintHash)
      ) {
        return {
          key: DEVICE_IDENTITY_META_KEY,
          installationId: existing.installationId,
          fingerprintHash: existing.fingerprintHash,
          deviceLabel: existing.deviceLabel || "Chrome Workstation",
          browserLabel: existing.browserLabel || defaultBrowserLabel,
          platform: existing.platform || defaultPlatform,
          registeredDeviceId: existing.registeredDeviceId ?? null,
          workspaceId: existing.workspaceId ?? null,
          sessionId: existing.sessionId ?? null,
          status: existing.status ?? "unregistered",
          lastRegisteredAt: existing.lastRegisteredAt ?? null,
        };
      }
    } catch {
      // Continue cleanly to generate fresh installation ID.
    }

    const installationId = globalThis.crypto.randomUUID();
    const fingerprintHash = await sha256Hex(`relay-install:${installationId}`);
    const fresh: LocalDeviceIdentity = {
      key: DEVICE_IDENTITY_META_KEY,
      installationId,
      fingerprintHash,
      deviceLabel: `Chrome (${defaultPlatform})`.slice(0, 120),
      browserLabel: defaultBrowserLabel,
      platform: defaultPlatform,
      registeredDeviceId: null,
      workspaceId: null,
      sessionId: null,
      status: "unregistered",
      lastRegisteredAt: null,
    };
    await saveIdentity(fresh);
    return fresh;
  }

  async function authorizedRequest(
    path: string,
    init: { method: string; body?: string },
  ): Promise<Response> {
    const baseUrl = await deps.authManager.getApiBaseUrl();
    const token = await deps.authManager.getValidAccessToken();
    if (!token) {
      return new Response(null, { status: 401 });
    }

    const doFetch = (bearer: string) =>
      fetcher(`${baseUrl}${path}`, {
        method: init.method,
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${bearer}`,
        },
        ...(init.body !== undefined ? { body: init.body } : {}),
      });

    const first = await doFetch(token);
    if (first.status !== 401) {
      return first;
    }

    const refreshed = await deps.authManager.refreshAccessToken();
    if (!refreshed) {
      return first;
    }
    return doFetch(refreshed);
  }

  async function markCurrentIdentityRevoked(): Promise<LocalDeviceIdentity> {
    const current = await getOrCreateIdentity();
    const updated: LocalDeviceIdentity = {
      ...current,
      status: "revoked",
    };
    await saveIdentity(updated);
    await deps.coordinator.updateCloudTarget({ enabled: false });
    return updated;
  }

  async function rotateRevokedIdentity(newLabel?: string): Promise<LocalDeviceIdentity> {
    const installationId = globalThis.crypto.randomUUID();
    const fingerprintHash = await sha256Hex(`relay-install:${installationId}`);
    const prev = await getOrCreateIdentity();
    const fresh: LocalDeviceIdentity = {
      key: DEVICE_IDENTITY_META_KEY,
      installationId,
      fingerprintHash,
      deviceLabel: (newLabel?.trim() || prev.deviceLabel).slice(0, 120),
      browserLabel: defaultBrowserLabel,
      platform: defaultPlatform,
      registeredDeviceId: null,
      workspaceId: null,
      sessionId: null,
      status: "unregistered",
      lastRegisteredAt: null,
    };
    await saveIdentity(fresh);
    return fresh;
  }

  let activeEnsureIdentity: Promise<BootstrapCloudResult> | null = null;

  async function runBootstrapAndRegister(options?: {
    deviceLabel?: string;
    workspaceId?: string;
    sessionName?: string;
  }): Promise<BootstrapCloudResult> {
    let identity = await getOrCreateIdentity();
    if (options?.deviceLabel?.trim()) {
      identity = {
        ...identity,
        deviceLabel: options.deviceLabel.trim().slice(0, 120),
      };
      await saveIdentity(identity);
    }

    if (!checkOnline()) {
      return {
        ok: false,
        status: "offline",
        message: "Offline; device registration queued until connectivity returns",
        deviceId: identity.registeredDeviceId,
        workspaceId: identity.workspaceId,
        sessionId: identity.sessionId,
        identity,
      };
    }

    const token = await deps.authManager.getValidAccessToken();
    if (!token) {
      return {
        ok: false,
        status: "auth_required",
        message: "Authentication required before registering device",
        deviceId: identity.registeredDeviceId,
        workspaceId: identity.workspaceId,
        sessionId: identity.sessionId,
        identity,
      };
    }

    if (identity.status === "revoked") {
      return {
        ok: false,
        status: "revoked",
        message: "This installation has been revoked; reset device identity to re-link",
        deviceId: identity.registeredDeviceId,
        workspaceId: identity.workspaceId,
        sessionId: identity.sessionId,
        identity,
      };
    }

    const res = await authorizedRequest("/api/v1/sync/bootstrap", {
      method: "POST",
      body: JSON.stringify({
        fingerprintHash: identity.fingerprintHash,
        deviceLabel: identity.deviceLabel,
        browserLabel: identity.browserLabel,
        platform: identity.platform,
        extensionVersion: defaultExtensionVersion,
        ...(options?.workspaceId ? { workspaceId: options.workspaceId } : {}),
        ...(options?.sessionName ? { sessionName: options.sessionName } : {}),
      }),
    });

    if (res.status === 401) {
      return {
        ok: false,
        status: "auth_required",
        message: "Session expired; sign in again to register device",
        deviceId: identity.registeredDeviceId,
        workspaceId: identity.workspaceId,
        sessionId: identity.sessionId,
        identity,
      };
    }

    if (res.status === 403) {
      const revokedIdentity = await markCurrentIdentityRevoked();
      return {
        ok: false,
        status: "revoked",
        message: "Backend reported this device is revoked",
        deviceId: revokedIdentity.registeredDeviceId,
        workspaceId: revokedIdentity.workspaceId,
        sessionId: revokedIdentity.sessionId,
        identity: revokedIdentity,
      };
    }

    if (!res.ok) {
      return {
        ok: false,
        status: "error",
        message: `Device registration failed (${res.status})`,
        deviceId: identity.registeredDeviceId,
        workspaceId: identity.workspaceId,
        sessionId: identity.sessionId,
        identity,
      };
    }

    const body = (await res.json()) as {
      data?: {
        device?: { id?: string; deviceLabel?: string };
        workspaceId?: string;
        sessionId?: string;
      };
    };

    const registeredDeviceId = body.data?.device?.id ?? null;
    const workspaceId = body.data?.workspaceId ?? null;
    const sessionId = body.data?.sessionId ?? null;
    if (!registeredDeviceId || !workspaceId || !sessionId) {
      return {
        ok: false,
        status: "error",
        message: "Bootstrap response missed workspace, session, or device ID",
        deviceId: identity.registeredDeviceId,
        workspaceId: identity.workspaceId,
        sessionId: identity.sessionId,
        identity,
      };
    }

    const apiBaseUrl = await deps.authManager.getApiBaseUrl();
    const updatedIdentity: LocalDeviceIdentity = {
      ...identity,
      deviceLabel: body.data?.device?.deviceLabel ?? identity.deviceLabel,
      registeredDeviceId,
      workspaceId,
      sessionId,
      status: "active",
      lastRegisteredAt: new Date(getNowMs()).toISOString(),
    };
    await saveIdentity(updatedIdentity);
    await deps.coordinator.updateCloudTarget({
      enabled: true,
      apiBaseUrl,
      sessionId,
    });

    return {
      ok: true,
      status: "active",
      message: "Device registered and linked for cloud continuity",
      deviceId: registeredDeviceId,
      workspaceId,
      sessionId,
      identity: updatedIdentity,
    };
  }

  return {
    getOrCreateIdentity,
    markCurrentIdentityRevoked,
    rotateRevokedIdentity,
    bootstrapAndRegister: runBootstrapAndRegister,

    async ensureActiveIdentity(options?: {
      recoverRevoked?: boolean;
      deviceLabel?: string;
      workspaceId?: string;
      sessionName?: string;
    }): Promise<BootstrapCloudResult> {
      if (activeEnsureIdentity !== null) {
        return activeEnsureIdentity;
      }
      const task = (async (): Promise<BootstrapCloudResult> => {
        const current = await getOrCreateIdentity();
        if (
          current.status === "active" &&
          current.registeredDeviceId &&
          current.workspaceId &&
          current.sessionId
        ) {
          const authStatus = await deps.authManager.getStatus().catch(() => null);
          if (authStatus?.authenticated) {
            const currentTarget = await deps.coordinator.getState().catch(() => null);
            if (
              !currentTarget?.cloudTarget.enabled ||
              currentTarget.cloudTarget.sessionId !== current.sessionId ||
              currentTarget.cloudTarget.apiBaseUrl !== authStatus.apiBaseUrl
            ) {
              await deps.coordinator
                .updateCloudTarget({
                  enabled: true,
                  apiBaseUrl: authStatus.apiBaseUrl,
                  sessionId: current.sessionId,
                })
                .catch(() => {});
            }
          }
          return {
            ok: true,
            status: "active",
            message: "Device identity active and linked",
            deviceId: current.registeredDeviceId,
            workspaceId: current.workspaceId,
            sessionId: current.sessionId,
            identity: current,
          };
        }

        const shouldRecoverRevoked = options?.recoverRevoked !== false;
        if (current.status === "revoked" && shouldRecoverRevoked) {
          await rotateRevokedIdentity(options?.deviceLabel);
        }

        let boot = await runBootstrapAndRegister(options);
        if (!boot.ok && boot.status === "revoked" && shouldRecoverRevoked) {
          await rotateRevokedIdentity(options?.deviceLabel);
          boot = await runBootstrapAndRegister(options);
        }

        if (boot.ok && boot.sessionId) {
          await deps.localStore
            .reassignOutboxSession(
              boot.sessionId,
              new Date(getNowMs()).toISOString(),
            )
            .catch(() => 0);
        }
        return boot;
      })();

      activeEnsureIdentity = task;
      try {
        return await task;
      } finally {
        activeEnsureIdentity = null;
      }
    },

    async listDevices(): Promise<{
      devices: RemoteDeviceSummary[];
      fromCache: boolean;
    }> {
      const identity = await getOrCreateIdentity();

      if (!checkOnline() || !(await deps.authManager.getValidAccessToken())) {
        const cached = await deps.localStore.listCachedDevices();
        return {
          devices: cached.map((c) => ({
            id: c.deviceId,
            deviceLabel: c.deviceLabel,
            browserLabel: c.browserLabel,
            platform: c.platform,
            extensionVersion: c.extensionVersion,
            status: c.status,
            revokedAt: null,
            syncStatus: c.syncStatus,
            lastSeenAt: c.lastSeenAt,
            lastSyncAt: c.lastSyncAt,
            snapshotCount: c.snapshotCount,
            isCurrentDevice: c.isCurrentDevice || c.deviceId === identity.registeredDeviceId,
          })),
          fromCache: true,
        };
      }

      const res = await authorizedRequest("/api/v1/devices", { method: "GET" });
      if (!res.ok) {
        const cached = await deps.localStore.listCachedDevices();
        return {
          devices: cached.map((c) => ({
            id: c.deviceId,
            deviceLabel: c.deviceLabel,
            browserLabel: c.browserLabel,
            platform: c.platform,
            extensionVersion: c.extensionVersion,
            status: c.status,
            revokedAt: null,
            syncStatus: c.syncStatus,
            lastSeenAt: c.lastSeenAt,
            lastSyncAt: c.lastSyncAt,
            snapshotCount: c.snapshotCount,
            isCurrentDevice: c.deviceId === identity.registeredDeviceId,
          })),
          fromCache: true,
        };
      }

      const json = (await res.json()) as {
        data?: Array<{
          id: string;
          deviceLabel: string;
          browserLabel: string;
          platform: string;
          extensionVersion: string;
          status: "active" | "revoked";
          revokedAt: string | null;
          syncStatus: "idle" | "syncing" | "synced" | "error" | "offline";
          lastSeenAt: string;
          lastSyncAt: string | null;
          snapshotCount?: number;
        }>;
      };
      const items = Array.isArray(json.data) ? json.data : [];
      const summaries: RemoteDeviceSummary[] = items.map((d) => ({
        ...d,
        snapshotCount: d.snapshotCount ?? 0,
        isCurrentDevice: d.id === identity.registeredDeviceId,
      }));

      const cacheRows: CachedDeviceRecord[] = summaries.map((d) => ({
        deviceId: d.id,
        deviceLabel: d.deviceLabel,
        browserLabel: d.browserLabel,
        platform: d.platform,
        extensionVersion: d.extensionVersion,
        status: d.status,
        syncStatus: d.syncStatus,
        lastSeenAt: d.lastSeenAt,
        lastSyncAt: d.lastSyncAt,
        snapshotCount: d.snapshotCount,
        isCurrentDevice: d.isCurrentDevice,
      }));
      await deps.localStore.saveDeviceCache(cacheRows).catch(() => {});

      const selfRemote = summaries.find((d) => d.isCurrentDevice);
      if (selfRemote?.status === "revoked" && identity.status !== "revoked") {
        await markCurrentIdentityRevoked();
      }

      return { devices: summaries, fromCache: false };
    },

    async renameDevice(
      deviceId: string,
      newLabel: string,
    ): Promise<{ ok: true; deviceLabel: string } | { ok: false; message: string }> {
      const trimmed = newLabel.trim();
      if (!trimmed) {
        return { ok: false, message: "Device display name cannot be empty" };
      }
      const res = await authorizedRequest(`/api/v1/devices/${deviceId}`, {
        method: "PATCH",
        body: JSON.stringify({ deviceLabel: trimmed }),
      });
      if (!res.ok) {
        return { ok: false, message: `Rename device failed (${res.status})` };
      }

      const identity = await getOrCreateIdentity();
      if (identity.registeredDeviceId === deviceId) {
        await saveIdentity({ ...identity, deviceLabel: trimmed });
      }
      return { ok: true, deviceLabel: trimmed };
    },

    async revokeDevice(
      deviceId: string,
    ): Promise<{ ok: true } | { ok: false; message: string }> {
      const res = await authorizedRequest(`/api/v1/devices/${deviceId}/revoke`, {
        method: "POST",
        body: JSON.stringify({}),
      });
      if (!res.ok) {
        return { ok: false, message: `Revoke device failed (${res.status})` };
      }
      const identity = await getOrCreateIdentity();
      if (identity.registeredDeviceId === deviceId) {
        await markCurrentIdentityRevoked();
      }
      return { ok: true };
    },

    async fetchRemoteRecoveryPoints(options?: {
      deviceId?: string;
      workspaceId?: string;
      maxPages?: number;
    }): Promise<
      | { ok: true; snapshots: RemoteSyncSnapshotMetadata[] }
      | { ok: false; reason: "offline" | "unauthenticated" | "error" }
    > {
      const token = await deps.authManager.getValidAccessToken();
      if (!checkOnline()) {
        return { ok: false, reason: "offline" };
      }
      if (!token) {
        return { ok: false, reason: "unauthenticated" };
      }

      const identity = await getOrCreateIdentity();
      const effectiveWorkspaceId =
        options?.workspaceId ?? identity.workspaceId ?? undefined;
      const pageLimit = 50;
      const maxPages = Math.max(1, Math.min(10, options?.maxPages ?? 10));
      const collected = new Map<string, RemoteSyncSnapshotMetadata>();

      try {
        for (let page = 0; page < maxPages; page += 1) {
          const params = new URLSearchParams({
            limit: String(pageLimit),
            offset: String(page * pageLimit),
          });
          if (effectiveWorkspaceId) {
            params.set("workspaceId", effectiveWorkspaceId);
          }
          if (options?.deviceId) {
            params.set("deviceId", options.deviceId);
          }

          const res = await authorizedRequest(
            `/api/v1/sync/snapshots?${params.toString()}`,
            { method: "GET" },
          );
          if (res.status === 401) {
            return { ok: false, reason: "unauthenticated" };
          }
          if (!res.ok) {
            return { ok: false, reason: "error" };
          }

          const json = (await res.json()) as {
            data?: RemoteSyncSnapshotMetadata[];
            sync?: { hasMore?: boolean };
          };
          const items = Array.isArray(json.data) ? json.data : [];
          for (const item of items) {
            if (item && typeof item.id === "string") {
              collected.set(item.id, item);
            }
          }

          if (!json.sync?.hasMore || items.length < pageLimit) {
            break;
          }
        }

        const snapshots = Array.from(collected.values()).sort((a, b) =>
          b.createdAt.localeCompare(a.createdAt),
        );
        return { ok: true, snapshots };
      } catch {
        return { ok: false, reason: "error" };
      }
    },

    async discoverRemoteRecoveryPoints(
      deviceIdFilterOrOptions?:
        | string
        | { deviceId?: string; workspaceId?: string; maxPages?: number },
    ): Promise<RemoteSyncSnapshotMetadata[]> {
      const options =
        typeof deviceIdFilterOrOptions === "string"
          ? { deviceId: deviceIdFilterOrOptions }
          : deviceIdFilterOrOptions;
      const res = await this.fetchRemoteRecoveryPoints(options);
      return res.ok ? res.snapshots : [];
    },

    async prepareCrossDeviceRestorePreview(
      remoteMeta: RemoteSyncSnapshotMetadata,
      mode: RestoreMode = "new_window",
    ): Promise<
      | { ok: true; localSnapshotId: string; imported: boolean; preview: RestorePreview }
      | { ok: false; message: string }
    > {
      const existing = await deps.localStore
        .findSnapshotByCloudId(remoteMeta.id)
        .catch(() => null);
      if (existing) {
        return {
          ok: true,
          localSnapshotId: existing.id,
          imported: false,
          preview: buildRestorePreview(existing, mode),
        };
      }

      const downloadRes = await deps.syncEngine.downloadAndImportRemoteSnapshot(remoteMeta);
      if (!downloadRes.ok) {
        return { ok: false, message: downloadRes.reason };
      }

      return {
        ok: true,
        localSnapshotId: downloadRes.record.id,
        imported: downloadRes.imported,
        preview: buildRestorePreview(downloadRes.record, mode),
      };
    },

    lastHeartbeatSentMs: 0,

    async sendHeartbeat(options?: {
      minIntervalMs?: number;
      syncStatus?: "idle" | "syncing" | "synced" | "error" | "offline";
    }): Promise<
      | { ok: true; deviceId: string; skippedRateLimit?: boolean }
      | { ok: false; status: "unregistered" | "offline" | "unauthenticated" | "revoked" | "error" }
    > {
      const minIntervalMs = options?.minIntervalMs ?? 30_000;
      const now = getNowMs();
      if (now - this.lastHeartbeatSentMs < minIntervalMs) {
        const current = await getOrCreateIdentity();
        return current.registeredDeviceId
          ? { ok: true, deviceId: current.registeredDeviceId, skippedRateLimit: true }
          : { ok: false, status: "unregistered" };
      }

      const identity = await getOrCreateIdentity();
      if (identity.status === "revoked") {
        return { ok: false, status: "revoked" };
      }
      if (!identity.registeredDeviceId) {
        return { ok: false, status: "unregistered" };
      }
      if (!checkOnline()) {
        return { ok: false, status: "offline" };
      }
      const token = await deps.authManager.getValidAccessToken();
      if (!token) {
        return { ok: false, status: "unauthenticated" };
      }

      try {
        const res = await authorizedRequest(`/api/v1/devices/${identity.registeredDeviceId}`, {
          method: "PATCH",
          body: JSON.stringify({
            lastSeenAt: new Date(now).toISOString(),
            syncStatus: options?.syncStatus ?? "synced",
            extensionVersion: defaultExtensionVersion,
          }),
        });
        if (res.status === 403) {
          await markCurrentIdentityRevoked();
          return { ok: false, status: "revoked" };
        }
        if (!res.ok) {
          return { ok: false, status: "error" };
        }
        this.lastHeartbeatSentMs = now;
        return { ok: true, deviceId: identity.registeredDeviceId };
      } catch {
        return { ok: false, status: "error" };
      }
    },
  };
}

export type DeviceContinuityManager = ReturnType<typeof createDeviceContinuityManager>;
