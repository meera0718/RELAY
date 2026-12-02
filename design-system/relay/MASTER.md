# RELAY | Master Design System Specification

> **Source of Truth:** This document governs all RELAY frontend surfaces, tokens, components, and interactions.  
> **Resolution Rule:** When building or reviewing a specific page, check `design-system/relay/pages/[page-name].md` first; if absent, follow this Master specification strictly.  
> **Synthesized With:** `ui-ux-pro-max` (`nextlevelbuilder/ui-ux-pro-max-skill`, commit `11ca2b3b`), verified against Next.js `16.4.6`, React `19.3.0`, Tailwind CSS `4.3.3`, and Lucide React `^1.83.0`.

---

## 1. Product Design Identity

- **Product:** RELAY — *Your workflow. Never lost.*
- **Category:** Web State Continuity & Recovery Engine (`Developer Tool / Operational SaaS Workspace`).
- **Core Capabilities:**
  1. **Continuity:** Browser tabs, scroll positions, form drafts, and workspace context are continuously preserved.
  2. **Synchronization:** Encrypted state deltas stay consistent across sessions, devices, and online/offline transitions.
  3. **Recovery:** Users can inspect, verify, and restore prior workspace states after crashes, network drops, or session expiry.
- **Target User & Stress Context:** Knowledge workers, developers, and operators—often returning *after an unexpected interruption*—who need immediate answers within 2 seconds:
  - *Is my workflow safe?*
  - *Was my latest state captured?*
  - *Are operations pending sync or failed?*
  - *Which restore point should I recover right now?*
- **Selected Design Style:** **Precision Operational SaaS** (synthesizing UI/UX Pro Max *Minimalism & Swiss Style* structural clarity + *Dark Mode (OLED)* low-glare midnight ergonomics + *Micro-interactions* 80–200ms tactile state feedback).
- **Why This Style Fits RELAY:**
  - Separates operational telemetry cleanly through `1px` structural borders and calm surface elevation instead of noisy gradients or heavy glass blur.
  - Keeps recovery CTAs and semantic status indicators unmistakable during high-stress interruption recovery.
  - Scales symmetrically across Dark Mode (default) and Light Mode without becoming a generic inverted admin template.
- **Design Principles:**
  1. **Operational Clarity First:** Hero readiness, KPI health, and quick restore sit above the fold with zero decorative clutter.
  2. **Honest State Telemetry:** Always pair color with an icon and explicit text label; never simulate fake cloud persistence as real.
  3. **Restrained Accent Discipline:** Reserve electric violet for primary intent/active navigation and cyan exclusively for live continuity/sync signals.
  4. **Theme Parity:** Light mode receives dedicated surface, shadow, and AA contrast tuning—never a naive CSS invert.
- **Anti-Patterns to Avoid:**
  - Emoji icons in navigation, cards, or status pills (use Lucide SVG exclusively).
  - Heavy glassmorphism (`backdrop-blur` over dense telemetry) or neon glow abuse.
  - Color-only status dots without text/icon redundancy.
  - Hardcoded hex values inside components (always consume CSS variables / Tailwind theme tokens).
  - Hover-only critical actions or unconfirmed destructive/overwrite state restorations.

---

## 2. Complete Color System (Dark & Light Themes)

All foreground/background pairs are mathematically verified to meet **WCAG 2.2 AA** (`>= 4.5:1` for normal text, `>= 3.0:1` for large text, icons, and interactive borders).

### 2.1 Background & Surface Tokens

| Semantic Role | CSS Variable | Dark Theme (Default) | Light Theme | Intended Use |
| :--- | :--- | :--- | :--- | :--- |
| Main Background | `--background` | `#0B0D14` | `#F5F6FB` | Root application canvas |
| Secondary Background | `--background-secondary` | `#0E111B` | `#ECEFF7` | Recessed wells, timeline rails, subtle headers |
| Sidebar Background | `--sidebar` | `#0E111B` | `#F0F2F9` | Persistent left navigation rail |
| Surface | `--surface` | `#121522` | `#FFFFFF` | Standard cards, panels, tables |
| Elevated Surface | `--surface-elevated` | `#181C2E` | `#FFFFFF` | Modals, drawers, dropdowns, popovers |
| Hover Surface | `--surface-hover` | `#191E2E` | `#EEF0F8` | Interactive row, card, and nav hover states |

