import { sanitizeTabTitle, sanitizeTabUrl } from "../browser-capture/sanitizer.js";
import type { LocalPersistenceStore } from "../local-persistence/repository.js";
import type {
  NormalizedTrackedPageOutcome,
  TabHistorySummary,
  TabOpeningEventSource,
  TabPageFrequencyRecord,
  TabWebsiteFrequencySummary,
} from "./types.js";

const VOLATILE_TRACKING_PARAM_PREFIXES = ["utm_", "mtm_", "pk_"];
const VOLATILE_TRACKING_PARAMS = new Set([
  "fbclid",
  "gclid",
  "dclid",
  "msclkid",
  "mc_cid",
  "mc_eid",
  "ref_src",
]);

const KNOWN_SITE_LABELS: Record<string, string> = {
  "github.com": "GitHub",
  "gist.github.com": "GitHub Gist",
  "wikipedia.org": "Wikipedia",
  "youtube.com": "YouTube",
  "youtu.be": "YouTube",
  "google.com": "Google",
  "docs.google.com": "Google Docs",
  "drive.google.com": "Google Drive",
  "stackoverflow.com": "Stack Overflow",
  "linear.app": "Linear",
  "notion.so": "Notion",
  "figma.com": "Figma",
  "vercel.com": "Vercel",
  "supabase.com": "Supabase",
  "example.com": "Example Domain",
  localhost: "Localhost",
};

