import { describe, expect, it } from "vitest";
import {
  captureBrowserState,
  MAX_CAPTURE_TABS,
} from "../../features/browser-capture/index.js";

describe("Stage 18: Real Browser Tab & Window Capture", () => {
  it("captures multiple windows, ordered tabs, pinned/active/discarded flags, and same-window opener links", async () => {
    const result = await captureBrowserState(
      {
        windows: {
          async getCurrent() {
            return { id: 20 } as chrome.windows.Window;
          },
          async getAll() {
            return [
              {
                id: 20,
                type: "normal",
                focused: true,
                state: "maximized",
                tabs: [
                  {
                    id: 202,
                    windowId: 20,
                    index: 1,
                    url: "https://docs.relay.dev/guide#step-2",
                    title: "Guide",
                    active: true,
                    pinned: false,
                    status: "complete",
                    discarded: false,
                    openerTabId: 201,
                  },
                  {
                    id: 201,
                    windowId: 20,
                    index: 0,
                    url: "https://github.com/relay?access_token=abc",
                    title: "GitHub",
                    active: false,
                    pinned: true,
                    status: "complete",
                    discarded: false,
                    openerTabId: 999, // opener in another/missing window -> cleared safely
                  },
                ],
              },
              {
                id: 10,
                type: "popup",
                focused: false,
                state: "normal",
                tabs: [
                  {
                    id: 101,
                    windowId: 10,
                    index: 0,
                    url: "https://linear.app/relay",
                    title: "Linear",
                    active: true,
                    pinned: false,
                    status: "loading",
                    discarded: true,
                  },
                ],
              },
            ] as chrome.windows.Window[];
          },
        },
        tabs: {
          async query() {
            return [];
          },
        },
      },
      "2026-11-30T15:00:00.000Z",
    );

    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.capture).toMatchObject({
      capturedAt: "2026-11-30T15:00:00.000Z",
      captureMode: "full",
      partialCapture: false,
      partialReasons: [],
      windowCount: 2,
      tabCount: 3,
      redactedUrlCount: 1,
      activeWindowId: 20,
      activeTabId: 202,
    });

    // Sorted deterministically by windowId ascending, then tab index ascending
    expect(result.capture.windows.map((w) => w.windowId)).toEqual([10, 20]);
    expect(result.capture.windows[1]!.tabs.map((t) => t.tabId)).toEqual([201, 202]);
    expect(result.capture.windows[1]!.tabs[0]).toMatchObject({
      pinned: true,
      openerTabId: null,
      url: "https://github.com/relay",
    });
    expect(result.capture.windows[1]!.tabs[1]).toMatchObject({
      active: true,
      openerTabId: 201,
      status: "complete",
    });
    expect(result.capture.windows[0]!.tabs[0]).toMatchObject({
      discarded: true,
      status: "loading",
    });
  });

  it("handles window_closed_during_capture and windows.getAll fallback via tabs.query cleanly", async () => {
    const result = await captureBrowserState(
      {
        windows: {
          async getCurrent() {
            throw new Error("No window with id: 99");
          },
          async getAll() {
            throw new Error("Window closed unexpectedly during query");
          },
        },
        tabs: {
          async query() {
            return [
              {
                id: 1,
                windowId: 5,
                index: 0,
                url: "https://relay.dev/console",
                title: "Console",
                active: true,
                pinned: false,
              },
              {
                id: 2,
                windowId: 5,
                index: 1,
                url: "chrome://settings",
                title: "Settings",
                active: false,
                pinned: false,
              },
            ] as chrome.tabs.Tab[];
          },
        },
      },
      "2026-11-30T15:05:00.000Z",
    );

    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.capture.captureMode).toBe("partial");
    expect(result.capture.partialCapture).toBe(true);
    expect(result.capture.partialReasons).toEqual([
      "window_closed_during_capture",
      "window_query_fallback",
    ]);
    expect(result.capture.tabCount).toBe(1);
    expect(result.capture.omittedTabCount).toBe(1);
    expect(result.capture.diagnostics).toMatchObject({
      enumeratedTabCount: 2,
      capturedCount: 1,
      skippedUnsupportedCount: 1,
      skippedInaccessibleCount: 0,
      skippedClosedOrUnavailableCount: 0,
      excludedPrivacyCount: 0,
    });
  });

  it("distinguishes expected unsupported Chrome tabs from real closed/inaccessible omissions", async () => {
    const result = await captureBrowserState(
      {
        windows: {
          async getAll() {
            return [
              {
                id: 1,
                type: "normal",
                focused: true,
                state: "normal",
                tabs: [
                  { id: 1, windowId: 1, index: 0, url: "https://www.google.com/search?q=relay", title: "Google", active: false, pinned: false },
                  { id: 2, windowId: 1, index: 1, url: "https://example.com", title: "Example Domain", active: false, pinned: false },
                  { id: 3, windowId: 1, index: 2, url: "https://en.wikipedia.org/wiki/State", title: "Wikipedia", active: false, pinned: false },
                  { id: 4, windowId: 1, index: 3, url: "https://github.com/relay", title: "GitHub", active: true, pinned: false },
                  { id: 5, windowId: 1, index: 4, url: "chrome://extensions", title: "Extensions", active: false, pinned: false },
                  { id: 6, windowId: 1, index: 5, url: "chrome://newtab", title: "New Tab", active: false, pinned: false },
                  { id: 7, windowId: 1, index: 6, url: "devtools://devtools/bundled/inspector.html", title: "DevTools", active: false, pinned: false },
                ],
              },
            ] as chrome.windows.Window[];
          },
        },
        tabs: { async query() { return []; } },
      },
      "2026-12-01T09:00:00.000Z",
    );

    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.capture.tabCount).toBe(4);
    expect(result.capture.omittedTabCount).toBe(3);
    expect(result.capture.partialCapture).toBe(false);
    expect(result.capture.captureMode).toBe("full");
    expect(result.capture.partialReasons).toEqual([]);
    expect(result.capture.diagnostics).toMatchObject({
      enumeratedWindowCount: 1,
      enumeratedTabCount: 7,
      capturedCount: 4,
      skippedUnsupportedCount: 3,
      skippedInaccessibleCount: 0,
      skippedClosedOrUnavailableCount: 0,
      excludedPrivacyCount: 0,
      tabLimitOmittedCount: 0,
    });

    const mixed = await captureBrowserState(
      {
        windows: {
          async getAll() {
            return [
              {
                id: 1,
                type: "normal",
                focused: true,
                state: "normal",
                tabs: [
                  { id: 10, windowId: 1, index: 0, url: "https://github.com/relay", title: "GitHub", active: true, pinned: false },
                  { id: 11, windowId: 1, index: 1, url: "https://mail.google.com/mail", title: "Gmail", active: false, pinned: false },
                  { id: 12, windowId: 1, index: 2, url: "https://secret.example.com", title: "Incognito", active: false, pinned: false, incognito: true },
                  { id: 13, windowId: 1, index: 3, title: "Unavailable URL", active: false, pinned: false },
                  { windowId: 1, index: 4, title: "Closing tab", active: false, pinned: false } as chrome.tabs.Tab,
                ],
              },
            ] as chrome.windows.Window[];
          },
        },
        tabs: { async query() { return []; } },
      },
      "2026-12-01T09:05:00.000Z",
      { excludeIncognito: true, excludedDomains: ["mail.google.com"] },
    );

    expect(mixed.ok).toBe(true);
    if (!mixed.ok) return;
    expect(mixed.capture.partialCapture).toBe(true);
    expect(mixed.capture.partialReasons).toEqual([
      "closed_or_unavailable_tabs_omitted",
      "inaccessible_tabs_omitted",
    ]);
    expect(mixed.capture.diagnostics).toMatchObject({
      capturedCount: 1,
      excludedPrivacyCount: 2,
      skippedInaccessibleCount: 1,
      skippedClosedOrUnavailableCount: 1,
    });
    expect(JSON.stringify(mixed.capture.diagnostics)).not.toContain("secret.example.com");
    expect(JSON.stringify(mixed.capture.diagnostics)).not.toContain("/mail");
  });

  it("handles transient closing tabs without failing accessible tabs and enforces 100-tab cap", async () => {
    const tabs = Array.from({ length: MAX_CAPTURE_TABS + 5 }, (_, idx) => ({
      id: idx + 1,
      windowId: 1,
      index: idx,
      url: `https://example.com/tab/${idx}`,
      title: `Tab ${idx}`,
      active: idx === 0,
      pinned: false,
    }));

    const result = await captureBrowserState({
      windows: {
        async getAll() {
          return [
            {
              id: 1,
              type: "normal",
              focused: true,
              state: "normal",
              tabs: [
                { windowId: 1, index: 0, title: "Closing tab" } as chrome.tabs.Tab, // missing id
                ...tabs,
              ],
            },
          ] as chrome.windows.Window[];
        },
      },
      tabs: {
        async query() {
          return [];
        },
      },
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.capture.tabCount).toBe(MAX_CAPTURE_TABS);
    expect(result.capture.omittedTabCount).toBe(6);
    expect(result.capture.partialCapture).toBe(true);
    expect(result.capture.partialReasons).toContain("tab_limit_reached");
  });

  it("returns structured failure codes for permission errors, context invalidation, and zero accessible tabs", async () => {
    const denied = await captureBrowserState({
      windows: {
        async getAll() {
          throw new Error("Permission denied accessing windows");
        },
      },
      tabs: {
        async query() {
          return [];
        },
      },
    });
    expect(denied).toMatchObject({ ok: false, code: "PERMISSION_DENIED" });

    const invalidated = await captureBrowserState({
      windows: {
        async getAll() {
          throw new Error("Extension context invalidated");
        },
      },
      tabs: {
        async query() {
          return [];
        },
      },
    });
    expect(invalidated).toMatchObject({
      ok: false,
      code: "CONTEXT_INVALIDATED",
    });

    const empty = await captureBrowserState({
      windows: {
        async getAll() {
          return [
            {
              id: 1,
              type: "normal",
              focused: true,
              state: "normal",
              tabs: [
                {
                  id: 1,
                  windowId: 1,
                  index: 0,
                  url: "about:blank",
                  title: "New Tab",
                  active: true,
                  pinned: false,
                },
              ],
            },
          ] as chrome.windows.Window[];
        },
      },
      tabs: {
        async query() {
          return [];
        },
      },
    });
    expect(empty).toMatchObject({ ok: false, code: "NO_ACCESSIBLE_TABS" });
  });

  it("extracts permitted YouTube watch/playlist/timestamp continuity metadata when enabled", async () => {
    const captureOn = await captureBrowserState(
      {
        windows: {
          async getAll() {
            return [
              {
                id: 3,
                type: "normal",
                focused: true,
                state: "normal",
                tabs: [
                  {
                    id: 31,
                    windowId: 3,
                    index: 0,
                    url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ&list=PL1234567890ab&t=125s",
                    title: "(2) Architecture Walkthrough - YouTube",
                    active: true,
                    pinned: false,
                  },
                ],
              },
            ] as chrome.windows.Window[];
          },
        },
        tabs: {
          async query() {
            return [];
          },
        },
      },
      "2026-12-01T08:00:00.000Z",
      { youtubeCaptureEnabled: true },
    );

    expect(captureOn.ok).toBe(true);
    if (!captureOn.ok) return;
    expect(captureOn.capture.windows[0]?.tabs[0]?.youtube).toEqual({
      kind: "video",
      videoId: "dQw4w9WgXcQ",
      playlistId: "PL1234567890ab",
      timestampSeconds: 125,
      formattedTimestamp: "2:05",
      cleanTitle: "Architecture Walkthrough",
      resumeUrl: "https://www.youtube.com/watch?v=dQw4w9WgXcQ&list=PL1234567890ab&t=125s",
    });

    const captureOff = await captureBrowserState(
      {
        windows: {
          async getAll() {
            return [
              {
                id: 3,
                type: "normal",
                focused: true,
                state: "normal",
                tabs: [
                  {
                    id: 31,
                    windowId: 3,
                    index: 0,
                    url: "https://youtu.be/dQw4w9WgXcQ?t=45",
                    title: "Short Talk - YouTube",
                    active: true,
                    pinned: false,
                  },
                ],
              },
            ] as chrome.windows.Window[];
          },
        },
        tabs: {
          async query() {
            return [];
          },
        },
      },
      "2026-12-01T08:00:00.000Z",
      { youtubeCaptureEnabled: false },
    );
    expect(captureOff.ok).toBe(true);
    if (!captureOff.ok) return;
    expect(captureOff.capture.windows[0]?.tabs[0]?.youtube).toBeUndefined();
  });
});
