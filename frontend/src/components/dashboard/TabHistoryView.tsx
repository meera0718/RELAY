"use client";

import { useMemo, useState } from "react";
import { ArrowUpDown, Clock, Globe, History, Layers, RefreshCw, Shield, Trash2 } from "lucide-react";
import {
  deriveTabHistoryViewState,
  type ExtensionBridgeResult,
  type TabHistorySummary,
} from "@/lib/extensionBridge";
import { EmptyState } from "./StatusPrimitives";

export type TabHistorySortMode = "most_opened" | "recently_opened" | "least_opened";

function formatShortTime(iso: string): string {
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) {
    return iso;
  }
  return parsed.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

export interface TabHistoryViewProps {
  extensionId?: string;
  extensionBridge: ExtensionBridgeResult | null;
  historyOverride?: TabHistorySummary | null;
  isTestingExtension?: boolean;
  browserOnline?: boolean;
  trackingEnabled: boolean;
  onRefreshExtension?: () => void;
  onOpenSettings?: () => void;
}

export function TabHistoryView({
  extensionId = "",
  extensionBridge,
  historyOverride = null,
  isTestingExtension = false,
  browserOnline = true,
  trackingEnabled,
  onRefreshExtension,
  onOpenSettings,
}: TabHistoryViewProps) {
  const [sortBy, setSortBy] = useState<TabHistorySortMode>("most_opened");
  const [domainFilter, setDomainFilter] = useState<string>("all");

  const viewState = useMemo(
    () =>
      deriveTabHistoryViewState({
        extensionId,
        extensionBridge,
        historyOverride,
        isTesting: isTestingExtension,
        isOnline: browserOnline,
        trackingEnabled,
      }),
    [
      extensionId,
      extensionBridge,
      historyOverride,
      isTestingExtension,
      browserOnline,
      trackingEnabled,
    ],
  );

  const summary = viewState.summary;
  const effectiveTrackingEnabled = summary?.enabled ?? trackingEnabled;
  const badgeClasses =
    viewState.badgeTone === "success"
      ? "border-success/30 bg-success/10 text-success"
      : viewState.badgeTone === "warning"
        ? "border-warning/30 bg-warning/10 text-warning"
        : viewState.badgeTone === "error"
          ? "border-error/30 bg-error/10 text-error"
          : "border-border bg-background-secondary text-foreground-secondary";

  const sortedPages = useMemo(() => {
    if (!summary) return [];
    const filtered =
      domainFilter === "all"
        ? summary.pages
        : summary.pages.filter((p) => p.domain === domainFilter);

    return [...filtered].sort((a, b) => {
      if (sortBy === "most_opened") {
        return b.openCount - a.openCount || b.lastOpenedAt.localeCompare(a.lastOpenedAt);
      }
      if (sortBy === "least_opened") {
        return a.openCount - b.openCount || a.lastOpenedAt.localeCompare(b.lastOpenedAt);
      }
      return b.lastOpenedAt.localeCompare(a.lastOpenedAt);
    });
  }, [summary, sortBy, domainFilter]);

  const sortedWebsites = useMemo(() => {
    if (!summary) return [];
    return [...summary.websites].sort((a, b) => {
      if (sortBy === "most_opened") {
        return b.openCount - a.openCount || b.lastOpenedAt.localeCompare(a.lastOpenedAt);
      }
      if (sortBy === "least_opened") {
        return a.openCount - b.openCount || a.lastOpenedAt.localeCompare(b.lastOpenedAt);
      }
      return b.lastOpenedAt.localeCompare(a.lastOpenedAt);
    });
  }, [summary, sortBy]);

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <div className="flex flex-wrap items-center gap-2.5">
            <h1 className="text-xl font-semibold tracking-tight text-foreground sm:text-2xl">
              Tab History &amp; Frequency
            </h1>
            <span
              className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-[11px] font-semibold ${badgeClasses}`}
            >
              {viewState.badgeLabel}
            </span>
          </div>
          <p className="mt-1 text-sm text-muted">
            Offline-first website and page opening statistics recorded cleanly inside IndexedDB with privacy filtering.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {onRefreshExtension ? (
            <button
              type="button"
              disabled={isTestingExtension}
              onClick={onRefreshExtension}
              className="inline-flex min-h-10 items-center gap-1.5 rounded-lg border border-border-strong bg-surface px-3 text-xs font-medium text-foreground hover:bg-surface-hover disabled:cursor-not-allowed disabled:opacity-60"
            >
              <RefreshCw
                size={14}
                aria-hidden="true"
                className={isTestingExtension ? "animate-spin" : undefined}
              />
              <span>
                {isTestingExtension ? "Testing Connection…" : "Refresh from Extension"}
              </span>
            </button>
          ) : null}
          {onOpenSettings ? (
            <button
              type="button"
              onClick={onOpenSettings}
              className="inline-flex min-h-10 items-center gap-1.5 rounded-lg border border-border bg-background-secondary px-3 text-xs font-medium text-foreground-secondary hover:text-foreground"
            >
              <Shield size={14} aria-hidden="true" />
              <span>Extension &amp; Privacy Settings</span>
            </button>
          ) : null}
        </div>
      </div>

      {/* Top KPI strip — never render verified 0s when disconnected/testing/failed */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <div className="rounded-xl border border-border bg-surface p-5 shadow-card">
          <div className="flex items-center justify-between text-xs text-muted">
            <span>Total Tab Openings</span>
            <History size={15} className="text-accent" aria-hidden="true" />
          </div>
          <p className="mt-2 font-mono text-2xl font-semibold tabular-nums text-foreground">
            {viewState.hasVerifiedSummary && summary ? summary.totalOpenings : "—"}
          </p>
          <p className="mt-1 text-xs text-muted">
            {viewState.hasVerifiedSummary && summary
              ? effectiveTrackingEnabled
                ? "Local-first IndexedDB active"
                : "Tracking paused"
              : viewState.badgeLabel}
          </p>
        </div>

        <div className="rounded-xl border border-border bg-surface p-5 shadow-card">
          <div className="flex items-center justify-between text-xs text-muted">
            <span>Unique Pages Visited</span>
            <Layers size={15} className="text-accent-secondary" aria-hidden="true" />
          </div>
          <p className="mt-2 font-mono text-2xl font-semibold tabular-nums text-foreground">
            {viewState.hasVerifiedSummary && summary ? summary.uniquePages : "—"}
          </p>
          <p className="mt-1 text-xs text-muted">
            {viewState.hasVerifiedSummary && summary
              ? `${summary.websites.length} domain(s) aggregated`
              : "Unavailable while disconnected"}
          </p>
        </div>

        <div className="rounded-xl border border-border bg-surface p-5 shadow-card">
          <div className="flex items-center justify-between text-xs text-muted">
            <span>Most Opened Website</span>
            <Globe size={15} className="text-success" aria-hidden="true" />
          </div>
          <p className="mt-2 truncate text-lg font-semibold text-foreground">
            {viewState.hasVerifiedSummary && summary
              ? summary.topWebsite
                ? summary.topWebsite.siteLabel
                : "None yet"
              : "Unavailable"}
          </p>
          <p className="mt-1 text-xs text-muted">
            {viewState.hasVerifiedSummary && summary
              ? summary.topWebsite
                ? `Opened ${summary.topWebsite.openCount} time(s) · ${summary.topWebsite.domain}`
                : "Open tabs in Chrome to begin tracking"
              : "Connect Chrome extension to inspect"}
          </p>
        </div>

        <div className="rounded-xl border border-border bg-surface p-5 shadow-card">
          <div className="flex items-center justify-between text-xs text-muted">
            <span>Current Session Pages</span>
            <Clock size={15} className="text-warning" aria-hidden="true" />
          </div>
          <p className="mt-2 font-mono text-2xl font-semibold tabular-nums text-foreground">
            {viewState.hasVerifiedSummary && summary ? summary.sessionStats.length : "—"}
          </p>
          <p className="mt-1 truncate font-mono text-[11px] text-muted">
            {viewState.hasVerifiedSummary && summary
              ? summary.currentSessionId || "Active session"
              : extensionId.trim()
                ? `ID: ${extensionId.trim()}`
                : "Extension ID not set"}
          </p>
        </div>
      </div>

      {viewState.state !== "connected_populated" || !summary ? (
        <section className="rounded-xl border border-border bg-surface p-6 shadow-card space-y-4">
          <EmptyState
            icon={<History size={20} strokeWidth={1.75} aria-hidden="true" />}
            title={viewState.title}
            description={viewState.description}
            action={
              <div className="flex flex-wrap items-center justify-center gap-2">
                {onRefreshExtension ? (
                  <button
                    type="button"
                    disabled={isTestingExtension}
                    onClick={onRefreshExtension}
                    className="inline-flex min-h-10 items-center gap-1.5 rounded-lg border border-border-strong bg-surface-elevated px-4 text-xs font-medium text-foreground hover:bg-surface-hover disabled:opacity-50"
                  >
                    <RefreshCw
                      size={13}
                      aria-hidden="true"
                      className={isTestingExtension ? "animate-spin" : undefined}
                    />
                    <span>{isTestingExtension ? "Testing…" : "Retry Connection"}</span>
                  </button>
                ) : null}
                {onOpenSettings ? (
                  <button
                    type="button"
                    onClick={onOpenSettings}
                    className="inline-flex min-h-10 items-center rounded-lg bg-accent-solid px-4 text-xs font-medium text-accent-foreground hover:bg-accent-hover"
                  >
                    Open Extension Settings
                  </button>
                ) : null}
              </div>
            }
          />
          <div className="mx-auto max-w-2xl rounded-lg border border-divider bg-background-secondary/60 px-4 py-3 text-center text-xs text-foreground-secondary">
            {viewState.hint}
          </div>
        </section>
      ) : (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
          {/* Most Frequently Opened Websites */}
          <section
            aria-label="Most frequently opened websites"
            className="rounded-xl border border-border bg-surface p-5 shadow-card lg:col-span-5 space-y-4"
          >
            <div className="flex items-center justify-between gap-2 border-b border-divider pb-3">
              <div>
                <h2 className="text-base font-semibold text-foreground">
                  Frequently Opened Websites
                </h2>
                <p className="text-xs text-muted">
                  Aggregated across {summary.websites.length} website(s)
                </p>
              </div>
              {domainFilter !== "all" ? (
                <button
                  type="button"
                  onClick={() => setDomainFilter("all")}
                  className="inline-flex items-center gap-1 rounded border border-border px-2 py-1 text-[11px] text-muted hover:text-foreground"
                >
                  <Trash2 size={11} aria-hidden="true" />
                  <span>Clear Filter</span>
                </button>
              ) : null}
            </div>

            <ul className="space-y-2.5">
              {sortedWebsites.map((site) => {
                const selected = domainFilter === site.domain;
                return (
                  <li key={site.domain}>
                    <button
                      type="button"
                      onClick={() =>
                        setDomainFilter((prev) =>
                          prev === site.domain ? "all" : site.domain,
                        )
                      }
                      className={`w-full rounded-lg border p-3.5 text-left transition-colors ${
                        selected
                          ? "border-accent bg-accent/10"
                          : "border-divider bg-background-secondary/60 hover:border-border-strong"
                      }`}
                    >
                      <div className="flex items-center justify-between gap-3">
                        <span className="truncate text-sm font-semibold text-foreground">
                          {site.siteLabel}
                        </span>
                        <span className="rounded-full border border-accent/30 bg-accent/12 px-2.5 py-0.5 font-mono text-xs font-semibold tabular-nums text-accent">
                          {site.openCount}x
                        </span>
                      </div>
                      <p className="mt-1 font-mono text-[11px] text-muted">
                        {site.domain} · {site.uniquePageCount} page(s) · Sessions: {site.sessionCount}
                      </p>
                      <p className="mt-1 text-[11px] text-foreground-secondary">
                        First opened: {formatShortTime(site.firstOpenedAt)} · Last opened:{" "}
                        {formatShortTime(site.lastOpenedAt)}
                      </p>
                    </button>
                  </li>
                );
              })}
            </ul>
          </section>

          {/* Most Frequently Reopened Pages + Sorting */}
          <section
            aria-label="Most frequently reopened pages"
            className="rounded-xl border border-border bg-surface p-5 shadow-card lg:col-span-7 space-y-4"
          >
            <div className="flex flex-col gap-3 border-b border-divider pb-3 sm:flex-row sm:items-center sm:justify-between">
              <div>
                <h2 className="text-base font-semibold text-foreground">
                  Page Opening Counts
                </h2>
                <p className="text-xs text-muted">
                  Sanitized URLs with auth parameters stripped ({sortedPages.length} shown)
                </p>
              </div>
              <label className="inline-flex items-center gap-2 text-xs text-muted">
                <ArrowUpDown size={13} aria-hidden="true" />
                <span>Sort</span>
                <select
                  aria-label="Sort tab history pages"
                  value={sortBy}
                  onChange={(e) => setSortBy(e.target.value as TabHistorySortMode)}
                  className="rounded-lg border border-border-strong bg-background-secondary px-2.5 py-1.5 text-xs text-foreground"
                >
                  <option value="most_opened">Most frequently opened</option>
                  <option value="recently_opened">Recently opened</option>
                  <option value="least_opened">Least frequently opened</option>
                </select>
              </label>
            </div>

            <div className="space-y-2.5 max-h-[380px] overflow-y-auto pr-1">
              {sortedPages.map((page) => (
                <div
                  key={page.normalizedUrl}
                  className="rounded-lg border border-divider bg-background-secondary/50 p-3.5"
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="truncate text-sm font-medium text-foreground">
                        {page.title}
                      </p>
                      <p className="mt-0.5 truncate font-mono text-[11px] text-accent-secondary">
                        {page.normalizedUrl}
                      </p>
                    </div>
                    <span className="shrink-0 rounded-md border border-border bg-surface px-2 py-1 font-mono text-xs font-semibold tabular-nums text-foreground">
                      {page.openCount} {page.openCount === 1 ? "visit" : "visits"}
                    </span>
                  </div>
                  <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-muted">
                    <span>Site: {page.siteLabel}</span>
                    <span>First: {formatShortTime(page.firstOpenedAt)}</span>
                    <span>Last: {formatShortTime(page.lastOpenedAt)}</span>
                    <span>Sessions: {page.sessionCount}</span>
                  </div>
                </div>
              ))}
            </div>

            {/* Recent tab-opening activity & session frequency */}
            <div className="grid grid-cols-1 gap-4 border-t border-divider pt-4 md:grid-cols-2">
              <div>
                <h3 className="text-xs font-semibold uppercase tracking-wide text-foreground-secondary">
                  Current Session Frequency
                </h3>
                {summary.sessionStats.length === 0 ? (
                  <p className="mt-2 text-xs text-muted">No openings in current browser session yet.</p>
                ) : (
                  <ul className="mt-2 space-y-1.5">
                    {summary.sessionStats.slice(0, 5).map((item) => (
                      <li
                        key={item.id}
                        className="flex items-center justify-between gap-2 rounded border border-divider bg-background-secondary/40 px-2.5 py-1.5 text-xs"
                      >
                        <span className="truncate text-foreground">{item.siteLabel} · {item.title}</span>
                        <span className="font-mono font-semibold text-accent">{item.openCount}x</span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>

              <div>
                <h3 className="text-xs font-semibold uppercase tracking-wide text-foreground-secondary">
                  Recent Tab-Opening Activity
                </h3>
                {summary.recentActivity.length === 0 ? (
                  <p className="mt-2 text-xs text-muted">No recent tab events logged.</p>
                ) : (
                  <ul className="mt-2 space-y-1.5">
                    {summary.recentActivity.slice(0, 5).map((ev) => (
                      <li
                        key={ev.eventId}
                        className="flex items-center justify-between gap-2 rounded border border-divider bg-background-secondary/40 px-2.5 py-1.5 text-xs"
                      >
                        <span className="truncate text-foreground">
                          {ev.siteLabel} ({ev.source})
                        </span>
                        <span className="font-mono text-[11px] text-muted">
                          {formatShortTime(ev.openedAt)}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </div>
          </section>
        </div>
      )}
    </div>
  );
}
