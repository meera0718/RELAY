export type TabOpeningEventSource =
  | "created"
  | "updated"
  | "restored"
  | "duplicated";

export interface TabPageFrequencyRecord {
  normalizedUrl: string;
  domain: string;
  siteLabel: string;
  title: string;
  openCount: number;
  firstOpenedAt: string;
  lastOpenedAt: string;
  lastBrowserSessionId: string;
  sessionIds: string[];
  sessionCount: number;
}

export interface TabSessionFrequencyRecord {
  id: string;
  browserSessionId: string;
  snapshotSessionId: string | null;
  normalizedUrl: string;
  domain: string;
  siteLabel: string;
  title: string;
  openCount: number;
  firstOpenedAt: string;
  lastOpenedAt: string;
}

export interface TabWebsiteFrequencySummary {
  domain: string;
  siteLabel: string;
  openCount: number;
  uniquePageCount: number;
  firstOpenedAt: string;
  lastOpenedAt: string;
  sessionCount: number;
}

export interface TabOpeningRecentEvent {
  eventId: string;
  normalizedUrl: string;
  domain: string;
  siteLabel: string;
  title: string;
  source: TabOpeningEventSource;
  browserSessionId: string;
  openedAt: string;
}

export interface TabHistorySummary {
  enabled: boolean;
  totalOpenings: number;
  uniquePages: number;
  currentSessionId: string;
  topWebsite: {
    domain: string;
    siteLabel: string;
    openCount: number;
  } | null;
  websites: TabWebsiteFrequencySummary[];
  pages: TabPageFrequencyRecord[];
  sessionStats: TabSessionFrequencyRecord[];
  recentActivity: TabOpeningRecentEvent[];
}

export interface TabHistoryRecentMetaRecord {
  key: "tab_history_recent_events";
  events: TabOpeningRecentEvent[];
}

export type NormalizedTrackedPageOutcome =
  | {
      tracked: true;
      normalizedUrl: string;
      domain: string;
      siteLabel: string;
      title: string;
    }
  | {
      tracked: false;
      reason:
        | "empty"
        | "invalid"
        | "unsupported"
        | "private_browsing"
        | "excluded_domain";
    };
