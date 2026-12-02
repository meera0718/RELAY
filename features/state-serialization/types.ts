export type CapturedTabStatus = "loading" | "complete" | "unloaded" | "unknown";

export type CapturedWindowType =
  | "normal"
  | "popup"
  | "panel"
  | "app"
  | "devtools"
  | "unknown";

export type CapturedWindowState =
  | "normal"
  | "minimized"
  | "maximized"
  | "fullscreen"
  | "locked-fullscreen"
  | "unknown";

export type CanonicalTrigger =
  | "manual"
  | "startup"
  | "window_created"
  | "tab_created"
  | "tab_updated"
  | "tab_removed"
  | "tab_activated"
  | "window_removed"
  | "window_focus_changed"
  | "periodic";

export type BackendSnapshotTrigger = "auto" | "manual";

export interface CanonicalTabRecord {
  tabId: number;
  windowId: number;
  index: number;
  url: string;
  title: string;
  active: boolean;
  pinned: boolean;
  status: CapturedTabStatus;
  discarded: boolean;
  openerTabId: number | null;
}

export interface CanonicalWindowRecord {
  windowId: number;
  type: CapturedWindowType;
  focused: boolean;
  state: CapturedWindowState;
  activeTabId: number | null;
  tabCount: number;
  tabs: CanonicalTabRecord[];
}

export interface SnapshotSummaryMetadata {
  windowCount: number;
  tabCount: number;
  omittedTabCount: number;
  redactedUrlCount: number;
  primaryDomain: string;
  primaryTitle: string;
}

export interface CanonicalSerializedSnapshot {
  schemaVersion: 1;
  capturedAt: string;
  trigger: CanonicalTrigger;
  backendTrigger: BackendSnapshotTrigger;
  captureMode: "full" | "partial";
  activeWindowId: number | null;
  activeTabId: number | null;
  summary: SnapshotSummaryMetadata;
  windows: CanonicalWindowRecord[];
}

export interface BackendPreservedTabPayload {
  url: string;
  title: string;
  active: boolean;
  pinned: boolean;
  windowId: string;
}

export interface BackendSnapshotCreatePayload {
  name: string;
  description: string;
  trigger: BackendSnapshotTrigger;
  preservedTabs: BackendPreservedTabPayload[];
  formDraftCount: number;
  scrollPositionSaved: boolean;
}

export interface SerializedSnapshotArtifact {
  canonical: CanonicalSerializedSnapshot;
  canonicalJson: string;
  canonicalByteLength: number;
  backendPayload: BackendSnapshotCreatePayload;
  backendPayloadJson: string;
  backendPayloadByteLength: number;
  checksumSha256: string;
  stateFingerprint: string;
  idempotencyKey: string;
}

export type SerializationErrorCode =
  | "EMPTY_CAPTURE"
  | "INVALID_CAPTURE"
  | "UNSAFE_URL"
  | "PAYLOAD_TOO_LARGE";

export type SerializationOutcome =
  | {
      ok: true;
      artifact: SerializedSnapshotArtifact;
    }
  | {
      ok: false;
      code: SerializationErrorCode;
      message: string;
    };