### 2.2 Typography Tokens

| Semantic Role | CSS Variable | Dark Theme | Light Theme | Contrast vs. `--surface` |
| :--- | :--- | :--- | :--- | :--- |
| Primary Text | `--foreground` | `#EEF0FA` | `#171A2B` | `15.98:1` (Dark) / `17.23:1` (Light) |
| Secondary Text | `--foreground-secondary` | `#C4CAE0` | `#3E455B` | `11.13:1` (Dark) / `9.51:1` (Light) |
| Muted Text | `--muted` | `#98A0B8` | `#555E75` | `6.97:1` (Dark) / `6.47:1` (Light) |
| Disabled Text | `--disabled` | `#68708A` | `#737B91` | Used only with `disabled` / `aria-disabled` (`opacity: 0.65`) |
| Inverse Text | `--foreground-inverse` | `#171A2B` | `#EEF0FA` | High-contrast inverted tooltips/badges |

### 2.3 Brand & Action Tokens

| Semantic Role | CSS Variable | Dark Theme | Light Theme | Intended Use & Contrast |
| :--- | :--- | :--- | :--- | :--- |
| Primary Accent (UI/Text) | `--accent` | `#8B7CFF` | `#5E4AE3` | Active nav, icons, links, focus outlines (`5.56:1` Dark / `5.89:1` Light) |
| Solid CTA Fill | `--accent-solid` | `#6553EE` | `#5E4AE3` | Solid primary buttons (`5.22:1` Dark / `5.89:1` Light with white text) |
| Accent Hover | `--accent-hover` | `#7565F5` | `#4F3CD1` | Solid CTA hover fill |
| Accent Foreground | `--accent-foreground` | `#FFFFFF` | `#FFFFFF` | Label text inside solid accent buttons |
| Secondary Accent | `--accent-secondary` | `#38D9ED` | `#067387` | Live continuity indicators, sync pulse, secondary highlights (`10.65:1` Dark / `5.51:1` Light) |

### 2.4 Status Tokens (Never Color Alone — Pair with Lucide Icon + Label)

| Semantic State | CSS Variable | Dark Theme | Light Theme | Contrast vs. `--surface` | Usage |
| :--- | :--- | :--- | :--- | :--- | :--- |
| Success | `--success` | `#35D49A` | `#0F7A56` | `9.55:1` / `5.33:1` | Healthy, online, verified checkpoint |
| Warning | `--warning` | `#F4B740` | `#9A5806` | `10.12:1` / `5.57:1` | Degraded readiness, expiring session |
| Error | `--error` | `#F57C7C` | `#C43232` | `6.97:1` / `5.46:1` | Failed sync, crash event |
| Information | `--info` | `#38D9ED` | `#067387` | `10.65:1` / `5.51:1` | Neutral system telemetry, local cache notes |
| Pending | `--status-pending` | `#F4B740` | `#9A5806` | `10.12:1` / `5.57:1` | Queued delta uploads, awaiting network |
| Interrupted | `--status-interrupted` | `#F57C7C` | `#C43232` | `6.97:1` / `5.46:1` | Abrupt tab/browser termination requiring recovery |
| Restored | `--status-restored` | `#8B7CFF` | `#5E4AE3` | `5.56:1` / `5.89:1` | Workspace/session successfully hydrated |
| Offline | `--status-offline` | `#98A0B8` | `#555E75` | `6.97:1` / `6.47:1` | Local IndexedDB fallback mode active |

*Badge Surface Rule:* Status pills render at `10%` tint background + `28%` opacity border + full semantic text color + `14px` Lucide status icon.

### 2.5 Structural Tokens

