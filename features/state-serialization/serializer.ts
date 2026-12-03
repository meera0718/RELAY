import {
  MAX_CAPTURE_TABS,
  sanitizeMetadataText,
  sanitizeTabTitle,
  sanitizeTabUrl,
  type BrowserStateCaptureResult,
} from "../browser-capture/index.js";
import type {
  BackendPreservedTabPayload,
  BackendSnapshotCreatePayload,
  BackendSnapshotTrigger,
  CanonicalSerializedSnapshot,
  CanonicalTabRecord,
  CanonicalTrigger,
  CanonicalWindowRecord,
  SerializationOutcome,
} from "./types.js";

export const DEFAULT_MAX_SERIALIZED_BYTES = 131_072;

const TRIGGER_LABELS: Record<CanonicalTrigger, string> = {
  manual: "Manual Checkpoint",
  startup: "Startup Snapshot",
  window_created: "Window Opened Snapshot",
  tab_created: "Tab Opened Snapshot",
  tab_updated: "Navigation Checkpoint",
  tab_removed: "Tab Closed Snapshot",
  tab_activated: "Tab Switch Checkpoint",
  window_removed: "Window Closed Snapshot",
  window_focus_changed: "Window Focus Checkpoint",
  periodic: "Periodic Preservation",
};

export function serializeBackendPayloadDeterministically(
  payload: BackendSnapshotCreatePayload,
): string {
  const normalizedTabs: BackendPreservedTabPayload[] = Array.isArray(payload.preservedTabs)
    ? payload.preservedTabs.map((tab) => ({
        url: tab.url,
        title: tab.title,
        active: Boolean(tab.active),
        pinned: Boolean(tab.pinned),
        windowId: tab.windowId,
      }))
    : [];
  const normalized: BackendSnapshotCreatePayload = {
    name: payload.name,
    description: payload.description,
    trigger: payload.trigger,
    preservedTabs: normalizedTabs,
    formDraftCount: payload.formDraftCount,
    scrollPositionSaved: payload.scrollPositionSaved,
  };
  return JSON.stringify(normalized);
}

export function mapTriggerToBackendTrigger(
  trigger: CanonicalTrigger,
): BackendSnapshotTrigger {
  return trigger === "manual" ? "manual" : "auto";
}

async function computeSha256Hex(bytes: Uint8Array): Promise<string> {
  const digestInput = Uint8Array.from(bytes);
  const digestBuffer = await globalThis.crypto.subtle.digest(
    "SHA-256",
    digestInput.buffer,
  );
  const view = new Uint8Array(digestBuffer);
  let hex = "";
  for (let i = 0; i < view.length; i += 1) {
    hex += view[i]!.toString(16).padStart(2, "0");
  }
  return hex;
}

function extractSafeHost(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return "browser";
  }
}

