import type { LucideIcon } from "lucide-react";
import {
  ArrowRight,
  Camera,
  FolderKanban,
  History,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  Wifi,
} from "lucide-react";
import { EmptyState, StatusBadge } from "./StatusPrimitives";
import type { ActivityEventCategory, Session, SyncActivity } from "./types";

const CATEGORY_VISUALS: Record<
  ActivityEventCategory,
  { label: string; Icon: LucideIcon; nodeClass: string }
> = {
  capture: {
    label: "Capture",
    Icon: Camera,
    nodeClass: "border-accent/35 bg-accent/12 text-accent",
  },
  restore: {
    label: "Restore",
    Icon: RotateCcw,
    nodeClass:
      "border-accent-secondary/35 bg-accent-secondary/12 text-accent-secondary",
  },
  sync: {
    label: "Sync",
    Icon: RefreshCw,
    nodeClass: "border-info/35 bg-info/12 text-info",
  },
  recovery: {
    label: "Recovery",
    Icon: ShieldCheck,
    nodeClass: "border-warning/35 bg-warning/12 text-warning",
  },
  connection: {
    label: "Connection",
    Icon: Wifi,
    nodeClass: "border-border-strong bg-background-secondary text-foreground-secondary",
  },
  workspace: {
    label: "Workspace",
    Icon: FolderKanban,
    nodeClass: "border-border-strong bg-background-secondary text-foreground-secondary",
  },
};

function formatTimelineUtc(isoString: string): string {
  const parsed = new Date(isoString);
  if (Number.isNaN(parsed.getTime())) {
    return isoString;
  }
  return `${parsed.toISOString().slice(11, 16)} UTC`;
}

export interface ContinuityTimelineProps {
  activities: SyncActivity[];
  sessions?: Session[];
  maxItems?: number;
  searchQuery?: string;
  onViewAllActivity: () => void;
  onResetSearch?: () => void;
}

export function ContinuityTimeline({
  activities,
  sessions = [],
  maxItems = 6,
  searchQuery = "",
  onViewAllActivity,
  onResetSearch,
}: ContinuityTimelineProps) {
  const sessionsById = new Map(sessions.map((item) => [item.id, item]));

  const sortedEvents = [...activities]
    .sort((a, b) => Date.parse(b.timestamp) - Date.parse(a.timestamp))
    .slice(0, maxItems);

  return (
    <section
      aria-labelledby="continuity-timeline-heading"
      className="flex h-full flex-col rounded-xl border border-border bg-surface p-5 shadow-card"
    >
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2 border-b border-divider pb-3">
        <div>
          <h2
            id="continuity-timeline-heading"
            className="text-base font-semibold text-foreground"
          >
            Continuity Timeline
          </h2>
          <p className="mt-0.5 text-xs text-muted">
            Chronological captures, connection changes, and recovery checkpoints
          </p>
        </div>

        <button
          type="button"
          onClick={onViewAllActivity}
          className="inline-flex min-h-9 items-center gap-1.5 rounded-lg border border-border bg-background-secondary px-3 text-xs font-medium text-foreground-secondary transition-colors hover:border-border-strong hover:bg-surface-hover hover:text-foreground"
        >
          <span>View all activity</span>
          <ArrowRight size={13} strokeWidth={1.9} aria-hidden="true" />
        </button>
      </div>

      {sortedEvents.length === 0 ? (
        <div className="flex flex-1 items-center">
          <EmptyState
            compact
            className="w-full"
            title={
              searchQuery.trim()
                ? "No matching continuity events"
                : "No continuity events recorded"
            }
            description={
              searchQuery.trim()
                ? "No timeline events match your current search filter."
                : "State captures, sync passes, and recovery actions will appear here."
            }
            icon={<History size={19} strokeWidth={1.75} aria-hidden="true" />}
            action={
              searchQuery.trim() && onResetSearch ? (
                <button
                  type="button"
                  onClick={onResetSearch}
                  className="inline-flex min-h-9 items-center rounded-lg border border-border-strong bg-surface px-3 text-xs font-medium text-foreground hover:bg-surface-hover"
                >
                  Clear search
                </button>
              ) : null
            }
          />
        </div>
      ) : (
        <ol className="relative space-y-4 before:absolute before:bottom-3 before:left-3.5 before:top-3 before:w-px before:bg-border">
          {sortedEvents.map((event) => {
            const visual = CATEGORY_VISUALS[event.category];
            const Icon = visual.Icon;
            const session = event.sessionId
              ? sessionsById.get(event.sessionId)
              : undefined;
            const isHighlightedFailure = event.status === "failed";

            return (
              <li key={event.id} className="relative pl-10">
                <span
                  aria-hidden="true"
                  className={`absolute left-0 top-0.5 inline-flex h-7 w-7 items-center justify-center rounded-full border ${
                    isHighlightedFailure
                      ? "border-error/40 bg-error/12 text-error"
                      : visual.nodeClass
                  }`}
                >
                  <Icon size={13} strokeWidth={1.9} />
                </span>

                <div
                  className={`rounded-lg border p-3 transition-colors ${
                    isHighlightedFailure
                      ? "border-error/30 bg-error/5"
                      : "border-divider bg-background-secondary/45 hover:bg-surface-hover/50"
                  }`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex min-w-0 flex-wrap items-center gap-2">
                      <span className="text-sm font-medium text-foreground">
                        {event.title}
                      </span>
                      <span className="rounded border border-border bg-surface px-1.5 py-0.5 text-[11px] font-medium text-muted">
                        {visual.label}
                      </span>
                    </div>

                    <div className="flex items-center gap-2">
                      <StatusBadge status={event.status} size="sm" />
                      <time
                        dateTime={event.timestamp}
                        className="font-mono text-[11px] tabular-nums text-muted"
                      >
                        {formatTimelineUtc(event.timestamp)}
                      </time>
                    </div>
                  </div>

                  <p className="mt-1 text-xs leading-relaxed text-muted">
                    {event.description}
                  </p>

                  {session || event.errorMessage ? (
                    <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px]">
                      {session ? (
                        <span className="text-foreground-secondary">
                          Session:{" "}
                          <span className="font-medium text-foreground">
                            {session.name}
                          </span>
                        </span>
                      ) : null}
                      {event.errorMessage ? (
                        <span className="text-error">{event.errorMessage}</span>
                      ) : null}
                    </div>
                  ) : null}
                </div>
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}