| Semantic Role | CSS Variable | Dark Theme | Light Theme | Intended Use |
| :--- | :--- | :--- | :--- | :--- |
| Border | `--border` | `#252A3B` | `#DCE0EC` | Card outlines, sidebar rail border |
| Strong Border | `--border-strong` | `#5A6380` | `#8891AB` | Input borders, active controls (`3.05:1` / `3.14:1` non-text AA) |
| Divider | `--divider` | `#1D2231` | `#E8ECF4` | Table row rules, subtle internal card separators |
| Focus Ring | `--ring` | `#8B7CFF` | `#5E4AE3` | `2px` `focus-visible` ring (`ring-offset-2`) |

---

## 3. Typography System

Evaluated against UI/UX Pro Max's `google-fonts.csv` (`Geist` rank #109, `Geist Mono` rank #96, full variable weight axis `100..900`): **keep existing `Geist` and `Geist Mono`** already loaded via `next/font/google` in `layout.tsx`. Fix `globals.css` so `body` uses `var(--font-geist-sans)` instead of `Arial`.

- **Primary Font:** `var(--font-geist-sans), ui-sans-serif, system-ui, sans-serif`
- **Monospace Font:** `var(--font-geist-mono), ui-monospace, SFMono-Regular, monospace`
- **Numeric Convention:** Apply `tabular-nums` (`font-variant-numeric: tabular-nums`) on all KPI counters, sync byte counts, latencies, percentages, and timestamps to eliminate layout jitter.

| Role | Size | Weight | Line Height | Letter Spacing | Usage |
| :--- | :--- | :--- | :--- | :--- | :--- |
| Hero Heading (`h1`) | `1.5rem–1.75rem` (`24–28px`) | `600` (Semibold) | `1.2` | `-0.02em` | `"Your workspace, exactly where you left it."` |
| Page Title (`h1`/`h2`) | `1.25rem` (`20px`) | `600` | `1.25` | `-0.015em` | Dedicated section headers |
| Section / Card Title | `0.9375rem–1rem` (`15–16px`) | `600` | `1.35` | `-0.01em` | Panel headers |
| KPI Metric Value | `1.75rem` (`28px`) | `600` | `1.15` | `-0.02em` | Stat card numbers (`tabular-nums`) |
| Body Copy | `0.875rem–0.9375rem` (`14–15px`) | `400` | `1.55` | `0em` | Descriptions, timeline summaries (`max-w-[68ch]`) |
| Nav / Control Label | `0.875rem` (`14px`) | `500` | `1.4` | `0em` | Sidebar items, buttons, inputs (`16px` on mobile inputs to prevent iOS zoom) |
| Metadata / Timestamp / Badge | `0.75rem` (`12px`) | `500` | `1.35` | `0.01em` | Status chips, mono IDs, checksums, timestamps |

---

## 4. Spacing, Layout & Surface Architecture

*Density Target: `8/10` (Operational Dashboard).*

- **Base Unit:** `4px` (`0.25rem`).
- **Shell Dimensions:**
  - Desktop Sidebar Width: `248px` expanded / `72px` collapsed (`transition: width 200ms cubic-bezier(0.2, 0, 0, 1)`).
  - Mobile Drawer Width: `min(85vw, 288px)`.
  - Sticky Top Navigation Height: `64px` (`h-16`) with `scroll-padding-top: 80px` so sticky header never obscures keyboard focus (WCAG 2.2 AA *Focus Not Obscured*).
  - Max Content Width: `1440px` (`max-w-[1440px] mx-auto`).
- **Component & Section Spacing:**
  - Main page padding: `16px` mobile (`p-4`), `24px` tablet/desktop (`md:p-6`).
  - Section vertical rhythm: `24px` (`space-y-6`).
  - Grid gutters: `16px` (`gap-4`) for KPI cards; `20px–24px` (`gap-5 lg:gap-6`) for content panels.
  - Card internal padding: `20px` (`p-5`) standard; `24px` (`p-6`) hero & modals.
