import { ArrowRight, Camera, Clock, Monitor, Loader2 } from "lucide-react";
import { DemoNotice, StatusBadge } from "./StatusPrimitives";
import { resolveHeroPresentation } from "@/lib/extensionBridge";
import type { ConnectionStatus, DashboardMetrics, Workspace } from "./types";

function formatUtcTimestamp(isoString: string | null): string | null {
  if (!isoString) {
    return null;
  }
  const parsed = new Date(isoString);
  if (Number.isNaN(parsed.getTime())) {
    return null;
  }
  const months = [
    "Jan",
    "Feb",
    "Mar",
    "Apr",
    "May",
    "Jun",
    "Jul",
    "Aug",
    "Sep",
    "Oct",
    "Nov",
    "Dec",
  ];
  const month = months[parsed.getUTCMonth()];
  const day = parsed.getUTCDate();
  const time = parsed.toISOString().slice(11, 16);
  return `${month} ${day}, ${time} UTC`;
}

export interface HeroSectionProps {
  workspace: Workspace;
  metrics: DashboardMetrics;
  connectionStatus: ConnectionStatus;
  lastSyncAt: string | null;
  extensionLastSyncAt?: string | null;
  networkStatusLabel?: string;
  isLiveMode?: boolean;
  isCapturing?: boolean;
  onCaptureState: () => void;
  onNavigateSessions: () => void;
}

export function HeroSection({
  workspace,
  metrics,
  connectionStatus,
  lastSyncAt,
  extensionLastSyncAt = null,
  networkStatusLabel,
  isLiveMode = false,
  isCapturing = false,
  onCaptureState,
  onNavigateSessions,
}: HeroSectionProps) {
  const presentation = resolveHeroPresentation({
    isLiveMode,
    workspaceName: workspace.name,
    connectionStatus,
    networkStatusLabel,
    demoLastSyncAt: lastSyncAt,
    liveLastRefreshedAt: lastSyncAt,
    extensionLastSyncAt,
  });
  const formattedSync = formatUtcTimestamp(presentation.effectiveSyncAt);

  const continuitySummary =
    connectionStatus === "offline"
      ? presentation.offlineSummary
      : metrics.interruptedSessionsCount > 0
        ? `${metrics.activeSessionsCount} active session(s) running in ${workspace.name}; ${metrics.interruptedSessionsCount} interrupted session(s) are ready for recovery.`
        : `${metrics.activeSessionsCount} active session(s) protected across ${metrics.savedSnapshotsCount} saved snapshot(s) in ${workspace.name}.`;

  return (
    <section
      aria-labelledby="overview-hero-heading"
      className="rounded-xl border border-border bg-surface p-5 shadow-card md:p-6"
    >
      <div className="flex flex-col gap-5 lg:flex-row lg:items-center lg:justify-between">
        <div className="min-w-0 space-y-2.5">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs font-medium text-accent">
              Welcome back.
            </span>
            <span aria-hidden="true" className="text-border-strong">
              /
            </span>
            <span className="font-mono text-xs text-muted">
              {workspace.name} · {workspace.environment}
            </span>
            <StatusBadge
              status={connectionStatus}
              label={presentation.statusLabel}
              size="sm"
            />
            {presentation.showDemoNotice ? <DemoNotice compact /> : null}
          </div>

          <h1
            id="overview-hero-heading"
            className="text-xl font-semibold tracking-tight text-foreground sm:text-2xl"
          >
            Your workspace, exactly where you left it.
          </h1>

          <p className="max-w-[68ch] text-sm leading-relaxed text-foreground-secondary">
            {continuitySummary}
          </p>

          {formattedSync ? (
            <div className="flex items-center gap-1.5 pt-0.5 text-xs text-muted">
              <Clock size={13} strokeWidth={1.9} aria-hidden="true" />
              <span>
                {presentation.syncTimePrefix}{" "}
                <span className="font-mono tabular-nums text-foreground-secondary">
                  {formattedSync}
                </span>
              </span>
            </div>
          ) : null}
        </div>

        <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center lg:shrink-0">
          <button
            type="button"
            onClick={onCaptureState}
            disabled={isCapturing}
            aria-busy={isCapturing}
            className="inline-flex min-h-11 items-center justify-center gap-2 rounded-lg bg-accent-solid px-4 py-2 text-sm font-medium text-accent-foreground transition-colors hover:bg-accent-hover disabled:cursor-not-allowed disabled:opacity-60 lg:min-h-10"
          >
            {isCapturing ? (
              <Loader2
                size={16}
                aria-hidden="true"
                className="animate-spin motion-reduce:animate-none"
              />
            ) : (
              <Camera size={16} strokeWidth={1.9} aria-hidden="true" />
            )}
            <span>
              {isCapturing ? "Capturing..." : "Capture Current State"}
            </span>
          </button>

          <button
            type="button"
            onClick={onNavigateSessions}
            className="inline-flex min-h-11 items-center justify-center gap-2 rounded-lg border border-border-strong bg-background-secondary px-4 py-2 text-sm font-medium text-foreground transition-colors hover:bg-surface-hover lg:min-h-10"
          >
            <Monitor size={16} strokeWidth={1.8} aria-hidden="true" />
            <span>View Sessions</span>
            <ArrowRight size={14} strokeWidth={1.9} aria-hidden="true" />
          </button>
        </div>
      </div>
    </section>
  );
}
