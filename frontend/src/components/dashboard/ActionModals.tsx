"use client";

import { useEffect, useId, useRef, useState } from "react";
import {
  AlertTriangle,
  Camera,
  Clock,
  FileText,
  HardDrive,
  Laptop,
  Loader2,
  RotateCcw,
  ShieldCheck,
  X,
} from "lucide-react";
import { DemoNotice, EmptyState, StatusBadge } from "./StatusPrimitives";
import type { InspectedSnapshotPayloadState } from "@/lib/relayApi";
import type {
  ConnectionStatus,
  DashboardModalState,
  Session,
  Snapshot,
  Workspace,
} from "./types";

function formatBytes(bytes: number): string {
  if (bytes < 1024) {
    return `${bytes} B`;
  }
  const kb = bytes / 1024;
  if (kb < 1024) {
    return `${kb.toFixed(1)} KB`;
  }
  return `${(kb / 1024).toFixed(2)} MB`;
}

function formatTimestamp(isoString: string): string {
  const parsed = new Date(isoString);
  if (Number.isNaN(parsed.getTime())) {
    return isoString;
  }
  return `${parsed.toISOString().slice(0, 16).replace("T", " ")} UTC`;
}

function getFocusableElements(container: HTMLElement): HTMLElement[] {
  const selectors = [
    "button:not([disabled])",
    "a[href]",
    "input:not([disabled])",
    "select:not([disabled])",
    "textarea:not([disabled])",
    "[tabindex]:not([tabindex='-1'])",
  ].join(", ");

  return Array.from(container.querySelectorAll<HTMLElement>(selectors)).filter(
    (el) => !el.hasAttribute("aria-hidden"),
  );
}

interface CaptureFormBodyProps {
  activeWorkspace: Workspace;
  sessions: Session[];
  initialSessionId?: string;
  connectionStatus: ConnectionStatus;
  isBusy: boolean;
  onCancel: () => void;
  onConfirmCapture: (payload: { sessionId: string; snapshotName: string }) => void;
}

