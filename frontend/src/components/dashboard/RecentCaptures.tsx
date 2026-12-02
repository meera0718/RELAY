import { ArrowRight, Camera, Eye, Laptop, RotateCcw } from "lucide-react";
import { EmptyState, StatusBadge } from "./StatusPrimitives";
import type { Session, Snapshot } from "./types";

function formatShortUtc(isoString: string): string {
  const parsed = new Date(isoString);
  if (Number.isNaN(parsed.getTime())) {
    return isoString;
  }
  return `${parsed.toISOString().slice(11, 16)} UTC`;
}

function formatSizeKb(bytes: number): string {
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

export interface RecentCapturesProps {
  snapshots: Snapshot[];
  sessions: Session[];
  maxItems?: number;
  searchQuery?: string;
  onInspectSnapshot: (snapshotId: string) => void;
  onRestoreSnapshot?: (snapshotId: string) => void;
  onViewAllSnapshots: () => void;
  onResetSearch?: () => void;
}

export function RecentCaptures({
  snapshots,
  sessions,
  maxItems = 4,
  searchQuery = "",
  onInspectSnapshot,
  onRestoreSnapshot,
  onViewAllSnapshots,
  onResetSearch,
}: RecentCapturesProps) {
  const sessionsById = new Map(sessions.map((item) => [item.id, item]));

  const recentSnapshots = [...snapshots]
    .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))
    .slice(0, maxItems);

  return (
    <section
      aria-labelledby="recent-captures-heading"
      className="flex h-full flex-col rounded-xl border border-border bg-surface p-5 shadow-card"
    >
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2 border-b border-divider pb-3">
        <div>
          <h2
            id="recent-captures-heading"
            className="text-base font-semibold text-foreground"
          >
            Recent Captures
          </h2>
          <p className="mt-0.5 text-xs text-muted">
            Latest preserved browser checkpoints
          </p>
        </div>

        <button
          type="button"
          onClick={onViewAllSnapshots}
          className="inline-flex min-h-9 items-center gap-1.5 rounded-lg border border-border bg-background-secondary px-3 text-xs font-medium text-foreground-secondary transition-colors hover:border-border-strong hover:bg-surface-hover hover:text-foreground"
        >
          <span>View all snapshots</span>
          <ArrowRight size={13} strokeWidth={1.9} aria-hidden="true" />
        </button>
      </div>

      {recentSnapshots.length === 0 ? (
        <div className="flex flex-1 items-center">
          <EmptyState
            compact
            className="w-full"
            title={
              searchQuery.trim()
                ? "No matching captures"
                : "No snapshots captured yet"
            }
            description={
              searchQuery.trim()
                ? "Try clearing or narrowing your search filter."
                : "Use Capture Current State to record a workspace snapshot."
            }
            icon={<Camera size={19} strokeWidth={1.75} aria-hidden="true" />}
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
        <ul className="space-y-3">
          {recentSnapshots.map((snapshot) => {
            const session = sessionsById.get(snapshot.sessionId);
            const canRestore =
              Boolean(onRestoreSnapshot) && snapshot.status !== "expired";

            return (
              <li
                key={snapshot.id}
                className="rounded-xl border border-divider bg-background-secondary/50 p-3.5 transition-colors hover:border-border hover:bg-surface-hover/50"
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-medium text-foreground">
                      {snapshot.name}
                    </p>
                    <p className="mt-0.5 truncate text-xs text-muted">
                      {session?.name ?? snapshot.sessionId}
                    </p>
                  </div>

                  <time
                    dateTime={snapshot.createdAt}
                    className="shrink-0 font-mono text-[11px] tabular-nums text-muted"
                  >
                    {formatShortUtc(snapshot.createdAt)}
                  </time>
                </div>

                <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <StatusBadge status={snapshot.status} size="sm" />
                    <StatusBadge status={snapshot.syncStatus} size="sm" />
                  </div>

                  <span className="inline-flex items-center gap-1 font-mono text-[11px] tabular-nums text-muted">
                    <Laptop size={12} strokeWidth={1.8} aria-hidden="true" />
                    <span>
                      {snapshot.tabCount} tabs · {formatSizeKb(snapshot.sizeBytes)}
                    </span>
                  </span>
                </div>

                <div className="mt-3 flex flex-wrap items-center justify-end gap-2 border-t border-divider pt-2.5">
                  <button
                    type="button"
                    onClick={() => onInspectSnapshot(snapshot.id)}
                    className="inline-flex min-h-9 items-center gap-1.5 rounded-lg border border-border bg-surface px-2.5 text-xs font-medium text-foreground-secondary transition-colors hover:border-border-strong hover:bg-surface-hover hover:text-foreground"
                  >
                    <Eye size={13} strokeWidth={1.85} aria-hidden="true" />
                    <span>Inspect</span>
                  </button>

                  {onRestoreSnapshot ? (
                    <button
                      type="button"
                      onClick={() => onRestoreSnapshot(snapshot.id)}
                      disabled={!canRestore}
                      title={
                        snapshot.status === "expired"
                          ? "Expired snapshot cannot be restored"
                          : `Restore ${snapshot.name}`
                      }
                      className="inline-flex min-h-9 items-center gap-1.5 rounded-lg border border-accent/30 bg-accent/12 px-2.5 text-xs font-medium text-accent transition-colors hover:bg-accent/20 disabled:cursor-not-allowed disabled:opacity-45"
                    >
                      <RotateCcw
                        size={13}
                        strokeWidth={1.85}
                        aria-hidden="true"
                      />
                      <span>Restore</span>
                    </button>
                  ) : null}
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
