# RELAY Supabase Migration Review & Audit

**Target Supabase Project:** `vosygqlnqfaqytntwoau` (`https://vosygqlnqfaqytntwoau.supabase.co`)  
**Audited Files:** `database/migrations/0001_initial_schema.sql` through `0005_devices_sync_and_conflicts.sql` + additive `0006_live_realtime_and_profile_bootstrap.sql` & `0007_fix_snapshot_storage_rls.sql`

---

## 1. Migration Execution Order & Summary

| Migration | Purpose | Key Objects Created | Audit Outcome |
|---|---|---|---|
| `0001_initial_schema.sql` | Core continuity schema, integrity constraints, indexes & immutability triggers | 12 tables (`profiles`, `user_preferences`, `workspaces`, `workspace_members`, `devices`, `sessions`, `snapshots`, `recovery_points`, `sync_activities`, `notifications`, `background_jobs`, `background_job_dlq`), triggers & helper functions | Valid PostgreSQL 13+ syntax (`gen_random_uuid()` built-in, no `pgcrypto` dependency) |
| `0002_rls_policies.sql` | Multi-tenant RLS isolation, membership helpers, column grants, worker queue isolation, legacy bucket policies | `is_workspace_member(uuid)`, `has_workspace_role(uuid, text[])`, RLS policies across 12 tables, strict `service_role` queue revocations, guarded `snapshot-payloads` storage policies | Valid; note legacy `snapshot-payloads` bucket policies are superseded by `0004` (`relay-snapshots`), and `storage.objects` policy DDL requires privilege-exception guard for SQL Editor |
| `0003_job_queue_functions.sql` | Atomic `SKIP LOCKED` job queue RPCs | 7 `SECURITY DEFINER` RPC functions (`enqueue_background_job`, `claim_next_background_job`, `extend_background_job_lease`, `complete_background_job`, `fail_background_job`, `reclaim_expired_background_jobs`, `release_background_job_lease`), revoked from `PUBLIC`/`anon`/`authenticated` | Valid; service-role-only infrastructure |
| `0004_private_snapshot_storage.sql` | Private Storage bucket `relay-snapshots` + strict path/membership policies | Private bucket `relay-snapshots` (`public = false`, `1 MiB`, `application/json`) + `relay_snapshots_{select,insert,delete_orphan}` policies | Matches `SnapshotStorageService`; requires `insufficient_privilege` guard inside SQL Editor if runner lacks `storage.objects` table ownership |
| `0005_devices_sync_and_conflicts.sql` | Cross-device registration/revocation columns, sync cursor index, conflict resolution ledger | Extends `devices`, adds `idx_snapshots_user_created_id`, creates `snapshot_conflicts` + immutability trigger + RLS policies | Matches `DeviceRepository`, `ConflictRepository`, and `/api/v1/sync/*` routes |
| `0006_live_realtime_and_profile_bootstrap.sql` *(added)* | Fixes fresh-project live signup, snapshot sync status, and Supabase Realtime gaps | `handle_new_auth_user()` trigger on `auth.users` (+ backfill), `sync_uploaded_snapshot_status()` trigger + updated insert RLS for verified uploads, `supabase_realtime` publication additions | Essential for zero-error signup & live Realtime updates |
| `0007_fix_snapshot_storage_rls.sql` *(added)* | Fixes `sess.name` / `s.name` column shadowing in `storage.objects` policies | Updates `relay_snapshots_{select_member,insert_member,delete_orphan}` to qualify `storage.objects.name`, `storage.objects.bucket_id`, `storage.objects.owner` | Fixes upload (`22P02` -> `STORAGE_UNAVAILABLE`) and download RLS evaluation while preserving all isolation guards |

---

## 2. Critical Compatibility & Schema Issues Found vs Fixed

1. **[CRITICAL FIXED] Missing `auth.users` -> `public.profiles` auto-creation trigger:**
   - Every core table (`workspaces.owner_id`, `devices.user_id`, `sessions.user_id`, `snapshots.user_id`, `snapshot_conflicts.user_id`) has a foreign key referencing `public.profiles(id)`, yet `0001`–`0005` never inserted into `public.profiles` upon Auth signup.
   - **Resolution:** Added `public.handle_new_auth_user()` trigger (`AFTER INSERT ON auth.users`, `SECURITY DEFINER`, `SET search_path = ''`) and backfill SQL in `0006`, plus backend `ProfileRepository.ensureProfile()` fallback.
2. **[CRITICAL FIXED] Storage DDL ownership risk (`42501: must be owner of table objects`) in Supabase SQL Editor:**
   - Executing `DROP POLICY` / `CREATE POLICY` on `storage.objects` inside a single `BEGIN ... COMMIT` transaction can fail under the standard `postgres` SQL Editor role on managed Supabase projects.
   - **Resolution:** Wrapped `storage.buckets` and `storage.objects` blocks in `database/RELAY_SUPABASE_SETUP.sql` inside `EXCEPTION WHEN insufficient_privilege THEN RAISE NOTICE ...` so table schema, RLS, triggers, and Realtime never roll back; documented manual Storage UI steps if that notice appears.
3. **[HIGH FIXED] `supabase_realtime` publication missing all RELAY tables:**
   - Migrations `0001`–`0005` never added RELAY tables to `supabase_realtime`.
   - **Resolution:** `0006` adds `sessions`, `snapshots`, `recovery_points`, `devices`, `sync_activities`, `snapshot_conflicts`, and `notifications` idempotently.
4. **[HIGH FIXED] `snapshots.sync_status` remained `'pending'` forever on backend anon-key uploads:**
   - `0002` required `sync_status = 'pending'` on insert and `0001` forbade client-role `UPDATE` on `sync_status`. Since `SnapshotStorageService.uploadPayload()` persists to `relay-snapshots` synchronously before DB metadata insertion, `0006` marks `NEW.sync_status := 'synced'` automatically in a `BEFORE INSERT` trigger *only* when `NEW.storage_object_key IS NOT NULL` and updates the insert RLS check accordingly.

---

## 3. Security Verification Summary

- **RLS Enabled:** All **13** public tables (`profiles`, `user_preferences`, `workspaces`, `workspace_members`, `devices`, `sessions`, `snapshots`, `recovery_points`, `sync_activities`, `notifications`, `background_jobs`, `background_job_dlq`, `snapshot_conflicts`).
- **Tenant Isolation:** Policies scope queries by `auth.uid()` ownership and `public.is_workspace_member(workspace_id)` / `public.has_workspace_role(...)`. Queue tables (`background_jobs`, `background_job_dlq`) and RPCs revoke all privileges from `PUBLIC`, `anon`, and `authenticated`.
- **`SECURITY DEFINER` Safety:** Every `SECURITY DEFINER` function sets `SET search_path = ''` and qualifies `public.*` explicitly.
- **Original Migrations Preserved:** `0001`–`0005` were left unmodified; all additions live cleanly in `0006` and the consolidated `RELAY_SUPABASE_SETUP.sql`.

---

## 4. Validation Limitation

- No live `supabase` CLI or local PostgreSQL binary is installed in this environment, so `RELAY_SUPABASE_SETUP.sql` could not be executed against a local PostgreSQL parser; SQL structure, object ordering, trigger execution order, and RLS rules were verified statically against PostgreSQL 15/16 rules and backend TypeScript repositories.
