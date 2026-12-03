import type { ConflictResolutionStrategy } from "../../../features/conflict-resolution/types.js";
import type { RestoreMode } from "../../../features/local-persistence/types.js";
import type { RestoreExecutionRequest } from "../../../features/session-restoration/types.js";
import {
  PROTOCOL_VERSION,
  type AuthConnectCredentialsPayload,
  type RelayErrorResponse,
  type RelayMessageRequest,
  type RelayMessageSource,
  type RelayProtocolErrorCode,
} from "./types.js";

export const LOCAL_DASHBOARD_ORIGIN = "http://localhost:3000";
export const PRODUCTION_DASHBOARD_ORIGIN = "https://relay-zh6r.vercel.app";

export const ALLOWED_DASHBOARD_ORIGINS = new Set<string>([
  LOCAL_DASHBOARD_ORIGIN,
  PRODUCTION_DASHBOARD_ORIGIN,
]);

const ALLOWED_INTERNAL_TYPES = new Set<string>([
  "relay:ping",
  "relay:get-status",
  "relay:capture-metadata",
  "relay:capture-browser-state",
  "relay:update-settings",
  "relay:update-cloud-target",
  "relay:retry-outbox",
  "relay:dismiss-recovery",
  "relay:preview-restore",
  "relay:execute-restore",
  "relay:auth-connect",
  "relay:auth-disconnect",
  "relay:sync-now",
  "relay:notify-remote-update",
  "relay:device-list",
  "relay:device-rename",
  "relay:device-revoke",
  "relay:device-rotate",
  "relay:cross-device-preview",
  "relay:conflict-resolve",
  "relay:get-tab-history",
  "relay:clear-tab-history",
  "relay:delete-tab-history-domain",
]);

const ALLOWED_EXTERNAL_TYPES = new Set<string>([
  "relay:ping",
  "relay:get-status",
  "relay:get-tab-history",
  "relay:notify-remote-update",
]);

const ALLOWED_RESTORE_MODES = new Set<string>([
  "full_snapshot",
  "selected_windows",
  "selected_tabs",
  "new_window",
  "missing_tabs_only",
]);

const ALLOWED_CONFLICT_STRATEGIES = new Set<string>([
  "keep_local",
  "keep_remote",
  "keep_both",
  "restore_checkpoint",
  "dismissed",
]);

const FORBIDDEN_SECRET_FIELDS = new Set<string>([
  "token",
  "accessToken",
  "access_token",
  "refreshToken",
  "password",
  "cookie",
  "cookies",
  "authorization",
  "script",
  "eval",
  "code",
]);

