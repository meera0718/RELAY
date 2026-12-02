import type { ReactNode } from "react";
import type { LucideIcon } from "lucide-react";
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  Clock,
  Info,
  Layers,
  PauseCircle,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  Wifi,
  WifiOff,
  XCircle,
} from "lucide-react";
import type { StatusBadgeValue } from "./types";

interface StatusVisualConfig {
  label: string;
  toneClasses: string;
  Icon: LucideIcon;
  animateSpin?: boolean;
}

const STATUS_VISUALS: Record<StatusBadgeValue, StatusVisualConfig> = {
  synced: {
    label: "Synced",
    toneClasses: "text-success bg-success/10 border-success/30",
    Icon: CheckCircle2,
  },
  pending: {
    label: "Pending",
    toneClasses: "text-warning bg-warning/10 border-warning/30",
    Icon: Clock,
  },
  syncing: {
    label: "Syncing",
    toneClasses: "text-info bg-info/10 border-info/30",
    Icon: RefreshCw,
    animateSpin: true,
  },
  failed: {
    label: "Failed",
    toneClasses: "text-error bg-error/10 border-error/30",
    Icon: XCircle,
  },
  active: {
    label: "Active",
    toneClasses: "text-success bg-success/10 border-success/30",
    Icon: Activity,
  },
  idle: {
    label: "Idle",
    toneClasses: "text-muted bg-background-secondary border-border",
    Icon: PauseCircle,
  },
  interrupted: {
    label: "Interrupted",
    toneClasses: "text-error bg-error/10 border-error/30",
    Icon: AlertTriangle,
  },
  recoverable: {
    label: "Recoverable",
    toneClasses: "text-warning bg-warning/10 border-warning/30",
    Icon: RotateCcw,
  },
  restored: {
    label: "Restored",
    toneClasses: "text-accent bg-accent/10 border-accent/30",
    Icon: ShieldCheck,
  },
  available: {
    label: "Available",
    toneClasses: "text-success bg-success/10 border-success/30",
    Icon: CheckCircle2,
  },
  restoring: {
    label: "Restoring",
    toneClasses: "text-accent bg-accent/10 border-accent/30",
    Icon: RefreshCw,
    animateSpin: true,
  },
  expired: {
    label: "Expired",
    toneClasses: "text-muted bg-background-secondary border-border",
    Icon: Clock,
  },
  online: {
    label: "Online",
    toneClasses: "text-success bg-success/10 border-success/30",
    Icon: Wifi,
  },
  offline: {
    label: "Offline",
    toneClasses: "text-warning bg-warning/10 border-warning/30",
    Icon: WifiOff,
  },
  critical: {
    label: "Critical",
    toneClasses: "text-error bg-error/10 border-error/30",
    Icon: AlertTriangle,
  },
  warning: {
    label: "Attention",
    toneClasses: "text-warning bg-warning/10 border-warning/30",
    Icon: AlertTriangle,
  },
  healthy: {
    label: "Healthy",
    toneClasses: "text-success bg-success/10 border-success/30",
    Icon: ShieldCheck,
  },
  informational: {
    label: "Info",
    toneClasses: "text-info bg-info/10 border-info/30",
    Icon: Info,
  },
};

export interface StatusBadgeProps {
  status: StatusBadgeValue;
  label?: string;
  showIcon?: boolean;
  size?: "sm" | "md";
  className?: string;
}

export function StatusBadge({
  status,
  label,
  showIcon = true,
  size = "md",
  className = "",
}: StatusBadgeProps) {
  const config = STATUS_VISUALS[status];
  const Icon = config.Icon;
  const sizeClasses =
    size === "sm" ? "px-2 py-0.5 text-[11px] gap-1" : "px-2.5 py-0.5 text-xs gap-1.5";
  const iconSize = size === "sm" ? 12 : 13;

  return (
    <span
      className={`inline-flex items-center whitespace-nowrap rounded-full border font-medium leading-tight ${sizeClasses} ${config.toneClasses} ${className}`.trim()}
    >
      {showIcon ? (
        <Icon
          size={iconSize}
          strokeWidth={2}
          aria-hidden="true"
          className={
            config.animateSpin ? "animate-spin motion-reduce:animate-none" : undefined
          }
        />
      ) : null}
      <span>{label ?? config.label}</span>
    </span>
  );
}

