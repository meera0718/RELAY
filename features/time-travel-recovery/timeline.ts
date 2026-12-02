import type { RemoteSyncSnapshotMetadata } from "../cloud-sync/types.js";
import type {
  LocalConflictRecord,
  PersistedSnapshotRecord,
  RestoreMode,
} from "../local-persistence/types.js";
import type {
  CanonicalSerializedSnapshot,
  CanonicalTabRecord,
} from "../state-serialization/types.js";
import type {
  SnapshotComparisonDiff,
  SnapshotTabDiffItem,
  TimelineEntry,
  TimelineFilterOptions,
  TimelineIntegrityStatus,
  TimelineNavigatorState,
  TimelinePageResult,
} from "./types.js";

async function sha256Hex(raw: string): Promise<string> {
  const bytes = new TextEncoder().encode(raw);
  const digest = await globalThis.crypto.subtle.digest("SHA-256", bytes.buffer);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

export async function verifyPersistedRecordIntegrity(
  record: PersistedSnapshotRecord,
): Promise<TimelineIntegrityStatus> {
  if (
    record.schemaVersion !== 1 ||
    !record.backendPayload ||
    !record.canonical ||
    !Array.isArray(record.canonical.windows)
  ) {
    return "corrupt";
  }

  try {
    const recomputed = await sha256Hex(JSON.stringify(record.backendPayload));
    return recomputed === record.checksumSha256 ? "verified" : "corrupt";
  } catch {
    return "unverified";
  }
}

export async function buildTimelineEntries(input: {
  localSnapshots: PersistedSnapshotRecord[];
  remoteSnapshots?: RemoteSyncSnapshotMetadata[];
  conflicts?: LocalConflictRecord[];
  verifyIntegrity?: boolean;
}): Promise<TimelineEntry[]> {
  const verify = input.verifyIntegrity !== false;
  const openConflicts = (input.conflicts ?? []).filter(
    (c) => c.resolutionStatus === "open",
  );

  const countConflictsFor = (localId: string | null, remoteId: string | null) =>
    openConflicts.filter(
      (c) =>
        (localId !== null && c.localSnapshotId === localId) ||
        (remoteId !== null && c.remoteSnapshotId === remoteId),
    ).length;

  const remoteById = new Map<string, RemoteSyncSnapshotMetadata>();
  const remoteByIdem = new Map<string, RemoteSyncSnapshotMetadata>();
  for (const r of input.remoteSnapshots ?? []) {
    remoteById.set(r.id, r);
    remoteByIdem.set(r.idempotencyKey, r);
  }

  const matchedRemoteIds = new Set<string>();
  const entries: TimelineEntry[] = [];

  for (const local of input.localSnapshots) {
    const matchingRemote =
      (local.cloudSnapshotId ? remoteById.get(local.cloudSnapshotId) : undefined) ??
      remoteByIdem.get(local.idempotencyKey);

    if (matchingRemote) {
      matchedRemoteIds.add(matchingRemote.id);
    }

    const integrityStatus = verify
      ? await verifyPersistedRecordIntegrity(local)
      : "unverified";
    const remoteAvailable = Boolean(local.cloudSnapshotId || matchingRemote);
    const cloudId = local.cloudSnapshotId ?? matchingRemote?.id ?? null;

    entries.push({
      timelineId: `local:${local.id}`,
      localSnapshotId: local.id,
      cloudSnapshotId: cloudId,
      idempotencyKey: local.idempotencyKey,
      timestamp: local.createdAt,
      trigger: local.trigger,
      source: remoteAvailable ? "synced" : "local",
      deviceId: local.sourceDeviceId ?? matchingRemote?.deviceId ?? null,
      deviceLabel:
        local.sourceDeviceLabel ?? matchingRemote?.deviceLabel ?? "Current Device",
      workspaceId: local.workspaceId ?? matchingRemote?.workspaceId ?? null,
      sessionId: local.sessionId ?? matchingRemote?.sessionId ?? null,
      parentSnapshotId:
        local.parentSnapshotId ?? matchingRemote?.parentSnapshotId ?? null,
      name:
        local.backendPayload?.name ??
        local.canonical?.summary?.primaryTitle ??
        "Browser Checkpoint",
      windowCount: local.canonical?.summary?.windowCount ?? 0,
      tabCount: local.canonical?.summary?.tabCount ?? 0,
      primaryDomain: local.canonical?.summary?.primaryDomain ?? "unknown",
      primaryTitle: local.canonical?.summary?.primaryTitle ?? "Untitled tab",
      sizeBytes: local.canonicalByteLength,
      integrityStatus,
      localAvailable: true,
      remoteAvailable,
      isProtectedRecoveryPoint: local.isProtectedRecoveryPoint,
      conflictCount: countConflictsFor(local.id, cloudId),
      stateFingerprint: local.stateFingerprint ?? null,
      captureMode: local.canonical?.captureMode ?? "full",
    });
  }

  for (const remote of input.remoteSnapshots ?? []) {
    if (matchedRemoteIds.has(remote.id)) {
      continue;
    }
    const validShaFormat = /^[a-f0-9]{64}$/i.test(remote.checksumSha256);
    entries.push({
      timelineId: `cloud:${remote.id}`,
      localSnapshotId: null,
      cloudSnapshotId: remote.id,
      idempotencyKey: remote.idempotencyKey,
      timestamp: remote.createdAt,
      trigger: remote.trigger,
      source: "cloud",
      deviceId: remote.deviceId,
      deviceLabel: remote.deviceLabel || "Remote Device",
      workspaceId: remote.workspaceId,
      sessionId: remote.sessionId,
      parentSnapshotId: remote.parentSnapshotId,
      name: remote.name,
      windowCount: 1,
      tabCount: remote.tabCount,
      primaryDomain: "cloud-remote",
      primaryTitle: remote.name,
      sizeBytes: remote.sizeBytes,
      integrityStatus: validShaFormat ? "unverified" : "corrupt",
      localAvailable: false,
      remoteAvailable: remote.status !== "expired",
      isProtectedRecoveryPoint: false,
      conflictCount: countConflictsFor(null, remote.id),
      stateFingerprint: null,
      captureMode: "full",
    });
  }

  return entries.sort((a, b) => {
    const timeCmp = b.timestamp.localeCompare(a.timestamp);
    return timeCmp !== 0 ? timeCmp : b.timelineId.localeCompare(a.timelineId);
  });
}

export function queryTimelinePage(
  allEntries: TimelineEntry[],
  options?: TimelineFilterOptions,
): TimelinePageResult {
  const search = options?.search?.trim().toLowerCase() ?? "";
  const sourceFilter = options?.source ?? "all";
  const triggerFilter = options?.trigger;
  const deviceFilter = options?.deviceId;
  const sessionFilter = options?.sessionId;
  const workspaceFilter = options?.workspaceId;

  const filtered = allEntries.filter((entry) => {
    if (sourceFilter !== "all" && entry.source !== sourceFilter) {
      return false;
    }
    if (triggerFilter && triggerFilter !== "all" && entry.trigger !== triggerFilter) {
      return false;
    }
    if (deviceFilter && entry.deviceId !== deviceFilter) {
      return false;
    }
    if (sessionFilter && entry.sessionId !== sessionFilter) {
      return false;
    }
    if (workspaceFilter && entry.workspaceId !== workspaceFilter) {
      return false;
    }
    if (search) {
      const hay = [
        entry.name,
        entry.primaryDomain,
        entry.primaryTitle,
        entry.deviceLabel,
        entry.trigger,
      ]
        .join(" ")
        .toLowerCase();
      if (!hay.includes(search)) {
        return false;
      }
    }
    return true;
  });

  const limit = Math.max(1, Math.min(100, Math.trunc(options?.limit ?? 20)));
  const offset = Math.max(0, Math.trunc(options?.offset ?? 0));
  const page = filtered.slice(offset, offset + limit);

  return {
    entries: page,
    total: filtered.length,
    limit,
    offset,
    hasMore: offset + page.length < filtered.length,
  };
}

export function createTimelineNavigator(entries: TimelineEntry[]) {
  let selectedIndex = entries.length > 0 ? 0 : -1;

  function getState(): TimelineNavigatorState {
    const selectedEntry =
      selectedIndex >= 0 && selectedIndex < entries.length
        ? entries[selectedIndex]!
        : null;
    return {
      entries,
      selectedIndex,
      selectedEntry,
      canStepBack: selectedIndex >= 0 && selectedIndex < entries.length - 1,
      canStepForward: selectedIndex > 0,
      isLatest: selectedIndex === 0,
    };
  }

  return {
    getState,
    stepBackward(): TimelineNavigatorState {
      if (selectedIndex >= 0 && selectedIndex < entries.length - 1) {
        selectedIndex += 1;
      }
      return getState();
    },
    stepForward(): TimelineNavigatorState {
      if (selectedIndex > 0) {
        selectedIndex -= 1;
      }
      return getState();
    },
    jumpToLatest(): TimelineNavigatorState {
      selectedIndex = entries.length > 0 ? 0 : -1;
      return getState();
    },
    selectById(timelineId: string): TimelineNavigatorState {
      const foundIdx = entries.findIndex((e) => e.timelineId === timelineId);
      if (foundIdx >= 0) {
        selectedIndex = foundIdx;
      }
      return getState();
    },
  };
}

function normalizeUrlForCompare(raw: string): string {
  try {
    const parsed = new URL(raw);
    return `${parsed.origin}${parsed.pathname}${parsed.search}`.toLowerCase();
  } catch {
    return raw.trim().toLowerCase();
  }
}

function flattenCanonicalTabs(
  snapshot: CanonicalSerializedSnapshot,
): CanonicalTabRecord[] {
  return snapshot.windows.flatMap((w) => w.tabs);
}

function toDiffItem(
  tab: CanonicalTabRecord,
  extra?: Partial<SnapshotTabDiffItem>,
): SnapshotTabDiffItem {
  return {
    title: tab.title,
    url: tab.url,
    windowId: tab.windowId,
    index: tab.index,
    pinned: tab.pinned,
    active: tab.active,
    ...extra,
  };
}

export function compareCanonicalSnapshots(input: {
  olderSnapshotId: string;
  olderCanonical: CanonicalSerializedSnapshot;
  olderParentId?: string | null;
  olderSessionId?: string | null;
  olderDeviceId?: string | null;
  newerSnapshotId: string;
  newerCanonical: CanonicalSerializedSnapshot;
  newerParentId?: string | null;
  newerSessionId?: string | null;
  newerDeviceId?: string | null;
}): SnapshotComparisonDiff {
  const olderTabs = flattenCanonicalTabs(input.olderCanonical);
  const newerTabs = flattenCanonicalTabs(input.newerCanonical);

  const sameDeviceOrigin =
    input.olderDeviceId != null &&
    input.newerDeviceId != null &&
    input.olderDeviceId === input.newerDeviceId;
  const sharedIds =
    olderTabs.some((o) => newerTabs.some((n) => n.tabId === o.tabId)) &&
    sameDeviceOrigin;

  const identityBasis: SnapshotComparisonDiff["identityBasis"] = sharedIds
    ? "stable_tab_id"
    : "url_and_title_heuristic";
  const ambiguityNotes: string[] = [];
  if (!sharedIds) {
    ambiguityNotes.push(
      "Comparing across sessions or synthetic IDs; tab continuity uses normalized URL and title heuristics.",
    );
  }

  const matchedOlderIndices = new Set<number>();
  const matchedNewerIndices = new Set<number>();
  const changedUrlTabs: SnapshotTabDiffItem[] = [];
  const reorderedTabs: SnapshotTabDiffItem[] = [];
  const pinnedTabChanges: SnapshotComparisonDiff["pinnedTabChanges"] = [];

  if (sharedIds) {
    const olderById = new Map<number, { tab: CanonicalTabRecord; idx: number }>();
    olderTabs.forEach((tab, idx) => olderById.set(tab.tabId, { tab, idx }));

    newerTabs.forEach((newTab, newIdx) => {
      const match = olderById.get(newTab.tabId);
      if (!match) {
        return;
      }
      matchedOlderIndices.add(match.idx);
      matchedNewerIndices.add(newIdx);

      const oldNorm = normalizeUrlForCompare(match.tab.url);
      const newNorm = normalizeUrlForCompare(newTab.url);
      if (oldNorm !== newNorm) {
        changedUrlTabs.push(toDiffItem(newTab, { previousUrl: match.tab.url }));
      } else if (
        match.tab.windowId !== newTab.windowId ||
        match.tab.index !== newTab.index
      ) {
        reorderedTabs.push(
          toDiffItem(newTab, {
            previousWindowId: match.tab.windowId,
            previousIndex: match.tab.index,
          }),
        );
      }

      if (match.tab.pinned !== newTab.pinned) {
        pinnedTabChanges.push({
          title: newTab.title,
          url: newTab.url,
          wasPinned: match.tab.pinned,
          nowPinned: newTab.pinned,
        });
      }
    });
  } else {
    // Pass 1: exact normalized URL match (detects reordering and pin flips).
    newerTabs.forEach((newTab, newIdx) => {
      const newNorm = normalizeUrlForCompare(newTab.url);
      const oldIdx = olderTabs.findIndex(
        (oldTab, idx) =>
          !matchedOlderIndices.has(idx) &&
          normalizeUrlForCompare(oldTab.url) === newNorm,
      );
      if (oldIdx >= 0) {
        const oldTab = olderTabs[oldIdx]!;
        matchedOlderIndices.add(oldIdx);
        matchedNewerIndices.add(newIdx);
        if (oldTab.index !== newTab.index || oldTab.windowId !== newTab.windowId) {
          reorderedTabs.push(
            toDiffItem(newTab, {
              previousWindowId: oldTab.windowId,
              previousIndex: oldTab.index,
            }),
          );
        }
        if (oldTab.pinned !== newTab.pinned) {
          pinnedTabChanges.push({
            title: newTab.title,
            url: newTab.url,
            wasPinned: oldTab.pinned,
            nowPinned: newTab.pinned,
          });
        }
      }
    });

    // Pass 2: same normalized title + slot URL navigation change.
    newerTabs.forEach((newTab, newIdx) => {
      if (matchedNewerIndices.has(newIdx)) {
        return;
      }
      const normTitle = newTab.title.trim().toLowerCase();
      const oldIdx = olderTabs.findIndex(
        (oldTab, idx) =>
          !matchedOlderIndices.has(idx) &&
          normTitle.length > 0 &&
          oldTab.title.trim().toLowerCase() === normTitle,
      );
      if (oldIdx >= 0) {
        const oldTab = olderTabs[oldIdx]!;
        matchedOlderIndices.add(oldIdx);
        matchedNewerIndices.add(newIdx);
        changedUrlTabs.push(toDiffItem(newTab, { previousUrl: oldTab.url }));
      }
    });
  }

  const addedTabs = newerTabs
    .filter((_, idx) => !matchedNewerIndices.has(idx))
    .map((t) => toDiffItem(t));
  const removedTabs = olderTabs
    .filter((_, idx) => !matchedOlderIndices.has(idx))
    .map((t) => toDiffItem(t));

  const olderWindowsById = new Map(
    input.olderCanonical.windows.map((w) => [w.windowId, w]),
  );
  const newerWindowsById = new Map(
    input.newerCanonical.windows.map((w) => [w.windowId, w]),
  );
  const allWindowIds = new Set([
    ...olderWindowsById.keys(),
    ...newerWindowsById.keys(),
  ]);

  const activeTabChanges: SnapshotComparisonDiff["activeTabChanges"] = [];
  const windowStateChanges: SnapshotComparisonDiff["windowStateChanges"] = [];

  for (const wid of allWindowIds) {
    const oldWin = olderWindowsById.get(wid);
    const newWin = newerWindowsById.get(wid);
    const oldActive = oldWin?.tabs.find((t) => t.active)?.title ?? null;
    const newActive = newWin?.tabs.find((t) => t.active)?.title ?? null;
    if (oldActive !== newActive) {
      activeTabChanges.push({
        windowId: wid,
        previousTitle: oldActive,
        nextTitle: newActive,
      });
    }
    const oldState = oldWin?.state ?? null;
    const newState = newWin?.state ?? null;
    if (oldState !== newState) {
      windowStateChanges.push({
        windowId: wid,
        previousState: oldState,
        nextState: newState,
      });
    }
  }

  const windowCountDelta =
    input.newerCanonical.windows.length - input.olderCanonical.windows.length;
  const tabCountDelta = newerTabs.length - olderTabs.length;

  const lineageRelation: SnapshotComparisonDiff["lineageRelation"] =
    input.newerParentId && input.newerParentId === input.olderSnapshotId
      ? "direct_parent"
      : input.olderSessionId &&
          input.newerSessionId &&
          input.olderSessionId === input.newerSessionId
        ? "same_session"
        : "cross_device_or_branch";

  const identicalContent =
    addedTabs.length === 0 &&
    removedTabs.length === 0 &&
    changedUrlTabs.length === 0 &&
    reorderedTabs.length === 0 &&
    pinnedTabChanges.length === 0 &&
    activeTabChanges.length === 0 &&
    windowStateChanges.length === 0;

  const parts: string[] = [];
  if (identicalContent) {
    parts.push("No structural tab or window differences detected.");
  } else {
    if (addedTabs.length > 0) parts.push(`+${addedTabs.length} added`);
    if (removedTabs.length > 0) parts.push(`-${removedTabs.length} removed`);
    if (changedUrlTabs.length > 0) parts.push(`${changedUrlTabs.length} URL changed`);
    if (reorderedTabs.length > 0) parts.push(`${reorderedTabs.length} reordered`);
    if (pinnedTabChanges.length > 0) parts.push(`${pinnedTabChanges.length} pin changed`);
    if (windowCountDelta !== 0) {
      parts.push(
        `windows ${windowCountDelta > 0 ? `+${windowCountDelta}` : windowCountDelta}`,
      );
    }
  }

  return {
    olderSnapshotId: input.olderSnapshotId,
    newerSnapshotId: input.newerSnapshotId,
    olderCapturedAt: input.olderCanonical.capturedAt,
    newerCapturedAt: input.newerCanonical.capturedAt,
    windowCountDelta,
    tabCountDelta,
    addedTabs,
    removedTabs,
    changedUrlTabs,
    reorderedTabs,
    activeTabChanges,
    pinnedTabChanges,
    windowStateChanges,
    lineageRelation,
    identityBasis,
    ambiguityNotes,
    identicalContent,
    summary: parts.join(" · "),
  };
}

export type TimeTravelMode = RestoreMode;
