import { describe, expect, it } from "vitest";
import type { BrowserStateCaptureResult } from "../../features/browser-capture/types.js";
import {
  mapTriggerToBackendTrigger,
  serializeCapturedState,
} from "../../features/state-serialization/index.js";

function makeCapture(
  overrides?: Partial<BrowserStateCaptureResult>,
): BrowserStateCaptureResult {
  return {
    capturedAt: "2026-11-30T15:10:00.000Z",
    captureMode: "full",
    partialCapture: false,
    partialReasons: [],
    windowCount: 1,
    tabCount: 2,
    omittedTabCount: 0,
    redactedUrlCount: 0,
    activeWindowId: 1,
    activeTabId: 10,
    windows: [
      {
        windowId: 1,
        type: "normal",
        focused: true,
        state: "normal",
        activeTabId: 10,
        tabCount: 2,
        tabs: [
          {
            tabId: 10,
            windowId: 1,
            index: 0,
            url: "https://github.com/relay/workspace",
            title: "Workspace",
            active: true,
            pinned: true,
            status: "complete",
            discarded: false,
            openerTabId: null,
          },
          {
            tabId: 11,
            windowId: 1,
            index: 1,
            url: "https://docs.relay.dev/api",
            title: "API Docs — αβγ",
            active: false,
            pinned: false,
            status: "complete",
            discarded: false,
            openerTabId: 10,
          },
        ],
      },
    ],
    ...overrides,
  };
}

describe("Stage 19: Deterministic State Serialization & Fingerprinting", () => {
  it("serializes capture into canonical schema, UTF-8 byte counts, SHA-256 checksum, and backend payload", async () => {
    const res1 = await serializeCapturedState(makeCapture(), {
      trigger: "manual",
      idempotencyNonce: "nonce001",
    });
    const res2 = await serializeCapturedState(makeCapture(), {
      trigger: "manual",
      idempotencyNonce: "nonce001",
    });

    expect(res1.ok).toBe(true);
    expect(res2.ok).toBe(true);
    if (!res1.ok || !res2.ok) return;

    expect(res1.artifact.canonical.schemaVersion).toBe(1);
    expect(res1.artifact.canonical.backendTrigger).toBe("manual");
    expect(res1.artifact.canonicalJson).toBe(res2.artifact.canonicalJson);
    expect(res1.artifact.checksumSha256).toBe(res2.artifact.checksumSha256);
    expect(res1.artifact.checksumSha256).toMatch(/^[a-f0-9]{64}$/);
    expect(res1.artifact.stateFingerprint).toBe(res2.artifact.stateFingerprint);
    expect(res1.artifact.backendPayloadByteLength).toBe(
      new TextEncoder().encode(res1.artifact.backendPayloadJson).byteLength,
    );
    expect(res1.artifact.idempotencyKey).toMatch(/^relay-manual-[a-f0-9]{16}-nonce001$/);
    expect(res1.artifact.backendPayload).toMatchObject({
      trigger: "manual",
      formDraftCount: 0,
      scrollPositionSaved: false,
      preservedTabs: [
        {
          url: "https://github.com/relay/workspace",
          title: "Workspace",
          active: true,
          pinned: true,
          windowId: "1",
        },
        {
          url: "https://docs.relay.dev/api",
          title: "API Docs — αβγ",
          active: false,
          pinned: false,
          windowId: "1",
        },
      ],
    });
  });

  it("produces identical stateFingerprint across timestamps/triggers but detects meaningful browser changes", async () => {
    const a = await serializeCapturedState(
      makeCapture({ capturedAt: "2026-11-30T15:10:00.000Z" }),
      { trigger: "tab_updated", idempotencyNonce: "n1" },
    );
    const b = await serializeCapturedState(
      makeCapture({ capturedAt: "2026-11-30T15:15:00.000Z" }),
      { trigger: "periodic", idempotencyNonce: "n2" },
    );

    expect(a.ok && b.ok).toBe(true);
    if (!a.ok || !b.ok) return;
    expect(a.artifact.stateFingerprint).toBe(b.artifact.stateFingerprint);
    expect(mapTriggerToBackendTrigger("periodic")).toBe("auto");
    expect(mapTriggerToBackendTrigger("tab_updated")).toBe("auto");

    // Flipping active tab or pinned flag with identical tab count MUST produce a different fingerprint
    const changed = makeCapture();
    changed.windows[0]!.tabs[0]!.pinned = false;
    const c = await serializeCapturedState(changed, {
      trigger: "tab_updated",
      idempotencyNonce: "n3",
    });
    expect(c.ok).toBe(true);
    if (!c.ok) return;
    expect(c.artifact.stateFingerprint).not.toBe(a.artifact.stateFingerprint);
  });

  it("rejects empty, unsafe-URL, and oversized captures without silent truncation", async () => {
    const empty = await serializeCapturedState(makeCapture({ windows: [] }), {
      trigger: "manual",
    });
    expect(empty).toMatchObject({ ok: false, code: "EMPTY_CAPTURE" });

    const unsafe = makeCapture();
    unsafe.windows[0]!.tabs[0]!.url = "javascript:alert(1)";
    const unsafeRes = await serializeCapturedState(unsafe, {
      trigger: "manual",
    });
    expect(unsafeRes).toMatchObject({ ok: false, code: "UNSAFE_URL" });

    const oversized = await serializeCapturedState(makeCapture(), {
      trigger: "manual",
      maxPayloadBytes: 1024,
    });
    // Base payload for 2 tabs might be ~450 bytes, so create 20 verbose tabs > 1024 bytes
    const manyTabs = makeCapture();
    manyTabs.windows[0]!.tabs = Array.from({ length: 20 }, (_, i) => ({
      tabId: i + 1,
      windowId: 1,
      index: i,
      url: `https://example.com/project/${i}/${"x".repeat(60)}`,
      title: `Tab ${i}`,
      active: i === 0,
      pinned: false,
      status: "complete",
      discarded: false,
      openerTabId: null,
    }));
    const overRes = await serializeCapturedState(manyTabs, {
      trigger: "manual",
      maxPayloadBytes: 1024,
    });
    expect(oversized.ok || overRes.ok).toBe(true);
    expect(overRes).toMatchObject({ ok: false, code: "PAYLOAD_TOO_LARGE" });
  });
});