export interface EmptyStateProps {
  title: string;
  description: string;
  icon?: ReactNode;
  action?: ReactNode;
  compact?: boolean;
  className?: string;
}

export function EmptyState({
  title,
  description,
  icon,
  action,
  compact = false,
  className = "",
}: EmptyStateProps) {
  const spacingClasses = compact ? "px-4 py-6" : "px-6 py-10";

  return (
    <div
      role="status"
      aria-live="polite"
      className={`flex flex-col items-center justify-center rounded-xl border border-dashed border-border bg-background-secondary/60 text-center ${spacingClasses} ${className}`.trim()}
    >
      <div className="mb-3 flex h-11 w-11 items-center justify-center rounded-lg border border-border bg-surface text-muted">
        {icon ?? <Layers size={20} strokeWidth={1.75} aria-hidden="true" />}
      </div>
      <h3 className="text-sm font-semibold text-foreground">{title}</h3>
      <p className="mt-1 max-w-md text-xs leading-relaxed text-muted sm:text-sm">
        {description}
      </p>
      {action ? <div className="mt-4">{action}</div> : null}
    </div>
  );
}

export interface PanelSkeletonProps {
  rows?: number;
  compact?: boolean;
  label?: string;
  className?: string;
}

export function PanelSkeleton({
  rows = 3,
  compact = false,
  label = "Loading workspace telemetry",
  className = "",
}: PanelSkeletonProps) {
  const rowCount = Math.max(1, rows);
  const paddingClasses = compact ? "p-4 space-y-3" : "p-5 space-y-4";

  return (
    <div
      role="status"
      aria-busy="true"
      aria-label={label}
      className={`rounded-xl border border-border bg-surface shadow-card ${paddingClasses} ${className}`.trim()}
    >
      <span className="sr-only">{label}</span>
      <div className="flex items-center justify-between gap-4">
        <div className="h-4 w-36 rounded-md bg-surface-hover animate-pulse motion-reduce:animate-none" />
        <div className="h-5 w-20 rounded-full bg-surface-hover animate-pulse motion-reduce:animate-none" />
      </div>
      <div className="space-y-2.5">
        {Array.from({ length: rowCount }, (_, index) => (
          <div
            key={index}
            className="flex items-center justify-between gap-3 rounded-lg border border-divider bg-background-secondary/50 p-3"
          >
            <div className="flex-1 space-y-2">
              <div className="h-3.5 w-2/3 rounded bg-surface-hover animate-pulse motion-reduce:animate-none" />
              <div className="h-3 w-1/2 rounded bg-surface-hover animate-pulse motion-reduce:animate-none" />
            </div>
            <div className="h-6 w-16 rounded-md bg-surface-hover animate-pulse motion-reduce:animate-none" />
          </div>
        ))}
      </div>
    </div>
  );
}

export interface DemoNoticeProps {
  compact?: boolean;
  title?: string;
  description?: string;
  className?: string;
}

export function DemoNotice({
  compact = false,
  title = "Local Demo Simulation",
  description = "Synthetic data is active in memory. Cloud sync, IndexedDB storage, and live browser tab recovery are not connected yet.",
  className = "",
}: DemoNoticeProps) {
  if (compact) {
    return (
      <div
        role="note"
        aria-label={title}
        className={`inline-flex items-center gap-1.5 rounded-full border border-info/25 bg-info/10 px-2.5 py-1 text-xs font-medium text-foreground-secondary ${className}`.trim()}
      >
        <Info size={13} strokeWidth={2} aria-hidden="true" className="shrink-0 text-info" />
        <span>{title}</span>
      </div>
    );
  }

  return (
    <div
      role="note"
      aria-label={title}
      className={`flex items-start gap-3 rounded-xl border border-info/25 bg-info/10 px-4 py-3 text-xs leading-relaxed text-foreground-secondary ${className}`.trim()}
    >
      <Info
        size={16}
        strokeWidth={2}
        aria-hidden="true"
        className="mt-0.5 shrink-0 text-info"
      />
      <div>
        <p className="font-semibold text-foreground">{title}</p>
        <p className="mt-0.5 text-muted">{description}</p>
      </div>
    </div>
  );
}