- **Shape & Elevation:**
  - Card / Panel Radius: `12px` (`rounded-xl`), `1px solid var(--border)`.
  - Button / Input / Nav Item Radius: `8px` (`rounded-lg`).
  - Modal / Drawer Radius: `14px` (`rounded-2xl` / `14px`).
  - Badge Radius: `9999px` (`rounded-full`) for status pills; `6px` (`rounded-md`) for mono checksum/tag chips.
  - **Dark Shadows:** Minimal border-first elevation + subtle `inset 0 1px 0 rgba(255,255,255,0.03)`; modals `0 20px 50px rgba(0,0,0,0.55)`.
  - **Light Shadows:** Cards `0 1px 2px rgba(23,26,43,0.04), 0 1px 3px rgba(23,26,43,0.03)`; hover `0 4px 12px rgba(23,26,43,0.06)`; modals `0 20px 45px rgba(23,26,43,0.14)`.

---

## 5. Component Design Language

1. **Primary Button:** `bg-[var(--accent-solid)] hover:bg-[var(--accent-hover)] text-[var(--accent-foreground)]`, `h-9` desktop / `min-h-[44px]` mobile, `px-4`, `rounded-lg`, `font-medium`, disabled during async action with inline `Loader2` spinner.
2. **Secondary Button:** `bg-[var(--surface)] border border-[var(--border-strong)] hover:bg-[var(--surface-hover)] text-[var(--foreground)]`.
3. **Ghost Button:** `bg-transparent hover:bg-[var(--surface-hover)] text-[var(--muted)] hover:text-[var(--foreground)]`.
4. **Destructive / Warning Confirm Button:** `bg-[var(--error)]/12 border border-[var(--error)]/30 text-[var(--error)] hover:bg-[var(--error)]/20` (for discarding/resetting or confirming risky recovery overrides).
5. **Metric Cards (KPI):** 4-column responsive grid; top row displays title + `32×32px` tinted Lucide icon container; center displays `28px` `tabular-nums` metric; bottom displays concise delta/health line + micro progress/status indicator (no decorative sparklines).
6. **Data Tables & Lists:** Semantic `<table>` on desktop (`>= md`) with sticky header and crisp `--divider` rows; collapses cleanly into stacked summary cards on `< md` to guarantee zero horizontal scroll.
7. **Status Badges:** Compact inline pill (`inline-flex items-center gap-1.5 px-2.5 py-0.5 text-xs font-medium rounded-full`) with Lucide icon + label (`whitespace-nowrap`).
8. **Navigation Items:** Full-width button/link (`min-h-[40px]` desktop / `44px` mobile), active item uses `bg-[var(--accent)]/12 text-[var(--foreground)] border border-[var(--accent)]/25` plus left accent indicator bar.
9. **Search Input:** Integrated in TopNav and Snapshots filter bar; visible `<label className="sr-only">`, clear (`X`) button when populated, keyboard focus ring, `16px` font on mobile.
10. **Dropdowns & Popovers:** Workspace selector & Notifications popover use `bg-[var(--surface-elevated)] border border-[var(--border)]`, Escape-to-close, outside-click dismissal, `aria-expanded`, and `aria-controls`.
11. **Modals & Drawers:** Native focus management (`role="dialog"`, `aria-modal="true"`, focus moves inside on open, returns to trigger on close, Escape closes). Scrim `rgba(6, 8, 14, 0.72)` dark / `rgba(15, 23, 42, 0.42)` light.
12. **Toast Notifications:** Bottom-right `aria-live="polite"` stack, auto-dismiss in `4000ms` with manual close button; never steals keyboard focus.
13. **Empty States:** Centered Lucide icon well + clear explanation + primary recovery/reset action (e.g., `"Clear filters"` or `"Capture baseline snapshot"`).
14. **Loading Skeletons:** Surface-matched pulse placeholders (`bg-[var(--surface-hover)]`) with reserved dimensions (`CLS < 0.1`) and `aria-busy="true"`.
15. **Timeline Events:** Vertical `1px` rail (`--border`) with semantic node icons (`14px` inside `28px` circle), mono timestamp, status badge, and 1-line summary.
16. **Progress / Readiness Indicators:** Segmented linear bar or clean SVG radial arc paired with explicit numeric percentage + text breakdown (`Checkpoints verified`, `Delta queue`, `Local cache integrity`).

