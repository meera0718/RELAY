import type { CanonicalTrigger } from "../state-serialization/types.js";

export type AutoEventTrigger = Exclude<
  CanonicalTrigger,
  "manual" | "periodic"
>;

export const ALL_AUTO_EVENT_TRIGGERS: readonly AutoEventTrigger[] = [
  "startup",
  "window_created",
  "tab_created",
  "tab_updated",
  "tab_removed",
  "tab_activated",
  "window_removed",
  "window_focus_changed",
] as const;

export interface AutoPreservationSettings {
  eventCaptureEnabled: boolean;
  enabledEventTriggers: AutoEventTrigger[];
  debounceMs: number;
  periodicEnabled: boolean;
  /**
   * Default 5 minutes keeps cloud/battery churn low while maintaining close recovery points.
   * Chrome MV3 alarms enforce a 1-minute production minimum; capped at 1440 minutes (24h).
   */
  periodicIntervalMinutes: number;
  minCaptureCooldownMs: number;
  maxAutoCapturesPerHour: number;
  maxPayloadBytes: number;
  youtubeCaptureEnabled: boolean;
  deviceMonitoringEnabled: boolean;
  tabHistoryEnabled: boolean;
  tabHistoryRetentionDays: number;
  excludedDomains: string[];
  syncTabHistoryToCloud: boolean;
  offlineAutoQueueEnabled: boolean;
  localRetentionMaxSnapshots: number;
}

export interface CloudTargetSettings {
  enabled: boolean;
  apiBaseUrl: string;
  sessionId: string | null;
}

export const DEFAULT_AUTO_PRESERVATION_SETTINGS: AutoPreservationSettings = {
  eventCaptureEnabled: true,
  enabledEventTriggers: [...ALL_AUTO_EVENT_TRIGGERS],
  debounceMs: 2500,
  periodicEnabled: true,
  periodicIntervalMinutes: 5,
  minCaptureCooldownMs: 15_000,
  maxAutoCapturesPerHour: 30,
  maxPayloadBytes: 131_072,
  youtubeCaptureEnabled: true,
  deviceMonitoringEnabled: true,
  tabHistoryEnabled: true,
  tabHistoryRetentionDays: 30,
  excludedDomains: [],
  syncTabHistoryToCloud: false,
  offlineAutoQueueEnabled: true,
  localRetentionMaxSnapshots: 50,
};

export const DEFAULT_CLOUD_TARGET_SETTINGS: CloudTargetSettings = {
  enabled: false,
  apiBaseUrl: "http://localhost:4000",
  sessionId: null,
};

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);
const EVENT_TRIGGER_SET = new Set<string>(ALL_AUTO_EVENT_TRIGGERS);

