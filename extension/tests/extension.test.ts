import { describe, expect, it } from "vitest";
import manifest from "../manifest.json" with { type: "json" };
import { createServiceWorkerHandlers } from "../src/background/service-worker.js";
import {
  initPopup,
  resolveDashboardUrlForBackend,
  resolveEnvironmentPreset,
} from "../src/popup/popup.js";
import {
  validateExternalSender,
  validateIncomingMessage,
} from "../src/shared/messages.js";
import { sanitizeTabTitle, sanitizeTabUrl } from "../src/shared/sanitizer.js";
import { PROTOCOL_VERSION } from "../src/shared/types.js";
import { createMockIndexedDbFactory } from "./mock-idb.js";

describe("Stage 17/18/20: Privacy Sanitizer & Extension Manifest Foundation", () => {
  it("allows http/https URLs and strips credentials, OAuth codes, fragments, signed params, JWT paths, and lone surrogates", () => {
    expect(sanitizeTabUrl("https://github.com/relay/pulls?tab=open#files")).toEqual({
      accepted: true,
      url: "https://github.com/relay/pulls?tab=open#files",
      redacted: false,
    });

    for (const unsupported of [
      "chrome://extensions",
      "chrome-extension://abcdef/popup.html",
      "about:blank",
      "javascript:alert(1)",
      "data:text/html,<script>alert(1)</script>",
      "file:///etc/passwd",
      "",
      undefined,
    ]) {
      expect(sanitizeTabUrl(unsupported).accepted).toBe(false);
    }

    expect(sanitizeTabUrl("https://admin:hunter2@internal.relay.dev/board")).toEqual({
      accepted: true,
      url: "https://internal.relay.dev/board",
      redacted: true,
    });

    expect(
      sanitizeTabUrl(
        "https://app.relay.dev/callback?code=4/0AsecretCode&state=csrfXYZ&view=sprint",
      ),
    ).toEqual({
      accepted: true,
      url: "https://app.relay.dev/callback?view=sprint",
      redacted: true,
    });

    expect(
      sanitizeTabUrl(
        "https://app.relay.dev/login#access_token=eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.sigValue12345&state=s1",
      ),
    ).toEqual({
      accepted: true,
      url: "https://app.relay.dev/login",
      redacted: true,
    });

    const withNested = sanitizeTabUrl(
      "https://auth.relay.dev/login?redirect=https%3A%2F%2Fapp.relay.dev%2Fhome%3Faccess_token%3Dleak123%26panel%3Doverview",
    );
    expect(withNested.accepted).toBe(true);
    if (withNested.accepted) {
      expect(withNested.redacted).toBe(true);
      expect(withNested.url).not.toContain("leak123");
      expect(withNested.url).not.toContain("access_token");
    }

    expect(sanitizeTabTitle("  PR #42 \u0000 \uD800 Review  ")).toBe(
      "PR #42   \uFFFD Review",
    );
    expect(sanitizeTabTitle("   ")).toBe("Untitled tab");
    expect(sanitizeTabTitle("x".repeat(400))).toHaveLength(300);
  });

  it("validates typed protocol messages and rejects unauthorized senders or external capture/settings calls", () => {
    expect(
      validateIncomingMessage(
        { protocolVersion: PROTOCOL_VERSION, type: "relay:capture-browser-state" },
        "internal",
      ),
    ).toEqual({
      valid: true,
      message: { protocolVersion: 1, type: "relay:capture-browser-state" },
    });

    const unknownType = validateIncomingMessage(
      { protocolVersion: PROTOCOL_VERSION, type: "relay:exec-eval" },
      "internal",
    );
    expect(unknownType.valid).toBe(false);
    if (!unknownType.valid) {
      expect(unknownType.response.error.code).toBe("UNKNOWN_MESSAGE_TYPE");
    }

    const wrongVersion = validateIncomingMessage(
      { protocolVersion: 99, type: "relay:ping" },
      "internal",
    );
    expect(wrongVersion.valid).toBe(false);
    if (!wrongVersion.valid) {
      expect(wrongVersion.response.error.code).toBe("UNSUPPORTED_VERSION");
    }

    const secretField = validateIncomingMessage(
      { protocolVersion: PROTOCOL_VERSION, type: "relay:ping", token: "jwt" },
      "internal",
    );
    expect(secretField.valid).toBe(false);

    expect(
      validateExternalSender(
        { origin: "http://localhost:3000" } as chrome.runtime.MessageSender,
        "ext-id-1",
      ),
    ).toEqual({ allowed: true });

    const evilOrigin = validateExternalSender(
      { origin: "https://evil.example" } as chrome.runtime.MessageSender,
      "ext-id-1",
    );
    expect(evilOrigin.allowed).toBe(false);

    const externalCapture = validateIncomingMessage(
      { protocolVersion: PROTOCOL_VERSION, type: "relay:capture-browser-state" },
      "external",
    );
    expect(externalCapture.valid).toBe(false);
    if (!externalCapture.valid) {
      expect(externalCapture.response.error.code).toBe("FORBIDDEN_EXTERNAL_ACTION");
    }
  });

  it("handles service worker messages and settings updates without storing sensitive URLs", async () => {
    const store = new Map<string, unknown>();
    const handlers = createServiceWorkerHandlers({
      ownExtensionId: "relay-ext-id",
      nowMs: () => Date.parse("2026-11-30T12:30:00.000Z"),
      storage: {
        async get(key) {
          const k = Array.isArray(key) ? key[0]! : key;
          return { [k]: store.get(k) };
        },
        async set(items) {
          for (const [k, v] of Object.entries(items)) {
            store.set(k, v);
          }
        },
      },
      browserApi: {
        tabs: {
          async query() {
            return [];
          },
        },
        windows: {
          async getAll() {
            return [
              {
                id: 1,
                focused: true,
                type: "normal",
                state: "maximized",
                tabs: [
                  {
                    id: 2,
                    windowId: 1,
                    index: 0,
                    url: "https://app.relay.dev/dashboard?token=secretVal",
                    title: "Dashboard",
                    active: true,
                    pinned: true,
                    status: "complete",
                    discarded: false,
                  },
                ],
              },
            ] as chrome.windows.Window[];
          },
        },
      },
    });

    await handlers.ensureInitialized();

    const pingRes = await handlers.processMessage(
      { protocolVersion: 1, type: "relay:ping" },
      "internal",
      { id: "relay-ext-id" },
    );
    expect(pingRes).toMatchObject({ ok: true, type: "relay:ping" });

    const captureRes = await handlers.processMessage(
      { protocolVersion: 1, type: "relay:capture-browser-state" },
      "internal",
      { id: "relay-ext-id" },
    );
    expect(captureRes).toMatchObject({
      ok: true,
      type: "relay:capture-browser-state",
      data: {
        status: "captured_local_only",
        capture: { tabCount: 1, windowCount: 1, redactedUrlCount: 1 },
      },
    });

    const persistedText = JSON.stringify(Array.from(store.entries()));
    expect(persistedText).not.toContain("app.relay.dev");
    expect(persistedText).not.toContain("secretVal");

    const invalidSettings = await handlers.processMessage(
      {
        protocolVersion: 1,
        type: "relay:update-settings",
        settings: { periodicIntervalMinutes: 0 },
      },
      "internal",
      { id: "relay-ext-id" },
    );
    expect(invalidSettings).toMatchObject({
      ok: false,
      error: { code: "INVALID_MESSAGE" },
    });
  });

  it("enforces MV3 manifest permission minimization (tabs, storage, alarms, sessions only)", () => {
    const typedManifest = manifest as {
      manifest_version: number;
      permissions: string[];
      host_permissions?: string[];
      externally_connectable?: { matches: string[] };
    };

    expect(typedManifest.manifest_version).toBe(3);
    expect(typedManifest.permissions).toEqual(["tabs", "storage", "alarms", "sessions"]);
    expect(typedManifest.host_permissions).toBeUndefined();
    expect(typedManifest.externally_connectable?.matches).toEqual([
      "http://localhost:3000/*",
      "https://relay-zh6r.vercel.app/*",
    ]);
  });

  it("wires local persistence, preview/confirmed restore, retry outbox, and external redaction in service worker", async () => {
    const store = new Map<string, unknown>();
    const idb = createMockIndexedDbFactory();
    const createdWindows: chrome.windows.CreateData[] = [];
    const createdTabs: chrome.tabs.CreateProperties[] = [];

    const handlers = createServiceWorkerHandlers({
      ownExtensionId: "relay-ext-id",
      indexedDbFactory: idb.factory,
      nowMs: () => Date.parse("2026-11-30T12:35:00.000Z"),
      storage: {
        async get(key) {
          const k = Array.isArray(key) ? key[0]! : key;
          return { [k]: store.get(k) };
        },
        async set(items) {
          for (const [k, v] of Object.entries(items)) {
            store.set(k, v);
          }
        },
      },
      browserApi: {
        tabs: { async query() { return []; } },
        windows: {
          async getAll() {
            return [
              {
                id: 1,
                focused: true,
                type: "normal",
                state: "maximized",
                tabs: [
                  {
                    id: 10,
                    windowId: 1,
                    index: 0,
                    url: "https://app.relay.dev/workspace?token=topSecret",
                    title: "Workspace",
                    active: true,
                    pinned: true,
                    status: "complete",
                    discarded: false,
                  },
                ],
              },
            ] as chrome.windows.Window[];
          },
        },
      },
      browserRestoreApi: {
        windows: {
          async create(data) {
            createdWindows.push(data);
            return {
              id: 201,
              focused: true,
              type: "normal",
              state: "normal",
              tabs: [{ id: 301, windowId: 201, index: 0, active: true, pinned: true }],
            } as chrome.windows.Window;
          },
        },
        tabs: {
          async create(props) {
            createdTabs.push(props);
            return { id: 302, windowId: props.windowId ?? 201 } as chrome.tabs.Tab;
          },
          async update(tabId, props) {
            return { id: tabId, ...props } as chrome.tabs.Tab;
          },
        },
      },
    });

    await handlers.ensureInitialized(false, "boot-1");

    const captureRes = await handlers.processMessage(
      { protocolVersion: 1, type: "relay:capture-browser-state" },
      "internal",
      { id: "relay-ext-id" },
    );
    expect(captureRes.ok).toBe(true);
    const localSnapshotId =
      captureRes.ok && captureRes.type === "relay:capture-browser-state"
        ? captureRes.data.localSnapshotId
        : null;
    expect(typeof localSnapshotId).toBe("string");

    const internalStatus = await handlers.processMessage(
      { protocolVersion: 1, type: "relay:get-status" },
      "internal",
      { id: "relay-ext-id" },
    );
    expect(internalStatus.ok).toBe(true);
    if (internalStatus.ok && internalStatus.type === "relay:get-status") {
      expect(internalStatus.data.storageUsage.snapshotCount).toBe(1);
      expect(internalStatus.data.localSnapshots).toHaveLength(1);
    }

    const externalStatus = await handlers.processMessage(
      { protocolVersion: 1, type: "relay:get-status" },
      "external",
      { origin: "http://localhost:3000" },
    );
    expect(externalStatus.ok).toBe(true);
    if (externalStatus.ok && externalStatus.type === "relay:get-status") {
      expect(externalStatus.data.localSnapshots).toEqual([]);
      expect(externalStatus.data.activeRecoveryEvent).toBeNull();
      expect(externalStatus.data.device).toBeNull();
      expect(externalStatus.data.devices).toEqual([]);
      expect(externalStatus.data.remoteSnapshots).toEqual([]);
      expect(externalStatus.data.conflicts).toEqual([]);
    }

    const externalSyncBlocked = validateIncomingMessage(
      { protocolVersion: PROTOCOL_VERSION, type: "relay:sync-now" },
      "external",
    );
    expect(externalSyncBlocked.valid).toBe(false);
    if (!externalSyncBlocked.valid) {
      expect(externalSyncBlocked.response.error.code).toBe("FORBIDDEN_EXTERNAL_ACTION");
    }

    const previewRes = await handlers.processMessage(
      {
        protocolVersion: 1,
        type: "relay:preview-restore",
        snapshotId: localSnapshotId!,
        mode: "new_window",
      },
      "internal",
      { id: "relay-ext-id" },
    );
    expect(previewRes).toMatchObject({
      ok: true,
      type: "relay:preview-restore",
      data: {
        preview: {
          tabCount: 1,
          windowCount: 1,
          pinnedTabCount: 1,
        },
      },
    });

    const unconfirmedRestore = await handlers.processMessage(
      {
        protocolVersion: 1,
        type: "relay:execute-restore",
        request: {
          snapshotId: localSnapshotId!,
          mode: "new_window",
          confirmed: false,
        },
      },
      "internal",
      { id: "relay-ext-id" },
    );
    expect(unconfirmedRestore.ok).toBe(false);

    const confirmedRestore = await handlers.processMessage(
      {
        protocolVersion: 1,
        type: "relay:execute-restore",
        request: {
          snapshotId: localSnapshotId!,
          mode: "new_window",
          confirmed: true,
        },
      },
      "internal",
      { id: "relay-ext-id" },
    );
    expect(confirmedRestore).toMatchObject({
      ok: true,
      type: "relay:execute-restore",
      data: {
        report: {
          status: "complete",
          windowsCreated: 1,
          tabsRestored: 1,
        },
      },
    });
    expect(createdWindows).toHaveLength(1);
    expect(createdTabs).toHaveLength(0);

    const retryOutbox = await handlers.processMessage(
      { protocolVersion: 1, type: "relay:retry-outbox" },
      "internal",
      { id: "relay-ext-id" },
    );
    expect(retryOutbox.ok).toBe(true);

    const dismissMissing = await handlers.processMessage(
      { protocolVersion: 1, type: "relay:dismiss-recovery", eventId: "missing" },
      "internal",
      { id: "relay-ext-id" },
    );
    expect(dismissMissing).toMatchObject({
      ok: true,
      type: "relay:dismiss-recovery",
      data: { dismissed: false },
    });
  });

  it("wires Capture Browser State button to service worker capture flow and updates popup DOM", async () => {
    interface FakeElement {
      tagName: string;
      id: string;
      textContent: string;
      value: string;
      checked: boolean;
      hidden: boolean;
      disabled: boolean;
      className: string;
      type: string;
      dataset: Record<string, string>;
      children: FakeElement[];
      listeners: Map<string, Array<() => unknown>>;
      append(...nodes: FakeElement[]): void;
      replaceChildren(...nodes: FakeElement[]): void;
      addEventListener(event: string, cb: () => unknown): void;
      click(): Promise<void>;
    }

    const createFakeElement = (tagName: string, id = ""): FakeElement => ({
      tagName,
      id,
      textContent: "",
      value: "",
      checked: false,
      hidden: false,
      disabled: false,
      className: "",
      type: "",
      dataset: {},
      children: [],
      listeners: new Map(),
      append(...nodes: FakeElement[]) {
        this.children.push(...nodes);
      },
      replaceChildren(...nodes: FakeElement[]) {
        this.children = [...nodes];
      },
      addEventListener(event: string, cb: () => unknown) {
        const list = this.listeners.get(event) ?? [];
        list.push(cb);
        this.listeners.set(event, list);
      },
      async click() {
        const list = this.listeners.get("click") ?? [];
        for (const cb of list) {
          await cb();
        }
      },
    });

    const ids = [
      "auth-access-token", "auth-api-url", "auth-connect-btn", "auth-connect-form",
      "auth-connected-controls", "auth-credentials-fields", "auth-device-label",
      "auth-disconnect-btn", "auth-email", "auth-mode-select", "auth-password",
      "auth-token-fields", "cancel-restore-btn", "capture-btn", "capture-btn-label",
      "cloud-account-email", "cloud-auth-label", "cloud-auth-pill", "cloud-last-error",
      "cloud-last-sync", "cloud-remote-count", "cloud-sync-state", "confirm-restore-btn",
      "conflict-cancel-btn",
      "conflict-confirm-btn", "conflict-confirm-panel", "conflict-confirm-text",
      "conflict-list", "conflict-open-count", "conflicts-card", "connection-label",
      "connection-pill", "current-device-label", "device-list", "error-banner",
      "error-message", "metric-omitted", "metric-redacted", "metric-tabs",
      "metric-windows", "partial-message", "partial-warning",
      "preview-remote-restore-btn", "preview-restore-btn", "recovery-badge",
      "recovery-card", "recovery-dismiss-btn", "recovery-meta",
      "recovery-review-btn", "recovery-summary", "remote-snapshot-select",
      "rename-device-btn", "rename-device-input", "restore-mode-select",
      "restore-preview-list", "restore-preview-panel", "restore-preview-summary",
      "restore-report-banner", "restore-report-text", "restore-snapshot-select",
      "retry-outbox-btn", "retry-outbox-feedback", "rotate-device-btn",
      "save-settings-btn", "select-interval",
      "status-message", "storage-bytes", "storage-paused", "storage-pending",
      "storage-snapshots", "sync-now-btn", "tab-preview-list", "telemetry-cloud-sync",
      "telemetry-last-capture", "telemetry-next-alarm", "telemetry-trigger",
      "toggle-events", "toggle-monitoring", "toggle-periodic", "toggle-youtube",
    ];
    const elements = new Map<string, FakeElement>(
      ids.map((id) => [id, createFakeElement("div", id)]),
    );
    elements.get("metric-tabs")!.textContent = "0";
    elements.get("metric-windows")!.textContent = "0";
    elements.get("telemetry-last-capture")!.textContent = "Never";
    elements.get("storage-snapshots")!.textContent = "0";
    elements.get("capture-btn-label")!.textContent = "Capture Browser State";
    elements.get("error-banner")!.hidden = true;

    const store = new Map<string, unknown>();
    const idb = createMockIndexedDbFactory();
    const handlers = createServiceWorkerHandlers({
      ownExtensionId: "relay-ext-id",
      indexedDbFactory: idb.factory,
      nowMs: () => Date.parse("2026-12-01T05:30:00.000Z"),
      storage: {
        async get(key) {
          const k = Array.isArray(key) ? key[0]! : key;
          return { [k]: store.get(k) };
        },
        async set(items) {
          for (const [k, v] of Object.entries(items)) {
            store.set(k, v);
          }
        },
      },
      browserApi: {
        tabs: { async query() { return []; } },
        windows: {
          async getAll() {
            return [
              {
                id: 7,
                focused: true,
                type: "normal",
                state: "normal",
                tabs: [
                  {
                    id: 11,
                    windowId: 7,
                    index: 0,
                    url: "https://github.com/relay/issues/1",
                    title: "RELAY Issue #1",
                    active: true,
                    pinned: false,
                    status: "complete",
                    discarded: false,
                  },
                ],
              },
            ] as chrome.windows.Window[];
          },
        },
      },
    });
    await handlers.ensureInitialized();

    const sentTypes: string[] = [];
    let failInitialStatusOnce = true;

    const origDocument = globalThis.document;
    const origChrome = (globalThis as { chrome?: unknown }).chrome;
    try {
      Object.defineProperty(globalThis, "document", {
        configurable: true,
        value: {
          readyState: "complete",
          addEventListener: () => {},
          getElementById: (id: string) => elements.get(id) ?? null,
          createElement: (tag: string) => createFakeElement(tag),
        },
      });
      Object.defineProperty(globalThis, "chrome", {
        configurable: true,
        value: {
          runtime: {
            lastError: undefined as { message?: string } | undefined,
            sendMessage(
              payload: { type?: string },
              callback: (response: unknown) => void,
            ) {
              if (payload.type) {
                sentTypes.push(payload.type);
              }
              if (failInitialStatusOnce && payload.type === "relay:get-status") {
                failInitialStatusOnce = false;
                (
                  globalThis.chrome.runtime as { lastError?: { message?: string } }
                ).lastError = { message: "Transient initial wakeup error" };
                callback(undefined);
                (
                  globalThis.chrome.runtime as { lastError?: { message?: string } }
                ).lastError = undefined;
                return;
              }
              void handlers
                .processMessage(payload, "internal", { id: "relay-ext-id" })
                .then((res) => callback(res));
            },
          },
        },
      });

      await initPopup();
      expect(elements.get("error-banner")!.hidden).toBe(false);
      expect(elements.get("error-message")!.textContent).toContain(
        "Transient initial wakeup error",
      );

      await elements.get("capture-btn")!.click();

      expect(sentTypes).toContain("relay:capture-browser-state");
      expect(elements.get("error-banner")!.hidden).toBe(true);
      expect(elements.get("metric-tabs")!.textContent).toBe("1");
      expect(elements.get("metric-windows")!.textContent).toBe("1");
      expect(elements.get("telemetry-last-capture")!.textContent).toBe(
        "2026-12-01T05:30:00.000Z",
      );
      expect(elements.get("storage-snapshots")!.textContent).toBe("1");
      expect(elements.get("tab-preview-list")!.children).toHaveLength(1);
    } finally {
      Object.defineProperty(globalThis, "document", {
        configurable: true,
        value: origDocument,
      });
      Object.defineProperty(globalThis, "chrome", {
        configurable: true,
        value: origChrome,
      });
    }
  });

  it("compiles extension/dist as browser-compatible ES modules with working service-worker linkage", async () => {
    const workerUrl = new URL(
      "../dist/extension/src/background/service-worker.js",
      import.meta.url,
    ).href;
    const popupUrl = new URL(
      "../dist/extension/src/popup/popup.js",
      import.meta.url,
    ).href;
    const preservationUrl = new URL(
      "../dist/features/automatic-preservation/index.js",
      import.meta.url,
    ).href;

    const [builtWorker, builtPopup, builtPreservation] = await Promise.all([
      import(workerUrl) as Promise<Record<string, unknown>>,
      import(popupUrl) as Promise<Record<string, unknown>>,
      import(preservationUrl) as Promise<Record<string, unknown>>,
    ]);

    expect(builtPreservation["RELAY_OUTBOX_ALARM_NAME"]).toBe("relay-outbox-retry");
    expect(builtPreservation["RELAY_PERIODIC_ALARM_NAME"]).toBe(
      "relay-periodic-snapshot-preservation",
    );
    expect(typeof builtPreservation["createPreservationCoordinator"]).toBe("function");
    expect(typeof builtWorker["createServiceWorkerHandlers"]).toBe("function");
    expect(typeof builtWorker["registerServiceWorkerListeners"]).toBe("function");
    expect(typeof builtPopup["initPopup"]).toBe("function");
  });

  it("supports complete offline capture, snapshot storage, tab history, and restoration without internet or auth", async () => {
    const store = new Map<string, unknown>();
    const idb = createMockIndexedDbFactory();
    const restoredWindows: chrome.windows.CreateData[] = [];
    let isOnline = false;
    let nowMs = Date.parse("2026-12-01T11:00:00.000Z");

    const handlers = createServiceWorkerHandlers({
      ownExtensionId: "relay-ext-id",
      indexedDbFactory: idb.factory,
      isOnline: () => isOnline,
      nowMs: () => nowMs,
      storage: {
        async get(key) {
          const k = Array.isArray(key) ? key[0]! : key;
          return { [k]: store.get(k) };
        },
        async set(items) {
          for (const [k, v] of Object.entries(items)) {
            store.set(k, v);
          }
        },
      },
      browserApi: {
        tabs: { async query() { return []; } },
        windows: {
          async getAll() {
            return [
              {
                id: 1,
                focused: true,
                type: "normal",
                state: "normal",
                tabs: [
                  { id: 1, windowId: 1, index: 0, url: "https://github.com/relay", title: "GitHub", active: true, pinned: false },
                  { id: 2, windowId: 1, index: 1, url: "chrome://extensions", title: "Extensions", active: false, pinned: false },
                ],
              },
            ] as chrome.windows.Window[];
          },
        },
      },
      browserRestoreApi: {
        windows: {
          async create(data) {
            restoredWindows.push(data);
            return { id: 99, focused: true, type: "normal", state: "normal", tabs: [{ id: 100, windowId: 99, index: 0, active: true, pinned: false }] } as chrome.windows.Window;
          },
        },
        tabs: {
          async create(props) { return { id: 101, windowId: props.windowId ?? 99 } as chrome.tabs.Tab; },
        },
      },
    });
    await handlers.ensureInitialized();

    // Configure cloud target so offline captures get queued automatically
    await handlers.processMessage(
      {
        protocolVersion: 1,
        type: "relay:update-cloud-target",
        cloudTarget: { enabled: true, apiBaseUrl: "https://api.relay.local", sessionId: "11111111-1111-4111-8111-111111111111" },
      },
      "internal",
      { id: "relay-ext-id" },
    );

    await handlers.tabHistoryTracker.recordTabEvent({
      source: "created",
      tabId: 1,
      url: "https://github.com/relay",
      title: "GitHub",
    });

    // Offline capture succeeds locally, queues upload, and reports accurate diagnostics
    const offlineCapture = await handlers.processMessage(
      { protocolVersion: 1, type: "relay:capture-browser-state" },
      "internal",
      { id: "relay-ext-id" },
    );
    expect(offlineCapture.ok).toBe(true);
    if (!offlineCapture.ok || offlineCapture.type !== "relay:capture-browser-state") return;
    expect(offlineCapture.data.localSnapshotId).toBeTruthy();
    expect(offlineCapture.data.capture.partialCapture).toBe(false);
    expect(offlineCapture.data.capture.diagnostics?.skippedUnsupportedCount).toBe(1);
    expect(offlineCapture.data.cloudOutcome).toBe("offline");

    const offlineStatus = await handlers.processMessage(
      { protocolVersion: 1, type: "relay:get-status" },
      "internal",
      { id: "relay-ext-id" },
    );
    expect(offlineStatus.ok).toBe(true);
    if (!offlineStatus.ok || offlineStatus.type !== "relay:get-status") return;
    expect(offlineStatus.data.networkSyncStatus?.state).toBe("offline_local");
    expect(offlineStatus.data.outbox.retryScheduledCount).toBe(1);
    expect(offlineStatus.data.tabHistory?.totalOpenings).toBe(1);

    // Offline local restoration succeeds without internet
    const restoreRes = await handlers.processMessage(
      {
        protocolVersion: 1,
        type: "relay:execute-restore",
        request: {
          snapshotId: offlineCapture.data.localSnapshotId!,
          mode: "new_window",
          confirmed: true,
        },
      },
      "internal",
      { id: "relay-ext-id" },
    );
    expect(restoreRes.ok).toBe(true);
    expect(restoredWindows).toHaveLength(1);

    // Clear tab history via protocol message
    const cleared = await handlers.processMessage(
      { protocolVersion: 1, type: "relay:clear-tab-history" },
      "internal",
      { id: "relay-ext-id" },
    );
    expect(cleared).toMatchObject({ ok: true, type: "relay:clear-tab-history", data: { cleared: true } });

    isOnline = true;
    nowMs += 120_000;
    const reconnectStatus = await handlers.processMessage(
      { protocolVersion: 1, type: "relay:get-status" },
      "internal",
      { id: "relay-ext-id" },
    );
    if (reconnectStatus.ok && reconnectStatus.type === "relay:get-status") {
      expect(reconnectStatus.data.networkSyncStatus?.state).toBe("online_pending");
      expect(reconnectStatus.data.remoteSnapshotCount).toBe(0);
      expect(reconnectStatus.data.outbox.lastErrorMessage).toContain("offline");
      expect(reconnectStatus.data.lastSyncError).toContain("offline");
    }

    // Stale in_flight outbox items recover on retryRecoverableQueueItems so browser restarts never strand uploads
    const queuedItems = await handlers.localStore.listOutboxItems();
    expect(queuedItems).toHaveLength(1);
    await handlers.localStore.markOutboxInFlight(
      queuedItems[0]!.queueId,
      new Date(nowMs - 120_000).toISOString(),
    );
    const recoveredCount = await handlers.localStore.retryRecoverableQueueItems(
      undefined,
      new Date(nowMs).toISOString(),
    );
    expect(recoveredCount).toBe(1);
    const afterRecoveryOutbox = await handlers.localStore.getOutboxSummary();
    expect(afterRecoveryOutbox.pendingCount).toBe(1);
    expect(afterRecoveryOutbox.inFlightCount).toBe(0);

    // Offline retention settings update persists and validates bounds
    const retentionRes = await handlers.processMessage(
      {
        protocolVersion: 1,
        type: "relay:update-settings",
        settings: { localRetentionMaxSnapshots: 25 },
      },
      "internal",
      { id: "relay-ext-id" },
    );
    expect(retentionRes.ok).toBe(true);
    if (retentionRes.ok && retentionRes.type === "relay:update-settings") {
      expect(retentionRes.data.preservation.settings.localRetentionMaxSnapshots).toBe(25);
    }
  });

  it("handles Retry Queue empty, pending, offline, failure, success, and concurrent-click prevention", async () => {
    interface FakeElement {
      tagName: string;
      id: string;
      textContent: string;
      title: string;
      value: string;
      checked: boolean;
      hidden: boolean;
      disabled: boolean;
      className: string;
      type: string;
      dataset: Record<string, string>;
      children: FakeElement[];
      listeners: Map<string, Array<() => unknown>>;
      append(...nodes: FakeElement[]): void;
      replaceChildren(...nodes: FakeElement[]): void;
      addEventListener(event: string, cb: () => unknown): void;
      click(): Promise<void>;
    }

    const createFakeElement = (tagName: string, id = ""): FakeElement => ({
      tagName,
      id,
      textContent: "",
      title: "",
      value: "",
      checked: false,
      hidden: false,
      disabled: false,
      className: "",
      type: "",
      dataset: {},
      children: [],
      listeners: new Map(),
      append(...nodes) {
        this.children.push(...nodes);
      },
      replaceChildren(...nodes) {
        this.children = [...nodes];
      },
      addEventListener(event, cb) {
        const list = this.listeners.get(event) ?? [];
        list.push(cb);
        this.listeners.set(event, list);
      },
      async click() {
        const list = this.listeners.get("click") ?? [];
        for (const cb of list) {
          await cb();
        }
      },
    });

    const ids = [
      "auth-access-token", "auth-api-url", "auth-connect-btn", "auth-connect-form",
      "auth-connected-controls", "auth-credentials-fields", "auth-device-label",
      "auth-disconnect-btn", "auth-email", "auth-mode-select", "auth-password",
      "auth-token-fields", "cancel-restore-btn", "capture-btn", "capture-btn-label",
      "cloud-account-email", "cloud-auth-label", "cloud-auth-pill", "cloud-last-error",
      "cloud-last-sync", "cloud-remote-count", "cloud-sync-state", "confirm-restore-btn",
      "conflict-cancel-btn", "conflict-confirm-btn", "conflict-confirm-panel",
      "conflict-confirm-text", "conflict-list", "conflict-open-count", "conflicts-card",
      "connection-label", "connection-pill", "current-device-label", "device-list",
      "error-banner", "error-message", "metric-omitted", "metric-redacted",
      "metric-tabs", "metric-windows", "partial-message", "partial-warning",
      "preview-remote-restore-btn", "preview-restore-btn", "recovery-badge",
      "recovery-card", "recovery-dismiss-btn", "recovery-meta",
      "recovery-review-btn", "recovery-summary", "remote-snapshot-select",
      "rename-device-btn", "rename-device-input", "restore-mode-select",
      "restore-preview-list", "restore-preview-panel", "restore-preview-summary",
      "restore-report-banner", "restore-report-text", "restore-snapshot-select",
      "retry-outbox-btn", "retry-outbox-feedback", "rotate-device-btn",
      "save-settings-btn", "select-interval", "status-message", "storage-bytes",
      "storage-paused", "storage-pending", "storage-snapshots", "sync-now-btn",
      "tab-preview-list", "telemetry-cloud-sync", "telemetry-last-capture",
      "telemetry-next-alarm", "telemetry-trigger", "toggle-events",
      "toggle-monitoring", "toggle-periodic", "toggle-youtube",
    ];
    const elements = new Map<string, FakeElement>(
      ids.map((id) => [id, createFakeElement("div", id)]),
    );
    elements.get("capture-btn-label")!.textContent = "Capture Browser State";
    elements.get("error-banner")!.hidden = true;

    let online = false;
    let uploadMode: "fail" | "slow_succeed" = "fail";
    let snapshotPostCount = 0;
    let releaseSlowUpload!: () => void;
    let notifySlowUploadStarted!: () => void;
    const slowUploadStartedPromise = new Promise<void>((resolve) => {
      notifySlowUploadStarted = resolve;
    });
    let slowUploadStarted = false;
    const store = new Map<string, unknown>();
    const idb = createMockIndexedDbFactory();
    const handlers = createServiceWorkerHandlers({
      ownExtensionId: "relay-ext-id",
      indexedDbFactory: idb.factory,
      isOnline: () => online,
      nowMs: () => Date.parse("2026-12-01T06:00:00.000Z"),
      getAccessToken: async () => "valid-jwt",
      storage: {
        async get(key) {
          const k = Array.isArray(key) ? key[0]! : key;
          return { [k]: store.get(k) };
        },
        async set(items) {
          for (const [k, v] of Object.entries(items)) {
            store.set(k, v);
          }
        },
      },
      fetchFn: async (input) => {
        const url = String(input);
        if (url.includes("/api/v1/sessions/") && url.endsWith("/snapshots")) {
          snapshotPostCount += 1;
          if (uploadMode === "fail") {
            return new Response(
              JSON.stringify({ error: { code: "STORAGE_UNAVAILABLE" } }),
              { status: 503 },
            );
          }
          slowUploadStarted = true;
          notifySlowUploadStarted();
          await new Promise<void>((resolve) => {
            releaseSlowUpload = resolve;
          });
          return new Response(
            JSON.stringify({
              data: { id: "99999999-9999-4999-8999-999999999999", syncStatus: "synced" },
            }),
            { status: 201 },
          );
        }
        return new Response(JSON.stringify({ data: [], sync: { hasMore: false } }), {
          status: 200,
        });
      },
      browserApi: {
        tabs: { async query() { return []; } },
        windows: {
          async getAll() {
            return [
              {
                id: 1,
                focused: true,
                type: "normal",
                state: "normal",
                tabs: [
                  {
                    id: 10,
                    windowId: 1,
                    index: 0,
                    url: "https://relay.dev/workspace",
                    title: "RELAY Workspace",
                    active: true,
                    pinned: false,
                    status: "complete",
                    discarded: false,
                  },
                ],
              },
            ] as chrome.windows.Window[];
          },
        },
      },
    });
    await handlers.ensureInitialized();
    await handlers.processMessage(
      {
        protocolVersion: 1,
        type: "relay:update-cloud-target",
        cloudTarget: {
          enabled: true,
          apiBaseUrl: "http://localhost:4000",
          sessionId: "11111111-1111-4111-8111-111111111111",
        },
      },
      "internal",
      { id: "relay-ext-id" },
    );

    const origDocument = globalThis.document;
    const origChrome = (globalThis as { chrome?: unknown }).chrome;
    try {
      Object.defineProperty(globalThis, "document", {
        configurable: true,
        value: {
          readyState: "complete",
          addEventListener: () => {},
          getElementById: (id: string) => elements.get(id) ?? null,
          createElement: (tag: string) => createFakeElement(tag),
        },
      });
      Object.defineProperty(globalThis, "chrome", {
        configurable: true,
        value: {
          runtime: {
            lastError: undefined,
            sendMessage(payload: unknown, callback: (response: unknown) => void) {
              void handlers
                .processMessage(payload, "internal", { id: "relay-ext-id" })
                .then((res) => callback(res));
            },
          },
        },
      });

      const { initPopup } = await import("../src/popup/popup.js");
      await initPopup();

      const retryBtn = elements.get("retry-outbox-btn")!;
      const feedbackEl = elements.get("retry-outbox-feedback")!;
      const pendingEl = elements.get("storage-pending")!;
      const errorBanner = elements.get("error-banner")!;

      // 1. Empty queue -> disabled with clear explanation
      expect(retryBtn.disabled).toBe(true);
      expect(retryBtn.title).toBe("No pending uploads");
      expect(feedbackEl.textContent).toBe("No pending uploads");

      // 2. Capture while offline -> pending queue enables Retry Queue button
      await elements.get("capture-btn")!.click();
      expect(pendingEl.textContent).toBe("1");
      expect(retryBtn.disabled).toBe(false);
      expect(retryBtn.textContent).toBe("Retry Queue (1)");

      // 3. Clicking Retry Queue while offline preserves item and displays offline explanation
      await retryBtn.click();
      expect(snapshotPostCount).toBe(0);
      expect(pendingEl.textContent).toBe("1");
      expect(feedbackEl.textContent).toContain("Browser is offline");
      expect(retryBtn.disabled).toBe(false);

      // 4. Reconnect online with failing backend -> error feedback displayed, item preserved
      online = true;
      uploadMode = "fail";
      await retryBtn.click();
      expect(snapshotPostCount).toBe(1);
      expect(pendingEl.textContent).toBe("1");
      expect(errorBanner.hidden).toBe(false);
      expect(feedbackEl.textContent).toContain("Retry did not complete");
      expect(retryBtn.disabled).toBe(false);

      // 5. Concurrent clicks while upload in-flight -> loading state + single upload only
      uploadMode = "slow_succeed";
      const click1 = retryBtn.click();
      await slowUploadStartedPromise;
      expect(retryBtn.disabled).toBe(true);
      expect(retryBtn.textContent).toBe("Retrying Queue...");
      // Duplicate concurrent click must be ignored
      await retryBtn.click();
      expect(slowUploadStarted).toBe(true);
      expect(snapshotPostCount).toBe(2);
      releaseSlowUpload();
      await click1;

      // 6. Retry success -> queue drains to 0, success message shown, button stays disabled
      expect(pendingEl.textContent).toBe("0");
      expect(retryBtn.disabled).toBe(true);
      expect(retryBtn.textContent).toBe("Retry Queue");
      expect(feedbackEl.textContent).toContain("Retried and synced 1 queued upload(s)");
    } finally {
      Object.defineProperty(globalThis, "document", {
        configurable: true,
        value: origDocument,
      });
      Object.defineProperty(globalThis, "chrome", {
        configurable: true,
        value: origChrome,
      });
    }
  });

  it("refreshes remote discovery after capture & reconnect, persists across worker restarts, and clears on sign-out", async () => {
    const store = new Map<string, unknown>();
    const idb = createMockIndexedDbFactory();
    let online = true;
    let currentUserId = "11111111-1111-4111-8111-111111111111";
    const workspaceId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const sessionId = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
    const deviceId = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";

    const remoteDb: Array<Record<string, unknown>> = [];
    const storageApi = {
      async get(key: string | string[]) {
        const k = Array.isArray(key) ? key[0]! : key;
        return { [k]: store.get(k) };
      },
      async set(items: Record<string, unknown>) {
        for (const [k, v] of Object.entries(items)) {
          store.set(k, v);
        }
      },
    };

    const createFetch = (): typeof fetch => async (input, init) => {
      const url = String(input);
      if (url.endsWith("/api/v1/auth/me")) {
        return new Response(
          JSON.stringify({ id: currentUserId, email: "user@relay.dev", authenticated: true }),
          { status: 200 },
        );
      }
      if (url.endsWith("/api/v1/sync/bootstrap")) {
        return new Response(
          JSON.stringify({
            data: {
              device: { id: deviceId, deviceLabel: "Chrome Primary" },
              workspaceId,
              sessionId,
            },
          }),
          { status: 200 },
        );
      }
      if (url.endsWith("/api/v1/devices")) {
        return new Response(JSON.stringify({ data: [] }), { status: 200 });
      }
      if (url.includes("/api/v1/sessions/") && url.endsWith("/snapshots") && init?.method === "POST") {
        const body = JSON.parse(String(init.body)) as { name: string };
        const id = `12121212-1212-4121-8121-12121212121${remoteDb.length + 1}`;
        const row = {
          id,
          workspaceId,
          sessionId,
          userId: currentUserId,
          deviceId,
          deviceLabel: "Chrome Primary",
          parentSnapshotId: null,
          name: body.name,
          description: "",
          status: "available",
          syncStatus: "synced",
          trigger: "manual",
          tabCount: 1,
          formDraftCount: 0,
          scrollPositionSaved: false,
          sizeBytes: 240,
          checksumSha256: "a".repeat(64),
          idempotencyKey: `idem-${remoteDb.length + 1}`,
          createdAt: new Date(Date.parse("2026-12-01T07:00:00.000Z") + remoteDb.length * 60_000).toISOString(),
        };
        remoteDb.push(row);
        return new Response(JSON.stringify({ data: row }), { status: 201 });
      }
      if (url.includes("/api/v1/sync/snapshots")) {
        const filtered = remoteDb.filter((r) => r["userId"] === currentUserId);
        return new Response(
          JSON.stringify({ data: filtered, sync: { hasMore: false } }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify({ data: [] }), { status: 200 });
    };

    const makeHandlers = (tabUrl: string) =>
      createServiceWorkerHandlers({
        ownExtensionId: "relay-ext-id",
        indexedDbFactory: idb.factory,
        isOnline: () => online,
        nowMs: () => Date.parse("2026-12-01T07:05:00.000Z"),
        storage: storageApi,
        fetchFn: createFetch(),
        browserApi: {
          tabs: { async query() { return []; } },
          windows: {
            async getAll() {
              return [
                {
                  id: 1,
                  focused: true,
                  type: "normal",
                  state: "normal",
                  tabs: [
                    {
                      id: 10,
                      windowId: 1,
                      index: 0,
                      url: tabUrl,
                      title: "RELAY Doc",
                      active: true,
                      pinned: false,
                      status: "complete",
                      discarded: false,
                    },
                  ],
                },
              ] as chrome.windows.Window[];
            },
          },
        },
      });

    const worker1 = makeHandlers("https://relay.dev/page-1");
    await worker1.ensureInitialized();
    await worker1.processMessage(
      {
        protocolVersion: 1,
        type: "relay:auth-connect",
        credentials: { mode: "token", apiBaseUrl: "http://localhost:4000", accessToken: "tok-user-1" },
      },
      "internal",
      { id: "relay-ext-id" },
    );

    // 1. Online capture immediately updates remoteSnapshotCount & remoteSnapshots without Sync Now
    const cap1 = await worker1.processMessage(
      { protocolVersion: 1, type: "relay:capture-browser-state" },
      "internal",
      { id: "relay-ext-id" },
    );
    expect(cap1.ok).toBe(true);
    const statusAfterCap1 = await worker1.processMessage(
      { protocolVersion: 1, type: "relay:get-status" },
      "internal",
      { id: "relay-ext-id" },
    );
    expect(statusAfterCap1.ok).toBe(true);
    if (statusAfterCap1.ok && statusAfterCap1.type === "relay:get-status") {
      expect(statusAfterCap1.data.remoteSnapshotCount).toBe(1);
      expect(statusAfterCap1.data.remoteSnapshots).toHaveLength(1);
    }

    // 2. Capture offline, then reconnect -> handleOnlineReconnect updates remoteSnapshotCount to 2
    online = false;
    const worker1b = makeHandlers("https://relay.dev/page-2");
    await worker1b.ensureInitialized();
    await worker1b.processMessage(
      { protocolVersion: 1, type: "relay:capture-browser-state" },
      "internal",
      { id: "relay-ext-id" },
    );
    online = true;
    await worker1b.handleOnlineReconnect();
    const statusAfterReconnect = await worker1b.processMessage(
      { protocolVersion: 1, type: "relay:get-status" },
      "internal",
      { id: "relay-ext-id" },
    );
    if (statusAfterReconnect.ok && statusAfterReconnect.type === "relay:get-status") {
      expect(statusAfterReconnect.data.remoteSnapshotCount).toBe(2);
    }

    // 3. Simulated MV3 worker restart while offline -> persisted cache preserves remote count 2
    online = false;
    const worker2 = makeHandlers("https://relay.dev/page-2");
    await worker2.ensureInitialized(true, "restart-1");
    const restartOfflineStatus = await worker2.processMessage(
      { protocolVersion: 1, type: "relay:get-status" },
      "internal",
      { id: "relay-ext-id" },
    );
    if (restartOfflineStatus.ok && restartOfflineStatus.type === "relay:get-status") {
      expect(restartOfflineStatus.data.remoteSnapshotCount).toBe(2);
      expect(restartOfflineStatus.data.remoteSnapshots).toHaveLength(2);
    }

    // 4. Sign-out clears cached remote snapshots and prevents cross-account leakage
    await worker2.processMessage(
      { protocolVersion: 1, type: "relay:auth-disconnect" },
      "internal",
      { id: "relay-ext-id" },
    );
    const afterSignOut = await worker2.processMessage(
      { protocolVersion: 1, type: "relay:get-status" },
      "internal",
      { id: "relay-ext-id" },
    );
    if (afterSignOut.ok && afterSignOut.type === "relay:get-status") {
      expect(afterSignOut.data.remoteSnapshotCount).toBe(0);
      expect(afterSignOut.data.remoteSnapshots).toEqual([]);
    }

    // Switching to another account sees 0 (not User 1's cached snapshots)
    online = true;
    currentUserId = "22222222-2222-4222-8222-222222222222";
    const workerUser2 = makeHandlers("https://relay.dev/page-2");
    await workerUser2.ensureInitialized();
    await workerUser2.processMessage(
      {
        protocolVersion: 1,
        type: "relay:auth-connect",
        credentials: { mode: "token", apiBaseUrl: "http://localhost:4000", accessToken: "tok-user-2" },
      },
      "internal",
      { id: "relay-ext-id" },
    );
    const statusUser2 = await workerUser2.processMessage(
      { protocolVersion: 1, type: "relay:get-status" },
      "internal",
      { id: "relay-ext-id" },
    );
    if (statusUser2.ok && statusUser2.type === "relay:get-status") {
      expect(statusUser2.data.remoteSnapshotCount).toBe(0);
    }
  });

  it("reports cursor sync errors when online with empty outbox, avoids duplicate connect sync, and surfaces failed Sync Now reports in popup", async () => {
    interface FakeElement {
      tagName: string;
      id: string;
      textContent: string;
      title: string;
      value: string;
      checked: boolean;
      hidden: boolean;
      disabled: boolean;
      className: string;
      type: string;
      dataset: Record<string, string>;
      children: FakeElement[];
      listeners: Map<string, Array<() => unknown>>;
      append(...nodes: FakeElement[]): void;
      replaceChildren(...nodes: FakeElement[]): void;
      addEventListener(event: string, cb: () => unknown): void;
      click(): Promise<void>;
    }

    const createFakeElement = (tagName: string, id = ""): FakeElement => ({
      tagName,
      id,
      textContent: "",
      title: "",
      value: "",
      checked: false,
      hidden: false,
      disabled: false,
      className: "",
      type: "",
      dataset: {},
      children: [],
      listeners: new Map(),
      append(...nodes: FakeElement[]) {
        this.children.push(...nodes);
      },
      replaceChildren(...nodes: FakeElement[]) {
        this.children = [...nodes];
      },
      addEventListener(event: string, cb: () => unknown) {
        const list = this.listeners.get(event) ?? [];
        list.push(cb);
        this.listeners.set(event, list);
      },
      async click() {
        const list = this.listeners.get("click") ?? [];
        for (const cb of list) {
          await cb();
        }
      },
    });

    const elements = new Map<string, FakeElement>(
      [
        "auth-access-token", "auth-api-url", "auth-connect-btn", "auth-connect-form",
        "auth-connected-controls", "auth-credentials-fields", "auth-device-label",
        "auth-disconnect-btn", "auth-email", "auth-mode-select", "auth-password",
        "auth-token-fields", "cancel-restore-btn", "capture-btn", "capture-btn-label",
        "clear-tab-history-btn", "cloud-account-email", "cloud-auth-label", "cloud-auth-pill",
        "cloud-last-error", "cloud-last-sync", "cloud-remote-count", "cloud-sync-state",
        "confirm-restore-btn", "conflict-cancel-btn", "conflict-confirm-btn",
        "conflict-confirm-panel", "conflict-confirm-text", "conflict-list",
        "conflict-open-count", "conflicts-card", "connection-label", "connection-pill",
        "current-device-label", "device-list", "error-banner", "error-message",
        "history-recent-list", "history-top-site", "history-total-openings",
        "metric-omitted", "metric-redacted", "metric-tabs", "metric-windows",
        "open-dashboard-btn", "partial-message", "partial-warning",
        "preview-remote-restore-btn", "preview-restore-btn", "recovery-badge",
        "recovery-card", "recovery-dismiss-btn", "recovery-meta",
        "recovery-review-btn", "recovery-summary", "remote-snapshot-select",
        "rename-device-btn", "rename-device-input", "restore-mode-select",
        "restore-preview-list", "restore-preview-panel", "restore-preview-summary",
        "restore-report-banner", "restore-report-text", "restore-snapshot-select",
        "retry-outbox-btn", "retry-outbox-feedback", "rotate-device-btn",
        "save-settings-btn", "select-interval", "select-retention", "status-message",
        "storage-bytes", "storage-paused", "storage-pending", "storage-snapshots",
        "sync-now-btn", "tab-preview-list", "telemetry-cloud-sync",
        "telemetry-last-capture", "telemetry-network-sync", "telemetry-next-alarm",
        "telemetry-trigger", "toggle-events", "toggle-monitoring", "toggle-periodic",
        "toggle-tab-history", "toggle-youtube",
      ].map((id) => [id, createFakeElement("div", id)]),
    );
    elements.get("error-banner")!.hidden = true;
    elements.get("auth-mode-select")!.value = "token";
    elements.get("auth-api-url")!.value = "http://localhost:4000";
    elements.get("auth-access-token")!.value = "tok-profile-2";

    let failSyncList = false;
    const store = new Map<string, unknown>();
    const idb = createMockIndexedDbFactory();
    const handlers = createServiceWorkerHandlers({
      ownExtensionId: "relay-ext-id",
      indexedDbFactory: idb.factory,
      storage: {
        async get(key) {
          const k = Array.isArray(key) ? key[0]! : key;
          return { [k]: store.get(k) };
        },
        async set(items) {
          for (const [k, v] of Object.entries(items)) {
            store.set(k, v);
          }
        },
      },
      browserApi: {
        tabs: { async query() { return []; } },
        windows: { async getAll() { return []; } },
      },
      isOnline: () => true,
      fetchFn: async (input) => {
        const url = String(input);
        if (url.endsWith("/api/v1/auth/me")) {
          return new Response(
            JSON.stringify({ id: "11111111-1111-4111-8111-111111111111", email: "u@relay.dev", authenticated: true }),
            { status: 200 },
          );
        }
        if (url.endsWith("/api/v1/sync/bootstrap")) {
          return new Response(
            JSON.stringify({
              data: {
                device: { id: "dddddddd-dddd-4ddd-8ddd-dddddddddddd", deviceLabel: "Profile 2" },
                workspaceId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
                sessionId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
              },
            }),
            { status: 200 },
          );
        }
        if (url.includes("/api/v1/sync/snapshots")) {
          if (failSyncList) {
            return new Response(
              JSON.stringify({ error: { code: "INTERNAL_SERVER_ERROR", message: "Upstream failure" } }),
              { status: 500 },
            );
          }
          return new Response(JSON.stringify({ data: [], sync: { hasMore: false } }), { status: 200 });
        }
        if (url.endsWith("/api/v1/devices")) {
          return new Response(JSON.stringify({ data: [] }), { status: 200 });
        }
        return new Response(null, { status: 404 });
      },
    });
    await handlers.ensureInitialized();

    const sentTypes: string[] = [];
    const origDocument = globalThis.document;
    const origChrome = (globalThis as { chrome?: unknown }).chrome;
    try {
      Object.defineProperty(globalThis, "document", {
        configurable: true,
        value: {
          readyState: "complete",
          addEventListener: () => {},
          getElementById: (id: string) => elements.get(id) ?? null,
          createElement: (tag: string) => createFakeElement(tag),
        },
      });
      Object.defineProperty(globalThis, "chrome", {
        configurable: true,
        value: {
          runtime: {
            lastError: undefined,
            sendMessage(payload: { type?: string }, callback: (response: unknown) => void) {
              if (payload.type) {
                sentTypes.push(payload.type);
              }
              void handlers
                .processMessage(payload, "internal", { id: "relay-ext-id" })
                .then((res) => callback(res));
            },
          },
        },
      });

      await initPopup();

      // Connect should rely on relay:auth-connect's built-in sync without firing a duplicate relay:sync-now.
      await elements.get("auth-connect-btn")!.click();
      expect(sentTypes.filter((t) => t === "relay:sync-now")).toHaveLength(0);
      expect(elements.get("cloud-sync-state")!.textContent).toBe("synced (↑0 ↓0)");
      expect(elements.get("cloud-last-error")!.textContent).toBe("None");

      // Failed Sync Now report must surface in both #cloud-last-error and #error-banner even with 0 outbox items.
      failSyncList = true;
      await elements.get("sync-now-btn")!.click();
      expect(sentTypes.filter((t) => t === "relay:sync-now")).toHaveLength(1);
      expect(elements.get("cloud-sync-state")!.textContent).toBe("error (↑0 ↓0)");
      expect(elements.get("cloud-last-error")!.textContent).toBe("Cloud discovery failed (500)");
      expect(elements.get("error-banner")!.hidden).toBe(false);
      expect(elements.get("error-message")!.textContent).toBe("Cloud discovery failed (500)");

      // Recovery on next Sync Now clears lastSyncError back to None and hides error-banner.
      failSyncList = false;
      await elements.get("sync-now-btn")!.click();
      expect(elements.get("cloud-sync-state")!.textContent).toBe("synced (↑0 ↓0)");
      expect(elements.get("cloud-last-error")!.textContent).toBe("None");
      expect(elements.get("error-banner")!.hidden).toBe(true);
    } finally {
      Object.defineProperty(globalThis, "document", {
        configurable: true,
        value: origDocument,
      });
      Object.defineProperty(globalThis, "chrome", {
        configurable: true,
        value: origChrome,
      });
    }
  });

  it("serves external relay:get-tab-history and non-blocking relay:get-status across cold SW restart, rejecting unauthorized senders", async () => {
    const storageMap = new Map<string, unknown>();
    const idb = createMockIndexedDbFactory();
    const sharedStorage = {
      async get(key: string | string[] | null) {
        if (key === null) {
          return Object.fromEntries(storageMap.entries());
        }
        const keys = Array.isArray(key) ? key : [key];
        const out: Record<string, unknown> = {};
        for (const k of keys) {
          out[k] = storageMap.get(k);
        }
        return out;
      },
      async set(items: Record<string, unknown>) {
        for (const [k, v] of Object.entries(items)) {
          storageMap.set(k, v);
        }
      },
    };
    const emptyBrowserApi = {
      tabs: { async query() { return []; } },
      windows: { async getAll() { return []; } },
    };

    const sw1 = createServiceWorkerHandlers({
      ownExtensionId: "dbhepchdaadchcnokaogjalfgfoaknop",
      indexedDbFactory: idb.factory,
      storage: sharedStorage,
      browserApi: emptyBrowserApi,
      nowMs: () => Date.parse("2026-12-02T09:00:00.000Z"),
    });

    // Cold empty external check before ensureInitialized succeeds with verified 0 counts.
    const emptyRes = await sw1.processMessage(
      { protocolVersion: 1, type: "relay:get-tab-history", limit: 25 },
      "external",
      { origin: "http://localhost:3000" },
    );
    expect(emptyRes.ok).toBe(true);
    if (emptyRes.ok && emptyRes.type === "relay:get-tab-history") {
      expect(emptyRes.data.totalOpenings).toBe(0);
      expect(emptyRes.data.pages).toEqual([]);
    }

    // Record real sanitized tabs while ignoring chrome:// and incognito tabs.
    await sw1.tabHistoryTracker.recordTabEvent({
      source: "created",
      tabId: 101,
      url: "https://github.com/relay/dashboard?access_token=secret&utm_source=email#top",
      title: "RELAY Dashboard",
    });
    await sw1.tabHistoryTracker.recordTabEvent({
      source: "created",
      tabId: 102,
      url: "https://github.com/relay/dashboard",
      title: "RELAY Dashboard",
    });
    await sw1.tabHistoryTracker.recordTabEvent({
      source: "created",
      tabId: 103,
      url: "chrome://extensions",
      title: "Extensions",
    });
    await sw1.tabHistoryTracker.recordTabEvent({
      source: "created",
      tabId: 104,
      url: "https://private.example/secret",
      incognito: true,
    });

    // Simulate cold SW restart reading persisted IndexedDB even when remote network hangs.
    storageMap.set("relayAuthState", {
      authenticated: true,
      userId: "user-1",
      email: "op@relay.dev",
      accessToken: "jwt-token",
      refreshToken: "refresh-token",
      expiresAt: "2027-01-01T00:00:00.000Z",
      apiBaseUrl: "http://localhost:4000",
    });

    const sw2 = createServiceWorkerHandlers({
      ownExtensionId: "dbhepchdaadchcnokaogjalfgfoaknop",
      indexedDbFactory: idb.factory,
      storage: sharedStorage,
      browserApi: emptyBrowserApi,
      isOnline: () => true,
      fetchFn: () => new Promise(() => {}), // Intentional hang to prove local external reads do not block
      nowMs: () => Date.parse("2026-12-02T09:05:00.000Z"),
    });

    const extHistory = await sw2.processMessage(
      { protocolVersion: 1, type: "relay:get-tab-history", limit: 50 },
      "external",
      { origin: "http://localhost:3000" },
    );
    expect(extHistory.ok).toBe(true);
    if (extHistory.ok && extHistory.type === "relay:get-tab-history") {
      expect(extHistory.data.totalOpenings).toBe(2);
      expect(extHistory.data.uniquePages).toBe(1);
      expect(extHistory.data.topWebsite?.domain).toBe("github.com");
      expect(extHistory.data.pages[0]?.normalizedUrl).toBe("https://github.com/relay/dashboard");
    }

    const extStatus = await sw2.processMessage(
      { protocolVersion: 1, type: "relay:get-status" },
      "external",
      { origin: "http://localhost:3000" },
    );
    expect(extStatus.ok).toBe(true);
    if (extStatus.ok && extStatus.type === "relay:get-status") {
      expect(extStatus.data.tabHistory?.totalOpenings).toBe(2);
    }

    // Reject unauthorized origin and invalid message payload safely.
    const badOrigin = await sw2.processMessage(
      { protocolVersion: 1, type: "relay:get-tab-history" },
      "external",
      { origin: "https://evil.example" },
    );
    expect(badOrigin.ok).toBe(false);
    if (!badOrigin.ok) {
      expect(badOrigin.error.code).toBe("UNAUTHORIZED_SENDER");
    }

    const badPayload = await sw2.processMessage(
      { protocolVersion: 1, type: "relay:get-tab-history", limit: 0 },
      "external",
      { origin: "http://localhost:3000" },
    );
    expect(badPayload.ok).toBe(false);
    if (!badPayload.ok) {
      expect(badPayload.error.code).toBe("INVALID_MESSAGE");
    }
  });

  it("recovers and previews via Review & Restore after full Chrome restart, and surfaces missing candidate or worker failures clearly", async () => {
    const idb = createMockIndexedDbFactory();
    const storageMap = new Map<string, unknown>();
    const sharedStorage = {
      async get(key: string | string[] | null) {
        if (key === null) return Object.fromEntries(storageMap.entries());
        const keys = Array.isArray(key) ? key : [key];
        const out: Record<string, unknown> = {};
        for (const k of keys) out[k] = storageMap.get(k);
        return out;
      },
      async set(items: Record<string, unknown>) {
        for (const [k, v] of Object.entries(items)) storageMap.set(k, v);
      },
    };

    let currentTabs: Array<{ id: number; windowId: number; index: number; url: string; title: string; active: boolean; pinned: boolean; status: "complete"; discarded: boolean }> = [
      { id: 1, windowId: 1, index: 0, url: "https://github.com/relay/core", title: "RELAY Core", active: true, pinned: true, status: "complete", discarded: false },
      { id: 2, windowId: 1, index: 1, url: "https://docs.relay.dev/recovery", title: "Recovery Docs", active: false, pinned: false, status: "complete", discarded: false },
    ];
    const restoredTabUrls: string[] = [];

    const makeBrowserApi = () => ({
      tabs: {
        async query() {
          return currentTabs.map((t) => ({ url: t.url })) as chrome.tabs.Tab[];
        },
      },
      windows: {
        async getAll() {
          return currentTabs.length === 0
            ? []
            : ([
                {
                  id: 1,
                  focused: true,
                  type: "normal",
                  state: "normal",
                  tabs: currentTabs,
                },
              ] as chrome.windows.Window[]);
        },
      },
    });

    const restoreApi = {
      windows: {
        async create(data: chrome.windows.CreateData) {
          if (typeof data.url === "string") restoredTabUrls.push(data.url);
          if (Array.isArray(data.url)) restoredTabUrls.push(...data.url);
          return {
            id: 500,
            focused: true,
            type: "normal",
            state: "normal",
            tabs: [{ id: 501, windowId: 500, index: 0, active: true, pinned: true }],
          } as chrome.windows.Window;
        },
      },
      tabs: {
        async create(props: chrome.tabs.CreateProperties) {
          if (props.url) restoredTabUrls.push(props.url);
          return { id: 502, windowId: props.windowId ?? 500 } as chrome.tabs.Tab;
        },
        async update(tabId: number, props: chrome.tabs.UpdateProperties) {
          return { id: tabId, ...props } as chrome.tabs.Tab;
        },
      },
    };

    // Session 1 captures a 2-tab workflow before Chrome closes completely.
    const sw1 = createServiceWorkerHandlers({
      ownExtensionId: "relay-ext-id",
      indexedDbFactory: idb.factory,
      storage: sharedStorage,
      browserApi: makeBrowserApi(),
      browserRestoreApi: restoreApi,
      nowMs: () => Date.parse("2026-12-01T18:00:00.000Z"),
    });
    await sw1.ensureInitialized(false, "boot-yesterday");
    const capRes = await sw1.processMessage(
      { protocolVersion: 1, type: "relay:capture-browser-state" },
      "internal",
      { id: "relay-ext-id" },
    );
    expect(capRes.ok).toBe(true);

    // Chrome closes completely and reopens the next day with 0 open tabs.
    currentTabs = [];
    const swRestarted = createServiceWorkerHandlers({
      ownExtensionId: "relay-ext-id",
      indexedDbFactory: idb.factory,
      storage: sharedStorage,
      browserApi: makeBrowserApi(),
      browserRestoreApi: restoreApi,
      nowMs: () => Date.parse("2026-12-02T10:00:00.000Z"),
    });
    await swRestarted.ensureInitialized(true, "boot-reopen");

    type FakeEl = {
      id: string;
      textContent: string;
      hidden: boolean;
      disabled: boolean;
      checked: boolean;
      value: string;
      dataset: Record<string, string>;
      children: FakeEl[];
      listeners: Map<string, Array<() => unknown>>;
      className: string;
      scrolledIntoView: boolean;
      append: (...nodes: FakeEl[]) => void;
      replaceChildren: (...nodes: FakeEl[]) => void;
      addEventListener: (ev: string, cb: () => unknown) => void;
      click: () => Promise<void>;
      scrollIntoView: () => void;
    };
    const makeEl = (id: string): FakeEl => ({
      id,
      textContent: "",
      hidden: false,
      disabled: false,
      checked: false,
      value: id === "restore-mode-select" ? "new_window" : "",
      dataset: {},
      children: [],
      listeners: new Map(),
      className: "",
      scrolledIntoView: false,
      append(...nodes) {
        this.children.push(...nodes);
      },
      replaceChildren(...nodes) {
        this.children = [...nodes];
      },
      addEventListener(ev, cb) {
        const list = this.listeners.get(ev) ?? [];
        list.push(cb);
        this.listeners.set(ev, list);
      },
      async click() {
        const list = this.listeners.get("click") ?? [];
        for (const cb of list) await cb();
      },
      scrollIntoView() {
        this.scrolledIntoView = true;
      },
    });

    const ids = [
      "auth-access-token", "auth-api-url", "auth-connect-btn", "auth-connect-form",
      "auth-connected-controls", "auth-credentials-fields", "auth-device-label",
      "auth-disconnect-btn", "auth-email", "auth-mode-select", "auth-password",
      "auth-token-fields", "cancel-restore-btn", "capture-btn", "capture-btn-label",
      "cloud-account-email", "cloud-auth-label", "cloud-auth-pill", "cloud-last-error",
      "cloud-last-sync", "cloud-remote-count", "cloud-sync-state", "confirm-restore-btn",
      "conflict-cancel-btn", "conflict-confirm-btn", "conflict-confirm-panel",
      "conflict-confirm-text", "conflict-list", "conflict-open-count", "conflicts-card",
      "connection-label", "connection-pill", "current-device-label", "device-list",
      "error-banner", "error-message", "metric-omitted", "metric-redacted", "metric-tabs",
      "metric-windows", "partial-message", "partial-warning", "preview-remote-restore-btn",
      "preview-restore-btn", "recovery-badge", "recovery-cancel-preview-btn", "recovery-card",
      "recovery-confirm-restore-btn", "recovery-dismiss-btn", "recovery-feedback",
      "recovery-inline-preview", "recovery-meta", "recovery-preview-list",
      "recovery-preview-summary", "recovery-review-btn", "recovery-summary",
      "remote-snapshot-select", "rename-device-btn", "rename-device-input",
      "restore-mode-select", "restore-preview-list", "restore-preview-panel",
      "restore-preview-summary", "restore-report-banner", "restore-report-text",
      "restore-snapshot-select", "retry-outbox-btn", "retry-outbox-feedback",
      "rotate-device-btn", "save-settings-btn", "select-interval", "status-message",
      "storage-bytes", "storage-paused", "storage-pending", "storage-snapshots",
      "sync-now-btn", "tab-preview-list", "telemetry-cloud-sync", "telemetry-last-capture",
      "telemetry-next-alarm", "telemetry-trigger", "toggle-events", "toggle-monitoring",
      "toggle-periodic", "toggle-youtube",
    ];
    const els = new Map<string, FakeEl>(ids.map((id) => [id, makeEl(id)]));
    els.get("error-banner")!.hidden = true;
    els.get("recovery-feedback")!.hidden = true;
    els.get("recovery-inline-preview")!.hidden = true;
    els.get("restore-preview-panel")!.hidden = true;

    let failPreviewWithRuntimeError = false;
    let forceMissingSnapshotPreview = false;

    const origDocument = globalThis.document;
    const origChrome = globalThis.chrome;
    Object.defineProperty(globalThis, "document", {
      configurable: true,
      value: {
        readyState: "complete",
        getElementById: (id: string) => els.get(id) ?? null,
        createElement: (tag: string) => makeEl(tag),
      },
    });
    Object.defineProperty(globalThis, "chrome", {
      configurable: true,
      value: {
        runtime: {
          lastError: undefined as { message?: string } | undefined,
          sendMessage(payload: Record<string, unknown>, cb: (res: unknown) => void) {
            if (payload.type === "relay:preview-restore" && failPreviewWithRuntimeError) {
              (globalThis.chrome as { runtime: { lastError?: { message: string } } }).runtime.lastError = {
                message: "Service worker disconnected",
              };
              cb(undefined);
              (globalThis.chrome as { runtime: { lastError?: { message: string } } }).runtime.lastError = undefined;
              return;
            }
            const forwarded =
              payload.type === "relay:preview-restore" && forceMissingSnapshotPreview
                ? { ...payload, snapshotId: "missing-snap-id" }
                : payload;
            void swRestarted
              .processMessage(forwarded, "internal", { id: "relay-ext-id" })
              .then((res) => cb(res));
          },
        },
      },
    });

    try {
      await initPopup();

      // Recovery banner is visible and Review & Restore is enabled after reopening Chrome.
      expect(els.get("recovery-card")!.hidden).toBe(false);
      expect(els.get("recovery-review-btn")!.disabled).toBe(false);

      // Missing/evicted candidate shows clear user-visible error in BOTH recovery-feedback and error-banner.
      forceMissingSnapshotPreview = true;
      await els.get("recovery-review-btn")!.click();
      expect(els.get("recovery-feedback")!.hidden).toBe(false);
      expect(els.get("recovery-feedback")!.textContent).toContain("not found");
      expect(els.get("error-banner")!.hidden).toBe(false);
      expect(els.get("recovery-review-btn")!.disabled).toBe(false);
      expect(els.get("recovery-review-btn")!.textContent).toBe("Review & Restore");

      // Service worker runtime failure also surfaces visibly and re-enables the button.
      forceMissingSnapshotPreview = false;
      failPreviewWithRuntimeError = true;
      await els.get("recovery-review-btn")!.click();
      expect(els.get("recovery-feedback")!.hidden).toBe(false);
      expect(els.get("recovery-feedback")!.textContent).toContain("Service worker disconnected");
      expect(els.get("error-banner")!.hidden).toBe(false);
      expect(els.get("recovery-review-btn")!.disabled).toBe(false);

      // Valid recovery click populates BOTH inline recovery preview AND restore-preview-panel cleanly.
      failPreviewWithRuntimeError = false;
      await els.get("recovery-review-btn")!.click();
      expect(els.get("recovery-feedback")!.hidden).toBe(true);
      expect(els.get("recovery-inline-preview")!.hidden).toBe(false);
      expect(els.get("recovery-preview-summary")!.textContent).toContain("2 tabs across 1 window(s)");
      expect(els.get("recovery-preview-list")!.children).toHaveLength(2);
      expect(els.get("restore-preview-panel")!.hidden).toBe(false);
      expect(els.get("restore-preview-summary")!.textContent).toContain("2 tabs");

      // Confirming via inline recovery preview executes restore and dismisses active recovery banner.
      await els.get("recovery-confirm-restore-btn")!.click();
      expect(restoredTabUrls).toContain("https://github.com/relay/core");
      expect(els.get("recovery-card")!.hidden).toBe(true);
      expect(els.get("restore-report-banner")!.hidden).toBe(false);
    } finally {
      Object.defineProperty(globalThis, "document", {
        configurable: true,
        value: origDocument,
      });
      Object.defineProperty(globalThis, "chrome", {
        configurable: true,
        value: origChrome,
      });
    }
  });

  it("supports both production (Vercel + Render) and local dev origins, rejects insecure remote HTTP, and opens matching dashboard", async () => {
    // External sender validation allows both localhost:3000 and relay-zh6r.vercel.app, while rejecting arbitrary origins.
    expect(validateExternalSender({ origin: "http://localhost:3000" }, "ext-id").allowed).toBe(true);
    expect(validateExternalSender({ origin: "https://relay-zh6r.vercel.app" }, "ext-id").allowed).toBe(true);
    expect(validateExternalSender({ origin: "https://evil.example" }, "ext-id").allowed).toBe(false);
    expect(validateExternalSender({ origin: "https://relay-zh6r.vercel.app.evil.example" }, "ext-id").allowed).toBe(false);

    // Preset & dashboard URL mapping keeps local and production paired accurately.
    expect(resolveEnvironmentPreset("https://relay-backend-onmf.onrender.com")).toBe("production");
    expect(resolveEnvironmentPreset("http://localhost:4000")).toBe("local");
    expect(resolveEnvironmentPreset("https://staging.example")).toBe("custom");
    expect(resolveDashboardUrlForBackend("https://relay-backend-onmf.onrender.com")).toBe("https://relay-zh6r.vercel.app");
    expect(resolveDashboardUrlForBackend("http://localhost:4000")).toBe("http://localhost:3000");

    // Insecure non-loopback HTTP auth target is rejected cleanly while Render HTTPS succeeds.
    const sw = createServiceWorkerHandlers({
      ownExtensionId: "dbhepchdaadchcnokaogjalfgfoaknop",
      indexedDbFactory: createMockIndexedDbFactory().factory,
      storage: {
        async get() { return {}; },
        async set() {},
      },
      browserApi: {
        tabs: { async query() { return []; } },
        windows: { async getAll() { return []; } },
      },
    });
    const insecureAuth = await sw.processMessage(
      {
        protocolVersion: 1,
        type: "relay:auth-connect",
        credentials: {
          mode: "credentials",
          apiBaseUrl: "http://relay-backend-onmf.onrender.com",
          email: "op@relay.dev",
          password: "secret-password",
        },
      },
      "internal",
      { id: "dbhepchdaadchcnokaogjalfgfoaknop" },
    );
    expect(insecureAuth.ok).toBe(false);
    if (!insecureAuth.ok) {
      expect(insecureAuth.error.code).toBe("AUTH_FAILED");
      expect(insecureAuth.error.message).toContain("HTTPS");
    }

    const vercelExtRead = await sw.processMessage(
      { protocolVersion: 1, type: "relay:get-tab-history", limit: 10 },
      "external",
      { origin: "https://relay-zh6r.vercel.app" },
    );
    expect(vercelExtRead.ok).toBe(true);
  });
});