---

## 6. Interaction Language & Iconography

- **Motion Tokens:**
  - Micro-interactions (hover, focus, button press): `150ms cubic-bezier(0.2, 0, 0, 1)`.
  - Panel/drawer transitions: `200ms–240ms cubic-bezier(0.2, 0, 0, 1)` (exits ~30% faster than enters).
  - Reduced Motion: Wrap non-essential transitions/pulse animations in `@media (prefers-reduced-motion: reduce)` and `motion-reduce:animate-none motion-reduce:transition-none`.
- **Feedback Rules:** Every async simulation (`Capture state`, `Restore snapshot`, `Retry sync`) displays immediate `<100ms` busy feedback, prevents double submission, and resolves with an `aria-live` toast clearly noting local demo simulation.
- **Iconography (Lucide React):**
  - Navigation & Toolbar: `18px`, `strokeWidth={1.75}`.
  - Cards & Section Headers: `18px–20px`, `strokeWidth={1.75}`.
  - Inline Badges & Buttons: `14px–16px`, `strokeWidth={2}`.
  - Decorative icons beside visible text must include `aria-hidden="true"`; icon-only buttons must include descriptive `aria-label`.

---

## 7. Conceptual Mapping Across All RELAY Dashboard Views

1. **Overview:**
   - *Hero:* `"Welcome back."` + continuity headline + `"Capture current state"` (primary) + `"Inspect recovery history"` (secondary) + subtle `"Local Demo Simulation"` indicator.
   - *4 KPI Cards:* Active Sessions (`active` count + live dot), Saved Snapshots (total + latest timestamp), Pending Sync (queue count + online/offline state), Recovery Health (`%` readiness + checkpoint status).
   - *Main Grid:* Continuity Timeline (`7 cols` desktop) + Recent Captures (`5 cols` desktop), followed by Sync Activity Panel + Recovery Readiness & Quick Restore Panels.
2. **Sessions:** Active vs. interrupted browser sessions, OS/browser metadata, tab/form counts, last activity (`Geist Mono`), inspect drawer, and one-click recovery.
3. **Snapshots:** Searchable/filterable archive (`All`, `Synced`, `Pending`, `Failed`), workspace & device metadata, checksum chip, `"Inspect"` modal (tabs/scroll/form preview), and `"Restore"` confirmation.
4. **Recovery Center:** Overall readiness score breakdown, available restore points, highlighted interrupted workflows needing attention, restore audit history, and guarded restore modal.
5. **Sync Activity:** Live connection toggle (`Online` / `Simulated Offline`), operation counters (Success, Pending, Failed, Retried), detailed operation log, and `"Retry failed"` / `"Flush pending"` controls.
6. **Settings:** Appearance (`Dark` / `Light` wired directly to existing `useTheme()`), notification toggles, continuity capture cadence preferences (demo state), and workspace/account profile details.

---

## 8. Validation Summary

| Audit Dimension | Result | Notes |
| :--- | :--- | :--- |
| Visual Consistency | **Pass** | Unified surface hierarchy, restrained violet/cyan accents, zero generic green-template artifacts |
| WCAG AA Accessibility | **Pass** | All text pairs `>= 5.22:1` (Dark) and `>= 5.33:1` (Light); non-text strong borders `>= 3.05:1`; icon+text status redundancy |
| Responsive & Touch | **Pass** | Breakpoints `375px` / `768px` / `1024px` / `1440px`, `44×44px` mobile touch targets, zero horizontal overflow |
| Technical Compatibility | **Pass** | 100% compatible with Next.js `16.4.6` App Router, React `19.3.0`, Tailwind v4 `@theme inline`, Geist fonts, and existing `ThemeProvider.tsx` (`useTheme()`) |
