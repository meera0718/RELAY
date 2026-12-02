

import type {
  CapturedTabStatus,
  CapturedWindowState,
  CapturedWindowType,
} from "../state-serialization/types.js";
import type { YouTubeTabMetadata } from "./youtube.js";

export type {
  CapturedTabStatus,
  CapturedWindowState,
  CapturedWindowType,
  YouTubeTabMetadata,
};

export interface BrowserTabCapture {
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
  youtube?: YouTubeTabMetadata;
}

export interface BrowserWindowCapture {
  windowId: number;
  type: CapturedWindowType;
  focused: boolean;
  state: CapturedWindowState;
  activeTabId: number | null;
  tabCount: number;
  tabs: BrowserTabCapture[];
}

export type PartialCaptureReason =
  | "window_query_fallback"
  | "window_closed_during_capture"
  | "tab_limit_reached"
  | "closed_or_unavailable_tabs_omitted"
  | "inaccessible_tabs_omitted"
  | "unsupported_or_closed_tabs_omitted";

export type TabOmissionCategory =
  | "unsupported"
  | "inaccessible"
  | "closed_or_unavailable"
  | "privacy_excluded"
  | "tab_limit";

export interface CaptureOmissionDetail {
  category: TabOmissionCategory;
  windowId: number | null;
  windowType: CapturedWindowType;
  sourceSummary: string;
  reason: string;
}

export interface CaptureDiagnostics {
  enumeratedWindowCount: number;
  enumeratedTabCount: number;
  capturedCount: number;
  skippedUnsupportedCount: number;
  skippedInaccessibleCount: number;
  skippedClosedOrUnavailableCount: number;
  excludedPrivacyCount: number;
  tabLimitOmittedCount: number;
  omissionDetails: CaptureOmissionDetail[];
}

export interface BrowserStateCaptureResult {
  capturedAt: string;
  captureMode: "full" | "partial";
  partialCapture: boolean;
  partialReasons: PartialCaptureReason[];
  windowCount: number;
  tabCount: number;
  omittedTabCount: number;
  redactedUrlCount: number;
  activeWindowId: number | null;
  activeTabId: number | null;
  windows: BrowserWindowCapture[];
  diagnostics?: CaptureDiagnostics;
}

export type CaptureFailureCode =
  | "NO_ACCESSIBLE_TABS"
  | "PERMISSION_DENIED"
  | "CONTEXT_INVALIDATED"
  | "CHROME_API_ERROR";

export type CaptureOperationOutcome =
  | {
    ok: true;
    capture: BrowserStateCaptureResult;
  }
  | {
    ok: false;
    code: CaptureFailureCode;
    message: string;
  };
