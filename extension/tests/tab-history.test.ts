import { describe, expect, it } from "vitest";
import { createLocalPersistenceStore } from "../../features/local-persistence/repository.js";
import {
  createTabHistoryTracker,
  normalizeTrackedPageUrl,
} from "../../features/tab-history/index.js";
import { createMockIndexedDbFactory } from "./mock-idb.js";

describe("Tab Opening Frequency Tracker & Local IndexedDB Persistence", () => {
  it("normalizes tracked URLs safely, stripping tokens/tracking params while keeping page distinctions", () => {
    const clean = normalizeTrackedPageUrl(
      "https://github.com/org/relay?access_token=secret123&utm_source=newsletter&tab=code#readme",
      { title: "RELAY Repo" },
    );
    expect(clean).toEqual({
      tracked: true,
      normalizedUrl: "https://github.com/org/relay?tab=code",
      domain: "github.com",
      siteLabel: "GitHub",
      title: "RELAY Repo",
    });

    expect(normalizeTrackedPageUrl("chrome://extensions")).toEqual({
      tracked: false,
      reason: "unsupported",
    });
    expect(
      normalizeTrackedPageUrl("https://github.com/private", { incognito: true }),
    ).toEqual({
      tracked: false,
      reason: "private_browsing",
    });
    expect(
      normalizeTrackedPageUrl("https://mail.google.com/mail/u/0/#inbox", {
        excludedDomains: ["mail.google.com"],
      }),
    ).toEqual({
      tracked: false,
      reason: "excluded_domain",
    });
  });

  it("counts repeated openings, distinct pages on same domain, suppresses duplicate updates, and persists across restarts", async () => {
    const idb = createMockIndexedDbFactory();
    let nowMs = Date.parse("2026-12-01T10:30:00.000Z");

    const store1 = createLocalPersistenceStore({ indexedDbFactory: idb.factory });
    await store1.initialize();

    let enabled = true;
    const tracker1 = createTabHistoryTracker({
      localStore: store1,
      browserSessionId: "bsess-morning",
      nowMs: () => nowMs,
      getConfig: async () => ({
        enabled,
        excludedDomains: ["bank.local"],
        retentionDays: 30,
        snapshotSessionId: null,
      }),
    });

    // Open GitHub 3 times (including an onCreated + loading + complete + title update on tab 1 -> counted ONCE per opening)
    await tracker1.recordTabEvent({
      source: "created",
      tabId: 1,
      url: "https://github.com/relay/core",
      title: "Loading...",
    });
    await tracker1.recordTabEvent({
      source: "updated",
      tabId: 1,
      url: "https://github.com/relay/core",
      status: "loading",
      title: "GitHub Core",
    });
    await tracker1.recordTabEvent({
      source: "updated",
      tabId: 1,
      url: "https://github.com/relay/core",
      status: "complete",
      title: "GitHub Core",
    });

    nowMs += 60_000;
    await tracker1.recordTabEvent({
      source: "created",
      tabId: 2,
      url: "https://github.com/relay/core",
      title: "GitHub Core",
    });
    await tracker1.recordTabEvent({
      source: "created",
      tabId: 3,
      url: "https://en.wikipedia.org/wiki/State_recovery",
      title: "Wikipedia",
    });

    // Navigating tab 2 away then back increments both pages cleanly
    nowMs += 60_000;
    await tracker1.recordTabEvent({
      source: "updated",
      tabId: 2,
      changeUrl: "https://www.youtube.com/watch?v=abc123",
      status: "complete",
      title: "YouTube Talk",
    });
    nowMs += 60_000;
    await tracker1.recordTabEvent({
      source: "updated",
      tabId: 2,
      changeUrl: "https://github.com/relay/issues",
      status: "complete",
      title: "GitHub Issues",
    });

    // Disabled tracking ignores events
    enabled = false;
    await tracker1.recordTabEvent({
      source: "created",
      tabId: 99,
      url: "https://ignored-while-disabled.example",
    });
    enabled = true;

    // Concurrent opens on separate tabs should aggregate without lost updates
    nowMs += 60_000;
    await Promise.all([
      tracker1.recordTabEvent({ source: "created", tabId: 4, url: "https://github.com/relay/core", title: "GitHub Core" }),
      tracker1.recordTabEvent({ source: "created", tabId: 5, url: "https://bank.local/account", title: "Excluded" }),
    ]);

    store1.close();

    // Simulate browser restart / new service-worker session reading persisted IDB
    nowMs += 300_000;
    const store2 = createLocalPersistenceStore({ indexedDbFactory: idb.factory });
    await store2.initialize();
    const tracker2 = createTabHistoryTracker({
      localStore: store2,
      browserSessionId: "bsess-afternoon",
      nowMs: () => nowMs,
      getConfig: async () => ({
        enabled: true,
        excludedDomains: ["bank.local"],
        retentionDays: 30,
        snapshotSessionId: null,
      }),
    });

    await tracker2.recordTabEvent({
      source: "created",
      tabId: 10,
      url: "https://github.com/relay/core",
      title: "GitHub Core",
    });

    const summary = await tracker2.getSummary(50);
    expect(summary.totalOpenings).toBe(7); // 4x github/core + 1x github/issues + 1x wikipedia + 1x youtube
    expect(summary.uniquePages).toBe(4);
    expect(summary.topWebsite).toEqual({
      domain: "github.com",
      siteLabel: "GitHub",
      openCount: 5,
    });
    const corePage = summary.pages.find((p) => p.normalizedUrl === "https://github.com/relay/core");
    expect(corePage?.openCount).toBe(4);
    expect(corePage?.sessionCount).toBe(2);
    expect(summary.sessionStats).toHaveLength(1);
    expect(summary.sessionStats[0]?.browserSessionId).toBe("bsess-afternoon");

    const removedGithub = await tracker2.deleteDomain("github.com");
    expect(removedGithub).toBe(2);
    const afterDelete = await tracker2.getSummary(50);
    expect(afterDelete.totalOpenings).toBe(2);

    await tracker2.clearHistory();
    const cleared = await tracker2.getSummary(50);
    expect(cleared.totalOpenings).toBe(0);
    expect(cleared.pages).toHaveLength(0);
  });
});