export function validateAutoPreservationSettings(
  raw: unknown,
  fallback: AutoPreservationSettings = DEFAULT_AUTO_PRESERVATION_SETTINGS,
):
  | { valid: true; settings: AutoPreservationSettings }
  | { valid: false; message: string } {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return { valid: false, message: "Settings payload must be an object" };
  }

  const obj = raw as Record<string, unknown>;
  const allowedKeys = new Set([
    "eventCaptureEnabled",
    "enabledEventTriggers",
    "debounceMs",
    "periodicEnabled",
    "periodicIntervalMinutes",
    "minCaptureCooldownMs",
    "maxAutoCapturesPerHour",
    "maxPayloadBytes",
    "youtubeCaptureEnabled",
    "deviceMonitoringEnabled",
    "tabHistoryEnabled",
    "tabHistoryRetentionDays",
    "excludedDomains",
    "syncTabHistoryToCloud",
    "offlineAutoQueueEnabled",
    "localRetentionMaxSnapshots",
  ]);
  for (const key of Object.keys(obj)) {
    if (!allowedKeys.has(key)) {
      return { valid: false, message: `Unsupported settings field "${key}"` };
    }
  }

  const next: AutoPreservationSettings = {
    ...fallback,
    enabledEventTriggers: [...fallback.enabledEventTriggers],
    excludedDomains: [...fallback.excludedDomains],
  };

  if (obj["eventCaptureEnabled"] !== undefined) {
    if (typeof obj["eventCaptureEnabled"] !== "boolean") {
      return { valid: false, message: "eventCaptureEnabled must be boolean" };
    }
    next.eventCaptureEnabled = obj["eventCaptureEnabled"];
  }

  if (obj["periodicEnabled"] !== undefined) {
    if (typeof obj["periodicEnabled"] !== "boolean") {
      return { valid: false, message: "periodicEnabled must be boolean" };
    }
    next.periodicEnabled = obj["periodicEnabled"];
  }

  if (obj["enabledEventTriggers"] !== undefined) {
    if (!Array.isArray(obj["enabledEventTriggers"])) {
      return {
        valid: false,
        message: "enabledEventTriggers must be an array",
      };
    }
    const deduped = new Set<AutoEventTrigger>();
    for (const item of obj["enabledEventTriggers"]) {
      if (typeof item !== "string" || !EVENT_TRIGGER_SET.has(item)) {
        return {
          valid: false,
          message: `Unsupported event trigger "${String(item)}"`,
        };
      }
      deduped.add(item as AutoEventTrigger);
    }
    next.enabledEventTriggers = Array.from(deduped);
  }

  if (obj["debounceMs"] !== undefined) {
    const val = obj["debounceMs"];
    if (
      typeof val !== "number" ||
      !Number.isInteger(val) ||
      val < 500 ||
      val > 30_000
    ) {
      return {
        valid: false,
        message: "debounceMs must be an integer between 500 and 30000",
      };
    }
    next.debounceMs = val;
  }

  if (obj["periodicIntervalMinutes"] !== undefined) {
    const val = obj["periodicIntervalMinutes"];
    if (
      typeof val !== "number" ||
      !Number.isInteger(val) ||
      val < 1 ||
      val > 1440
    ) {
      return {
        valid: false,
        message:
          "periodicIntervalMinutes must be an integer between 1 and 1440",
      };
    }
    next.periodicIntervalMinutes = val;
  }

  if (obj["minCaptureCooldownMs"] !== undefined) {
    const val = obj["minCaptureCooldownMs"];
    if (
      typeof val !== "number" ||
      !Number.isInteger(val) ||
      val < 5000 ||
      val > 300_000
    ) {
      return {
        valid: false,
        message:
          "minCaptureCooldownMs must be an integer between 5000 and 300000",
      };
    }
    next.minCaptureCooldownMs = val;
  }

  if (obj["maxAutoCapturesPerHour"] !== undefined) {
    const val = obj["maxAutoCapturesPerHour"];
    if (
      typeof val !== "number" ||
      !Number.isInteger(val) ||
      val < 1 ||
      val > 120
    ) {
      return {
        valid: false,
        message: "maxAutoCapturesPerHour must be an integer between 1 and 120",
      };
    }
    next.maxAutoCapturesPerHour = val;
  }

  if (obj["maxPayloadBytes"] !== undefined) {
    const val = obj["maxPayloadBytes"];
    if (
      typeof val !== "number" ||
      !Number.isInteger(val) ||
      val < 4096 ||
      val > 131_072
    ) {
      return {
        valid: false,
        message: "maxPayloadBytes must be an integer between 4096 and 131072",
      };
    }
    next.maxPayloadBytes = val;
  }

  if (obj["youtubeCaptureEnabled"] !== undefined) {
    if (typeof obj["youtubeCaptureEnabled"] !== "boolean") {
      return { valid: false, message: "youtubeCaptureEnabled must be boolean" };
    }
    next.youtubeCaptureEnabled = obj["youtubeCaptureEnabled"];
  }

  if (obj["deviceMonitoringEnabled"] !== undefined) {
    if (typeof obj["deviceMonitoringEnabled"] !== "boolean") {
      return {
        valid: false,
        message: "deviceMonitoringEnabled must be boolean",
      };
    }
    next.deviceMonitoringEnabled = obj["deviceMonitoringEnabled"];
  }

  if (obj["tabHistoryEnabled"] !== undefined) {
    if (typeof obj["tabHistoryEnabled"] !== "boolean") {
      return { valid: false, message: "tabHistoryEnabled must be boolean" };
    }
    next.tabHistoryEnabled = obj["tabHistoryEnabled"];
  }

  if (obj["tabHistoryRetentionDays"] !== undefined) {
    const val = obj["tabHistoryRetentionDays"];
    if (typeof val !== "number" || !Number.isInteger(val) || val < 1 || val > 365) {
      return {
        valid: false,
        message: "tabHistoryRetentionDays must be an integer between 1 and 365",
      };
    }
    next.tabHistoryRetentionDays = val;
  }

  if (obj["excludedDomains"] !== undefined) {
    if (!Array.isArray(obj["excludedDomains"])) {
      return { valid: false, message: "excludedDomains must be an array" };
    }
    const cleaned = new Set<string>();
    for (const rawEntry of obj["excludedDomains"]) {
      if (typeof rawEntry !== "string") {
        return { valid: false, message: "excludedDomains entries must be strings" };
      }
      const norm = rawEntry
        .trim()
        .toLowerCase()
        .replace(/^https?:\/\//, "")
        .split("/")[0]
        ?.split(":")[0] ?? "";
      if (norm && norm.length <= 253) {
        cleaned.add(norm);
      }
      if (cleaned.size >= 50) break;
    }
    next.excludedDomains = Array.from(cleaned);
  }

  if (obj["syncTabHistoryToCloud"] !== undefined) {
    if (typeof obj["syncTabHistoryToCloud"] !== "boolean") {
      return { valid: false, message: "syncTabHistoryToCloud must be boolean" };
    }
    next.syncTabHistoryToCloud = obj["syncTabHistoryToCloud"];
  }

  if (obj["offlineAutoQueueEnabled"] !== undefined) {
    if (typeof obj["offlineAutoQueueEnabled"] !== "boolean") {
      return { valid: false, message: "offlineAutoQueueEnabled must be boolean" };
    }
    next.offlineAutoQueueEnabled = obj["offlineAutoQueueEnabled"];
  }

  if (obj["localRetentionMaxSnapshots"] !== undefined) {
    const val = obj["localRetentionMaxSnapshots"];
    if (
      typeof val !== "number" ||
      !Number.isInteger(val) ||
      val < 5 ||
      val > 500
    ) {
      return {
        valid: false,
        message:
          "localRetentionMaxSnapshots must be an integer between 5 and 500",
      };
    }
    next.localRetentionMaxSnapshots = val;
  }

  return { valid: true, settings: next };
}

