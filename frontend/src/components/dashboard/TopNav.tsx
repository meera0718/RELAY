"use client";

import { useEffect, useId, useRef, useState } from "react";
import {
  Bell,
  Check,
  CheckCheck,
  ChevronDown,
  Menu,
  Moon,
  Search,
  Sun,
  Trash2,
  Wifi,
  WifiOff,
  X,
} from "lucide-react";
import { useTheme } from "@/components/ThemeProvider";
import { EmptyState, StatusBadge } from "./StatusPrimitives";
import type {
  ConnectionStatus,
  DashboardSection,
  DemoUser,
  Notification,
  Workspace,
  WorkspaceAccent,
} from "./types";

const SECTION_TITLES: Record<DashboardSection, string> = {
  overview: "Overview",
  sessions: "Sessions",
  snapshots: "Snapshots",
  recovery: "Recovery",
  "tab-history": "Tab History & Frequency",
  sync: "Sync Activity",
  settings: "Settings",
};

const WORKSPACE_ACCENT_STYLES: Record<WorkspaceAccent, string> = {
  accent: "bg-accent/15 text-accent border-accent/30",
  "accent-secondary":
    "bg-accent-secondary/15 text-accent-secondary border-accent-secondary/30",
  success: "bg-success/15 text-success border-success/30",
  warning: "bg-warning/15 text-warning border-warning/30",
};

function formatShortTimestamp(isoString: string): string {
  const parsed = new Date(isoString);
  if (Number.isNaN(parsed.getTime())) {
    return isoString;
  }
  return `${parsed.toISOString().slice(11, 16)} UTC`;
}

export interface TopNavProps {
  activeSection: DashboardSection;
  workspaces: Workspace[];
  activeWorkspace: Workspace;
  onSelectWorkspace: (workspaceId: string) => void;
  searchQuery: string;
  onSearchChange: (query: string) => void;
  connectionStatus: ConnectionStatus;
  connectionLabel?: string;
  isLiveMode?: boolean;
  onToggleConnection?: () => void;
  notifications: Notification[];
  onMarkNotificationRead: (notificationId: string) => void;
  onMarkAllNotificationsRead: () => void;
  onDismissNotification: (notificationId: string) => void;
  user: DemoUser;
  onOpenMobileNav: () => void;
  onNavigateSection: (section: DashboardSection) => void;
}

