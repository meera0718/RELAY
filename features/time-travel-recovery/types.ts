import type {
  RestoreMode,
  RestoreOperationRecord,
} from "../local-persistence/types.js";
import type { RestorePreview } from "../session-restoration/types.js";

export type TimelineEntrySource = "local" | "cloud" | "synced";
export type TimelineIntegrityStatus = "verified" | "unverified" | "corrupt";

export interface TimelineEntry {
  timelineId: string;
  localSnapshotId: string | null;
  cloudSnapshotId: string | null;
  idempotencyKey: string;
  timestamp: string;
  trigger: string;
  source: TimelineEntrySource;
  deviceId: string | null;
  deviceLabel: string;
  workspaceId: string | null;
  sessionId: string | null;
  parentSnapshotId: string | null;
  name: string;
  windowCount: number;
  tabCount: number;
  primaryDomain: string;
  primaryTitle: string;
  sizeBytes: number;
  integrityStatus: TimelineIntegrityStatus;
  localAvailable: boolean;
  remoteAvailable: boolean;
  isProtectedRecoveryPoint: boolean;
  conflictCount: number;
  stateFingerprint: string | null;
  captureMode: "full" | "partial";
}

export interface TimelineFilterOptions {
  search?: string;
  source?: "all" | TimelineEntrySource;
  trigger?: string;
  deviceId?: string;
  sessionId?: string;
  workspaceId?: string;
  limit?: number;
  offset?: number;
}

export interface TimelinePageResult {
  entries: TimelineEntry[];
  total: number;
  limit: number;
  offset: number;
  hasMore: boolean;
}

export interface TimelineNavigatorState {
  entries: TimelineEntry[];
  selectedIndex: number;
  selectedEntry: TimelineEntry | null;
  canStepBack: boolean;
  canStepForward: boolean;
  isLatest: boolean;
}

export interface SnapshotTabDiffItem {
  title: string;
  url: string;
  previousUrl?: string;
  windowId: number;
  previousWindowId?: number;
  index: number;
  previousIndex?: number;
  pinned: boolean;
  active: boolean;
}

export interface SnapshotComparisonDiff {
  olderSnapshotId: string;
  newerSnapshotId: string;
  olderCapturedAt: string;
  newerCapturedAt: string;
  windowCountDelta: number;
  tabCountDelta: number;
  addedTabs: SnapshotTabDiffItem[];
  removedTabs: SnapshotTabDiffItem[];
  changedUrlTabs: SnapshotTabDiffItem[];
  reorderedTabs: SnapshotTabDiffItem[];
  activeTabChanges: Array<{
    windowId: number;
    previousTitle: string | null;
    nextTitle: string | null;
  }>;
  pinnedTabChanges: Array<{
    title: string;
    url: string;
    wasPinned: boolean;
    nowPinned: boolean;
  }>;
  windowStateChanges: Array<{
    windowId: number;
    previousState: string | null;
    nextState: string | null;
  }>;
  lineageRelation: "direct_parent" | "same_session" | "cross_device_or_branch";
  identityBasis: "stable_tab_id" | "url_and_title_heuristic";
  ambiguityNotes: string[];
  identicalContent: boolean;
  summary: string;
}

export interface HistoricalRestoreOutcome {
  ok: true;
  importedFromCloud: boolean;
  localSnapshotId: string;
  preview: RestorePreview;
  report?: RestoreOperationRecord;
}

export interface HistoricalRestoreError {
  ok: false;
  code:
    | "NOT_FOUND"
    | "CORRUPT_SNAPSHOT"
    | "REMOTE_UNAVAILABLE"
    | "CONFIRMATION_REQUIRED"
    | "CONFLICT_BLOCKED"
    | "RESTORE_FAILED";
  message: string;
}

export type RecoveryReadinessState =
  | "fully_recoverable"
  | "partially_recoverable"
  | "remote_download_required"
  | "degraded_conflicts"
  | "unrecoverable_corrupt";

export type RecoveryConfidenceLevel = "high" | "medium" | "low";

export interface CandidateFactorScores {
  integrityScore: number;
  completenessScore: number;
  availabilityScore: number;
  recencyScore: number;
  lineageScore: number;
  conflictSafetyScore: number;
}

export interface RecoveryCandidateEvaluation {
  candidateId: string;
  entry: TimelineEntry;
  readinessState: RecoveryReadinessState;
  readinessPercent: number;
  score: number;
  rank: number | null;
  confidence: RecoveryConfidenceLevel;
  confidenceMeaning: string;
  factors: CandidateFactorScores;
  reasons: string[];
  downgradeReasons: string[];
  limitations: string[];
  excluded: boolean;
  exclusionReason: string | null;
}

export interface WorkflowRecoveryDiffSummary {
  liveTabCount: number;
  candidateTabCount: number;
  potentiallyMissingTabs: Array<{
    url: string;
    title: string;
    pinned: boolean;
    active: boolean;
  }>;
  changedRouteHosts: string[];
  recoverableTabCount: number;
  summary: string;
}

export interface RecoveryIntelligenceReport {
  evaluatedAt: string;
  overallReadiness: RecoveryReadinessState | "no_recovery_available";
  recommendedCandidate: RecoveryCandidateEvaluation | null;
  alternatives: RecoveryCandidateEvaluation[];
  excludedCandidates: RecoveryCandidateEvaluation[];
  workflowAnalysis: WorkflowRecoveryDiffSummary | null;
  limitations: string[];
  actionRequired: boolean;
}

export interface HistoricalRestoreRequest {
  entry: TimelineEntry;
  mode: RestoreMode;
  confirmed: boolean;
  recoveryEventId?: string | null;
}