export function createErrorResponse(
  code: RelayProtocolErrorCode,
  message: string,
): RelayErrorResponse {
  return {
    protocolVersion: PROTOCOL_VERSION,
    ok: false,
    error: {
      code,
      message,
    },
  };
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function validateExternalSender(
  sender: chrome.runtime.MessageSender,
  ownExtensionId: string | undefined,
): { allowed: true } | { allowed: false; response: RelayErrorResponse } {
  if (
    sender.id !== undefined &&
    ownExtensionId !== undefined &&
    sender.id === ownExtensionId
  ) {
    return { allowed: true };
  }

  let origin = typeof sender.origin === "string" ? sender.origin : "";
  if (!origin && typeof sender.url === "string") {
    try {
      origin = new URL(sender.url).origin;
    } catch {
      origin = "";
    }
  }

  if (!origin || !ALLOWED_DASHBOARD_ORIGINS.has(origin)) {
    return {
      allowed: false,
      response: createErrorResponse(
        "UNAUTHORIZED_SENDER",
        "Sender origin is not authorized for RELAY extension messaging",
      ),
    };
  }

  return { allowed: true };
}

export function validateIncomingMessage(
  rawMessage: unknown,
  source: RelayMessageSource,
):
  | { valid: true; message: RelayMessageRequest }
  | { valid: false; response: RelayErrorResponse } {
  if (!isPlainRecord(rawMessage)) {
    return {
      valid: false,
      response: createErrorResponse(
        "INVALID_MESSAGE",
        "Message payload must be a plain object",
      ),
    };
  }

  if (rawMessage["protocolVersion"] !== PROTOCOL_VERSION) {
    return {
      valid: false,
      response: createErrorResponse(
        "UNSUPPORTED_VERSION",
        `Expected protocolVersion ${PROTOCOL_VERSION}`,
      ),
    };
  }

  const msgType = rawMessage["type"];
  if (typeof msgType !== "string" || !ALLOWED_INTERNAL_TYPES.has(msgType)) {
    return {
      valid: false,
      response: createErrorResponse(
        "UNKNOWN_MESSAGE_TYPE",
        "Unknown RELAY extension message type",
      ),
    };
  }

  if (source === "external" && !ALLOWED_EXTERNAL_TYPES.has(msgType)) {
    return {
      valid: false,
      response: createErrorResponse(
        "FORBIDDEN_EXTERNAL_ACTION",
        "Action is not permitted from external web origins",
      ),
    };
  }

  const allowedKeysByType: Record<string, string[]> = {
    "relay:ping": ["protocolVersion", "type"],
    "relay:get-status": ["protocolVersion", "type"],
    "relay:capture-metadata": ["protocolVersion", "type"],
    "relay:capture-browser-state": ["protocolVersion", "type"],
    "relay:retry-outbox": ["protocolVersion", "type"],
    "relay:auth-disconnect": ["protocolVersion", "type"],
    "relay:sync-now": ["protocolVersion", "type"],
    "relay:notify-remote-update": ["protocolVersion", "type"],
    "relay:device-list": ["protocolVersion", "type"],
    "relay:update-settings": ["protocolVersion", "type", "settings"],
    "relay:update-cloud-target": ["protocolVersion", "type", "cloudTarget"],
    "relay:dismiss-recovery": ["protocolVersion", "type", "eventId"],
    "relay:preview-restore": ["protocolVersion", "type", "snapshotId", "mode"],
    "relay:execute-restore": ["protocolVersion", "type", "request"],
    "relay:auth-connect": ["protocolVersion", "type", "credentials"],
    "relay:device-rename": ["protocolVersion", "type", "deviceId", "deviceLabel"],
    "relay:device-revoke": ["protocolVersion", "type", "deviceId"],
    "relay:device-rotate": ["protocolVersion", "type", "deviceLabel"],
    "relay:cross-device-preview": ["protocolVersion", "type", "remoteSnapshotId", "mode"],
    "relay:conflict-resolve": ["protocolVersion", "type", "request"],
    "relay:get-tab-history": ["protocolVersion", "type", "limit"],
    "relay:clear-tab-history": ["protocolVersion", "type"],
    "relay:delete-tab-history-domain": ["protocolVersion", "type", "domain"],
  };
  const allowedKeys = new Set(allowedKeysByType[msgType] ?? ["protocolVersion", "type"]);

  for (const key of Object.keys(rawMessage)) {
    if (FORBIDDEN_SECRET_FIELDS.has(key)) {
      return {
        valid: false,
        response: createErrorResponse(
          "INVALID_MESSAGE",
          "Unsupported sensitive or executable field in message",
        ),
      };
    }
    if (!allowedKeys.has(key)) {
      return {
        valid: false,
        response: createErrorResponse(
          "INVALID_MESSAGE",
          `Unexpected field "${key}" in message`,
        ),
      };
    }
  }

  if (msgType === "relay:update-settings") {
    return {
      valid: true,
      message: {
        protocolVersion: PROTOCOL_VERSION,
        type: "relay:update-settings",
        settings: rawMessage["settings"],
      },
    };
  }

  if (msgType === "relay:update-cloud-target") {
    return {
      valid: true,
      message: {
        protocolVersion: PROTOCOL_VERSION,
        type: "relay:update-cloud-target",
        cloudTarget: rawMessage["cloudTarget"],
      },
    };
  }

  if (msgType === "relay:dismiss-recovery") {
    const eventId = rawMessage["eventId"];
    if (typeof eventId !== "string" || !eventId.trim()) {
      return {
        valid: false,
        response: createErrorResponse(
          "INVALID_MESSAGE",
          "eventId must be a non-empty string",
        ),
      };
    }
    return {
      valid: true,
      message: {
        protocolVersion: PROTOCOL_VERSION,
        type: "relay:dismiss-recovery",
        eventId: eventId.trim(),
      },
    };
  }

  if (msgType === "relay:preview-restore") {
    const snapshotId = rawMessage["snapshotId"];
    const mode = rawMessage["mode"];
    if (
      typeof snapshotId !== "string" ||
      !snapshotId.trim() ||
      typeof mode !== "string" ||
      !ALLOWED_RESTORE_MODES.has(mode)
    ) {
      return {
        valid: false,
        response: createErrorResponse(
          "INVALID_MESSAGE",
          "Valid snapshotId and restore mode are required",
        ),
      };
    }
    return {
      valid: true,
      message: {
        protocolVersion: PROTOCOL_VERSION,
        type: "relay:preview-restore",
        snapshotId: snapshotId.trim(),
        mode: mode as RestoreMode,
      },
    };
  }

  if (msgType === "relay:cross-device-preview") {
    const remoteSnapshotId = rawMessage["remoteSnapshotId"];
    const mode = rawMessage["mode"];
    if (
      typeof remoteSnapshotId !== "string" ||
      !remoteSnapshotId.trim() ||
      typeof mode !== "string" ||
      !ALLOWED_RESTORE_MODES.has(mode)
    ) {
      return {
        valid: false,
        response: createErrorResponse(
          "INVALID_MESSAGE",
          "Valid remoteSnapshotId and restore mode are required",
        ),
      };
    }
    return {
      valid: true,
      message: {
        protocolVersion: PROTOCOL_VERSION,
        type: "relay:cross-device-preview",
        remoteSnapshotId: remoteSnapshotId.trim(),
        mode: mode as RestoreMode,
      },
    };
  }

  if (msgType === "relay:execute-restore") {
    const reqPayload = rawMessage["request"];
    if (!isPlainRecord(reqPayload)) {
      return {
        valid: false,
        response: createErrorResponse(
          "INVALID_MESSAGE",
          "Restore request must be an object",
        ),
      };
    }
    const snapshotId = reqPayload["snapshotId"];
    const mode = reqPayload["mode"];
    const confirmed = reqPayload["confirmed"];
    if (
      typeof snapshotId !== "string" ||
      !snapshotId.trim() ||
      typeof mode !== "string" ||
      !ALLOWED_RESTORE_MODES.has(mode) ||
      typeof confirmed !== "boolean"
    ) {
      return {
        valid: false,
        response: createErrorResponse(
          "INVALID_MESSAGE",
          "Restore request requires valid snapshotId, mode, and boolean confirmed",
        ),
      };
    }
    const sanitizedRequest: RestoreExecutionRequest = {
      snapshotId: snapshotId.trim(),
      mode: mode as RestoreMode,
      confirmed,
      ...(typeof reqPayload["operationId"] === "string"
        ? { operationId: reqPayload["operationId"] }
        : {}),
      ...(typeof reqPayload["recoveryEventId"] === "string"
        ? { recoveryEventId: reqPayload["recoveryEventId"] }
        : {}),
    };
    return {
      valid: true,
      message: {
        protocolVersion: PROTOCOL_VERSION,
        type: "relay:execute-restore",
        request: sanitizedRequest,
      },
    };
  }

  if (msgType === "relay:auth-connect") {
    const creds = rawMessage["credentials"];
    if (!isPlainRecord(creds)) {
      return {
        valid: false,
        response: createErrorResponse("INVALID_MESSAGE", "Authentication credentials object is required"),
      };
    }
    const mode = creds["mode"];
    const apiBaseUrl = creds["apiBaseUrl"];
    if (typeof apiBaseUrl !== "string" || !apiBaseUrl.trim()) {
      return {
        valid: false,
        response: createErrorResponse("INVALID_MESSAGE", "Valid apiBaseUrl is required"),
      };
    }

    if (mode === "credentials") {
      if (
        typeof creds["email"] !== "string" ||
        !creds["email"].trim() ||
        typeof creds["password"] !== "string" ||
        !creds["password"]
      ) {
        return {
          valid: false,
          response: createErrorResponse("INVALID_MESSAGE", "Email and password are required"),
        };
      }
      const payload: AuthConnectCredentialsPayload = {
        mode: "credentials",
        apiBaseUrl: apiBaseUrl.trim(),
        email: creds["email"].trim(),
        password: creds["password"],
        ...(typeof creds["deviceLabel"] === "string" && creds["deviceLabel"].trim()
          ? { deviceLabel: creds["deviceLabel"].trim() }
          : {}),
      };
      return {
        valid: true,
        message: { protocolVersion: PROTOCOL_VERSION, type: "relay:auth-connect", credentials: payload },
      };
    }

    if (mode === "token") {
      if (typeof creds["accessToken"] !== "string" || !creds["accessToken"].trim()) {
        return {
          valid: false,
          response: createErrorResponse("INVALID_MESSAGE", "Non-empty accessToken is required"),
        };
      }
      const payload: AuthConnectCredentialsPayload = {
        mode: "token",
        apiBaseUrl: apiBaseUrl.trim(),
        accessToken: creds["accessToken"].trim(),
        ...(typeof creds["refreshToken"] === "string" ? { refreshToken: creds["refreshToken"].trim() } : {}),
        ...(typeof creds["expiresAt"] === "string" ? { expiresAt: creds["expiresAt"].trim() } : {}),
        ...(typeof creds["deviceLabel"] === "string" && creds["deviceLabel"].trim()
          ? { deviceLabel: creds["deviceLabel"].trim() }
          : {}),
      };
      return {
        valid: true,
        message: { protocolVersion: PROTOCOL_VERSION, type: "relay:auth-connect", credentials: payload },
      };
    }

    return {
      valid: false,
      response: createErrorResponse("INVALID_MESSAGE", "Unsupported auth-connect mode"),
    };
  }

  if (msgType === "relay:device-rename") {
    const deviceId = rawMessage["deviceId"];
    const deviceLabel = rawMessage["deviceLabel"];
    if (
      typeof deviceId !== "string" ||
      !deviceId.trim() ||
      typeof deviceLabel !== "string" ||
      !deviceLabel.trim()
    ) {
      return {
        valid: false,
        response: createErrorResponse("INVALID_MESSAGE", "deviceId and non-empty deviceLabel are required"),
      };
    }
    return {
      valid: true,
      message: {
        protocolVersion: PROTOCOL_VERSION,
        type: "relay:device-rename",
        deviceId: deviceId.trim(),
        deviceLabel: deviceLabel.trim(),
      },
    };
  }

  if (msgType === "relay:device-revoke") {
    const deviceId = rawMessage["deviceId"];
    if (typeof deviceId !== "string" || !deviceId.trim()) {
      return {
        valid: false,
        response: createErrorResponse("INVALID_MESSAGE", "deviceId is required"),
      };
    }
    return {
      valid: true,
      message: {
        protocolVersion: PROTOCOL_VERSION,
        type: "relay:device-revoke",
        deviceId: deviceId.trim(),
      },
    };
  }

  if (msgType === "relay:device-rotate") {
    return {
      valid: true,
      message: {
        protocolVersion: PROTOCOL_VERSION,
        type: "relay:device-rotate",
        ...(typeof rawMessage["deviceLabel"] === "string" && rawMessage["deviceLabel"].trim()
          ? { deviceLabel: rawMessage["deviceLabel"].trim() }
          : {}),
      },
    };
  }

  if (msgType === "relay:conflict-resolve") {
    const req = rawMessage["request"];
    if (!isPlainRecord(req)) {
      return {
        valid: false,
        response: createErrorResponse("INVALID_MESSAGE", "Conflict resolution request must be an object"),
      };
    }
    const conflictId = req["conflictId"];
    const strategy = req["strategy"];
    const confirmed = req["confirmed"];
    if (
      typeof conflictId !== "string" ||
      !conflictId.trim() ||
      typeof strategy !== "string" ||
      !ALLOWED_CONFLICT_STRATEGIES.has(strategy) ||
      typeof confirmed !== "boolean"
    ) {
      return {
        valid: false,
        response: createErrorResponse(
          "INVALID_MESSAGE",
          "Conflict resolution requires valid conflictId, strategy, and boolean confirmed",
        ),
      };
    }
    return {
      valid: true,
      message: {
        protocolVersion: PROTOCOL_VERSION,
        type: "relay:conflict-resolve",
        request: {
          conflictId: conflictId.trim(),
          strategy: strategy as ConflictResolutionStrategy,
          confirmed,
          ...(typeof req["expectedVersion"] === "number"
            ? { expectedVersion: req["expectedVersion"] }
            : {}),
          ...(typeof req["restoreMode"] === "string" && ALLOWED_RESTORE_MODES.has(req["restoreMode"])
            ? { restoreMode: req["restoreMode"] as RestoreMode }
            : {}),
          ...(typeof req["note"] === "string" ? { note: req["note"] } : {}),
        },
      },
    };
  }

  if (msgType === "relay:get-tab-history") {
    const rawLimit = rawMessage["limit"];
    if (
      rawLimit !== undefined &&
      (typeof rawLimit !== "number" || !Number.isInteger(rawLimit) || rawLimit < 1 || rawLimit > 200)
    ) {
      return {
        valid: false,
        response: createErrorResponse(
          "INVALID_MESSAGE",
          "limit must be an integer between 1 and 200",
        ),
      };
    }
    return {
      valid: true,
      message: {
        protocolVersion: PROTOCOL_VERSION,
        type: "relay:get-tab-history",
        ...(rawLimit !== undefined ? { limit: rawLimit } : {}),
      },
    };
  }

  if (msgType === "relay:delete-tab-history-domain") {
    const domain = rawMessage["domain"];
    if (typeof domain !== "string" || !domain.trim() || domain.trim().length > 253) {
      return {
        valid: false,
        response: createErrorResponse(
          "INVALID_MESSAGE",
          "domain must be a non-empty hostname",
        ),
      };
    }
    return {
      valid: true,
      message: {
        protocolVersion: PROTOCOL_VERSION,
        type: "relay:delete-tab-history-domain",
        domain: domain.trim(),
      },
    };
  }

  return {
    valid: true,
    message: {
      protocolVersion: PROTOCOL_VERSION,
      type: msgType as
        | "relay:ping"
        | "relay:get-status"
        | "relay:capture-metadata"
        | "relay:capture-browser-state"
        | "relay:retry-outbox"
        | "relay:auth-disconnect"
        | "relay:sync-now"
        | "relay:notify-remote-update"
        | "relay:device-list"
        | "relay:clear-tab-history",
    },
  };
}