export function TopNav({
  activeSection,
  workspaces,
  activeWorkspace,
  onSelectWorkspace,
  searchQuery,
  onSearchChange,
  connectionStatus,
  connectionLabel,
  isLiveMode = false,
  onToggleConnection,
  notifications,
  onMarkNotificationRead,
  onMarkAllNotificationsRead,
  onDismissNotification,
  user,
  onOpenMobileNav,
  onNavigateSection,
}: TopNavProps) {
  const { theme, toggleTheme } = useTheme();
  const [workspaceMenuOpen, setWorkspaceMenuOpen] = useState(false);
  const [notificationsOpen, setNotificationsOpen] = useState(false);

  const workspaceContainerRef = useRef<HTMLDivElement | null>(null);
  const notificationsContainerRef = useRef<HTMLDivElement | null>(null);
  const searchInputId = useId();
  const mobileSearchInputId = useId();
  const workspaceMenuId = useId();
  const notificationsPanelId = useId();

  const unreadCount = notifications.filter((item) => !item.read).length;

  useEffect(() => {
    if (!workspaceMenuOpen && !notificationsOpen) {
      return;
    }

    const handlePointerDown = (event: MouseEvent) => {
      const target = event.target as Node;
      if (
        workspaceMenuOpen &&
        workspaceContainerRef.current &&
        !workspaceContainerRef.current.contains(target)
      ) {
        setWorkspaceMenuOpen(false);
      }
      if (
        notificationsOpen &&
        notificationsContainerRef.current &&
        !notificationsContainerRef.current.contains(target)
      ) {
        setNotificationsOpen(false);
      }
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setWorkspaceMenuOpen(false);
        setNotificationsOpen(false);
      }
    };

    document.addEventListener("mousedown", handlePointerDown);
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handlePointerDown);
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [workspaceMenuOpen, notificationsOpen]);

  const sectionLabel = SECTION_TITLES[activeSection];

  return (
    <header className="sticky top-0 z-30 border-b border-border bg-surface/95 backdrop-blur-sm">
      <div className="mx-auto flex h-16 max-w-[1440px] items-center justify-between gap-2 px-4 md:gap-4 md:px-6">
        {/* Left: Mobile drawer trigger, section title, and single workspace selector */}
        <div className="flex min-w-0 items-center gap-2 md:gap-3">
          <button
            type="button"
            onClick={onOpenMobileNav}
            aria-label="Open navigation menu"
            className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-lg border border-border bg-background-secondary text-foreground transition-colors hover:bg-surface-hover lg:hidden"
          >
            <Menu size={18} strokeWidth={1.8} aria-hidden="true" />
          </button>

          <div className="hidden min-w-0 sm:block">
            <div className="flex items-center gap-1.5 text-xs text-muted">
              <span>RELAY</span>
              <span aria-hidden="true">/</span>
              <span className="font-medium text-foreground">{sectionLabel}</span>
            </div>
          </div>

          <span className="truncate text-sm font-semibold text-foreground sm:hidden">
            {sectionLabel}
          </span>

          {/* Single interactive Workspace Selector */}
          <div ref={workspaceContainerRef} className="relative min-w-0">
            <button
              type="button"
              onClick={() => {
                setWorkspaceMenuOpen((open) => !open);
                setNotificationsOpen(false);
              }}
              aria-haspopup="listbox"
              aria-expanded={workspaceMenuOpen}
              aria-controls={workspaceMenuId}
              aria-label={`Select workspace, current ${activeWorkspace.name}`}
              className="inline-flex min-h-11 max-w-[180px] items-center gap-2 rounded-lg border border-border bg-background-secondary px-2.5 py-1.5 text-left text-xs font-medium text-foreground transition-colors hover:border-border-strong hover:bg-surface-hover sm:max-w-[230px] lg:min-h-9"
            >
              <span
                aria-hidden="true"
                className={`inline-flex h-5 w-5 shrink-0 items-center justify-center rounded border font-mono text-[10px] font-semibold ${
                  WORKSPACE_ACCENT_STYLES[activeWorkspace.accentToken]
                }`}
              >
                {activeWorkspace.initials}
              </span>
              <span className="truncate">{activeWorkspace.name}</span>
              <ChevronDown
                size={14}
                strokeWidth={1.8}
                aria-hidden="true"
                className={`shrink-0 text-muted transition-transform duration-150 motion-reduce:transition-none ${
                  workspaceMenuOpen ? "rotate-180" : ""
                }`}
              />
            </button>

            {workspaceMenuOpen ? (
              <div
                id={workspaceMenuId}
                role="listbox"
                aria-label="Available workspaces"
                className="absolute left-0 top-full z-40 mt-2 w-72 rounded-xl border border-border bg-surface-elevated p-1.5 shadow-elevated"
              >
                <p className="px-2.5 py-1.5 text-[11px] font-medium uppercase tracking-wider text-muted">
                  Workspaces (Demo)
                </p>
                {workspaces.map((workspace) => {
                  const selected = workspace.id === activeWorkspace.id;
                  return (
                    <button
                      key={workspace.id}
                      type="button"
                      role="option"
                      aria-selected={selected}
                      onClick={() => {
                        onSelectWorkspace(workspace.id);
                        setWorkspaceMenuOpen(false);
                      }}
                      className={`flex min-h-11 w-full items-center justify-between gap-2.5 rounded-lg px-2.5 py-2 text-left transition-colors ${
                        selected
                          ? "bg-accent/12 text-foreground"
                          : "text-foreground-secondary hover:bg-surface-hover"
                      }`}
                    >
                      <div className="flex min-w-0 items-center gap-2.5">
                        <span
                          aria-hidden="true"
                          className={`inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md border font-mono text-[11px] font-semibold ${
                            WORKSPACE_ACCENT_STYLES[workspace.accentToken]
                          }`}
                        >
                          {workspace.initials}
                        </span>
                        <div className="min-w-0">
                          <p className="truncate text-xs font-semibold text-foreground">
                            {workspace.name}
                          </p>
                          <p className="truncate font-mono text-[11px] text-muted">
                            {workspace.environment}
                          </p>
                        </div>
                      </div>
                      {selected ? (
                        <Check
                          size={15}
                          strokeWidth={2}
                          aria-hidden="true"
                          className="shrink-0 text-accent"
                        />
                      ) : null}
                    </button>
                  );
                })}
              </div>
            ) : null}
          </div>
        </div>

        {/* Center/Right: Controlled Search + Global Controls */}
        <div className="flex items-center gap-2">
          <div className="relative hidden w-60 md:block lg:w-72">
            <label htmlFor={searchInputId} className="sr-only">
              Search sessions, snapshots, and sync activity
            </label>
            <Search
              size={15}
              strokeWidth={1.8}
              aria-hidden="true"
              className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted"
            />
            <input
              id={searchInputId}
              type="search"
              value={searchQuery}
              onChange={(event) => onSearchChange(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Escape" && searchQuery) {
                  event.preventDefault();
                  onSearchChange("");
                }
              }}
              placeholder="Search sessions, snapshots..."
              className="h-9 w-full rounded-lg border border-border bg-background-secondary pl-9 pr-8 text-sm text-foreground placeholder:text-muted transition-colors focus:border-border-strong"
            />
            {searchQuery ? (
              <button
                type="button"
                onClick={() => onSearchChange("")}
                aria-label="Clear search query"
                className="absolute right-1.5 top-1/2 inline-flex h-6 w-6 -translate-y-1/2 items-center justify-center rounded text-muted hover:bg-surface-hover hover:text-foreground"
              >
                <X size={13} strokeWidth={2} aria-hidden="true" />
              </button>
            ) : null}
          </div>

          {/* Connection status (interactive simulation toggle in demo mode, live status badge in live mode) */}
          {!isLiveMode && onToggleConnection ? (
            <button
              type="button"
              onClick={onToggleConnection}
              aria-pressed={connectionStatus === "offline"}
              title={
                connectionStatus === "online"
                  ? "Simulated online state — click to test offline mode"
                  : "Simulated offline mode — click to reconnect"
              }
              aria-label={`Demo connection status: ${connectionStatus}. Click to toggle simulated connection.`}
              className={`inline-flex min-h-11 items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-medium transition-colors lg:min-h-8 ${
                connectionStatus === "online"
                  ? "border-success/30 bg-success/10 text-success hover:bg-success/15"
                  : "border-warning/30 bg-warning/10 text-warning hover:bg-warning/15"
              }`}
            >
              {connectionStatus === "online" ? (
                <Wifi size={13} strokeWidth={2} aria-hidden="true" />
              ) : (
                <WifiOff size={13} strokeWidth={2} aria-hidden="true" />
              )}
              <span className="hidden sm:inline">
                {connectionLabel ?? (connectionStatus === "online" ? "Online (Demo)" : "Offline (Demo)")}
              </span>
            </button>
          ) : (
            <div className="hidden sm:block" aria-label={`Connection status: ${connectionLabel ?? connectionStatus}`}>
              <StatusBadge
                status={connectionStatus}
                label={
                  connectionLabel ??
                  (isLiveMode
                    ? connectionStatus === "online"
                      ? "Online and synced"
                      : "Offline — saving locally"
                    : connectionStatus === "online"
                      ? "Online (Demo)"
                      : "Offline (Demo)")
                }
              />
            </div>
          )}

          {/* Theme toggle wired to existing ThemeProvider */}
          <button
            type="button"
            onClick={toggleTheme}
            aria-label={
              theme === "dark" ? "Switch to light theme" : "Switch to dark theme"
            }
            title={
              theme === "dark" ? "Switch to light theme" : "Switch to dark theme"
            }
            className="inline-flex h-11 w-11 items-center justify-center rounded-lg border border-border bg-background-secondary text-foreground-secondary transition-colors hover:border-border-strong hover:bg-surface-hover hover:text-foreground lg:h-9 lg:w-9"
          >
            {theme === "dark" ? (
              <Sun size={16} strokeWidth={1.8} aria-hidden="true" />
            ) : (
              <Moon size={16} strokeWidth={1.8} aria-hidden="true" />
            )}
          </button>

          {/* Notifications popover */}
          <div ref={notificationsContainerRef} className="relative">
            <button
              type="button"
              onClick={() => {
                setNotificationsOpen((open) => !open);
                setWorkspaceMenuOpen(false);
              }}
              aria-haspopup="dialog"
              aria-expanded={notificationsOpen}
              aria-controls={notificationsPanelId}
              aria-label={`Notifications (${unreadCount} unread)`}
              title="Notifications"
              className="relative inline-flex h-11 w-11 items-center justify-center rounded-lg border border-border bg-background-secondary text-foreground-secondary transition-colors hover:border-border-strong hover:bg-surface-hover hover:text-foreground lg:h-9 lg:w-9"
            >
              <Bell size={16} strokeWidth={1.8} aria-hidden="true" />
              {unreadCount > 0 ? (
                <span
                  aria-hidden="true"
                  className="absolute -right-1 -top-1 inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-accent-solid px-1 font-mono text-[10px] font-semibold text-accent-foreground"
                >
                  {unreadCount}
                </span>
              ) : null}
            </button>

            {notificationsOpen ? (
              <div
                id={notificationsPanelId}
                role="dialog"
                aria-label="Workspace notifications"
                className="fixed inset-x-4 top-[72px] z-40 rounded-xl border border-border bg-surface-elevated p-3 shadow-elevated sm:absolute sm:inset-x-auto sm:right-0 sm:top-full sm:mt-2 sm:w-96"
              >
                <div className="mb-2.5 flex items-center justify-between gap-2 border-b border-divider pb-2">
                  <div>
                    <h2 className="text-sm font-semibold text-foreground">
                      Notifications
                    </h2>
                    <p className="text-[11px] text-muted">
                      {unreadCount} unread in {activeWorkspace.name}
                    </p>
                  </div>
                  {unreadCount > 0 ? (
                    <button
                      type="button"
                      onClick={onMarkAllNotificationsRead}
                      className="inline-flex min-h-8 items-center gap-1 rounded-md px-2 py-1 text-xs font-medium text-accent transition-colors hover:bg-accent/10"
                    >
                      <CheckCheck size={13} strokeWidth={2} aria-hidden="true" />
                      <span>Mark all read</span>
                    </button>
                  ) : null}
                </div>

                {notifications.length === 0 ? (
                  <EmptyState
                    compact
                    title="No notifications"
                    description="Continuity alerts and sync notices for this workspace will appear here."
                    icon={<Bell size={18} strokeWidth={1.75} aria-hidden="true" />}
                  />
                ) : (
                  <ul className="max-h-80 space-y-2 overflow-y-auto pr-0.5">
                    {notifications.map((item) => (
                      <li
                        key={item.id}
                        className={`rounded-lg border p-2.5 transition-colors ${
                          item.read
                            ? "border-divider bg-background-secondary/40"
                            : "border-accent/25 bg-accent/8"
                        }`}
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <StatusBadge
                                status={
                                  item.type === "success"
                                    ? "healthy"
                                    : item.type === "error"
                                      ? "failed"
                                      : item.type === "warning"
                                        ? "warning"
                                        : "informational"
                                }
                                size="sm"
                              />
                              <span className="font-mono text-[11px] text-muted">
                                {formatShortTimestamp(item.createdAt)}
                              </span>
                            </div>
                            <p className="mt-1.5 text-xs font-semibold text-foreground">
                              {item.title}
                            </p>
                            <p className="mt-0.5 text-xs leading-relaxed text-muted">
                              {item.message}
                            </p>
                          </div>

                          <div className="flex shrink-0 items-center gap-1">
                            {!item.read ? (
                              <button
                                type="button"
                                onClick={() => onMarkNotificationRead(item.id)}
                                aria-label={`Mark "${item.title}" as read`}
                                title="Mark as read"
                                className="inline-flex h-8 w-8 items-center justify-center rounded-md text-muted hover:bg-surface-hover hover:text-foreground"
                              >
                                <Check size={14} strokeWidth={2} aria-hidden="true" />
                              </button>
                            ) : null}
                            <button
                              type="button"
                              onClick={() => onDismissNotification(item.id)}
                              aria-label={`Dismiss "${item.title}"`}
                              title="Dismiss"
                              className="inline-flex h-8 w-8 items-center justify-center rounded-md text-muted hover:bg-surface-hover hover:text-error"
                            >
                              <Trash2 size={14} strokeWidth={1.8} aria-hidden="true" />
                            </button>
                          </div>
                        </div>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            ) : null}
          </div>

          {/* Demo profile shortcut */}
          <button
            type="button"
            onClick={() => onNavigateSection("settings")}
            aria-label={`Open settings for ${user.name}`}
            title={`${user.name} · Open Settings`}
            className="hidden h-9 w-9 items-center justify-center rounded-full border border-border bg-background-secondary font-mono text-xs font-semibold text-foreground transition-colors hover:border-border-strong hover:bg-surface-hover sm:inline-flex"
          >
            {user.initials}
          </button>
        </div>
      </div>

      {/* Mobile controlled search row */}
      <div className="border-t border-divider px-4 py-2 md:hidden">
        <div className="relative">
          <label htmlFor={mobileSearchInputId} className="sr-only">
            Search sessions, snapshots, and sync activity
          </label>
          <Search
            size={15}
            strokeWidth={1.8}
            aria-hidden="true"
            className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted"
          />
          <input
            id={mobileSearchInputId}
            type="search"
            value={searchQuery}
            onChange={(event) => onSearchChange(event.target.value)}
            placeholder="Search sessions, snapshots..."
            className="min-h-11 w-full rounded-lg border border-border bg-background-secondary pl-9 pr-9 text-base text-foreground placeholder:text-muted focus:border-border-strong"
          />
          {searchQuery ? (
            <button
              type="button"
              onClick={() => onSearchChange("")}
              aria-label="Clear search query"
              className="absolute right-1.5 top-1/2 inline-flex h-8 w-8 -translate-y-1/2 items-center justify-center rounded text-muted hover:bg-surface-hover hover:text-foreground"
            >
              <X size={15} strokeWidth={2} aria-hidden="true" />
            </button>
          ) : null}
        </div>
      </div>
    </header>
  );
}
