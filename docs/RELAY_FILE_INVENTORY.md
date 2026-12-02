# RELAY — Complete Filesystem Inventory

Generated directly from filesystem on `2026-11-30T16:53:37.710Z` (branch: `feature/frontend-shell`).

## 1. Counting Methodology & Exclusions

- **Included:** All first-party directories, source code, tests, database migrations, configuration, scripts, assets, deployment configs, and documentation.
- **Excluded dependency/generated directories:** `node_modules`, `.git`, `.next`, `dist`, `build`, `coverage`, `.turbo`, `.cache`, `tmp`, `playwright-report`, `test-results`.
- **Assistant Skill Directory Note:** `.agents/` contains local skill catalog files (`ui-ux-pro-max`). Totals below report **First-Party Project (excluding `.agents/`)** and **Full Clean Working Tree (including `.agents/`)** transparently.

## 2. Summary Counts

| Metric | First-Party (excl. `.agents/`) | Clean Total (incl. `.agents/`) |
|---|---:|---:|
| Clean root directories | 7 | 8 |
| Clean nested directories | 42 | 52 |
| **Total clean directories** | **49** | **60** |
| **Total clean files** | **179** | **265** |
| Git-tracked files (`git ls-files`) | 1 | 1 |

### First-Party Files by Category

| Category | File Count |
|---|---:|
| Core features | 39 |
| Frontend | 32 |
| Backend | 27 |
| Configuration | 25 |
| Tests | 24 |
| Assets | 8 |
| Browser extension | 8 |
| Documentation | 7 |
| Database | 5 |
| Deployment | 2 |
| Shared / Design System | 1 |
| Scripts | 1 |

### First-Party Files by Major Component

| Component (`top-level`) | File Count |
|---|---:|
| `frontend` | 51 |
| `backend` | 42 |
| `features` | 40 |
| `extension` | 31 |
| `(root)` | 6 |
| `database` | 5 |
| `design-system` | 2 |
| `docs` | 2 |

### First-Party Files by Extension

| Extension | File Count |
|---|---:|
| `.ts` | 104 |
| `.tsx` | 24 |
| `.json` | 19 |
| `.md` | 7 |
| `.sql` | 5 |
| `.svg` | 5 |
| `.png` | 3 |
| `(none)` | 2 |
| `.example` | 2 |
| `.mjs` | 2 |
| `.css` | 2 |
| `.html` | 1 |
| `.ico` | 1 |
| `.tsbuildinfo` | 1 |
| `.yaml` | 1 |

### Excluded Dependency & Build Artifact Directories

| Excluded Directory | Contained Files |
|---|---:|
| `.git` | 34 |
| `backend/dist` | 27 |
| `backend/node_modules` | 4634 |
| `extension/dist` | 51 |
| `extension/node_modules` | 881 |
| `frontend/.next` | 628 |
| `frontend/node_modules` | 28033 |
| `node_modules` | 5023 |

## 3. Complete First-Party File Listing

