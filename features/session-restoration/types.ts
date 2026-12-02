import type {
  RestoreFailureDetail,
  RestoreMode,
  RestoreOperationRecord,
} from "../local-persistence/types.js";

export interface RestorePreviewTab {
  tabId: number;
  windowId: number;
  index: number;
  title: string;
  host: string;
  url: string;
  active: boolean;
  pinned: boolean;
}

export interface RestorePreview {
  snapshotId: string;
  snapshotCapturedAt: string;
  mode: RestoreMode;
  windowCount: number;
  tabCount: number;
  pinnedTabCount: number;
  activeTabTitles: string[];
  filteredOutCount: number;
  tabs: RestorePreviewTab[];
}

export interface RestoreExecutionRequest {
  snapshotId: string;
  mode: RestoreMode;
  confirmed: boolean;
  operationId?: string;
  selectedWindowIds?: number[];
  selectedTabIds?: number[];
  recoveryEventId?: string | null;
}

export type RestoreOutcome =
  | {
      ok: true;
      report: RestoreOperationRecord;
    }
  | {
      ok: false;
      code:
        | "CONFIRMATION_REQUIRED"
        | "INVALID_REQUEST"
        | "SNAPSHOT_NOT_FOUND"
        | "SNAPSHOT_CORRUPT"
        | "DUPLICATE_OPERATION";
      message: string;
      failures?: RestoreFailureDetail[];
    };