export async function serializeCapturedState(
  capture: BrowserStateCaptureResult,
  options: {
    trigger: CanonicalTrigger;
    maxPayloadBytes?: number;
    idempotencyNonce?: string;
  },
): Promise<SerializationOutcome> {
  const maxBytes = options.maxPayloadBytes ?? DEFAULT_MAX_SERIALIZED_BYTES;
  if (!Number.isFinite(maxBytes) || maxBytes < 1024) {
    return {
      ok: false,
      code: "INVALID_CAPTURE",
      message: "Configured maxPayloadBytes is invalid",
    };
  }

  if (!Array.isArray(capture.windows) || capture.windows.length === 0) {
    return {
      ok: false,
      code: "EMPTY_CAPTURE",
      message: "Capture contains no windows to serialize",
    };
  }

  const normalizedWindows: CanonicalWindowRecord[] = [];
  const backendTabs: BackendPreservedTabPayload[] = [];
  let redactedCount = capture.redactedUrlCount;

  const sortedWindows = [...capture.windows].sort(
    (a, b) => a.windowId - b.windowId,
  );

  for (const win of sortedWindows) {
    const sortedTabs = [...win.tabs].sort((a, b) => {
      const idx = a.index - b.index;
      return idx !== 0 ? idx : a.tabId - b.tabId;
    });

    const normalizedTabs: CanonicalTabRecord[] = [];
    for (const tab of sortedTabs) {
      if (backendTabs.length >= MAX_CAPTURE_TABS) {
        return {
          ok: false,
          code: "PAYLOAD_TOO_LARGE",
          message: `Cannot serialize more than ${MAX_CAPTURE_TABS} preserved tabs`,
        };
      }

      const checkedUrl = sanitizeTabUrl(tab.url);
      if (!checkedUrl.accepted) {
        return {
          ok: false,
          code: "UNSAFE_URL",
          message: "Capture contains an invalid or unsupported tab URL",
        };
      }
      if (checkedUrl.redacted) {
        redactedCount += 1;
      }

      const cleanTitle = sanitizeTabTitle(tab.title);
      normalizedTabs.push({
        tabId: tab.tabId,
        windowId: win.windowId,
        index: tab.index,
        url: checkedUrl.url,
        title: cleanTitle,
        active: Boolean(tab.active),
        pinned: Boolean(tab.pinned),
        status: tab.status,
        discarded: Boolean(tab.discarded),
        openerTabId: tab.openerTabId,
      });

      backendTabs.push({
        url: checkedUrl.url,
        title: cleanTitle,
        active: Boolean(tab.active),
        pinned: Boolean(tab.pinned),
        windowId: String(win.windowId),
      });
    }

    if (normalizedTabs.length > 0) {
      normalizedWindows.push({
        windowId: win.windowId,
        type: win.type,
        focused: Boolean(win.focused),
        state: win.state,
        activeTabId: win.activeTabId,
        tabCount: normalizedTabs.length,
        tabs: normalizedTabs,
      });
    }
  }

  if (backendTabs.length === 0) {
    return {
      ok: false,
      code: "EMPTY_CAPTURE",
      message: "Capture contains zero serializable tabs",
    };
  }

  const activeTabRecord =
    normalizedWindows
      .flatMap((w) => w.tabs)
      .find((t) => t.tabId === capture.activeTabId) ??
    normalizedWindows.flatMap((w) => w.tabs).find((t) => t.active) ??
    normalizedWindows[0]!.tabs[0]!;

  const primaryDomain = extractSafeHost(activeTabRecord.url);
  const primaryTitle = sanitizeMetadataText(activeTabRecord.title, 80);
  const backendTrigger = mapTriggerToBackendTrigger(options.trigger);

  const canonical: CanonicalSerializedSnapshot = {
    schemaVersion: 1,
    capturedAt: capture.capturedAt,
    trigger: options.trigger,
    backendTrigger,
    captureMode: capture.captureMode,
    activeWindowId: capture.activeWindowId,
    activeTabId: capture.activeTabId,
    summary: {
      windowCount: normalizedWindows.length,
      tabCount: backendTabs.length,
      omittedTabCount: capture.omittedTabCount,
      redactedUrlCount: redactedCount,
      primaryDomain,
      primaryTitle,
    },
    windows: normalizedWindows,
  };

  // Deduplication fingerprint deliberately excludes volatile timestamps and transient trigger labels
  // so unchanged browser layout hashes identically across rapid events and periodic intervals.
  const fingerprintMaterial = JSON.stringify({
    activeWindowId: capture.activeWindowId,
    windows: normalizedWindows.map((w) => ({
      windowId: w.windowId,
      type: w.type,
      focused: w.focused,
      state: w.state,
      tabs: w.tabs.map((t) => ({
        index: t.index,
        url: t.url,
        title: t.title,
        active: t.active,
        pinned: t.pinned,
        discarded: t.discarded,
      })),
    })),
  });

  const labelPrefix = TRIGGER_LABELS[options.trigger];
  const rawName = primaryTitle
    ? `${labelPrefix}: ${primaryTitle}`
    : `${labelPrefix} (${primaryDomain})`;
  const safeName = sanitizeMetadataText(rawName, 160) || labelPrefix;
  const safeDescription = sanitizeMetadataText(
    `trigger=${options.trigger}; windows=${normalizedWindows.length}; tabs=${backendTabs.length}; mode=${capture.captureMode}`,
    500,
  );

  const backendPayload: BackendSnapshotCreatePayload = {
    name: safeName,
    description: safeDescription,
    trigger: backendTrigger,
    preservedTabs: backendTabs,
    formDraftCount: 0,
    scrollPositionSaved: false,
  };

  const encoder = new TextEncoder();
  const canonicalJson = JSON.stringify(canonical);
  const canonicalBytes = encoder.encode(canonicalJson);
  const backendPayloadJson = serializeBackendPayloadDeterministically(backendPayload);
  const backendPayloadBytes = encoder.encode(backendPayloadJson);

  if (
    canonicalBytes.byteLength > maxBytes ||
    backendPayloadBytes.byteLength > maxBytes
  ) {
    return {
      ok: false,
      code: "PAYLOAD_TOO_LARGE",
      message: `Serialized snapshot exceeds limit of ${maxBytes} bytes`,
    };
  }

  const [checksumSha256, stateFingerprint] = await Promise.all([
    computeSha256Hex(backendPayloadBytes),
    computeSha256Hex(encoder.encode(fingerprintMaterial)),
  ]);

  const rawNonce =
    options.idempotencyNonce ??
    globalThis.crypto.randomUUID().replace(/-/g, "").slice(0, 16);
  const safeNonce = rawNonce.replace(/[^A-Za-z0-9._:-]/g, "").slice(0, 32) || "00000001";
  const idempotencyKey = `relay-${backendTrigger}-${stateFingerprint.slice(0, 16)}-${safeNonce}`;

  return {
    ok: true,
    artifact: {
      canonical,
      canonicalJson,
      canonicalByteLength: canonicalBytes.byteLength,
      backendPayload,
      backendPayloadJson,
      backendPayloadByteLength: backendPayloadBytes.byteLength,
      checksumSha256,
      stateFingerprint,
      idempotencyKey,
    },
  };
}