function normalizeDomainRule(rule: string): string {
  return (
    rule
      .trim()
      .toLowerCase()
      .replace(/^https?:\/\//, "")
      .split("/")[0]
      ?.split(":")[0] ?? ""
  );
}

export function resolveWebsiteDisplayLabel(hostname: string): string {
  const host = hostname.toLowerCase().replace(/^www\./, "");
  if (KNOWN_SITE_LABELS[host]) {
    return KNOWN_SITE_LABELS[host];
  }
  const parts = host.split(".");
  if (parts.length >= 2) {
    const parentTwo = parts.slice(-2).join(".");
    if (KNOWN_SITE_LABELS[parentTwo]) {
      return KNOWN_SITE_LABELS[parentTwo];
    }
    const base = parts[parts.length - 2] ?? host;
    return base.charAt(0).toUpperCase() + base.slice(1);
  }
  return host.charAt(0).toUpperCase() + host.slice(1);
}

function isDomainExcluded(hostname: string, excludedDomains: readonly string[]): boolean {
  const lower = hostname.toLowerCase();
  for (const rawRule of excludedDomains) {
    const rule = normalizeDomainRule(rawRule);
    if (!rule) continue;
    if (lower === rule || lower.endsWith(`.${rule}`)) {
      return true;
    }
  }
  return false;
}

export function normalizeTrackedPageUrl(
  rawUrl: string | undefined,
  options?: {
    title?: string;
    incognito?: boolean;
    excludedDomains?: readonly string[];
  },
): NormalizedTrackedPageOutcome {
  if (options?.incognito) {
    return { tracked: false, reason: "private_browsing" };
  }

  const sanitized = sanitizeTabUrl(rawUrl);
  if (!sanitized.accepted) {
    if (sanitized.reason === "unsupported_protocol") {
      return { tracked: false, reason: "unsupported" };
    }
    if (sanitized.reason === "empty") {
      return { tracked: false, reason: "empty" };
    }
    return { tracked: false, reason: "invalid" };
  }

  let parsed: URL;
  try {
    parsed = new URL(sanitized.url);
  } catch {
    return { tracked: false, reason: "invalid" };
  }

  const hostname = parsed.hostname.toLowerCase();
  if (options?.excludedDomains && isDomainExcluded(hostname, options.excludedDomains)) {
    return { tracked: false, reason: "excluded_domain" };
  }

  // Strip fragment and noisy analytics params while keeping meaningful page identifiers.
  parsed.hash = "";
  const toDelete: string[] = [];
  for (const key of parsed.searchParams.keys()) {
    const lowerKey = key.toLowerCase();
    if (
      VOLATILE_TRACKING_PARAMS.has(lowerKey) ||
      VOLATILE_TRACKING_PARAM_PREFIXES.some((prefix) => lowerKey.startsWith(prefix))
    ) {
      toDelete.push(key);
    }
  }
  for (const key of toDelete) {
    parsed.searchParams.delete(key);
  }
  parsed.searchParams.sort();

  if (parsed.pathname.length > 1 && parsed.pathname.endsWith("/")) {
    parsed.pathname = parsed.pathname.replace(/\/+$/, "");
  }

  const normalizedDomain = hostname.replace(/^www\./, "");
  return {
    tracked: true,
    normalizedUrl: parsed.toString(),
    domain: normalizedDomain,
    siteLabel: resolveWebsiteDisplayLabel(normalizedDomain),
    title: sanitizeTabTitle(options?.title),
  };
}

export function aggregateWebsitesFromPages(
  pages: readonly TabPageFrequencyRecord[],
): TabWebsiteFrequencySummary[] {
  const byDomain = new Map<
    string,
    {
      domain: string;
      siteLabel: string;
      openCount: number;
      uniquePageCount: number;
      firstOpenedAt: string;
      lastOpenedAt: string;
      sessionIds: Set<string>;
    }
  >();

  for (const page of pages) {
    const existing = byDomain.get(page.domain);
    if (!existing) {
      byDomain.set(page.domain, {
        domain: page.domain,
        siteLabel: page.siteLabel,
        openCount: page.openCount,
        uniquePageCount: 1,
        firstOpenedAt: page.firstOpenedAt,
        lastOpenedAt: page.lastOpenedAt,
        sessionIds: new Set(page.sessionIds),
      });
    } else {
      existing.openCount += page.openCount;
      existing.uniquePageCount += 1;
      if (page.firstOpenedAt < existing.firstOpenedAt) {
        existing.firstOpenedAt = page.firstOpenedAt;
      }
      if (page.lastOpenedAt > existing.lastOpenedAt) {
        existing.lastOpenedAt = page.lastOpenedAt;
      }
      for (const sid of page.sessionIds) {
        existing.sessionIds.add(sid);
      }
    }
  }

  return Array.from(byDomain.values())
    .map((entry) => ({
      domain: entry.domain,
      siteLabel: entry.siteLabel,
      openCount: entry.openCount,
      uniquePageCount: entry.uniquePageCount,
      firstOpenedAt: entry.firstOpenedAt,
      lastOpenedAt: entry.lastOpenedAt,
      sessionCount: entry.sessionIds.size,
    }))
    .sort(
      (a, b) =>
        b.openCount - a.openCount ||
        b.lastOpenedAt.localeCompare(a.lastOpenedAt),
    );
}

export interface TabHistoryTrackerDeps {
  localStore: LocalPersistenceStore;
  browserSessionId?: string;
  nowMs?: () => number;
  getConfig?: () => Promise<{
    enabled: boolean;
    excludedDomains: string[];
    retentionDays: number;
    snapshotSessionId: string | null;
  }>;
}

export interface TabEventInput {
  tabId?: number;
  url?: string;
  pendingUrl?: string;
  changeUrl?: string;
  status?: string;
  title?: string;
  incognito?: boolean;
  source: TabOpeningEventSource;
}

export function createTabHistoryTracker(deps: TabHistoryTrackerDeps) {
  const getNowMs = deps.nowMs ?? (() => Date.now());
  const browserSessionId =
    deps.browserSessionId ?? `bsess-${globalThis.crypto.randomUUID().slice(0, 12)}`;
  const lastRecordedByTabId = new Map<
    number,
    { normalizedUrl: string; recordedAtMs: number }
  >();
  let serialQueue: Promise<unknown> = Promise.resolve();

  const enqueue = <T>(work: () => Promise<T>): Promise<T> => {
    const next = serialQueue.then(work, work);
    serialQueue = next.catch(() => undefined);
    return next;
  };

  async function recordTabEvent(input: TabEventInput): Promise<{
    recorded: boolean;
    reason?: string;
    normalizedUrl?: string;
  }> {
    return enqueue(async () => {
      const cfg = deps.getConfig
        ? await deps.getConfig()
        : {
            enabled: true,
            excludedDomains: [] as string[],
            retentionDays: 30,
            snapshotSessionId: null as string | null,
          };

      if (!cfg.enabled) {
        return { recorded: false, reason: "tracking_disabled" };
      }

      // Only count updates that carry an actual URL change or complete navigation to an unrecorded URL.
      if (
        input.source === "updated" &&
        typeof input.changeUrl !== "string" &&
        input.status !== "complete"
      ) {
        return { recorded: false, reason: "ignored_metadata_update" };
      }

      const rawUrl = input.changeUrl ?? input.url ?? input.pendingUrl;
      const normalized = normalizeTrackedPageUrl(rawUrl, {
        title: input.title,
        incognito: input.incognito,
        excludedDomains: cfg.excludedDomains,
      });

      if (!normalized.tracked) {
        return { recorded: false, reason: normalized.reason };
      }

      const nowMs = getNowMs();
      const nowIso = new Date(nowMs).toISOString();

      if (typeof input.tabId === "number") {
        const prev = lastRecordedByTabId.get(input.tabId);
        if (prev && prev.normalizedUrl === normalized.normalizedUrl) {
          // Do not double-count onCreated -> onUpdated(complete) or title updates for same URL.
          if (
            input.source === "updated" ||
            (nowMs - prev.recordedAtMs < 1500 &&
              input.source !== "restored" &&
              input.source !== "duplicated")
          ) {
            return { recorded: false, reason: "duplicate_navigation_suppressed" };
          }
        }
        lastRecordedByTabId.set(input.tabId, {
          normalizedUrl: normalized.normalizedUrl,
          recordedAtMs: nowMs,
        });
      }

      await deps.localStore.recordTabOpening({
        normalizedUrl: normalized.normalizedUrl,
        domain: normalized.domain,
        siteLabel: normalized.siteLabel,
        title: normalized.title,
        source: input.source,
        browserSessionId,
        snapshotSessionId: cfg.snapshotSessionId,
        openedAt: nowIso,
      });

      return {
        recorded: true,
        normalizedUrl: normalized.normalizedUrl,
      };
    });
  }

  function handleTabRemoved(tabId: number): void {
    lastRecordedByTabId.delete(tabId);
  }

  async function getSummary(limit = 50): Promise<TabHistorySummary> {
    const cfg = deps.getConfig
      ? await deps.getConfig()
      : { enabled: true, excludedDomains: [], retentionDays: 30, snapshotSessionId: null };

    const { pages, sessionStats, recentActivity } =
      await deps.localStore.getTabHistorySnapshot(browserSessionId, limit);

    const websites = aggregateWebsitesFromPages(pages);
    const totalOpenings = pages.reduce((sum, p) => sum + p.openCount, 0);
    const top = websites[0]
      ? {
          domain: websites[0].domain,
          siteLabel: websites[0].siteLabel,
          openCount: websites[0].openCount,
        }
      : null;

    return {
      enabled: cfg.enabled,
      totalOpenings,
      uniquePages: pages.length,
      currentSessionId: browserSessionId,
      topWebsite: top,
      websites,
      pages,
      sessionStats,
      recentActivity,
    };
  }

  async function clearHistory(): Promise<void> {
    return enqueue(async () => {
      lastRecordedByTabId.clear();
      await deps.localStore.clearTabHistory();
    });
  }

  async function deleteDomain(domain: string): Promise<number> {
    return enqueue(async () => {
      return deps.localStore.deleteTabHistoryByDomain(domain);
    });
  }

  async function enforceRetention(retentionDays: number): Promise<number> {
    return enqueue(async () => {
      const cutoffIso = new Date(
        getNowMs() - Math.max(1, retentionDays) * 24 * 60 * 60 * 1000,
      ).toISOString();
      return deps.localStore.pruneTabHistoryOlderThan(cutoffIso);
    });
  }

  return {
    browserSessionId,
    recordTabEvent,
    handleTabRemoved,
    getSummary,
    clearHistory,
    deleteDomain,
    enforceRetention,
  };
}

export type TabHistoryTracker = ReturnType<typeof createTabHistoryTracker>;