function CaptureFormBody({
  activeWorkspace,
  sessions,
  initialSessionId,
  connectionStatus,
  isBusy,
  onCancel,
  onConfirmCapture,
}: CaptureFormBodyProps) {
  const defaultSessionId =
    (initialSessionId && sessions.some((s) => s.id === initialSessionId)
      ? initialSessionId
      : sessions[0]?.id) ?? "";

  const [sessionId, setSessionId] = useState<string>(defaultSessionId);
  const [snapshotName, setSnapshotName] = useState<string>(
    "Manual Continuity Checkpoint",
  );
  const [touched, setTouched] = useState(false);

  const sessionSelectId = useId();
  const snapshotNameId = useId();
  const nameErrorId = useId();

  const trimmedName = snapshotName.trim();
  const nameInvalid = trimmedName.length < 3;
  const canSubmit = Boolean(sessionId) && !nameInvalid && !isBusy;

  const handleSubmit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setTouched(true);
    if (!canSubmit) {
      return;
    }
    onConfirmCapture({ sessionId, snapshotName: trimmedName });
  };

  return (
    <form onSubmit={handleSubmit} className="space-y-4">
      <div className="rounded-lg border border-border bg-background-secondary/70 px-3.5 py-2.5">
        <p className="text-[11px] font-medium uppercase tracking-wider text-muted">
          Target Workspace
        </p>
        <p className="mt-0.5 text-sm font-semibold text-foreground">
          {activeWorkspace.name}{" "}
          <span className="font-mono text-xs font-normal text-muted">
            ({activeWorkspace.environment})
          </span>
        </p>
      </div>

      {sessions.length === 0 ? (
        <EmptyState
          compact
          title="No sessions available"
          description="This workspace has no sessions to capture yet."
        />
      ) : (
        <>
          <div className="space-y-1.5">
            <label
              htmlFor={sessionSelectId}
              className="block text-xs font-medium text-foreground-secondary"
            >
              Session to capture
            </label>
            <select
              id={sessionSelectId}
              value={sessionId}
              onChange={(event) => setSessionId(event.target.value)}
              disabled={isBusy}
              className="min-h-11 w-full rounded-lg border border-border-strong bg-background-secondary px-3 text-sm text-foreground lg:min-h-10"
            >
              {sessions.map((session) => (
                <option key={session.id} value={session.id}>
                  {session.name} ({session.tabCount} tabs · {session.status})
                </option>
              ))}
            </select>
          </div>

          <div className="space-y-1.5">
            <label
              htmlFor={snapshotNameId}
              className="block text-xs font-medium text-foreground-secondary"
            >
              Snapshot label
            </label>
            <input
              id={snapshotNameId}
              type="text"
              value={snapshotName}
              onChange={(event) => setSnapshotName(event.target.value)}
              onBlur={() => setTouched(true)}
              disabled={isBusy}
              aria-invalid={touched && nameInvalid}
              aria-describedby={touched && nameInvalid ? nameErrorId : undefined}
              placeholder="e.g. Pre-deploy workflow state"
              className="min-h-11 w-full rounded-lg border border-border-strong bg-background-secondary px-3 text-base text-foreground placeholder:text-muted md:text-sm lg:min-h-10"
            />
            {touched && nameInvalid ? (
              <p id={nameErrorId} className="text-xs text-error">
                Enter a descriptive label with at least 3 characters.
              </p>
            ) : (
              <p className="text-xs text-muted">
                {connectionStatus === "online"
                  ? "Simulated capture will mark the snapshot synced in local demo state."
                  : "Simulated offline mode active: snapshot will queue as pending sync."}
              </p>
            )}
          </div>
        </>
      )}

      <div className="flex flex-col-reverse gap-2 border-t border-divider pt-4 sm:flex-row sm:justify-end">
        <button
          type="button"
          onClick={onCancel}
          disabled={isBusy}
          className="inline-flex min-h-11 items-center justify-center rounded-lg border border-border-strong bg-surface px-4 text-sm font-medium text-foreground transition-colors hover:bg-surface-hover disabled:opacity-50 lg:min-h-9"
        >
          Cancel
        </button>
        <button
          type="submit"
          disabled={!canSubmit}
          aria-busy={isBusy}
          className="inline-flex min-h-11 items-center justify-center gap-2 rounded-lg bg-accent-solid px-4 text-sm font-medium text-accent-foreground transition-colors hover:bg-accent-hover disabled:cursor-not-allowed disabled:opacity-50 lg:min-h-9"
        >
          {isBusy ? (
            <Loader2 size={15} className="animate-spin motion-reduce:animate-none" aria-hidden="true" />
          ) : (
            <Camera size={15} strokeWidth={1.9} aria-hidden="true" />
          )}
          <span>{isBusy ? "Capturing..." : "Capture Snapshot"}</span>
        </button>
      </div>
    </form>
  );
}

export interface ActionModalsProps {
  modalState: DashboardModalState;
  activeWorkspace: Workspace;
  sessions: Session[];
  snapshots: Snapshot[];
  connectionStatus: ConnectionStatus;
  isLiveMode?: boolean;
  isBusy?: boolean;
  inspectedSnapshotPayload?: InspectedSnapshotPayloadState | null;
  onClose: () => void;
  onConfirmCapture: (payload: { sessionId: string; snapshotName: string }) => void;
  onConfirmRestoreSnapshot: (snapshotId: string) => void;
  onConfirmRestoreSession: (sessionId: string, snapshotId?: string) => void;
  onSwitchModal?: (nextModal: DashboardModalState) => void;
}