export function validateCloudTargetSettings(
  raw: unknown,
  fallback: CloudTargetSettings = DEFAULT_CLOUD_TARGET_SETTINGS,
):
  | { valid: true; target: CloudTargetSettings }
  | { valid: false; message: string } {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return { valid: false, message: "Cloud target payload must be an object" };
  }

  const obj = raw as Record<string, unknown>;
  const allowedKeys = new Set(["enabled", "apiBaseUrl", "sessionId"]);
  for (const key of Object.keys(obj)) {
    if (!allowedKeys.has(key)) {
      return {
        valid: false,
        message: `Unsupported cloud target field "${key}"`,
      };
    }
  }

  const next: CloudTargetSettings = { ...fallback };

  if (obj["enabled"] !== undefined) {
    if (typeof obj["enabled"] !== "boolean") {
      return { valid: false, message: "enabled must be boolean" };
    }
    next.enabled = obj["enabled"];
  }

  if (obj["apiBaseUrl"] !== undefined) {
    if (typeof obj["apiBaseUrl"] !== "string" || !obj["apiBaseUrl"].trim()) {
      return { valid: false, message: "apiBaseUrl must be a non-empty URL" };
    }
    let parsed: URL;
    try {
      parsed = new URL(obj["apiBaseUrl"].trim());
    } catch {
      return { valid: false, message: "apiBaseUrl must be a valid URL" };
    }
    if (parsed.username !== "" || parsed.password !== "") {
      return {
        valid: false,
        message: "apiBaseUrl must not contain embedded credentials",
      };
    }
    const isHttps = parsed.protocol === "https:";
    const isLocalHttp =
      parsed.protocol === "http:" && LOOPBACK_HOSTS.has(parsed.hostname);
    if (!isHttps && !isLocalHttp) {
      return {
        valid: false,
        message:
          "apiBaseUrl must use HTTPS (or HTTP only for localhost/loopback)",
      };
    }
    next.apiBaseUrl = parsed.origin;
  }

  if (obj["sessionId"] !== undefined) {
    if (obj["sessionId"] === null) {
      next.sessionId = null;
    } else if (
      typeof obj["sessionId"] === "string" &&
      UUID_REGEX.test(obj["sessionId"].trim())
    ) {
      next.sessionId = obj["sessionId"].trim().toLowerCase();
    } else {
      return {
        valid: false,
        message: "sessionId must be a valid UUID or null",
      };
    }
  }

  return { valid: true, target: next };
}
