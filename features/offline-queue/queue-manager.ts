import {
  computeOutboxBackoffMs,
  type LocalPersistenceStore,
} from "../local-persistence/repository.js";
import type { OutboxQueueItem } from "../local-persistence/types.js";
import type {
  OutboxItemDiagnostic,
  QueueHealthReport,
  QueueRetryExecutionResult,
} from "./types.js";

export { computeOutboxBackoffMs };

export function createOfflineQueueManager(deps: {
  localStore: LocalPersistenceStore;
  retryRunner?: () => Promise<{
    resetCount: number;
    processed: number;
    succeeded: number;
    failed: number;
  }>;
  nowMs?: () => number;
}) {
  const getNowMs = deps.nowMs ?? (() => Date.now());

  async function inspectQueue(): Promise<QueueHealthReport> {
    const now = getNowMs();
    const [summary, rawItems] = await Promise.all([
      deps.localStore.getOutboxSummary(),
      deps.localStore.listOutboxItems(),
    ]);

    const items: OutboxItemDiagnostic[] = rawItems.map((item: OutboxQueueItem) => {
      const dueMs = Date.parse(item.nextRetryAt);
      const isDueNow =
        (item.status === "pending" || item.status === "retry_scheduled") &&
        Number.isFinite(dueMs) &&
        dueMs <= now;

      return {
        queueId: item.queueId,
        snapshotId: item.snapshotId,
        sessionId: item.sessionId,
        status: item.status,
        retryCount: item.retryCount,
        maxRetries: item.maxRetries,
        nextRetryAt: item.nextRetryAt,
        isDueNow,
        lastErrorCategory: item.lastErrorCategory,
        lastErrorMessage: item.lastErrorMessage,
      };
    });

    const scheduledFutureTimes = items
      .filter((i) => i.status === "retry_scheduled" || i.status === "pending")
      .map((i) => i.nextRetryAt)
      .sort((a, b) => a.localeCompare(b));

    return {
      summary,
      totalActiveCount:
        summary.pendingCount +
        summary.inFlightCount +
        summary.retryScheduledCount +
        summary.authPausedCount,
      dueNowCount: items.filter((i) => i.isDueNow).length,
      authPausedCount: summary.authPausedCount,
      deadLetterCount: summary.deadLetterCount,
      nextScheduledRetryAt: scheduledFutureTimes[0] ?? null,
      items,
    };
  }

  return {
    inspectQueue,

    async retryQueue(queueId?: string): Promise<QueueRetryExecutionResult> {
      const nowIso = new Date(getNowMs()).toISOString();
      if (queueId) {
        const resetCount = await deps.localStore.retryRecoverableQueueItems(
          queueId,
          nowIso,
        );
        const runRes = deps.retryRunner
          ? await deps.retryRunner()
          : { resetCount, processed: 0, succeeded: 0, failed: 0 };
        return {
          resetCount: Math.max(resetCount, runRes.resetCount),
          processed: runRes.processed,
          succeeded: runRes.succeeded,
          failed: runRes.failed,
          health: await inspectQueue(),
        };
      }

      if (deps.retryRunner) {
        const runRes = await deps.retryRunner();
        return { ...runRes, health: await inspectQueue() };
      }

      const resetCount = await deps.localStore.retryRecoverableQueueItems(
        undefined,
        nowIso,
      );
      return {
        resetCount,
        processed: 0,
        succeeded: 0,
        failed: 0,
        health: await inspectQueue(),
      };
    },
  };
}

export type OfflineQueueManager = ReturnType<typeof createOfflineQueueManager>;