export function ActionModals({
  modalState,
  activeWorkspace,
  sessions,
  snapshots,
  connectionStatus,
  isLiveMode = false,
  isBusy = false,
  inspectedSnapshotPayload = null,
  onClose,
  onConfirmCapture,
  onConfirmRestoreSnapshot,
  onConfirmRestoreSession,
  onSwitchModal,
}: ActionModalsProps) {
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const previousActiveElementRef = useRef<HTMLElement | null>(null);
  const isBusyRef = useRef(isBusy);
  const onCloseRef = useRef(onClose);
  const titleId = useId();
  const modalIdentity = modalState ? modalState.type : null;

  useEffect(() => {
    isBusyRef.current = isBusy;
    onCloseRef.current = onClose;
  }, [isBusy, onClose]);

  useEffect(() => {
    if (!modalIdentity) {
      return;
    }

    previousActiveElementRef.current =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;

    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";

    const container = dialogRef.current;
    if (container) {
      const focusables = getFocusableElements(container);
      if (focusables.length > 0) {
        focusables[0].focus();
      } else {
        container.focus();
      }
    }

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        if (!isBusyRef.current) {
          event.preventDefault();
          onCloseRef.current();
        }
        return;
      }

      if (event.key === "Tab" && dialogRef.current) {
        const focusables = getFocusableElements(dialogRef.current);
        if (focusables.length === 0) {
          event.preventDefault();
          return;
        }
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        if (event.shiftKey && document.activeElement === first) {
          event.preventDefault();
          last.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault();
          first.focus();
        }
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener("keydown", handleKeyDown);
      previousActiveElementRef.current?.focus();
    };
  }, [modalIdentity]);

  if (!modalState) {
    return null;
  }

  const sessionsById = new Map(sessions.map((item) => [item.id, item]));
  const snapshotsById = new Map(snapshots.map((item) => [item.id, item]));

  let dialogTitle = "RELAY Action";
  if (modalState.type === "capture") {
    dialogTitle = "Capture Workspace State";
  } else if (modalState.type === "restore-snapshot") {
    dialogTitle = isLiveMode
      ? "Restore Checkpoint via Chrome Extension"
      : "Confirm Snapshot Restoration (Demo)";
  } else if (modalState.type === "restore-session") {
    dialogTitle = "Confirm Session Recovery";
  } else if (modalState.type === "inspect-snapshot") {
    dialogTitle = "Snapshot Inspection";
  } else if (modalState.type === "inspect-session") {
    dialogTitle = "Session Inspection";
  } else if (modalState.type === "help") {
    dialogTitle = "RELAY Continuity Guide";
  }

  const renderContent = () => {
    switch (modalState.type) {
      case "capture": {
        const workspaceSessions = sessions.filter(
          (item) => item.workspaceId === activeWorkspace.id,
        );
        return (
          <CaptureFormBody
            key={`${activeWorkspace.id}-${modalState.sessionId ?? "default"}`}
            activeWorkspace={activeWorkspace}
            sessions={workspaceSessions}
            initialSessionId={modalState.sessionId}
            connectionStatus={connectionStatus}
            isBusy={isBusy}
            onCancel={onClose}
            onConfirmCapture={onConfirmCapture}
          />
        );
      }

      case "restore-snapshot": {
        const snapshot = snapshotsById.get(modalState.snapshotId);
        if (!snapshot) {
          return (
            <div className="space-y-4">
              <EmptyState
                compact
                title="Snapshot unavailable"
                description="The selected snapshot could not be found in the current demo dataset."
              />
              <div className="flex justify-end">
                <button
                  type="button"
                  onClick={onClose}
                  className="inline-flex min-h-11 items-center rounded-lg border border-border-strong bg-surface px-4 text-sm font-medium text-foreground hover:bg-surface-hover lg:min-h-9"
                >
                  Close
                </button>
              </div>
            </div>
          );
        }

        const linkedSession = sessionsById.get(snapshot.sessionId);

        return (
          <div className="space-y-4">
            <div className="rounded-xl border border-border bg-background-secondary/70 p-4 space-y-3">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
                  <h3 className="text-sm font-semibold text-foreground">
                    {snapshot.name}
                  </h3>
                  <p className="mt-0.5 text-xs text-muted">
                    Session: {linkedSession?.name ?? snapshot.sessionId}
                  </p>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  <StatusBadge status={snapshot.status} size="sm" />
                  <StatusBadge status={snapshot.syncStatus} size="sm" />
                </div>
              </div>

              <dl className="grid grid-cols-2 gap-2 border-t border-divider pt-3 text-xs">
                <div>
                  <dt className="text-muted">Captured</dt>
                  <dd className="mt-0.5 font-mono text-foreground">
                    {formatTimestamp(snapshot.createdAt)}
                  </dd>
                </div>
                <div>
                  <dt className="text-muted">Scope</dt>
                  <dd className="mt-0.5 font-mono text-foreground">
                    {snapshot.tabCount} tabs · {formatBytes(snapshot.sizeBytes)}
                  </dd>
                </div>
              </dl>
            </div>

            {isLiveMode ? (
              <div className="flex items-start gap-2.5 rounded-lg border border-accent/30 bg-accent/10 p-3 text-xs leading-relaxed text-foreground-secondary">
                <AlertTriangle
                  size={16}
                  strokeWidth={2}
                  aria-hidden="true"
                  className="mt-0.5 shrink-0 text-accent"
                />
                <div className="space-y-1.5">
                  <p className="font-semibold text-foreground">
                    Browser tab restoration runs in the RELAY Chrome Extension
                  </p>
                  <p>
                    Web dashboard pages cannot open Chrome windows or tabs directly. Your
                    checkpoint is verified in cloud storage and ready to restore from your
                    browser toolbar:
                  </p>
                  <ol className="list-decimal pl-4 space-y-0.5 text-foreground-secondary">
                    <li>Click the <strong>RELAY</strong> extension icon in Chrome.</li>
                    <li>
                      Open <strong>Connected Devices → Download &amp; Preview Remote</strong> (or{" "}
                      <strong>Session Restoration</strong> if captured locally).
                    </li>
                    <li>
                      Select <strong>{snapshot.name}</strong> and click{" "}
                      <strong>Confirm &amp; Restore Tabs</strong>.
                    </li>
                  </ol>
                </div>
              </div>
            ) : (
              <div className="flex items-start gap-2.5 rounded-lg border border-warning/30 bg-warning/10 p-3 text-xs leading-relaxed text-foreground-secondary">
                <AlertTriangle
                  size={16}
                  strokeWidth={2}
                  aria-hidden="true"
                  className="mt-0.5 shrink-0 text-warning"
                />
                <p>
                  Demo simulation only: confirming updates the linked session state in local
                  in-memory demo storage to match this checkpoint without opening Chrome tabs.
                  Simulated edits newer than{" "}
                  <span className="font-mono">{formatTimestamp(snapshot.createdAt)}</span>{" "}
                  will be replaced.
                </p>
              </div>
            )}

            <div className="flex flex-col-reverse gap-2 border-t border-divider pt-4 sm:flex-row sm:justify-end">
              {isLiveMode ? (
                <>
                  <button
                    type="button"
                    onClick={onClose}
                    className="inline-flex min-h-11 items-center justify-center rounded-lg border border-border-strong bg-surface px-4 text-sm font-medium text-foreground hover:bg-surface-hover lg:min-h-9"
                  >
                    Dismiss
                  </button>
                  <button
                    type="button"
                    onClick={() => onConfirmRestoreSnapshot(snapshot.id)}
                    className="inline-flex min-h-11 items-center justify-center gap-2 rounded-lg bg-accent-solid px-4 text-sm font-medium text-accent-foreground transition-colors hover:bg-accent-hover lg:min-h-9"
                  >
                    <RotateCcw size={15} strokeWidth={1.9} aria-hidden="true" />
                    <span>Pin Instructions in Time Travel</span>
                  </button>
                </>
              ) : (
                <>
                  <button
                    type="button"
                    onClick={onClose}
                    disabled={isBusy}
                    className="inline-flex min-h-11 items-center justify-center rounded-lg border border-border-strong bg-surface px-4 text-sm font-medium text-foreground hover:bg-surface-hover disabled:opacity-50 lg:min-h-9"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    onClick={() => onConfirmRestoreSnapshot(snapshot.id)}
                    disabled={isBusy}
                    aria-busy={isBusy}
                    className="inline-flex min-h-11 items-center justify-center gap-2 rounded-lg bg-accent-solid px-4 text-sm font-medium text-accent-foreground transition-colors hover:bg-accent-hover disabled:opacity-50 lg:min-h-9"
                  >
                    {isBusy ? (
                      <Loader2 size={15} className="animate-spin motion-reduce:animate-none" aria-hidden="true" />
                    ) : (
                      <RotateCcw size={15} strokeWidth={1.9} aria-hidden="true" />
                    )}
                    <span>{isBusy ? "Restoring..." : "Confirm Demo Restore"}</span>
                  </button>
                </>
              )}
            </div>
          </div>
        );
      }

      case "restore-session": {
        const session = sessionsById.get(modalState.sessionId);
        if (!session) {
          return (
            <div className="space-y-4">
              <EmptyState
                compact
                title="Session unavailable"
                description="The requested session could not be found in this workspace."
              />
              <div className="flex justify-end">
                <button
                  type="button"
                  onClick={onClose}
                  className="inline-flex min-h-11 items-center rounded-lg border border-border-strong bg-surface px-4 text-sm font-medium text-foreground hover:bg-surface-hover lg:min-h-9"
                >
                  Close
                </button>
              </div>
            </div>
          );
        }

        const resolvedSnapshot = modalState.snapshotId
          ? snapshotsById.get(modalState.snapshotId)
          : session.latestSnapshotId
            ? snapshotsById.get(session.latestSnapshotId)
            : undefined;

        return (
          <div className="space-y-4">
            <div className="rounded-xl border border-border bg-background-secondary/70 p-4 space-y-2.5">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
                  <h3 className="text-sm font-semibold text-foreground">
                    {session.name}
                  </h3>
                  <p className="mt-0.5 text-xs text-muted">
                    {session.applicationLabel} ·{" "}
                    <span className="font-mono">{session.domainLabel}</span>
                  </p>
                </div>
                <StatusBadge status={session.status} size="sm" />
              </div>

              {session.interruptionReason ? (
                <p className="rounded-md border border-error/25 bg-error/10 px-2.5 py-1.5 text-xs text-error">
                  {session.interruptionReason}
                </p>
              ) : null}

              <div className="border-t border-divider pt-2.5 text-xs">
                {resolvedSnapshot ? (
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <p className="text-muted">Restore point</p>
                      <p className="font-medium text-foreground">
                        {resolvedSnapshot.name}
                      </p>
                    </div>
                    <span className="font-mono text-muted">
                      {formatTimestamp(resolvedSnapshot.createdAt)}
                    </span>
                  </div>
                ) : (
                  <p className="text-warning">
                    No linked snapshot is available for this session yet.
                  </p>
                )}
              </div>
            </div>

            <p className="text-xs leading-relaxed text-muted">
              Confirming will mark the session active and append a simulated recovery
              checkpoint to your timeline.
            </p>

            <div className="flex flex-col-reverse gap-2 border-t border-divider pt-4 sm:flex-row sm:justify-end">
              <button
                type="button"
                onClick={onClose}
                disabled={isBusy}
                className="inline-flex min-h-11 items-center justify-center rounded-lg border border-border-strong bg-surface px-4 text-sm font-medium text-foreground hover:bg-surface-hover disabled:opacity-50 lg:min-h-9"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() =>
                  onConfirmRestoreSession(session.id, resolvedSnapshot?.id)
                }
                disabled={isBusy || !resolvedSnapshot}
                aria-busy={isBusy}
                className="inline-flex min-h-11 items-center justify-center gap-2 rounded-lg bg-accent-solid px-4 text-sm font-medium text-accent-foreground transition-colors hover:bg-accent-hover disabled:cursor-not-allowed disabled:opacity-50 lg:min-h-9"
              >
                {isBusy ? (
                  <Loader2 size={15} className="animate-spin motion-reduce:animate-none" aria-hidden="true" />
                ) : (
                  <ShieldCheck size={15} strokeWidth={1.9} aria-hidden="true" />
                )}
                <span>{isBusy ? "Recovering..." : "Recover Session"}</span>
              </button>
            </div>
          </div>
        );
      }

      case "inspect-snapshot": {
        const snapshot = snapshotsById.get(modalState.snapshotId);
        if (!snapshot) {
          return (
            <EmptyState
              compact
              title="Snapshot not found"
              description="This snapshot is no longer present in the current demo state."
            />
          );
        }

        const session = sessionsById.get(snapshot.sessionId);

        return (
          <div className="space-y-4">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div>
                <h3 className="text-sm font-semibold text-foreground">
                  {snapshot.name}
                </h3>
                <p className="mt-1 text-xs leading-relaxed text-muted">
                  {snapshot.description}
                </p>
              </div>
              <div className="flex flex-wrap gap-1.5">
                <StatusBadge status={snapshot.status} size="sm" />
                <StatusBadge status={snapshot.syncStatus} size="sm" />
              </div>
            </div>

            <dl className="grid grid-cols-1 gap-3 rounded-xl border border-border bg-background-secondary/60 p-3.5 text-xs sm:grid-cols-2">
              <div className="flex items-start gap-2">
                <Laptop size={14} className="mt-0.5 shrink-0 text-muted" aria-hidden="true" />
                <div>
                  <dt className="text-muted">Device &amp; Browser</dt>
                  <dd className="font-medium text-foreground">
                    {snapshot.deviceLabel} · {snapshot.browserLabel}
                  </dd>
                </div>
              </div>
              <div className="flex items-start gap-2">
                <Clock size={14} className="mt-0.5 shrink-0 text-muted" aria-hidden="true" />
                <div>
                  <dt className="text-muted">Captured At</dt>
                  <dd className="font-mono text-foreground">
                    {formatTimestamp(snapshot.createdAt)}
                  </dd>
                </div>
              </div>
              <div className="flex items-start gap-2">
                <HardDrive size={14} className="mt-0.5 shrink-0 text-muted" aria-hidden="true" />
                <div>
                  <dt className="text-muted">Payload &amp; Checksum</dt>
                  <dd className="font-mono text-foreground">
                    {formatBytes(snapshot.sizeBytes)} · {snapshot.checksum}
                  </dd>
                </div>
              </div>
              <div className="flex items-start gap-2">
                <FileText size={14} className="mt-0.5 shrink-0 text-muted" aria-hidden="true" />
                <div>
                  <dt className="text-muted">Session Context</dt>
                  <dd className="font-medium text-foreground">
                    {session?.name ?? snapshot.sessionId} ({snapshot.formDraftCount}{" "}
                    drafts)
                  </dd>
                </div>
              </div>
            </dl>

            <div>
              <p className="mb-2 text-xs font-medium text-foreground-secondary">
                Preserved routes ({snapshot.tabCount} total tabs,{" "}
                {snapshot.scrollPositionSaved ? "scroll saved" : "scroll omitted"})
              </p>
              {isLiveMode ? (
                inspectedSnapshotPayload?.snapshotId === snapshot.id ? (
                  inspectedSnapshotPayload.loading ? (
                    <div className="flex items-center gap-2 rounded-lg border border-divider bg-background-secondary/40 p-3 text-xs text-muted">
                      <Loader2 size={14} className="animate-spin motion-reduce:animate-none" aria-hidden="true" />
                      <span>Loading preserved tabs from encrypted storage…</span>
                    </div>
                  ) : inspectedSnapshotPayload.error ? (
                    <div className="rounded-lg border border-error/30 bg-error/10 p-3 text-xs text-error">
                      {inspectedSnapshotPayload.error}
                    </div>
                  ) : inspectedSnapshotPayload.tabs.length > 0 ? (
                    <ul className="max-h-60 space-y-2 overflow-y-auto rounded-lg border border-divider bg-background-secondary/40 p-2.5">
                      {inspectedSnapshotPayload.tabs.map((tab, idx) => (
                        <li
                          key={`${tab.url}-${idx}`}
                          className="rounded border border-divider/60 bg-surface/70 px-2.5 py-2 text-xs"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="truncate font-medium text-foreground">
                              {tab.title}
                            </span>
                            <span className="flex shrink-0 items-center gap-1">
                              {tab.active ? (
                                <span className="rounded bg-accent-solid/15 px-1.5 py-0.5 text-[10px] font-medium text-accent">
                                  Active
                                </span>
                              ) : null}
                              {tab.pinned ? (
                                <span className="rounded bg-warning/15 px-1.5 py-0.5 text-[10px] font-medium text-warning">
                                  Pinned
                                </span>
                              ) : null}
                              {tab.redacted ? (
                                <span className="inline-flex items-center gap-0.5 rounded bg-success/15 px-1.5 py-0.5 text-[10px] font-medium text-success">
                                  <ShieldCheck size={10} aria-hidden="true" />
                                  Redacted
                                </span>
                              ) : null}
                            </span>
                          </div>
                          <p className="mt-0.5 truncate font-mono text-[11px] text-muted">
                            {tab.url}
                          </p>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="rounded-lg border border-divider bg-background-secondary/40 p-3 text-xs text-muted">
                      No tab URLs were recorded in this snapshot payload.
                    </p>
                  )
                ) : (
                  <div className="flex items-center gap-2 rounded-lg border border-divider bg-background-secondary/40 p-3 text-xs text-muted">
                    <Loader2 size={14} className="animate-spin motion-reduce:animate-none" aria-hidden="true" />
                    <span>Loading preserved tabs…</span>
                  </div>
                )
              ) : (
                <ul className="space-y-1.5 rounded-lg border border-divider bg-background-secondary/40 p-2.5">
                  {snapshot.preservedTabs.map((tabPath) => (
                    <li
                      key={tabPath}
                      className="truncate font-mono text-xs text-foreground-secondary"
                    >
                      {tabPath}
                    </li>
                  ))}
                </ul>
              )}
            </div>

            <div className="flex flex-col-reverse gap-2 border-t border-divider pt-4 sm:flex-row sm:justify-end">
              <button
                type="button"
                onClick={onClose}
                className="inline-flex min-h-11 items-center justify-center rounded-lg border border-border-strong bg-surface px-4 text-sm font-medium text-foreground hover:bg-surface-hover lg:min-h-9"
              >
                Close
              </button>
              {snapshot.status !== "expired" && onSwitchModal ? (
                <button
                  type="button"
                  onClick={() =>
                    onSwitchModal({
                      type: "restore-snapshot",
                      snapshotId: snapshot.id,
                    })
                  }
                  className="inline-flex min-h-11 items-center justify-center gap-2 rounded-lg bg-accent-solid px-4 text-sm font-medium text-accent-foreground hover:bg-accent-hover lg:min-h-9"
                >
                  <RotateCcw size={15} strokeWidth={1.9} aria-hidden="true" />
                  <span>Restore Snapshot</span>
                </button>
              ) : null}
            </div>
          </div>
        );
      }

      case "inspect-session": {
        const session = sessionsById.get(modalState.sessionId);
        if (!session) {
          return (
            <EmptyState
              compact
              title="Session not found"
              description="The selected session could not be located."
            />
          );
        }

        const sessionSnapshots = snapshots.filter(
          (item) => item.sessionId === session.id,
        );

        return (
          <div className="space-y-4">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div>
                <h3 className="text-sm font-semibold text-foreground">
                  {session.name}
                </h3>
                <p className="mt-0.5 text-xs text-muted">
                  {session.applicationLabel} ·{" "}
                  <span className="font-mono">{session.domainLabel}</span>
                </p>
              </div>
              <StatusBadge status={session.status} size="sm" />
            </div>

            {session.interruptionReason ? (
              <div className="rounded-lg border border-error/25 bg-error/10 p-3 text-xs text-error">
                {session.interruptionReason}
              </div>
            ) : null}

            <dl className="grid grid-cols-2 gap-3 rounded-xl border border-border bg-background-secondary/60 p-3.5 text-xs">
              <div>
                <dt className="text-muted">Device &amp; Browser</dt>
                <dd className="mt-0.5 font-medium text-foreground">
                  {session.deviceLabel} · {session.browserLabel}
                </dd>
              </div>
              <div>
                <dt className="text-muted">Readiness</dt>
                <dd className="mt-0.5 font-mono text-foreground">
                  {session.recoveryReadinessPercent}% ({session.tabCount} tabs,{" "}
                  {session.formDraftCount} drafts)
                </dd>
              </div>
              <div>
                <dt className="text-muted">Last Activity</dt>
                <dd className="mt-0.5 font-mono text-foreground">
                  {formatTimestamp(session.lastActivityAt)}
                </dd>
              </div>
              <div>
                <dt className="text-muted">Last Captured</dt>
                <dd className="mt-0.5 font-mono text-foreground">
                  {session.capturedAt
                    ? formatTimestamp(session.capturedAt)
                    : "Not yet captured"}
                </dd>
              </div>
            </dl>

            <div>
              <p className="mb-2 text-xs font-medium text-foreground-secondary">
                Associated snapshots ({sessionSnapshots.length})
              </p>
              {sessionSnapshots.length === 0 ? (
                <EmptyState
                  compact
                  title="No snapshots recorded"
                  description="Capture this session to create a restore point."
                />
              ) : (
                <ul className="space-y-1.5">
                  {sessionSnapshots.map((item) => (
                    <li
                      key={item.id}
                      className="flex items-center justify-between gap-2 rounded-lg border border-divider bg-background-secondary/40 px-3 py-2 text-xs"
                    >
                      <div className="min-w-0">
                        <p className="truncate font-medium text-foreground">
                          {item.name}
                        </p>
                        <p className="font-mono text-[11px] text-muted">
                          {formatTimestamp(item.createdAt)}
                        </p>
                      </div>
                      <StatusBadge status={item.syncStatus} size="sm" />
                    </li>
                  ))}
                </ul>
              )}
            </div>

            <div className="flex flex-col-reverse gap-2 border-t border-divider pt-4 sm:flex-row sm:justify-end">
              <button
                type="button"
                onClick={onClose}
                className="inline-flex min-h-11 items-center justify-center rounded-lg border border-border-strong bg-surface px-4 text-sm font-medium text-foreground hover:bg-surface-hover lg:min-h-9"
              >
                Close
              </button>
              {onSwitchModal ? (
                <button
                  type="button"
                  onClick={() =>
                    onSwitchModal({ type: "capture", sessionId: session.id })
                  }
                  className="inline-flex min-h-11 items-center justify-center gap-2 rounded-lg border border-border-strong bg-surface px-4 text-sm font-medium text-foreground hover:bg-surface-hover lg:min-h-9"
                >
                  <Camera size={15} strokeWidth={1.8} aria-hidden="true" />
                  <span>Capture</span>
                </button>
              ) : null}
              {session.isRecoverable && session.latestSnapshotId && onSwitchModal ? (
                <button
                  type="button"
                  onClick={() =>
                    onSwitchModal({
                      type: "restore-session",
                      sessionId: session.id,
                      snapshotId: session.latestSnapshotId,
                    })
                  }
                  className="inline-flex min-h-11 items-center justify-center gap-2 rounded-lg bg-accent-solid px-4 text-sm font-medium text-accent-foreground hover:bg-accent-hover lg:min-h-9"
                >
                  <RotateCcw size={15} strokeWidth={1.9} aria-hidden="true" />
                  <span>Recover Session</span>
                </button>
              ) : null}
            </div>
          </div>
        );
      }

      case "help":
        return (
          <div className="space-y-4">
            <DemoNotice />

            <div className="grid gap-3 text-xs leading-relaxed text-foreground-secondary sm:grid-cols-3">
              <div className="rounded-xl border border-border bg-background-secondary/60 p-3">
                <p className="font-semibold text-foreground">1. Continuity</p>
                <p className="mt-1 text-muted">
                  Captures active tab paths, scroll offsets, and form drafts across
                  workstations.
                </p>
              </div>
              <div className="rounded-xl border border-border bg-background-secondary/60 p-3">
                <p className="font-semibold text-foreground">2. Synchronization</p>
                <p className="mt-1 text-muted">
                  Monitors synced, pending, and failed deltas; toggle offline mode in
                  the header to simulate queued capture.
                </p>
              </div>
              <div className="rounded-xl border border-border bg-background-secondary/60 p-3">
                <p className="font-semibold text-foreground">3. Recovery</p>
                <p className="mt-1 text-muted">
                  Inspect any snapshot or interrupted session and restore cleanly
                  through confirmation dialogs.
                </p>
              </div>
            </div>

            <div className="flex justify-end border-t border-divider pt-4">
              <button
                type="button"
                onClick={onClose}
                className="inline-flex min-h-11 items-center justify-center rounded-lg bg-accent-solid px-4 text-sm font-medium text-accent-foreground hover:bg-accent-hover lg:min-h-9"
              >
                Got it
              </button>
            </div>
          </div>
        );
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <div
        aria-hidden="true"
        onClick={() => {
          if (!isBusy) {
            onClose();
          }
        }}
        className="fixed inset-0 bg-overlay transition-opacity duration-200 motion-reduce:transition-none"
      />
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        className="relative z-10 max-h-[90dvh] w-full max-w-lg overflow-y-auto rounded-2xl border border-border bg-surface-elevated p-5 shadow-elevated md:p-6"
      >
        <div className="mb-4 flex items-center justify-between gap-3 border-b border-divider pb-3">
          <h2 id={titleId} className="text-base font-semibold text-foreground">
            {dialogTitle}
          </h2>
          <button
            type="button"
            onClick={onClose}
            disabled={isBusy}
            aria-label="Close dialog"
            className="inline-flex h-10 w-10 items-center justify-center rounded-lg text-muted transition-colors hover:bg-surface-hover hover:text-foreground disabled:opacity-50"
          >
            <X size={18} strokeWidth={1.8} aria-hidden="true" />
          </button>
        </div>

        {renderContent()}
      </div>
    </div>
  );
}
