"use client";

import { useId, useState } from "react";
import {
  Bell,
  Check,
  Database,
  FolderKanban,
  LogOut,
  Moon,
  Plug,
  SlidersHorizontal,
  Sun,
} from "lucide-react";
import Link from "next/link";
import { useTheme } from "@/components/ThemeProvider";
import type {
  ExtensionBridgeResult,
  LocalTabHistoryPreferences,
} from "@/lib/extensionBridge";
import {
  DEFAULT_LOCAL_TAB_HISTORY_PREFERENCES,
  isValidChromeExtensionId,
  normalizeExtensionIdInput,
  validateChromeExtensionId,
} from "@/lib/extensionBridge";
import { DemoNotice } from "./StatusPrimitives";
import type { DemoUser, UserPreferences, Workspace } from "./types";

interface ToggleSwitchRowProps {
  id: string;
  label: string;
  description: string;
  checked: boolean;
  onToggle: () => void;
}

function ToggleSwitchRow({
  id,
  label,
  description,
  checked,
  onToggle,
}: ToggleSwitchRowProps) {
  return (
    <div className="flex items-center justify-between gap-4 py-3 first:pt-0 last:pb-0">
      <div className="min-w-0">
        <label
          htmlFor={id}
          className="block cursor-pointer text-sm font-medium text-foreground"
        >
          {label}
        </label>
        <p className="mt-0.5 text-xs text-muted">{description}</p>
      </div>

      <button
        id={id}
        type="button"
        role="switch"
        aria-checked={checked}
        onClick={onToggle}
        className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full border transition-colors duration-150 motion-reduce:transition-none ${checked
            ? "border-accent bg-accent-solid"
            : "border-border-strong bg-background-secondary"
          }`}
      >
        <span
          aria-hidden="true"
          className={`inline-block h-4 w-4 rounded-full bg-accent-foreground transition-transform duration-150 motion-reduce:transition-none ${checked ? "translate-x-5" : "translate-x-1"
            }`}
        />
      </button>
    </div>
  );
}

export interface SettingsViewProps {
  workspace: Workspace;
  user: DemoUser;
  preferences: UserPreferences;
  isLiveMode?: boolean;
  extensionId?: string;
  extensionBridge?: ExtensionBridgeResult | null;
  isTestingExtension?: boolean;
  tabHistoryPrefs?: LocalTabHistoryPreferences;
  onUpdateTabHistoryPrefs?: (patch: Partial<LocalTabHistoryPreferences>) => void;
  onClearLocalTabHistory?: () => void;
  onSaveExtensionId?: (id: string) => void;
  onTestExtensionConnection?: (candidateId?: string) => void;
  onResetExtensionId?: () => void;
  onSignOut?: () => void;
  onUpdatePreferences: (patch: Partial<UserPreferences>) => void;
}

export function SettingsView({
  workspace,
  user,
  preferences,
  isLiveMode = false,
  extensionId = "",
  extensionBridge = null,
  isTestingExtension = false,
  tabHistoryPrefs = DEFAULT_LOCAL_TAB_HISTORY_PREFERENCES,
  onUpdateTabHistoryPrefs,
  onClearLocalTabHistory,
  onSaveExtensionId,
  onTestExtensionConnection,
  onResetExtensionId,
  onSignOut,
  onUpdatePreferences,
}: SettingsViewProps) {
  const { theme, toggleTheme } = useTheme();
  const [draftExtId, setDraftExtId] = useState<string | null>(null);
  const [excludedInput, setExcludedInput] = useState(
    tabHistoryPrefs.excludedDomains.join(", "),
  );
  const extInput = draftExtId ?? extensionId;
  const normalizedExtDraft = normalizeExtensionIdInput(extInput);
  const extValidation = validateChromeExtensionId(extInput);
  const extInputDirty =
    draftExtId !== null && normalizedExtDraft !== normalizeExtensionIdInput(extensionId);
  const extensionStatusTone = isTestingExtension
    ? "border-border bg-background-secondary text-foreground-secondary"
    : extensionBridge?.connected
      ? "border-success/30 bg-success/10 text-success"
      : !extensionId.trim() ||
          extensionBridge?.reason === "missing_extension_id" ||
          extensionBridge?.reason === "invalid_extension_id" ||
          extensionBridge?.reason === "not_installed" ||
          extensionBridge?.reason === "timeout" ||
          extensionBridge?.reason === "offline"
        ? "border-warning/30 bg-warning/10 text-warning"
        : "border-error/30 bg-error/10 text-error";
  const extensionStatusLabel = isTestingExtension
    ? "Testing…"
    : extensionBridge?.connected
      ? `Connected (v${extensionBridge.telemetry.extensionVersion})`
      : !extensionId.trim()
        ? "Not configured"
        : extensionBridge?.reason === "not_installed"
          ? "Not installed / wrong profile"
          : extensionBridge?.reason === "permission_denied"
            ? "Permission denied"
            : extensionBridge?.reason === "invalid_extension_id"
              ? "Invalid ID"
              : extensionBridge?.reason === "timeout"
                ? "Timed out"
                : extensionBridge?.reason === "offline"
                  ? "Offline"
                  : extensionBridge?.reason === "not_chrome_browser"
                    ? "Chrome required"
                    : "Disconnected";

  const notifyInterruptionId = useId();
  const notifySyncFailureId = useId();
  const confirmRestoreId = useId();
  const captureIntervalId = useId();
  const retentionLimitId = useId();
  const tabHistoryToggleId = useId();
  const tabHistorySyncToggleId = useId();
  const offlineAutoQueueToggleId = useId();
  const tabHistoryRetentionId = useId();

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-foreground sm:text-2xl">
            Settings
          </h1>
          <p className="mt-1 text-sm text-muted">
            {isLiveMode
              ? "Configure theme appearance, continuity preferences, Chrome extension bridge, and live workspace settings."
              : "Configure theme appearance, continuity preferences, and inspect demo environment details."}
          </p>
        </div>
        {!isLiveMode ? <DemoNotice compact /> : null}
      </div>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        <div className="space-y-6 lg:col-span-7">
          {/* 1. Appearance (shared ThemeProvider) */}
          <section
            aria-labelledby="settings-appearance-heading"
            className="rounded-xl border border-border bg-surface p-5 shadow-card"
          >
            <div className="mb-4 border-b border-divider pb-3">
              <h2
                id="settings-appearance-heading"
                className="text-base font-semibold text-foreground"
              >
                Appearance
              </h2>
              <p className="mt-0.5 text-xs text-muted">
                Select dark or light workspace styling via RELAY&apos;s shared
                ThemeProvider.
              </p>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <button
                type="button"
                onClick={() => {
                  if (theme !== "dark") {
                    toggleTheme();
                  }
                }}
                aria-pressed={theme === "dark"}
                className={`flex items-start justify-between gap-3 rounded-xl border p-4 text-left transition-colors ${theme === "dark"
                    ? "border-accent bg-accent/10"
                    : "border-border bg-background-secondary/60 hover:border-border-strong hover:bg-surface-hover"
                  }`}
              >
                <div className="flex items-start gap-3">
                  <span
                    aria-hidden="true"
                    className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-border bg-surface text-accent"
                  >
                    <Moon size={17} strokeWidth={1.85} />
                  </span>
                  <div>
                    <p className="text-sm font-semibold text-foreground">
                      Dark Theme
                    </p>
                    <p className="mt-0.5 text-xs text-muted">
                      Midnight operational navy with low-glare surfaces.
                    </p>
                  </div>
                </div>
                {theme === "dark" ? (
                  <Check
                    size={16}
                    strokeWidth={2.2}
                    aria-hidden="true"
                    className="shrink-0 text-accent"
                  />
                ) : null}
              </button>

              <button
                type="button"
                onClick={() => {
                  if (theme !== "light") {
                    toggleTheme();
                  }
                }}
                aria-pressed={theme === "light"}
                className={`flex items-start justify-between gap-3 rounded-xl border p-4 text-left transition-colors ${theme === "light"
                    ? "border-accent bg-accent/10"
                    : "border-border bg-background-secondary/60 hover:border-border-strong hover:bg-surface-hover"
                  }`}
              >
                <div className="flex items-start gap-3">
                  <span
                    aria-hidden="true"
                    className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-border bg-surface text-accent"
                  >
                    <Sun size={17} strokeWidth={1.85} />
                  </span>
                  <div>
                    <p className="text-sm font-semibold text-foreground">
                      Light Theme
                    </p>
                    <p className="mt-0.5 text-xs text-muted">
                      Cool off-white canvas with high-contrast slate surfaces.
                    </p>
                  </div>
                </div>
                {theme === "light" ? (
                  <Check
                    size={16}
                    strokeWidth={2.2}
                    aria-hidden="true"
                    className="shrink-0 text-accent"
                  />
                ) : null}
              </button>
            </div>
          </section>

          {/* 3. User Notification & Safety Preferences */}
          <section
            aria-labelledby="settings-notifications-heading"
            className="rounded-xl border border-border bg-surface p-5 shadow-card"
          >
            <div className="mb-4 flex items-center gap-2 border-b border-divider pb-3">
              <Bell size={16} aria-hidden="true" className="text-accent" />
              <div>
                <h2
                  id="settings-notifications-heading"
                  className="text-base font-semibold text-foreground"
                >
                  Alerts &amp; Safety Preferences
                </h2>
                <p className="text-xs text-muted">
                  Controls stored in active demo state for this session.
                </p>
              </div>
            </div>

            <div className="divide-y divide-divider">
              <ToggleSwitchRow
                id={notifyInterruptionId}
                label="Notify on session interruption"
                description="Surface an alert when an active session enters an interrupted state."
                checked={preferences.notifyOnInterruption}
                onToggle={() =>
                  onUpdatePreferences({
                    notifyOnInterruption: !preferences.notifyOnInterruption,
                  })
                }
              />
              <ToggleSwitchRow
                id={notifySyncFailureId}
                label="Notify on synchronization failures"
                description="Flag failed delta uploads inside notifications and Sync Activity."
                checked={preferences.notifyOnSyncFailure}
                onToggle={() =>
                  onUpdatePreferences({
                    notifyOnSyncFailure: !preferences.notifyOnSyncFailure,
                  })
                }
              />
              <ToggleSwitchRow
                id={confirmRestoreId}
                label="Confirm before restoring snapshots"
                description="Always show restore preview metadata before replacing active state."
                checked={preferences.confirmBeforeRestore}
                onToggle={() =>
                  onUpdatePreferences({
                    confirmBeforeRestore: !preferences.confirmBeforeRestore,
                  })
                }
              />
            </div>
          </section>

          {/* 4. Continuity & Retention Preferences */}
          <section
            aria-labelledby="settings-continuity-heading"
            className="rounded-xl border border-border bg-surface p-5 shadow-card"
          >
            <div className="mb-4 flex items-center gap-2 border-b border-divider pb-3">
              <SlidersHorizontal
                size={16}
                aria-hidden="true"
                className="text-accent-secondary"
              />
              <div>
                <h2
                  id="settings-continuity-heading"
                  className="text-base font-semibold text-foreground"
                >
                  Continuity &amp; Retention Cadence
                </h2>
                <p className="text-xs text-muted">
                  Simulated capture cadence and snapshot retention bounds.
                </p>
              </div>
            </div>

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div>
                <label
                  htmlFor={captureIntervalId}
                  className="mb-1.5 block text-xs font-medium text-foreground-secondary"
                >
                  Auto-capture interval (demo)
                </label>
                <select
                  id={captureIntervalId}
                  value={preferences.autoCaptureIntervalSec}
                  onChange={(event) =>
                    onUpdatePreferences({
                      autoCaptureIntervalSec: Number(event.target.value) as
                        | 30
                        | 60
                        | 180,
                    })
                  }
                  className="min-h-10 w-full rounded-lg border border-border-strong bg-background-secondary px-3 text-sm text-foreground"
                >
                  <option value={30}>Every 30 seconds</option>
                  <option value={60}>Every 60 seconds</option>
                  <option value={180}>Every 3 minutes</option>
                </select>
              </div>

              <div>
                <label
                  htmlFor={retentionLimitId}
                  className="mb-1.5 block text-xs font-medium text-foreground-secondary"
                >
                  Local snapshot retention cap
                </label>
                <select
                  id={retentionLimitId}
                  value={preferences.retainSnapshotsLimit}
                  onChange={(event) =>
                    onUpdatePreferences({
                      retainSnapshotsLimit: Number(event.target.value),
                    })
                  }
                  className="min-h-10 w-full rounded-lg border border-border-strong bg-background-secondary px-3 text-sm text-foreground"
                >
                  <option value={10}>Keep 10 snapshots</option>
                  <option value={25}>Keep 25 snapshots</option>
                  <option value={50}>Keep 50 snapshots</option>
                </select>
              </div>
            </div>
          </section>

          {/* 5. Tab History Privacy & Offline Preferences */}
          <section
            aria-labelledby="settings-tab-history-heading"
            className="rounded-xl border border-border bg-surface p-5 shadow-card space-y-4"
          >
            <div className="border-b border-divider pb-3">
              <h2
                id="settings-tab-history-heading"
                className="text-base font-semibold text-foreground"
              >
                Tab History, Privacy &amp; Offline Sync
              </h2>
              <p className="mt-0.5 text-xs text-muted">
                Control local tab-opening tracking, sensitive-domain exclusions, retention, and explicit cloud history sync.
              </p>
            </div>

            <div className="divide-y divide-divider">
              <ToggleSwitchRow
                id={tabHistoryToggleId}
                label="Track tab-opening frequency"
                description="Aggregate normalized page and website opening counts locally in IndexedDB (never reads prior browser history)."
                checked={tabHistoryPrefs.tabHistoryEnabled}
                onToggle={() =>
                  onUpdateTabHistoryPrefs?.({
                    tabHistoryEnabled: !tabHistoryPrefs.tabHistoryEnabled,
                  })
                }
              />
              <ToggleSwitchRow
                id={offlineAutoQueueToggleId}
                label="Offline auto-queue for cloud sync"
                description="Always save snapshots locally when offline and queue uploads for automatic retry upon reconnect."
                checked={tabHistoryPrefs.offlineAutoQueueEnabled}
                onToggle={() =>
                  onUpdateTabHistoryPrefs?.({
                    offlineAutoQueueEnabled: !tabHistoryPrefs.offlineAutoQueueEnabled,
                  })
                }
              />
              <ToggleSwitchRow
                id={tabHistorySyncToggleId}
                label="Sync tab-opening summary to cloud (opt-in)"
                description="Keep browsing frequency strictly local unless you explicitly opt in."
                checked={tabHistoryPrefs.syncTabHistoryToCloud}
                onToggle={() =>
                  onUpdateTabHistoryPrefs?.({
                    syncTabHistoryToCloud: !tabHistoryPrefs.syncTabHistoryToCloud,
                  })
                }
              />
            </div>

            <div className="grid grid-cols-1 gap-4 pt-2 sm:grid-cols-2">
              <div>
                <label
                  htmlFor={tabHistoryRetentionId}
                  className="mb-1.5 block text-xs font-medium text-foreground-secondary"
                >
                  Tab history retention window
                </label>
                <select
                  id={tabHistoryRetentionId}
                  value={tabHistoryPrefs.tabHistoryRetentionDays}
                  onChange={(e) =>
                    onUpdateTabHistoryPrefs?.({
                      tabHistoryRetentionDays: Number(e.target.value),
                    })
                  }
                  className="min-h-10 w-full rounded-lg border border-border-strong bg-background-secondary px-3 text-sm text-foreground"
                >
                  <option value={7}>Keep 7 days</option>
                  <option value={30}>Keep 30 days</option>
                  <option value={90}>Keep 90 days</option>
                  <option value={365}>Keep 365 days</option>
                </select>
              </div>

              <div>
                <label
                  htmlFor="settings-excluded-domains"
                  className="mb-1.5 block text-xs font-medium text-foreground-secondary"
                >
                  Excluded sensitive domains
                </label>
                <div className="flex gap-2">
                  <input
                    id="settings-excluded-domains"
                    type="text"
                    value={excludedInput}
                    onChange={(e) => setExcludedInput(e.target.value)}
                    placeholder="mail.google.com, bank.local"
                    className="min-h-10 flex-1 rounded-lg border border-border-strong bg-background-secondary px-3 text-xs text-foreground"
                  />
                  <button
                    type="button"
                    onClick={() => {
                      const nextDomains = excludedInput
                        .split(",")
                        .map((s) => s.trim().toLowerCase())
                        .filter(Boolean);
                      onUpdateTabHistoryPrefs?.({ excludedDomains: nextDomains });
                    }}
                    className="rounded-lg border border-border-strong bg-surface-elevated px-3 text-xs font-medium text-foreground"
                  >
                    Apply
                  </button>
                </div>
              </div>
            </div>

            {onClearLocalTabHistory ? (
              <div className="flex items-center justify-between gap-3 border-t border-divider pt-3">
                <span className="text-xs text-muted">
                  Delete locally stored tab-opening statistics and recent page activity.
                </span>
                <button
                  type="button"
                  onClick={onClearLocalTabHistory}
                  className="rounded-lg border border-error/30 bg-error/10 px-3 py-1.5 text-xs font-medium text-error hover:bg-error/15"
                >
                  Delete Local History
                </button>
              </div>
            ) : null}
          </section>
        </div>

        <div className="space-y-6 lg:col-span-5">
          {/* 1. Chrome Extension Connection */}
          <section
            aria-labelledby="settings-extension-connection-heading"
            className="rounded-xl border border-border bg-surface p-5 shadow-card space-y-4"
          >
            <div className="flex flex-wrap items-start justify-between gap-2 border-b border-divider pb-3">
              <div className="flex items-start gap-2">
                <Plug
                  size={16}
                  aria-hidden="true"
                  className="mt-0.5 shrink-0 text-accent"
                />
                <div>
                  <h2
                    id="settings-extension-connection-heading"
                    className="text-base font-semibold text-foreground"
                  >
                    Chrome Extension Connection
                  </h2>
                  <p className="text-xs text-muted">
                    Links this dashboard (<span className="font-mono">http://localhost:3000</span>)
                    to your RELAY Chrome extension&apos;s local IndexedDB tab history and offline queue.
                  </p>
                </div>
              </div>

              <span
                className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-[11px] font-semibold ${extensionStatusTone}`}
              >
                {extensionStatusLabel}
              </span>
            </div>

            <div className="rounded-lg border border-divider bg-background-secondary/60 p-3 text-xs space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-muted">Configured Extension ID</span>
                <span className="font-mono font-medium text-foreground">
                  {extensionId.trim() || "None"}
                </span>
              </div>
              {extensionBridge?.connected ? (
                <p className="text-[11px] text-success">
                  Connected cleanly to RELAY v{extensionBridge.telemetry.extensionVersion} ·{" "}
                  {extensionBridge.telemetry.storageUsage.snapshotCount} local snapshot(s) ·{" "}
                  {extensionBridge.tabHistory?.totalOpenings ??
                    extensionBridge.telemetry.tabHistory?.totalOpenings ??
                    0}{" "}
                  tab opening(s)
                </p>
              ) : (
                <p className="text-[11px] text-foreground-secondary">
                  {extensionBridge?.message ??
                    "Paste your 32-character RELAY extension ID below and click Test Connection."}
                </p>
              )}
              {extensionBridge?.connected && extensionBridge.tabHistoryError ? (
                <p className="text-[11px] text-warning">
                  Tab History query note: {extensionBridge.tabHistoryError}
                </p>
              ) : null}
            </div>

            {onSaveExtensionId ? (
              <div className="space-y-2.5">
                <label
                  htmlFor="relay-extension-id-input"
                  className="block text-xs font-medium text-foreground-secondary"
                >
                  Unpacked RELAY Extension ID (32 characters, letters a–p)
                </label>
                <input
                  id="relay-extension-id-input"
                  type="text"
                  value={extInput}
                  onChange={(e) => setDraftExtId(e.target.value)}
                  placeholder="e.g. dbhepchdaadchcnokaogjalfgfoaknop"
                  spellCheck={false}
                  autoComplete="off"
                  className="min-h-10 w-full rounded-lg border border-border-strong bg-background-secondary px-3 py-2 font-mono text-xs text-foreground placeholder:text-muted focus:border-accent focus:outline-none"
                />
                {!extValidation.valid && extInput.trim().length > 0 ? (
                  <p className="text-[11px] text-error" role="alert">
                    {extValidation.message}
                  </p>
                ) : null}

                <div className="flex flex-wrap items-center gap-2 pt-0.5">
                  <button
                    type="button"
                    disabled={
                      isTestingExtension ||
                      !isValidChromeExtensionId(normalizedExtDraft)
                    }
                    onClick={() => {
                      onSaveExtensionId(normalizedExtDraft);
                      setDraftExtId(null);
                    }}
                    className="inline-flex min-h-9 items-center gap-1.5 rounded-lg bg-accent-solid px-3 py-1.5 text-xs font-medium text-accent-foreground hover:bg-accent-hover disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    {isTestingExtension ? "Saving & Connecting…" : "Save Extension ID"}
                  </button>

                  {onTestExtensionConnection ? (
                    <button
                      type="button"
                      disabled={isTestingExtension || !extInput.trim()}
                      onClick={() => onTestExtensionConnection(extInput.trim())}
                      className="inline-flex min-h-9 items-center rounded-lg border border-border-strong bg-surface-elevated px-3 py-1.5 text-xs font-medium text-foreground hover:bg-surface-hover disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      {isTestingExtension ? "Testing…" : "Test Connection"}
                    </button>
                  ) : null}

                  {onResetExtensionId && (extensionId || extInputDirty) ? (
                    <button
                      type="button"
                      disabled={isTestingExtension}
                      onClick={() => {
                        setDraftExtId(null);
                        onResetExtensionId();
                      }}
                      className="inline-flex min-h-9 items-center rounded-lg border border-border px-2.5 py-1.5 text-xs font-medium text-muted hover:text-foreground disabled:opacity-50"
                    >
                      Reset Default
                    </button>
                  ) : null}
                </div>
              </div>
            ) : null}

            <div className="rounded-lg border border-divider bg-background-secondary/40 p-3 text-[11px] text-foreground-secondary space-y-1.5">
              <p className="font-semibold text-foreground">
                How to find your Extension ID in Chrome:
              </p>
              <ol className="list-decimal pl-4 space-y-1">
                <li>
                  Open <span className="font-mono text-foreground">chrome://extensions</span> in
                  this same Chrome profile.
                </li>
                <li>
                  Enable <span className="font-medium text-foreground">Developer mode</span> in the
                  top-right corner.
                </li>
                <li>
                  Find the <span className="font-medium text-foreground">RELAY</span> unpacked card,
                  click <span className="font-medium text-foreground">Reload</span> if updated, and
                  copy its 32-character <span className="font-mono">ID</span>.
                </li>
                <li>
                  Paste the ID above and click{" "}
                  <span className="font-medium text-foreground">Save Extension ID</span>.
                </li>
              </ol>
              <p className="pt-1 text-muted">
                Using multiple Chrome profiles? Each profile can only talk to the RELAY extension
                loaded inside that active profile. If a second profile assigns a different ID, save
                that profile&apos;s ID here in Settings.
              </p>
            </div>
          </section>

          {/* 2. Active Workspace Context (read-only) */}
          <section
            aria-labelledby="settings-workspace-heading"
            className="rounded-xl border border-border bg-surface p-5 shadow-card"
          >
            <div className="mb-4 flex items-center gap-2 border-b border-divider pb-3">
              <FolderKanban
                size={16}
                aria-hidden="true"
                className="text-accent"
              />
              <div>
                <h2
                  id="settings-workspace-heading"
                  className="text-base font-semibold text-foreground"
                >
                  Active Workspace
                </h2>
                <p className="text-xs text-muted">
                  Switch workspaces anytime from the top navigation selector.
                </p>
              </div>
            </div>

            <dl className="space-y-3 text-xs">
              <div className="flex items-center justify-between gap-3">
                <dt className="text-muted">Workspace name</dt>
                <dd className="font-semibold text-foreground">
                  {workspace.name}
                </dd>
              </div>
              <div className="flex items-center justify-between gap-3">
                <dt className="text-muted">Identifier</dt>
                <dd className="font-mono text-foreground-secondary">
                  {workspace.slug}
                </dd>
              </div>
              <div className="flex items-center justify-between gap-3">
                <dt className="text-muted">Environment</dt>
                <dd className="font-mono text-foreground-secondary">
                  {workspace.environment}
                </dd>
              </div>
              <div className="border-t border-divider pt-3">
                <dt className="text-muted">Description</dt>
                <dd className="mt-1 leading-relaxed text-foreground-secondary">
                  {workspace.description}
                </dd>
              </div>
            </dl>
          </section>

          {/* 5. Demo Information & Profile */}
          <section
            aria-labelledby="settings-demo-heading"
            className="rounded-xl border border-border bg-surface p-5 shadow-card space-y-4"
          >
            <div className="flex items-center gap-2 border-b border-divider pb-3">
              <Database
                size={16}
                aria-hidden="true"
                className="text-accent-secondary"
              />
              <div>
                <h2
                  id="settings-demo-heading"
                  className="text-base font-semibold text-foreground"
                >
                  Demo Environment &amp; Profile
                </h2>
                <p className="text-xs text-muted">
                  Synthetic operator profile and local simulation status
                </p>
              </div>
            </div>

            <div className="flex items-center gap-3 rounded-lg border border-divider bg-background-secondary/60 p-3">
              <span
                aria-hidden="true"
                className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-full border border-border bg-surface font-mono text-xs font-semibold text-foreground"
              >
                {user.initials}
              </span>
              <div className="min-w-0">
                <p className="truncate text-sm font-semibold text-foreground">
                  {user.name}
                </p>
                <p className="truncate font-mono text-xs text-muted">
                  {user.email}
                </p>
                <p className="mt-0.5 text-[11px] text-foreground-secondary">
                  {user.role} · {user.storageModeLabel}
                </p>
              </div>
            </div>

            <div className="flex items-center justify-between gap-3 border-t border-divider pt-3">
              <div>
                <p className="text-xs font-semibold text-foreground">
                  {isLiveMode ? "Live Authenticated Session" : "Demo Simulation Mode"}
                </p>
                <p className="text-[11px] text-muted">
                  {isLiveMode
                    ? "Connected via authenticated Supabase JWT to RELAY backend."
                    : "Sign in to switch from synthetic memory to live persistence."}
                </p>
              </div>
              {isLiveMode && onSignOut ? (
                <button
                  type="button"
                  onClick={onSignOut}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-error/30 bg-error/10 px-3 py-1.5 text-xs font-medium text-error"
                >
                  <LogOut size={13} aria-hidden="true" />
                  <span>Sign Out</span>
                </button>
              ) : (
                <Link
                  href="/login"
                  className="inline-flex items-center rounded-lg bg-accent-solid px-3 py-1.5 text-xs font-medium text-accent-foreground"
                >
                  Sign In for Live Sync
                </Link>
              )}
            </div>

            {!isLiveMode ? (
              <DemoNotice
                description="Current workflows run entirely in browser memory using synthetic records. Sign in or load the Chrome extension for live synchronization."
              />
            ) : null}
          </section>
        </div>
      </div>
    </div>
  );
}
