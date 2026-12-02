export interface LocalDeviceIdentity {
  key: "device_identity";
  installationId: string;
  fingerprintHash: string;
  deviceLabel: string;
  browserLabel: string;
  platform: string;
  registeredDeviceId: string | null;
  workspaceId: string | null;
  sessionId: string | null;
  status: "unregistered" | "active" | "revoked";
  lastRegisteredAt: string | null;
}

export interface RemoteDeviceSummary {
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
  snapshotCount: number;
  isCurrentDevice: boolean;
}

export interface BootstrapCloudResult {
  ok: boolean;
  status: "active" | "revoked" | "auth_required" | "offline" | "error";
  message: string;
  deviceId: string | null;
  workspaceId: string | null;
  sessionId: string | null;
  identity: LocalDeviceIdentity;
}
