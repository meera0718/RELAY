import type { RemoteSyncSnapshotMetadata } from "../cloud-sync/types.js";
import type {
  LocalConflictRecord,
  PersistedSnapshotRecord,
  RecoveryEventRecord,
} from "../local-persistence/types.js";
import { buildTimelineEntries } from "./timeline.js";
import type {
  CandidateFactorScores,
  RecoveryCandidateEvaluation,
  RecoveryConfidenceLevel,
  RecoveryIntelligenceReport,
  RecoveryReadinessState,
  TimelineEntry,
  WorkflowRecoveryDiffSummary,
} from "./types.js";

const FACTOR_WEIGHTS = {
  integrity: 0.25,
  completeness: 0.25,
  availability: 0.20,
  recency: 0.15,
  lineage: 0.08,
  conflictSafety: 0.07,
} as const;

function scoreRecency(candidateTs: string, referenceMs: number): number {
  const parsed = Date.parse(candidateTs);
  if (!Number.isFinite(parsed)) {
    return 30;
  }
  const ageMinutes = Math.max(0, (referenceMs - parsed) / 60_000);
  if (ageMinutes <= 15) return 100;
  if (ageMinutes <= 60) return 90;
  if (ageMinutes <= 360) return 76;
  if (ageMinutes <= 1440) return 60;
  if (ageMinutes <= 7 * 1440) return 42;
  return 25;
}

function normalizeUrl(raw: string): string {
  try {
    const parsed = new URL(raw);
    return `${parsed.origin}${parsed.pathname}${parsed.search}`.toLowerCase();
  } catch {
    return raw.trim().toLowerCase();
  }
}

function interpretConfidence(
  confidence: RecoveryConfidenceLevel,
): string {
  switch (confidence) {
    case "high":
      return "High confidence: verified local payload, complete capture, recent timestamp, and zero unresolved conflicts.";
    case "medium":
      return "Moderate confidence: valid recovery candidate, with minor caveats (remote fetch, age, partial capture, or conflicts).";
    case "low":
      return "Low confidence: older, remote-unverified, or conflicted state; inspect preview tabs carefully before restoring.";
  }
}

