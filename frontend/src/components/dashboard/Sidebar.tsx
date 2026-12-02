"use client";

import { useEffect, useRef } from "react";
import {
  HelpCircle,
  History,
  LayoutDashboard,
  Monitor,
  PanelLeftClose,
  PanelLeftOpen,
  RefreshCw,
  RotateCcw,
  Camera,
  Settings,
  X,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { RelayLogo } from "./RelayLogo";
import type {
  DashboardSection,
  DemoUser,
  Workspace,
  WorkspaceAccent,
} from "./types";

interface NavItemConfig {
  id: DashboardSection;
  label: string;
  Icon: LucideIcon;
}

const PRIMARY_NAV_ITEMS: readonly NavItemConfig[] = [
  { id: "overview", label: "Overview", Icon: LayoutDashboard },
  { id: "sessions", label: "Sessions", Icon: Monitor },
  { id: "snapshots", label: "Snapshots", Icon: Camera },
  { id: "recovery", label: "Recovery", Icon: RotateCcw },
  { id: "tab-history", label: "Tab History & Frequency", Icon: History },
  { id: "sync", label: "Sync Activity", Icon: RefreshCw },
  { id: "settings", label: "Settings", Icon: Settings },
];

const WORKSPACE_ACCENT_STYLES: Record<WorkspaceAccent, string> = {
  accent: "bg-accent/15 text-accent border-accent/30",
  "accent-secondary":
    "bg-accent-secondary/15 text-accent-secondary border-accent-secondary/30",
  success: "bg-success/15 text-success border-success/30",
  warning: "bg-warning/15 text-warning border-warning/30",
};

export interface SidebarProps {
  activeSection: DashboardSection;
  onSelectSection: (section: DashboardSection) => void;
  collapsed: boolean;
  onToggleCollapse: () => void;
  mobileOpen: boolean;
  onCloseMobile: () => void;
  activeWorkspace: Workspace;
  user: DemoUser;
  badgeCounts?: Partial<Record<DashboardSection, number>>;
  onOpenHelp: () => void;
}

export function Sidebar({
  activeSection,
  onSelectSection,
  collapsed,
  onToggleCollapse,
  mobileOpen,
  onCloseMobile,
  activeWorkspace,
  user,
  badgeCounts,
  onOpenHelp,
}: SidebarProps) {
  const mobileCloseButtonRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    if (!mobileOpen) {
      return;
    }

    mobileCloseButtonRef.current?.focus();

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        onCloseMobile();
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [mobileOpen, onCloseMobile]);

  const handleNavClick = (section: DashboardSection) => {
    onSelectSection(section);
    if (mobileOpen) {
      onCloseMobile();
    }
  };

  const renderNavList = (isCompact: boolean) => (
    <nav aria-label="Primary dashboard navigation" className="flex-1 space-y-1 px-2.5 py-3">
      {PRIMARY_NAV_ITEMS.map(({ id, label, Icon }) => {
        const isActive = activeSection === id;
        const badgeCount = badgeCounts?.[id];
        const showBadge = typeof badgeCount === "number" && badgeCount > 0;

        return (
          <button
            key={id}
            type="button"
            onClick={() => handleNavClick(id)}
            aria-current={isActive ? "page" : undefined}
            title={isCompact ? label : undefined}
            aria-label={isCompact ? label : undefined}
            className={`group relative flex min-h-11 w-full items-center rounded-lg border text-sm font-medium transition-colors duration-150 motion-reduce:transition-none lg:min-h-10 ${
              isCompact ? "justify-center px-2" : "justify-between px-3"
            } ${
              isActive
                ? "border-accent/25 bg-accent/12 text-foreground"
                : "border-transparent text-muted hover:bg-surface-hover hover:text-foreground"
            }`}
          >
            {isActive ? (
              <span
                aria-hidden="true"
                className="absolute inset-y-2 left-0 w-0.5 rounded-r bg-accent"
              />
            ) : null}

            <span className="flex min-w-0 items-center gap-3">
              <Icon
                size={18}
                strokeWidth={1.8}
                aria-hidden="true"
                className={`shrink-0 ${
                  isActive
                    ? "text-accent"
                    : "text-muted group-hover:text-foreground"
                }`}
              />
              {!isCompact ? <span className="truncate">{label}</span> : null}
            </span>

            {!isCompact && showBadge ? (
              <span className="ml-2 inline-flex min-w-5 items-center justify-center rounded-full border border-border bg-surface px-1.5 py-0.5 font-mono text-[11px] font-medium tabular-nums text-foreground-secondary">
                {badgeCount}
              </span>
            ) : null}

            {isCompact && showBadge ? (
              <span
                aria-hidden="true"
                className="absolute right-2 top-2 h-2 w-2 rounded-full bg-accent-secondary"
              />
            ) : null}
          </button>
        );
      })}
    </nav>
  );

  const renderWorkspaceContext = (isCompact: boolean) => {
    const accentClasses = WORKSPACE_ACCENT_STYLES[activeWorkspace.accentToken];

    if (isCompact) {
      return (
        <div
          className="flex justify-center border-b border-sidebar-border px-2 py-3"
          title={`Active workspace: ${activeWorkspace.name} (${activeWorkspace.environment})`}
        >
          <span
            aria-label={`Workspace ${activeWorkspace.name}`}
            className={`inline-flex h-8 w-8 items-center justify-center rounded-lg border font-mono text-xs font-semibold ${accentClasses}`}
          >
            {activeWorkspace.initials}
          </span>
        </div>
      );
    }

    return (
      <div className="border-b border-sidebar-border px-3 py-3">
        <div
          aria-label="Active workspace context"
          className="flex items-center gap-2.5 rounded-lg border border-sidebar-border bg-surface/70 px-2.5 py-2"
        >
          <span
            aria-hidden="true"
            className={`inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md border font-mono text-xs font-semibold ${accentClasses}`}
          >
            {activeWorkspace.initials}
          </span>
          <div className="min-w-0 flex-1">
            <p className="truncate text-xs font-semibold text-foreground">
              {activeWorkspace.name}
            </p>
            <p className="truncate font-mono text-[11px] text-muted">
              {activeWorkspace.environment} · {activeWorkspace.slug}
            </p>
          </div>
        </div>
      </div>
    );
  };

  const renderFooter = (isCompact: boolean, isMobileDrawer: boolean) => (
    <div className="border-t border-sidebar-border p-2.5 space-y-2">
      <button
        type="button"
        onClick={() => {
          onOpenHelp();
          if (isMobileDrawer) {
            onCloseMobile();
          }
        }}
        title={isCompact ? "Help & documentation" : undefined}
        aria-label={isCompact ? "Help & documentation" : undefined}
        className={`flex min-h-11 w-full items-center rounded-lg border border-transparent text-sm font-medium text-muted transition-colors duration-150 hover:bg-surface-hover hover:text-foreground motion-reduce:transition-none lg:min-h-9 ${
          isCompact ? "justify-center px-2" : "gap-3 px-3"
        }`}
      >
        <HelpCircle size={17} strokeWidth={1.8} aria-hidden="true" className="shrink-0" />
        {!isCompact ? <span>Help &amp; Docs</span> : null}
      </button>

      {!isCompact ? (
        <div className="rounded-lg border border-sidebar-border bg-surface/60 px-2.5 py-2">
          <div className="flex items-center gap-2.5">
            <span
              aria-hidden="true"
              className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full border border-border bg-background-secondary font-mono text-[11px] font-semibold text-foreground"
            >
              {user.initials}
            </span>
            <div className="min-w-0 flex-1">
              <p className="truncate text-xs font-medium text-foreground">
                {user.name}
              </p>
              <p className="truncate text-[11px] text-muted">{user.role}</p>
            </div>
          </div>
          <p className="mt-2 border-t border-divider pt-1.5 font-mono text-[10px] text-muted">
            Demo Preview · {user.storageModeLabel}
          </p>
        </div>
      ) : null}

      {!isMobileDrawer ? (
        <button
          type="button"
          onClick={onToggleCollapse}
          aria-expanded={!collapsed}
          aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
          title={collapsed ? "Expand sidebar" : "Collapse sidebar"}
          className={`flex min-h-9 w-full items-center rounded-lg border border-sidebar-border bg-surface/50 text-xs font-medium text-muted transition-colors duration-150 hover:bg-surface-hover hover:text-foreground motion-reduce:transition-none ${
            isCompact ? "justify-center px-2" : "justify-between px-3"
          }`}
        >
          {!isCompact ? <span>Collapse sidebar</span> : null}
          {collapsed ? (
            <PanelLeftOpen size={16} strokeWidth={1.8} aria-hidden="true" />
          ) : (
            <PanelLeftClose size={16} strokeWidth={1.8} aria-hidden="true" />
          )}
        </button>
      ) : null}
    </div>
  );

  return (
    <>
      {/* Desktop persistent collapsible sidebar */}
      <aside
        aria-label="RELAY workspace sidebar"
        className={`hidden shrink-0 flex-col border-r border-sidebar-border bg-sidebar text-sidebar-foreground transition-[width] duration-200 motion-reduce:transition-none lg:sticky lg:top-0 lg:flex lg:h-dvh ${
          collapsed ? "w-[72px]" : "w-[248px]"
        }`}
      >
        <div
          className={`flex h-16 items-center border-b border-sidebar-border ${
            collapsed ? "justify-center px-2" : "px-4"
          }`}
        >
          <RelayLogo
            size="md"
            compact={collapsed}
            showWordmark={!collapsed}
            showTagline={!collapsed}
          />
        </div>

        {renderWorkspaceContext(collapsed)}
        {renderNavList(collapsed)}
        {renderFooter(collapsed, false)}
      </aside>

      {/* Mobile slide-over navigation drawer */}
      {mobileOpen ? (
        <div className="fixed inset-0 z-50 flex lg:hidden">
          <div
            aria-hidden="true"
            onClick={onCloseMobile}
            className="fixed inset-0 bg-overlay transition-opacity duration-200 motion-reduce:transition-none"
          />
          <aside
            role="dialog"
            aria-modal="true"
            aria-label="Mobile navigation"
            className="relative z-10 flex h-dvh w-[min(85vw,288px)] flex-col border-r border-sidebar-border bg-sidebar text-sidebar-foreground shadow-elevated"
          >
            <div className="flex h-16 items-center justify-between border-b border-sidebar-border px-4">
              <RelayLogo size="md" showWordmark showTagline />
              <button
                ref={mobileCloseButtonRef}
                type="button"
                onClick={onCloseMobile}
                aria-label="Close navigation menu"
                className="inline-flex h-11 w-11 items-center justify-center rounded-lg border border-transparent text-muted hover:bg-surface-hover hover:text-foreground"
              >
                <X size={18} strokeWidth={1.8} aria-hidden="true" />
              </button>
            </div>

            {renderWorkspaceContext(false)}
            {renderNavList(false)}
            {renderFooter(false, true)}
          </aside>
        </div>
      ) : null}
    </>
  );
}