| Directory | Path | Filename | Ext | Size (B) | Category | Purpose |
|---|---|---|---|---:|---|---|
| `.` | `.gitignore` | `.gitignore` | `(none)` | 251 | Configuration | Git ignore rules excluding build artifacts and secrets |
| `backend` | `backend/.env.example` | `.env.example` | `.example` | 834 | Configuration | Safe environment variable template (no live secrets) |
| `backend` | `backend/package-lock.json` | `package-lock.json` | `.json` | 82964 | Configuration | Exact NPM dependency lockfile |
| `backend` | `backend/package.json` | `package.json` | `.json` | 742 | Configuration | NPM package manifest and scripts |
| `backend/src` | `backend/src/app.ts` | `app.ts` | `.ts` | 8066 | Backend | Fastify backend API, auth, repository, or storage module |
| `backend/src/auth` | `backend/src/auth/authentication.test.ts` | `authentication.test.ts` | `.ts` | 16035 | Tests | Automated test suite or test helper |
| `backend/src/auth` | `backend/src/auth/authentication.ts` | `authentication.ts` | `.ts` | 3094 | Backend | Fastify backend API, auth, repository, or storage module |
| `backend/src/auth` | `backend/src/auth/routes.ts` | `routes.ts` | `.ts` | 6589 | Backend | Fastify backend API, auth, repository, or storage module |
| `backend/src/auth` | `backend/src/auth/supabase.ts` | `supabase.ts` | `.ts` | 5164 | Backend | Fastify backend API, auth, repository, or storage module |
| `backend/src/auth` | `backend/src/auth/types.ts` | `types.ts` | `.ts` | 975 | Backend | Fastify backend API, auth, repository, or storage module |
| `backend/src` | `backend/src/config.ts` | `config.ts` | `.ts` | 8251 | Backend | Fastify backend API, auth, repository, or storage module |
| `backend/src/database` | `backend/src/database/client.ts` | `client.ts` | `.ts` | 1657 | Backend | Fastify backend API, auth, repository, or storage module |
| `backend/src/database` | `backend/src/database/database.test.ts` | `database.test.ts` | `.ts` | 20846 | Tests | Automated test suite or test helper |
| `backend/src/database` | `backend/src/database/errors.ts` | `errors.ts` | `.ts` | 4020 | Backend | Fastify backend API, auth, repository, or storage module |
| `backend/src/database/repositories` | `backend/src/database/repositories/conflict.repository.ts` | `conflict.repository.ts` | `.ts` | 11742 | Backend | Fastify backend API, auth, repository, or storage module |
| `backend/src/database/repositories` | `backend/src/database/repositories/device.repository.ts` | `device.repository.ts` | `.ts` | 9593 | Backend | Fastify backend API, auth, repository, or storage module |
| `backend/src/database/repositories` | `backend/src/database/repositories/notification.repository.ts` | `notification.repository.ts` | `.ts` | 2847 | Backend | Fastify backend API, auth, repository, or storage module |
| `backend/src/database/repositories` | `backend/src/database/repositories/profile.repository.ts` | `profile.repository.ts` | `.ts` | 1480 | Backend | Fastify backend API, auth, repository, or storage module |
| `backend/src/database/repositories` | `backend/src/database/repositories/recovery-point.repository.ts` | `recovery-point.repository.ts` | `.ts` | 4748 | Backend | Fastify backend API, auth, repository, or storage module |
| `backend/src/database/repositories` | `backend/src/database/repositories/session.repository.ts` | `session.repository.ts` | `.ts` | 4245 | Backend | Fastify backend API, auth, repository, or storage module |
| `backend/src/database/repositories` | `backend/src/database/repositories/snapshot.repository.ts` | `snapshot.repository.ts` | `.ts` | 9663 | Backend | Fastify backend API, auth, repository, or storage module |
| `backend/src/database/repositories` | `backend/src/database/repositories/sync-activity.repository.ts` | `sync-activity.repository.ts` | `.ts` | 4102 | Backend | Fastify backend API, auth, repository, or storage module |
| `backend/src/database/repositories` | `backend/src/database/repositories/types.ts` | `types.ts` | `.ts` | 3613 | Backend | Fastify backend API, auth, repository, or storage module |
| `backend/src/database/repositories` | `backend/src/database/repositories/workspace.repository.ts` | `workspace.repository.ts` | `.ts` | 4256 | Backend | Fastify backend API, auth, repository, or storage module |
| `backend/src/database` | `backend/src/database/types.ts` | `types.ts` | `.ts` | 25594 | Backend | Fastify backend API, auth, repository, or storage module |
| `backend/src/devices` | `backend/src/devices/device.routes.test.ts` | `device.routes.test.ts` | `.ts` | 11446 | Tests | Automated test suite or test helper |
| `backend/src/devices` | `backend/src/devices/device.routes.ts` | `device.routes.ts` | `.ts` | 8462 | Backend | Fastify backend API, auth, repository, or storage module |
| `backend/src` | `backend/src/health.test.ts` | `health.test.ts` | `.ts` | 11674 | Tests | Automated test suite or test helper |
| `backend/src/recovery-points` | `backend/src/recovery-points/recovery-point.routes.test.ts` | `recovery-point.routes.test.ts` | `.ts` | 14938 | Tests | Automated test suite or test helper |
| `backend/src/recovery-points` | `backend/src/recovery-points/recovery-point.routes.ts` | `recovery-point.routes.ts` | `.ts` | 10002 | Backend | Fastify backend API, auth, repository, or storage module |
| `backend/src` | `backend/src/server.ts` | `server.ts` | `.ts` | 1621 | Backend | Fastify backend API, auth, repository, or storage module |
| `backend/src/sessions` | `backend/src/sessions/session.routes.test.ts` | `session.routes.test.ts` | `.ts` | 14466 | Tests | Automated test suite or test helper |
| `backend/src/sessions` | `backend/src/sessions/session.routes.ts` | `session.routes.ts` | `.ts` | 8269 | Backend | Fastify backend API, auth, repository, or storage module |
| `backend/src/snapshots` | `backend/src/snapshots/snapshot.routes.test.ts` | `snapshot.routes.test.ts` | `.ts` | 36004 | Tests | Automated test suite or test helper |
| `backend/src/snapshots` | `backend/src/snapshots/snapshot.routes.ts` | `snapshot.routes.ts` | `.ts` | 25119 | Backend | Fastify backend API, auth, repository, or storage module |
| `backend/src/storage` | `backend/src/storage/snapshot-storage.service.test.ts` | `snapshot-storage.service.test.ts` | `.ts` | 12386 | Tests | Automated test suite or test helper |
| `backend/src/storage` | `backend/src/storage/snapshot-storage.service.ts` | `snapshot-storage.service.ts` | `.ts` | 13507 | Backend | Fastify backend API, auth, repository, or storage module |
| `backend/src/sync` | `backend/src/sync/sync.routes.test.ts` | `sync.routes.test.ts` | `.ts` | 19262 | Tests | Automated test suite or test helper |
| `backend/src/sync` | `backend/src/sync/sync.routes.ts` | `sync.routes.ts` | `.ts` | 17573 | Backend | Fastify backend API, auth, repository, or storage module |
| `backend/src/workspaces` | `backend/src/workspaces/workspace.routes.test.ts` | `workspace.routes.test.ts` | `.ts` | 17636 | Tests | Automated test suite or test helper |
| `backend/src/workspaces` | `backend/src/workspaces/workspace.routes.ts` | `workspace.routes.ts` | `.ts` | 6529 | Backend | Fastify backend API, auth, repository, or storage module |
| `backend` | `backend/tsconfig.build.json` | `tsconfig.build.json` | `.json` | 124 | Configuration | TypeScript compiler configuration |
| `backend` | `backend/tsconfig.json` | `tsconfig.json` | `.json` | 531 | Configuration | TypeScript compiler configuration |
| `database/migrations` | `database/migrations/0001_initial_schema.sql` | `0001_initial_schema.sql` | `.sql` | 35046 | Database | PostgreSQL schema, RLS, queue RPC, or storage migration SQL |
| `database/migrations` | `database/migrations/0002_rls_policies.sql` | `0002_rls_policies.sql` | `.sql` | 16003 | Database | PostgreSQL schema, RLS, queue RPC, or storage migration SQL |
| `database/migrations` | `database/migrations/0003_job_queue_functions.sql` | `0003_job_queue_functions.sql` | `.sql` | 16975 | Database | PostgreSQL schema, RLS, queue RPC, or storage migration SQL |
| `database/migrations` | `database/migrations/0004_private_snapshot_storage.sql` | `0004_private_snapshot_storage.sql` | `.sql` | 3999 | Database | PostgreSQL schema, RLS, queue RPC, or storage migration SQL |
| `database/migrations` | `database/migrations/0005_devices_sync_and_conflicts.sql` | `0005_devices_sync_and_conflicts.sql` | `.sql` | 8907 | Database | PostgreSQL schema, RLS, queue RPC, or storage migration SQL |
| `design-system/relay` | `design-system/relay/MASTER.md` | `MASTER.md` | `.md` | 17199 | Documentation | RELAY design system tokens and styling reference |
| `design-system/relay` | `design-system/relay/tokens.json` | `tokens.json` | `.json` | 3713 | Shared / Design System | RELAY design system tokens and styling reference |
| `docs` | `docs/RELAY_FILE_INVENTORY.md` | `RELAY_FILE_INVENTORY.md` | `.md` | 32230 | Documentation | Project final audit or filesystem inventory documentation |
| `docs` | `docs/RELAY_FINAL_AUDIT.md` | `RELAY_FINAL_AUDIT.md` | `.md` | 24335 | Documentation | Project final audit or filesystem inventory documentation |
| `extension/icons` | `extension/icons/icon-128.png` | `icon-128.png` | `.png` | 800 | Assets | Chrome extension icon asset |
| `extension/icons` | `extension/icons/icon-16.png` | `icon-16.png` | `.png` | 128 | Assets | Chrome extension icon asset |
| `extension/icons` | `extension/icons/icon-48.png` | `icon-48.png` | `.png` | 280 | Assets | Chrome extension icon asset |
| `extension` | `extension/manifest.json` | `manifest.json` | `.json` | 843 | Configuration | Chrome Extension Manifest V3 declaration |
| `extension` | `extension/package-lock.json` | `package-lock.json` | `.json` | 39245 | Configuration | Exact NPM dependency lockfile |
| `extension` | `extension/package.json` | `package.json` | `.json` | 431 | Configuration | NPM package manifest and scripts |
| `extension` | `extension/README.md` | `README.md` | `.md` | 3210 | Documentation | Repository root or configuration file |
| `extension/scripts` | `extension/scripts/build.mjs` | `build.mjs` | `.mjs` | 3194 | Scripts | Extension build & bundle verification script |
| `extension/src/background` | `extension/src/background/service-worker.ts` | `service-worker.ts` | `.ts` | 27079 | Browser extension | Chrome extension MV3 service worker, popup UI, or protocol module |
| `extension/src/popup` | `extension/src/popup/popup.css` | `popup.css` | `.css` | 7956 | Browser extension | Chrome extension MV3 service worker, popup UI, or protocol module |
| `extension/src/popup` | `extension/src/popup/popup.html` | `popup.html` | `.html` | 14140 | Browser extension | Chrome extension MV3 service worker, popup UI, or protocol module |
| `extension/src/popup` | `extension/src/popup/popup.ts` | `popup.ts` | `.ts` | 35998 | Browser extension | Chrome extension MV3 service worker, popup UI, or protocol module |
| `extension/src/shared` | `extension/src/shared/capture.ts` | `capture.ts` | `.ts` | 274 | Browser extension | Chrome extension MV3 service worker, popup UI, or protocol module |
| `extension/src/shared` | `extension/src/shared/messages.ts` | `messages.ts` | `.ts` | 15941 | Browser extension | Chrome extension MV3 service worker, popup UI, or protocol module |
| `extension/src/shared` | `extension/src/shared/sanitizer.ts` | `sanitizer.ts` | `.ts` | 176 | Browser extension | Chrome extension MV3 service worker, popup UI, or protocol module |
| `extension/src/shared` | `extension/src/shared/types.ts` | `types.ts` | `.ts` | 9985 | Browser extension | Chrome extension MV3 service worker, popup UI, or protocol module |
| `extension/tests` | `extension/tests/automatic-preservation.test.ts` | `automatic-preservation.test.ts` | `.ts` | 14446 | Tests | Automated test suite or test helper |
| `extension/tests` | `extension/tests/browser-capture.test.ts` | `browser-capture.test.ts` | `.ts` | 7830 | Tests | Automated test suite or test helper |
| `extension/tests` | `extension/tests/cloud-sync.test.ts` | `cloud-sync.test.ts` | `.ts` | 14281 | Tests | Automated test suite or test helper |
| `extension/tests` | `extension/tests/conflict-resolution.test.ts` | `conflict-resolution.test.ts` | `.ts` | 9584 | Tests | Automated test suite or test helper |
| `extension/tests` | `extension/tests/device-continuity.test.ts` | `device-continuity.test.ts` | `.ts` | 10441 | Tests | Automated test suite or test helper |
| `extension/tests` | `extension/tests/extension.test.ts` | `extension.test.ts` | `.ts` | 14131 | Tests | Automated test suite or test helper |
| `extension/tests` | `extension/tests/interruption-detection.test.ts` | `interruption-detection.test.ts` | `.ts` | 9441 | Tests | Automated test suite or test helper |
| `extension/tests` | `extension/tests/local-persistence.test.ts` | `local-persistence.test.ts` | `.ts` | 14017 | Tests | Automated test suite or test helper |
| `extension/tests` | `extension/tests/mock-idb.ts` | `mock-idb.ts` | `.ts` | 11460 | Tests | Automated test suite or test helper |
| `extension/tests` | `extension/tests/offline-queue.test.ts` | `offline-queue.test.ts` | `.ts` | 3347 | Tests | Automated test suite or test helper |
| `extension/tests` | `extension/tests/session-restoration.test.ts` | `session-restoration.test.ts` | `.ts` | 12955 | Tests | Automated test suite or test helper |
| `extension/tests` | `extension/tests/state-serialization.test.ts` | `state-serialization.test.ts` | `.ts` | 5881 | Tests | Automated test suite or test helper |
| `extension/tests` | `extension/tests/time-travel-recovery.test.ts` | `time-travel-recovery.test.ts` | `.ts` | 10125 | Tests | Automated test suite or test helper |
| `extension` | `extension/tsconfig.build.json` | `tsconfig.build.json` | `.json` | 257 | Configuration | TypeScript compiler configuration |
| `extension` | `extension/tsconfig.json` | `tsconfig.json` | `.json` | 742 | Configuration | TypeScript compiler configuration |
| `features/automatic-preservation` | `features/automatic-preservation/config.ts` | `config.ts` | `.ts` | 8101 | Core features | Core TypeScript continuity engine module |
| `features/automatic-preservation` | `features/automatic-preservation/index.ts` | `index.ts` | `.ts` | 672 | Core features | Core TypeScript continuity engine module |
| `features/automatic-preservation` | `features/automatic-preservation/scheduler.ts` | `scheduler.ts` | `.ts` | 40066 | Core features | Core TypeScript continuity engine module |
| `features/automatic-preservation` | `features/automatic-preservation/types.ts` | `types.ts` | `.ts` | 1744 | Core features | Core TypeScript continuity engine module |
| `features/browser-capture` | `features/browser-capture/capture.ts` | `capture.ts` | `.ts` | 8511 | Core features | Core TypeScript continuity engine module |
| `features/browser-capture` | `features/browser-capture/index.ts` | `index.ts` | `.ts` | 497 | Core features | Core TypeScript continuity engine module |
| `features/browser-capture` | `features/browser-capture/sanitizer.ts` | `sanitizer.ts` | `.ts` | 7684 | Core features | Core TypeScript continuity engine module |
| `features/browser-capture` | `features/browser-capture/types.ts` | `types.ts` | `.ts` | 1519 | Core features | Core TypeScript continuity engine module |
| `features/cloud-sync` | `features/cloud-sync/auth.ts` | `auth.ts` | `.ts` | 10947 | Core features | Core TypeScript continuity engine module |
| `features/cloud-sync` | `features/cloud-sync/index.ts` | `index.ts` | `.ts` | 89 | Core features | Core TypeScript continuity engine module |
| `features/cloud-sync` | `features/cloud-sync/sync-engine.ts` | `sync-engine.ts` | `.ts` | 23509 | Core features | Core TypeScript continuity engine module |
| `features/cloud-sync` | `features/cloud-sync/types.ts` | `types.ts` | `.ts` | 2322 | Core features | Core TypeScript continuity engine module |
| `features/conflict-resolution` | `features/conflict-resolution/detector.ts` | `detector.ts` | `.ts` | 5899 | Core features | Core TypeScript continuity engine module |
| `features/conflict-resolution` | `features/conflict-resolution/index.ts` | `index.ts` | `.ts` | 90 | Core features | Core TypeScript continuity engine module |
| `features/conflict-resolution` | `features/conflict-resolution/resolver.ts` | `resolver.ts` | `.ts` | 7126 | Core features | Core TypeScript continuity engine module |
| `features/conflict-resolution` | `features/conflict-resolution/types.ts` | `types.ts` | `.ts` | 897 | Core features | Core TypeScript continuity engine module |
| `features/device-continuity` | `features/device-continuity/device-manager.ts` | `device-manager.ts` | `.ts` | 17923 | Core features | Core TypeScript continuity engine module |
| `features/device-continuity` | `features/device-continuity/index.ts` | `index.ts` | `.ts` | 65 | Core features | Core TypeScript continuity engine module |
| `features/device-continuity` | `features/device-continuity/types.ts` | `types.ts` | `.ts` | 1015 | Core features | Core TypeScript continuity engine module |
| `features/interruption-detection` | `features/interruption-detection/detector.ts` | `detector.ts` | `.ts` | 9451 | Core features | Core TypeScript continuity engine module |
| `features/interruption-detection` | `features/interruption-detection/index.ts` | `index.ts` | `.ts` | 171 | Core features | Core TypeScript continuity engine module |
| `features/local-persistence` | `features/local-persistence/idb.ts` | `idb.ts` | `.ts` | 9870 | Core features | Core TypeScript continuity engine module |
| `features/local-persistence` | `features/local-persistence/index.ts` | `index.ts` | `.ts` | 1011 | Core features | Core TypeScript continuity engine module |
| `features/local-persistence` | `features/local-persistence/repository.ts` | `repository.ts` | `.ts` | 42076 | Core features | Core TypeScript continuity engine module |
| `features/local-persistence` | `features/local-persistence/types.ts` | `types.ts` | `.ts` | 7387 | Core features | Core TypeScript continuity engine module |
| `features/offline-queue` | `features/offline-queue/index.ts` | `index.ts` | `.ts` | 64 | Core features | Core TypeScript continuity engine module |
| `features/offline-queue` | `features/offline-queue/queue-manager.ts` | `queue-manager.ts` | `.ts` | 3378 | Core features | Core TypeScript continuity engine module |
| `features/offline-queue` | `features/offline-queue/types.ts` | `types.ts` | `.ts` | 882 | Core features | Core TypeScript continuity engine module |
| `features/session-restoration` | `features/session-restoration/index.ts` | `index.ts` | `.ts` | 227 | Core features | Core TypeScript continuity engine module |
| `features/session-restoration` | `features/session-restoration/restorer.ts` | `restorer.ts` | `.ts` | 12736 | Core features | Core TypeScript continuity engine module |
| `features/session-restoration` | `features/session-restoration/types.ts` | `types.ts` | `.ts` | 1152 | Core features | Core TypeScript continuity engine module |
| `features/state-serialization` | `features/state-serialization/index.ts` | `index.ts` | `.ts` | 451 | Core features | Core TypeScript continuity engine module |
| `features/state-serialization` | `features/state-serialization/serializer.ts` | `serializer.ts` | `.ts` | 8118 | Core features | Core TypeScript continuity engine module |
| `features/state-serialization` | `features/state-serialization/types.ts` | `types.ts` | `.ts` | 2626 | Core features | Core TypeScript continuity engine module |
| `features/time-travel-recovery` | `features/time-travel-recovery/index.ts` | `index.ts` | `.ts` | 128 | Core features | Core TypeScript continuity engine module |
| `features/time-travel-recovery` | `features/time-travel-recovery/intelligence.ts` | `intelligence.ts` | `.ts` | 12711 | Core features | Core TypeScript continuity engine module |
| `features/time-travel-recovery` | `features/time-travel-recovery/restoration.ts` | `restoration.ts` | `.ts` | 3234 | Core features | Core TypeScript continuity engine module |
| `features/time-travel-recovery` | `features/time-travel-recovery/timeline.ts` | `timeline.ts` | `.ts` | 17021 | Core features | Core TypeScript continuity engine module |
| `features/time-travel-recovery` | `features/time-travel-recovery/types.ts` | `types.ts` | `.ts` | 4939 | Core features | Core TypeScript continuity engine module |
| `features` | `features/tsconfig.json` | `tsconfig.json` | `.json` | 599 | Configuration | TypeScript compiler configuration |
| `frontend` | `frontend/.env.example` | `.env.example` | `.example` | 177 | Configuration | Safe environment variable template (no live secrets) |
| `frontend` | `frontend/.gitignore` | `.gitignore` | `(none)` | 480 | Configuration | Git ignore rules excluding build artifacts and secrets |
| `frontend` | `frontend/AGENTS.md` | `AGENTS.md` | `.md` | 679 | Documentation | Repository root or configuration file |
| `frontend` | `frontend/components.json` | `components.json` | `.json` | 467 | Configuration | Repository root or configuration file |
| `frontend` | `frontend/eslint.config.mjs` | `eslint.config.mjs` | `.mjs` | 465 | Configuration | ESLint configuration |
| `frontend` | `frontend/next-env.d.ts` | `next-env.d.ts` | `.ts` | 288 | Configuration | Repository root or configuration file |
| `frontend` | `frontend/next.config.ts` | `next.config.ts` | `.ts` | 406 | Configuration | Next.js Turbopack/build configuration |
| `frontend` | `frontend/package-lock.json` | `package-lock.json` | `.json` | 237946 | Configuration | Exact NPM dependency lockfile |
| `frontend` | `frontend/package.json` | `package.json` | `.json` | 683 | Configuration | NPM package manifest and scripts |
| `frontend/public` | `frontend/public/file.svg` | `file.svg` | `.svg` | 391 | Assets | Next.js static public asset |
| `frontend/public` | `frontend/public/globe.svg` | `globe.svg` | `.svg` | 1035 | Assets | Next.js static public asset |
| `frontend/public` | `frontend/public/next.svg` | `next.svg` | `.svg` | 1375 | Assets | Next.js static public asset |
| `frontend/public` | `frontend/public/vercel.svg` | `vercel.svg` | `.svg` | 128 | Assets | Next.js static public asset |
| `frontend/public` | `frontend/public/window.svg` | `window.svg` | `.svg` | 385 | Assets | Next.js static public asset |
| `frontend` | `frontend/README.md` | `README.md` | `.md` | 1450 | Documentation | Repository root or configuration file |
| `frontend/src/app` | `frontend/src/app/favicon.ico` | `favicon.ico` | `.ico` | 15086 | Frontend | Next.js App Router page, component, or integration adapter |
| `frontend/src/app` | `frontend/src/app/globals.css` | `globals.css` | `.css` | 4646 | Frontend | Next.js App Router page, component, or integration adapter |
| `frontend/src/app` | `frontend/src/app/layout.tsx` | `layout.tsx` | `.tsx` | 1315 | Frontend | Next.js App Router page, component, or integration adapter |
| `frontend/src/app/login` | `frontend/src/app/login/page.tsx` | `page.tsx` | `.tsx` | 40789 | Frontend | Next.js App Router page, component, or integration adapter |
| `frontend/src/app` | `frontend/src/app/page.tsx` | `page.tsx` | `.tsx` | 137 | Frontend | Next.js App Router page, component, or integration adapter |
| `frontend/src/components/animate-ui/backgrounds` | `frontend/src/components/animate-ui/backgrounds/hole.tsx` | `hole.tsx` | `.tsx` | 14643 | Frontend | Next.js App Router page, component, or integration adapter |
| `frontend/src/components/animate-ui/effects` | `frontend/src/components/animate-ui/effects/CanvasCursor.tsx` | `CanvasCursor.tsx` | `.tsx` | 10367 | Frontend | Next.js App Router page, component, or integration adapter |
| `frontend/src/components/dashboard` | `frontend/src/components/dashboard/ActionModals.tsx` | `ActionModals.tsx` | `.tsx` | 34069 | Frontend | Next.js App Router page, component, or integration adapter |
| `frontend/src/components/dashboard` | `frontend/src/components/dashboard/ContinuityTimeline.tsx` | `ContinuityTimeline.tsx` | `.tsx` | 7653 | Frontend | Next.js App Router page, component, or integration adapter |
| `frontend/src/components/dashboard` | `frontend/src/components/dashboard/DashboardShell.tsx` | `DashboardShell.tsx` | `.tsx` | 66496 | Frontend | Next.js App Router page, component, or integration adapter |
| `frontend/src/components/dashboard` | `frontend/src/components/dashboard/HeroSection.tsx` | `HeroSection.tsx` | `.tsx` | 5184 | Frontend | Next.js App Router page, component, or integration adapter |
| `frontend/src/components/dashboard` | `frontend/src/components/dashboard/LiveOperationsPanels.tsx` | `LiveOperationsPanels.tsx` | `.tsx` | 24806 | Frontend | Next.js App Router page, component, or integration adapter |
| `frontend/src/components/dashboard` | `frontend/src/components/dashboard/mockData.ts` | `mockData.ts` | `.ts` | 22074 | Frontend | Next.js App Router page, component, or integration adapter |
| `frontend/src/components/dashboard` | `frontend/src/components/dashboard/RecentCaptures.tsx` | `RecentCaptures.tsx` | `.tsx` | 7186 | Frontend | Next.js App Router page, component, or integration adapter |
| `frontend/src/components/dashboard` | `frontend/src/components/dashboard/RecoveryPanels.tsx` | `RecoveryPanels.tsx` | `.tsx` | 10156 | Frontend | Next.js App Router page, component, or integration adapter |
| `frontend/src/components/dashboard` | `frontend/src/components/dashboard/RecoveryView.tsx` | `RecoveryView.tsx` | `.tsx` | 24466 | Frontend | Next.js App Router page, component, or integration adapter |
| `frontend/src/components/dashboard` | `frontend/src/components/dashboard/RelayLogo.tsx` | `RelayLogo.tsx` | `.tsx` | 2966 | Frontend | Next.js App Router page, component, or integration adapter |
| `frontend/src/components/dashboard` | `frontend/src/components/dashboard/SessionsView.tsx` | `SessionsView.tsx` | `.tsx` | 17726 | Frontend | Next.js App Router page, component, or integration adapter |
| `frontend/src/components/dashboard` | `frontend/src/components/dashboard/SettingsView.tsx` | `SettingsView.tsx` | `.tsx` | 20178 | Frontend | Next.js App Router page, component, or integration adapter |
| `frontend/src/components/dashboard` | `frontend/src/components/dashboard/Sidebar.tsx` | `Sidebar.tsx` | `.tsx` | 11681 | Frontend | Next.js App Router page, component, or integration adapter |
| `frontend/src/components/dashboard` | `frontend/src/components/dashboard/SnapshotsView.tsx` | `SnapshotsView.tsx` | `.tsx` | 21770 | Frontend | Next.js App Router page, component, or integration adapter |
| `frontend/src/components/dashboard` | `frontend/src/components/dashboard/StatsGrid.tsx` | `StatsGrid.tsx` | `.tsx` | 7754 | Frontend | Next.js App Router page, component, or integration adapter |
| `frontend/src/components/dashboard` | `frontend/src/components/dashboard/StatusPrimitives.tsx` | `StatusPrimitives.tsx` | `.tsx` | 7934 | Frontend | Next.js App Router page, component, or integration adapter |
| `frontend/src/components/dashboard` | `frontend/src/components/dashboard/SyncActivityPanel.tsx` | `SyncActivityPanel.tsx` | `.tsx` | 8419 | Frontend | Next.js App Router page, component, or integration adapter |
| `frontend/src/components/dashboard` | `frontend/src/components/dashboard/SyncActivityView.tsx` | `SyncActivityView.tsx` | `.tsx` | 24174 | Frontend | Next.js App Router page, component, or integration adapter |
| `frontend/src/components/dashboard` | `frontend/src/components/dashboard/TopNav.tsx` | `TopNav.tsx` | `.tsx` | 22562 | Frontend | Next.js App Router page, component, or integration adapter |
| `frontend/src/components/dashboard` | `frontend/src/components/dashboard/types.ts` | `types.ts` | `.ts` | 6467 | Frontend | Next.js App Router page, component, or integration adapter |
| `frontend/src/components` | `frontend/src/components/ThemeProvider.tsx` | `ThemeProvider.tsx` | `.tsx` | 2386 | Frontend | Next.js App Router page, component, or integration adapter |
| `frontend/src/lib` | `frontend/src/lib/dashboardIntegration.test.ts` | `dashboardIntegration.test.ts` | `.ts` | 8368 | Tests | Automated test suite or test helper |
| `frontend/src/lib` | `frontend/src/lib/extensionBridge.ts` | `extensionBridge.ts` | `.ts` | 3679 | Frontend | Next.js App Router page, component, or integration adapter |
| `frontend/src/lib` | `frontend/src/lib/relayApi.ts` | `relayApi.ts` | `.ts` | 13818 | Frontend | Next.js App Router page, component, or integration adapter |
| `frontend/src/lib` | `frontend/src/lib/relayAuth.ts` | `relayAuth.ts` | `.ts` | 7033 | Frontend | Next.js App Router page, component, or integration adapter |
| `frontend/src/lib` | `frontend/src/lib/timeTravelAdapter.ts` | `timeTravelAdapter.ts` | `.ts` | 6675 | Frontend | Next.js App Router page, component, or integration adapter |
| `frontend` | `frontend/tsconfig.json` | `tsconfig.json` | `.json` | 670 | Configuration | TypeScript compiler configuration |
| `frontend` | `frontend/tsconfig.tsbuildinfo` | `tsconfig.tsbuildinfo` | `.tsbuildinfo` | 112920 | Configuration | TypeScript compiler configuration |
| `frontend` | `frontend/vercel.json` | `vercel.json` | `.json` | 182 | Deployment | Frontend Vercel Next.js deployment configuration |
| `.` | `package-lock.json` | `package-lock.json` | `.json` | 1047 | Configuration | Exact NPM dependency lockfile |
| `.` | `package.json` | `package.json` | `.json` | 58 | Configuration | NPM package manifest and scripts |
| `.` | `README.md` | `README.md` | `.md` | 19606 | Documentation | Primary repository overview, setup, and release guide |
| `.` | `render.yaml` | `render.yaml` | `.yaml` | 580 | Deployment | Backend Render web service deployment blueprint |
| `.` | `skills-lock.json` | `skills-lock.json` | `.json` | 362 | Configuration | Local skill lock manifest |

## 4. Excluded `.agents/` Directory Summary

- **Files under `.agents/`:** 86 across 11 directories (UI/UX Pro Max skill definitions, scripts, and CSV catalogs).
