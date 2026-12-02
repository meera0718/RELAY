# RELAY Chrome Manifest V3 Extension

Stages 17–26 implement the Chrome Manifest V3 extension, real window/tab capture (`features/browser-capture`), deterministic privacy-safe state serialization (`features/state-serialization`), automatic snapshot preservation (`features/automatic-preservation`), IndexedDB local persistence & offline replay outbox (`features/local-persistence`), conservative interruption/recovery detection (`features/interruption-detection`), confirmed window/tab session restoration (`features/session-restoration`), authenticated cloud synchronization (`features/cloud-sync`), cross-device continuity (`features/device-continuity`), and conflict detection & resolution (`features/conflict-resolution`).

## Manifest Permissions & Justifications

- `tabs`: Required to inspect non-sensitive tab metadata (`id`, `windowId`, `index`, sanitized `url`/`title`, `active`, `pinned`, `status`, `discarded`, `openerTabId`), react to `chrome.tabs` navigation/lifecycle events, and open restored tabs (`chrome.tabs.create`) in explicit user-confirmed restore flows.
- `storage`: Required to persist validated automatic-preservation settings, runtime telemetry, and normalized deduplication state across Chrome MV3 service-worker restarts via `chrome.storage.local` (never stores passwords, cookies, or access tokens).
- `alarms`: Required for Chrome MV3 lifecycle-safe periodic snapshot preservation and offline outbox retries (`chrome.alarms`), avoiding unreliable background `setInterval` loops.
- `sessions`: Required strictly for reading bounded `chrome.sessions.getRecentlyClosed` metadata during cold-start interruption detection to surface contextual recovery guidance.
- `externally_connectable`: Strictly restricted to `http://localhost:3000/*` (`relay:ping` and `relay:get-status` only, with local snapshots and recovery events redacted). No broad `<all_urls>`, `cookies`, `history`, `scripting`, or wildcard permissions are requested.

## Build & Automated Validation

```bash
npm --prefix extension install
npm --prefix extension run typecheck
npm --prefix extension run build
npm --prefix extension test
```

Production unpacked Chrome extension output is emitted into `extension/dist/` (containing compiled `extension/src/` and `features/` ES modules).

## Manual Chrome Verification Steps

1. Run `npm --prefix extension run build`.
2. Open `chrome://extensions` in desktop Chrome and enable **Developer mode**.
3. Click **Load unpacked** and select `extension/dist/`.
4. Open multiple Chrome windows and tabs (HTTP/HTTPS sites plus a `chrome://settings` tab).
5. Open the RELAY popup and click **Capture Browser State**:
   - Confirm window/tab counts match your actual open HTTP/HTTPS tabs, `chrome://` tabs increment **Skipped**, and any URL credentials are redacted.
   - Toggle **Periodic alarm preservation** / interval / **Event-driven capture** and click **Save Preservation Settings**; inspect the service worker console (`chrome://extensions` -> Service worker) to verify zero errors.

## Scope Boundary

Hosted Supabase / multi-user production deployment verification remains environment-dependent where live Chrome and live Supabase credentials are not present in CI.