function evaluateSingleEntry(
  entry: TimelineEntry,
  options: {
    referenceMs: number;
    targetSessionId: string | null;
  },
): RecoveryCandidateEvaluation {
  const candidateId = entry.localSnapshotId ?? entry.cloudSnapshotId ?? entry.timelineId;

  if (entry.integrityStatus === "corrupt") {
    return {
      candidateId,
      entry,
      readinessState: "unrecoverable_corrupt",
      readinessPercent: 0,
      score: 0,
      rank: null,
      confidence: "low",
      confidenceMeaning: "Excluded because SHA-256 payload verification failed.",
      factors: {
        integrityScore: 0,
        completenessScore: 0,
        availabilityScore: 0,
        recencyScore: 0,
        lineageScore: 0,
        conflictSafetyScore: 0,
      },
      reasons: [],
      downgradeReasons: ["SHA-256 integrity mismatch detected"],
      limitations: ["Corrupt snapshots cannot be safely restored"],
      excluded: true,
      exclusionReason: "Failed SHA-256 payload integrity verification",
    };
  }

  if (!entry.localAvailable && !entry.remoteAvailable) {
    return {
      candidateId,
      entry,
      readinessState: "unrecoverable_corrupt",
      readinessPercent: 0,
      score: 0,
      rank: null,
      confidence: "low",
      confidenceMeaning: "Excluded because neither local nor cloud payload is available.",
      factors: {
        integrityScore: 0,
        completenessScore: 0,
        availabilityScore: 0,
        recencyScore: 0,
        lineageScore: 0,
        conflictSafetyScore: 0,
      },
      reasons: [],
      downgradeReasons: ["Payload unavailable locally and remotely"],
      limitations: ["No snapshot data found"],
      excluded: true,
      exclusionReason: "Snapshot payload unavailable both locally and remotely",
    };
  }

  if (entry.tabCount <= 0) {
    return {
      candidateId,
      entry,
      readinessState: "unrecoverable_corrupt",
      readinessPercent: 0,
      score: 0,
      rank: null,
      confidence: "low",
      confidenceMeaning: "Excluded because snapshot captured zero recoverable tabs.",
      factors: {
        integrityScore: entry.integrityStatus === "verified" ? 100 : 60,
        completenessScore: 0,
        availabilityScore: entry.localAvailable ? 100 : 65,
        recencyScore: scoreRecency(entry.timestamp, options.referenceMs),
        lineageScore: 50,
        conflictSafetyScore: 100,
      },
      reasons: [],
      downgradeReasons: ["Contains 0 tabs"],
      limitations: ["Empty snapshot"],
      excluded: true,
      exclusionReason: "Snapshot contains zero recoverable tabs",
    };
  }

  const integrityScore = entry.integrityStatus === "verified" ? 100 : 60;
  const completenessScore = entry.captureMode === "partial" ? 65 : 100;
  const availabilityScore = entry.localAvailable ? 100 : 65;
  const recencyScore = scoreRecency(entry.timestamp, options.referenceMs);
  const lineageScore =
    options.targetSessionId && entry.sessionId === options.targetSessionId
      ? 100
      : entry.parentSnapshotId
        ? 85
        : 60;
  const conflictSafetyScore = entry.conflictCount === 0 ? 100 : 30;

  const factors: CandidateFactorScores = {
    integrityScore,
    completenessScore,
    availabilityScore,
    recencyScore,
    lineageScore,
    conflictSafetyScore,
  };

  const weighted =
    factors.integrityScore * FACTOR_WEIGHTS.integrity +
    factors.completenessScore * FACTOR_WEIGHTS.completeness +
    factors.availabilityScore * FACTOR_WEIGHTS.availability +
    factors.recencyScore * FACTOR_WEIGHTS.recency +
    factors.lineageScore * FACTOR_WEIGHTS.lineage +
    factors.conflictSafetyScore * FACTOR_WEIGHTS.conflictSafety;

  const score = Math.max(0, Math.min(100, Math.round(weighted)));

  const reasons: string[] = [];
  const downgradeReasons: string[] = [];
  const limitations: string[] = [];

  if (entry.integrityStatus === "verified") {
    reasons.push("Local SHA-256 payload checksum verified");
  } else {
    downgradeReasons.push("Remote payload requires download and SHA-256 verification");
    limitations.push("Full tab list unavailable until downloaded");
  }

  if (entry.captureMode === "full") {
    reasons.push(`Complete capture covering ${entry.tabCount} tab(s) across ${entry.windowCount} window(s)`);
  } else {
    downgradeReasons.push("Partial capture; some browser tabs or windows were inaccessible");
    limitations.push("Some original tabs may be absent from partial capture");
  }

  if (entry.localAvailable) {
    reasons.push("Immediately restorable from local IndexedDB storage");
  }

  if (entry.isProtectedRecoveryPoint) {
    reasons.push("Marked as a protected recovery point");
  }

  if (options.targetSessionId && entry.sessionId === options.targetSessionId) {
    reasons.push("Matches the active or interrupted session lineage");
  }

  if (entry.conflictCount > 0) {
    downgradeReasons.push(`Associated with ${entry.conflictCount} unresolved sync conflict(s)`);
    limitations.push("Competing state exists; review conflicts before discarding local changes");
  }

  let readinessState: RecoveryReadinessState = "fully_recoverable";
  let readinessPercent = score;
  if (!entry.localAvailable && entry.remoteAvailable) {
    readinessState = "remote_download_required";
    readinessPercent = Math.min(80, score);
  } else if (entry.conflictCount > 0) {
    readinessState = "degraded_conflicts";
    readinessPercent = Math.min(82, score);
  } else if (entry.captureMode === "partial") {
    readinessState = "partially_recoverable";
    readinessPercent = Math.min(85, score);
  }

  const confidence: RecoveryConfidenceLevel =
    score >= 82 &&
    entry.integrityStatus === "verified" &&
    entry.localAvailable &&
    entry.conflictCount === 0
      ? "high"
      : score >= 60
        ? "medium"
        : "low";

  return {
    candidateId,
    entry,
    readinessState,
    readinessPercent,
    score,
    rank: null,
    confidence,
    confidenceMeaning: interpretConfidence(confidence),
    factors,
    reasons,
    downgradeReasons,
    limitations,
    excluded: false,
    exclusionReason: null,
  };
}

