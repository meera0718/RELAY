import type { CloudPreservationOutcome } from "../automatic-preservation/types.js";
import type { OutboxItemStatus, OutboxSummary } from "../local-persistence/types.js";

export interface OutboxItemDiagnostic {
  queueId: string;
  snapshotId: string;
  sessionId: string;
  status: OutboxItemStatus;
  retryCount: number;
  maxRetries: number;
  nextRetryAt: string;
  isDueNow: boolean;
  lastErrorCategory: CloudPreservationOutcome | null;
  lastErrorMessage: string | null;
}

export interface QueueHealthReport {
  summary: OutboxSummary;
  totalActiveCount: number;
  dueNowCount: number;
  authPausedCount: number;
  deadLetterCount: number;
  nextScheduledRetryAt: string | null;
  items: OutboxItemDiagnostic[];
}

export interface QueueRetryExecutionResult {
  resetCount: number;
  processed: number;
  succeeded: number;
  failed: number;
  health: QueueHealthReport;
}