function buildWorkflowDiff(
  candidateRecord: PersistedSnapshotRecord | undefined,
  currentLiveTabs: Array<{ url: string; title: string; active?: boolean; pinned?: boolean }>,
): WorkflowRecoveryDiffSummary | null {
  if (!candidateRecord) {
    return null;
  }

  const liveUrlSet = new Set(currentLiveTabs.map((t) => normalizeUrl(t.url)));
  const liveHosts = new Set<string>();
  for (const t of currentLiveTabs) {
    try {
      liveHosts.add(new URL(t.url).host);
    } catch {
      // Ignore unparseable live URL safely.
    }
  }

  const candidateTabs = candidateRecord.canonical.windows.flatMap((w) => w.tabs);
  const potentiallyMissingTabs: WorkflowRecoveryDiffSummary["potentiallyMissingTabs"] = [];
  const missingHosts = new Set<string>();

  for (const tab of candidateTabs) {
    const norm = normalizeUrl(tab.url);
    if (!liveUrlSet.has(norm)) {
      potentiallyMissingTabs.push({
        url: tab.url,
        title: tab.title,
        pinned: tab.pinned,
        active: tab.active,
      });
      try {
        const host = new URL(tab.url).host;
        if (host && !liveHosts.has(host)) {
          missingHosts.add(host);
        }
      } catch {
        // Ignore invalid host.
      }
    }
  }

  const summary =
    potentiallyMissingTabs.length > 0
      ? `${potentiallyMissingTabs.length} of ${candidateTabs.length} checkpoint tab(s) are missing from current open tabs.`
      : `All ${candidateTabs.length} checkpoint tab(s) already match currently open URLs.`;

  return {
    liveTabCount: currentLiveTabs.length,
    candidateTabCount: candidateTabs.length,
    potentiallyMissingTabs,
    changedRouteHosts: Array.from(missingHosts),
    recoverableTabCount: candidateTabs.length,
    summary,
  };
}

export async function analyzeRecoveryIntelligence(input: {
  localSnapshots: PersistedSnapshotRecord[];
  remoteSnapshots?: RemoteSyncSnapshotMetadata[];
  conflicts?: LocalConflictRecord[];
  activeRecoveryEvent?: RecoveryEventRecord | null;
  currentLiveTabs?: Array<{ url: string; title: string; active?: boolean; pinned?: boolean }>;
  targetSessionId?: string | null;
  nowMs?: number;
}): Promise<RecoveryIntelligenceReport> {
  const nowMs = input.nowMs ?? Date.now();
  const referenceMs = input.activeRecoveryEvent?.detectedAt
    ? Date.parse(input.activeRecoveryEvent.detectedAt) || nowMs
    : nowMs;

  const entries = await buildTimelineEntries({
    localSnapshots: input.localSnapshots,
    remoteSnapshots: input.remoteSnapshots,
    conflicts: input.conflicts,
    verifyIntegrity: true,
  });

  const targetSessionId = input.targetSessionId ?? null;
  const evaluations = entries.map((entry) =>
    evaluateSingleEntry(entry, { referenceMs, targetSessionId }),
  );

  const viable = evaluations
    .filter((c) => !c.excluded)
    .sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      if (a.entry.localAvailable !== b.entry.localAvailable) {
        return a.entry.localAvailable ? -1 : 1;
      }
      if (b.entry.tabCount !== a.entry.tabCount) {
        return b.entry.tabCount - a.entry.tabCount;
      }
      const timeCmp = b.entry.timestamp.localeCompare(a.entry.timestamp);
      return timeCmp !== 0 ? timeCmp : b.candidateId.localeCompare(a.candidateId);
    });

  viable.forEach((candidate, idx) => {
    candidate.rank = idx + 1;
  });

  const excludedCandidates = evaluations.filter((c) => c.excluded);
  const recommendedCandidate = viable[0] ?? null;
  const alternatives = viable.slice(1, 6);

  const localById = new Map(input.localSnapshots.map((s) => [s.id, s]));
  const recommendedLocal =
    recommendedCandidate?.entry.localSnapshotId
      ? localById.get(recommendedCandidate.entry.localSnapshotId)
      : undefined;

  const workflowAnalysis = input.currentLiveTabs
    ? buildWorkflowDiff(recommendedLocal, input.currentLiveTabs)
    : null;

  const limitations: string[] = [];
  if (!recommendedCandidate) {
    limitations.push("No verified recoverable checkpoints were found.");
  } else {
    limitations.push(...recommendedCandidate.limitations);
  }
  if (excludedCandidates.length > 0) {
    limitations.push(
      `${excludedCandidates.length} snapshot(s) were excluded due to integrity errors, empty tabs, or unavailable payloads.`,
    );
  }

  return {
    evaluatedAt: new Date(nowMs).toISOString(),
    overallReadiness: recommendedCandidate
      ? recommendedCandidate.readinessState
      : "no_recovery_available",
    recommendedCandidate,
    alternatives,
    excludedCandidates,
    workflowAnalysis,
    limitations,
    actionRequired: Boolean(
      input.activeRecoveryEvent?.actionRequired ||
        (workflowAnalysis && workflowAnalysis.potentiallyMissingTabs.length > 0),
    ),
  };
}
