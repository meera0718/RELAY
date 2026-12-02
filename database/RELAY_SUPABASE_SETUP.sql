-- =============================================================================
-- RELAY | Consolidated Supabase Fresh-Project Setup SQL
-- Target Supabase Project: vosygqlnqfaqytntwoau
-- Includes: Migrations 0001 -> 0002 -> 0003 -> 0004 -> 0005 -> 0006 -> 0007
-- Instructions: Paste this entire script into Supabase SQL Editor on a FRESH,
--               empty RELAY Supabase PostgreSQL database and click Run.
-- Note: Migrations 0001-0002 create schema objects and base policies without
--       IF NOT EXISTS / DROP IF EXISTS and therefore require an empty database.
--       Migrations 0003-0007 use idempotent DDL (0004 enforces private
--       bucket settings on 'relay-snapshots' via ON CONFLICT DO UPDATE;
--       0007 qualifies storage.objects.name/bucket_id/owner in Storage RLS).
--       Contains NO secrets or remote credentials.
-- =============================================================================

BEGIN;

-- ###########################################################################
-- MIGRATION 0001: Initial Schema, Constraints, Indexes & Triggers
-- ###########################################################################
-- RELAY | Stage 10 / 10.2: Initial Database Schema (Supabase-compatible PostgreSQL)
-- Creates core continuity entities, immutable snapshot metadata, sync audit logs,
-- notifications, persistent job queue, dead-letter queue, indexes, and triggers.

-- Note: gen_random_uuid() is built into PostgreSQL 13+ (pg_catalog), so pgcrypto is not required.

-- ---------------------------------------------------------------------------
-- Trigger Helpers
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.set_updated_at()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.bump_version_and_updated_at()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  -- Always advance version monotonically on row mutation to support optimistic concurrency.
  NEW.version := OLD.version + 1;
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;

-- ---------------------------------------------------------------------------
-- 1. Profiles & User Preferences
-- ---------------------------------------------------------------------------

CREATE TABLE public.profiles (
  id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  username text NULL,
  display_name text NOT NULL DEFAULT '',
  avatar_initials text NOT NULL DEFAULT 'RL',
  role_label text NOT NULL DEFAULT 'Workspace Member',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT profiles_username_format_chk CHECK (
    username IS NULL
    OR (
      char_length(trim(username)) BETWEEN 3 AND 64
      AND username ~ '^[a-zA-Z0-9._-]+$'
    )
  ),
  CONSTRAINT profiles_avatar_initials_chk CHECK (
    char_length(trim(avatar_initials)) BETWEEN 1 AND 4
  )
);

CREATE UNIQUE INDEX idx_profiles_username_lower
  ON public.profiles (lower(username))
  WHERE username IS NOT NULL;

CREATE TRIGGER trg_profiles_updated_at
  BEFORE UPDATE ON public.profiles
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

CREATE TABLE public.user_preferences (
  user_id uuid PRIMARY KEY REFERENCES public.profiles(id) ON DELETE CASCADE,
  auto_capture_interval_sec integer NOT NULL DEFAULT 60,
  notify_on_interruption boolean NOT NULL DEFAULT true,
  notify_on_sync_failure boolean NOT NULL DEFAULT true,
  confirm_before_restore boolean NOT NULL DEFAULT true,
  retain_snapshots_limit integer NOT NULL DEFAULT 25,
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT user_preferences_interval_chk CHECK (auto_capture_interval_sec IN (30, 60, 180)),
  CONSTRAINT user_preferences_retain_limit_chk CHECK (retain_snapshots_limit BETWEEN 1 AND 500),
  CONSTRAINT user_preferences_version_chk CHECK (version >= 1)
);

CREATE TRIGGER trg_user_preferences_version_updated_at
  BEFORE UPDATE ON public.user_preferences
  FOR EACH ROW
  EXECUTE FUNCTION public.bump_version_and_updated_at();

-- ---------------------------------------------------------------------------
-- 2. Workspaces & Workspace Memberships
-- ---------------------------------------------------------------------------

CREATE TABLE public.workspaces (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  name text NOT NULL,
  slug text NOT NULL,
  description text NOT NULL DEFAULT '',
  initials text NOT NULL,
  accent_token text NOT NULL DEFAULT 'accent',
  environment text NOT NULL DEFAULT 'Production',
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT workspaces_name_chk CHECK (char_length(trim(name)) BETWEEN 1 AND 120),
  CONSTRAINT workspaces_slug_chk CHECK (
    slug ~ '^[a-z0-9]+(?:-[a-z0-9]+)*$'
    AND char_length(slug) BETWEEN 2 AND 80
  ),
  CONSTRAINT workspaces_initials_chk CHECK (char_length(trim(initials)) BETWEEN 1 AND 4),
  CONSTRAINT workspaces_accent_token_chk CHECK (
    accent_token IN ('accent', 'accent-secondary', 'success', 'warning')
  ),
  CONSTRAINT workspaces_environment_chk CHECK (
    environment IN ('Production', 'Staging', 'Research')
  ),
  CONSTRAINT workspaces_version_chk CHECK (version >= 1),
  CONSTRAINT workspaces_owner_slug_uniq UNIQUE (owner_id, slug)
);

CREATE INDEX idx_workspaces_owner_id ON public.workspaces (owner_id);

CREATE TRIGGER trg_workspaces_version_updated_at
  BEFORE UPDATE ON public.workspaces
  FOR EACH ROW
  EXECUTE FUNCTION public.bump_version_and_updated_at();

CREATE TABLE public.workspace_members (
  workspace_id uuid NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  role text NOT NULL DEFAULT 'member',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, user_id),
  CONSTRAINT workspace_members_role_chk CHECK (role IN ('owner', 'admin', 'member'))
);

CREATE INDEX idx_workspace_members_user_id
  ON public.workspace_members (user_id, workspace_id);

CREATE TRIGGER trg_workspace_members_updated_at
  BEFORE UPDATE ON public.workspace_members
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

-- Keep workspace owner membership synchronized and prevent privilege escalation or orphan workspaces.
CREATE OR REPLACE FUNCTION public.sync_workspace_owner_membership()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  INSERT INTO public.workspace_members (workspace_id, user_id, role)
  VALUES (NEW.id, NEW.owner_id, 'owner')
  ON CONFLICT (workspace_id, user_id)
  DO UPDATE SET role = 'owner', updated_at = now();

  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_workspaces_owner_membership
  AFTER INSERT ON public.workspaces
  FOR EACH ROW
  EXECUTE FUNCTION public.sync_workspace_owner_membership();

CREATE OR REPLACE FUNCTION public.guard_workspace_owner_change()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF NEW.owner_id IS DISTINCT FROM OLD.owner_id THEN
    -- Only the current owner (or privileged backend context with NULL auth.uid()) may transfer ownership.
    IF auth.uid() IS NOT NULL AND auth.uid() <> OLD.owner_id THEN
      RAISE EXCEPTION 'Only the current workspace owner can transfer ownership';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_workspaces_guard_owner_change
  BEFORE UPDATE OF owner_id ON public.workspaces
  FOR EACH ROW
  EXECUTE FUNCTION public.guard_workspace_owner_change();

CREATE OR REPLACE FUNCTION public.sync_workspace_owner_transfer()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF NEW.owner_id IS DISTINCT FROM OLD.owner_id THEN
    -- Runs AFTER workspaces.owner_id is committed to NEW.owner_id so member guard sees the new owner.
    INSERT INTO public.workspace_members (workspace_id, user_id, role)
    VALUES (NEW.id, NEW.owner_id, 'owner')
    ON CONFLICT (workspace_id, user_id)
    DO UPDATE SET role = 'owner', updated_at = now();

    UPDATE public.workspace_members
    SET role = 'admin', updated_at = now()
    WHERE workspace_id = NEW.id
      AND user_id = OLD.owner_id
      AND role = 'owner';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_workspaces_owner_transfer
  AFTER UPDATE OF owner_id ON public.workspaces
  FOR EACH ROW
  EXECUTE FUNCTION public.sync_workspace_owner_transfer();

CREATE OR REPLACE FUNCTION public.guard_workspace_member_mutation()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_workspace_owner uuid;
BEGIN
  SELECT owner_id INTO v_workspace_owner
  FROM public.workspaces
  WHERE id = COALESCE(NEW.workspace_id, OLD.workspace_id)
  FOR KEY SHARE;

  IF TG_OP = 'DELETE' THEN
    IF OLD.user_id = v_workspace_owner THEN
      RAISE EXCEPTION 'Cannot remove the workspace owner from workspace_members';
    END IF;
    RETURN OLD;
  END IF;

  IF TG_OP = 'UPDATE' THEN
    IF OLD.user_id = v_workspace_owner AND NEW.role <> 'owner' THEN
      RAISE EXCEPTION 'Cannot demote the workspace owner without transferring workspace ownership';
    END IF;
    IF NEW.role = 'owner' AND NEW.user_id <> v_workspace_owner THEN
      RAISE EXCEPTION 'Cannot assign owner role without transferring workspace ownership';
    END IF;
  END IF;

  IF TG_OP = 'INSERT' AND NEW.role = 'owner' AND NEW.user_id <> v_workspace_owner THEN
    RAISE EXCEPTION 'Cannot insert an owner membership for a non-owner user';
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.sync_workspace_owner_membership() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.guard_workspace_owner_change() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.sync_workspace_owner_transfer() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.guard_workspace_member_mutation() FROM PUBLIC, anon, authenticated;

CREATE TRIGGER trg_workspace_members_guard
  BEFORE INSERT OR UPDATE OR DELETE ON public.workspace_members
  FOR EACH ROW
  EXECUTE FUNCTION public.guard_workspace_member_mutation();

-- ---------------------------------------------------------------------------
-- 3. Devices & Sessions
-- ---------------------------------------------------------------------------

CREATE TABLE public.devices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  fingerprint_hash text NOT NULL,
  device_label text NOT NULL,
  browser_label text NOT NULL,
  platform text NOT NULL DEFAULT 'unknown',
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT devices_fingerprint_hash_chk CHECK (fingerprint_hash ~ '^[a-f0-9]{64}$'),
  CONSTRAINT devices_device_label_chk CHECK (char_length(trim(device_label)) BETWEEN 1 AND 120),
  CONSTRAINT devices_browser_label_chk CHECK (char_length(trim(browser_label)) BETWEEN 1 AND 120),
  CONSTRAINT devices_user_fingerprint_uniq UNIQUE (user_id, fingerprint_hash),
  CONSTRAINT devices_id_user_uniq UNIQUE (id, user_id)
);

CREATE INDEX idx_devices_user_last_seen
  ON public.devices (user_id, last_seen_at DESC);

CREATE TRIGGER trg_devices_updated_at
  BEFORE UPDATE ON public.devices
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

CREATE TABLE public.sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES public.workspaces(id) ON DELETE RESTRICT,
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  device_id uuid NOT NULL,
  name text NOT NULL,
  application_label text NOT NULL DEFAULT '',
  domain_label text NOT NULL DEFAULT '',
  category text NOT NULL DEFAULT 'engineering',
  status text NOT NULL DEFAULT 'active',
  source text NOT NULL DEFAULT 'web_sdk',
  last_activity_at timestamptz NOT NULL DEFAULT now(),
  captured_at timestamptz NULL,
  heartbeat_at timestamptz NOT NULL DEFAULT now(),
  is_recoverable boolean NOT NULL DEFAULT false,
  recovery_readiness_percent integer NOT NULL DEFAULT 100,
  tab_count integer NOT NULL DEFAULT 0,
  form_draft_count integer NOT NULL DEFAULT 0,
  scroll_restorable boolean NOT NULL DEFAULT true,
  interruption_reason text NULL,
  latest_snapshot_id uuid NULL,
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT sessions_name_chk CHECK (char_length(trim(name)) BETWEEN 1 AND 160),
  CONSTRAINT sessions_category_chk CHECK (
    category IN ('engineering', 'analytics', 'design', 'docs', 'operations', 'crm')
  ),
  CONSTRAINT sessions_status_chk CHECK (
    status IN ('active', 'idle', 'interrupted', 'recoverable', 'restored')
  ),
  CONSTRAINT sessions_source_chk CHECK (
    source IN ('web_sdk', 'extension', 'manual')
  ),
  CONSTRAINT sessions_readiness_chk CHECK (recovery_readiness_percent BETWEEN 0 AND 100),
  CONSTRAINT sessions_tab_count_chk CHECK (tab_count >= 0),
  CONSTRAINT sessions_form_draft_count_chk CHECK (form_draft_count >= 0),
  CONSTRAINT sessions_version_chk CHECK (version >= 1),
  CONSTRAINT sessions_id_workspace_uniq UNIQUE (id, workspace_id),
  CONSTRAINT sessions_device_owner_fk FOREIGN KEY (device_id, user_id)
    REFERENCES public.devices(id, user_id) ON DELETE RESTRICT
);

CREATE INDEX idx_sessions_workspace_activity
  ON public.sessions (workspace_id, last_activity_at DESC);

CREATE INDEX idx_sessions_workspace_status
  ON public.sessions (workspace_id, status);

CREATE INDEX idx_sessions_stale_heartbeat
  ON public.sessions (status, heartbeat_at ASC)
  WHERE status = 'active';

CREATE INDEX idx_sessions_device_id
  ON public.sessions (device_id);

-- Enforce current workspace membership at session creation time without blocking
-- future membership removal (historical sessions remain intact after member removal).
CREATE OR REPLACE FUNCTION public.enforce_session_creation_membership()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF auth.uid() IS NOT NULL AND auth.uid() <> NEW.user_id THEN
    RAISE EXCEPTION 'Authenticated users may only create sessions for themselves';
  END IF;

  -- FOR SHARE serializes against concurrent DELETE on the workspace_members row.
  PERFORM 1
  FROM public.workspace_members wm
  WHERE wm.workspace_id = NEW.workspace_id
    AND wm.user_id = NEW.user_id
  FOR SHARE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'User % is not an active member of workspace %', NEW.user_id, NEW.workspace_id;
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.enforce_session_creation_membership() FROM PUBLIC, anon, authenticated;

CREATE TRIGGER trg_sessions_require_membership
  BEFORE INSERT ON public.sessions
  FOR EACH ROW
  EXECUTE FUNCTION public.enforce_session_creation_membership();

CREATE OR REPLACE FUNCTION public.enforce_session_identity_immutability()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id
     OR NEW.workspace_id IS DISTINCT FROM OLD.workspace_id
     OR NEW.user_id IS DISTINCT FROM OLD.user_id
     OR NEW.device_id IS DISTINCT FROM OLD.device_id
     OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'Session identity columns (id, workspace_id, user_id, device_id, created_at) are immutable';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_sessions_identity_immutable
  BEFORE UPDATE ON public.sessions
  FOR EACH ROW
  EXECUTE FUNCTION public.enforce_session_identity_immutability();

CREATE TRIGGER trg_sessions_version_updated_at
  BEFORE UPDATE ON public.sessions
  FOR EACH ROW
  EXECUTE FUNCTION public.bump_version_and_updated_at();

-- ---------------------------------------------------------------------------
-- 4. Immutable Snapshots & Recovery Points
-- ---------------------------------------------------------------------------

CREATE TABLE public.snapshots (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES public.workspaces(id) ON DELETE RESTRICT,
  session_id uuid NOT NULL,
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  device_id uuid NOT NULL,
  parent_snapshot_id uuid NULL,
  name text NOT NULL,
  description text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'available',
  sync_status text NOT NULL DEFAULT 'pending',
  trigger text NOT NULL DEFAULT 'manual',
  tab_count integer NOT NULL DEFAULT 0,
  preserved_tabs jsonb NOT NULL DEFAULT '[]'::jsonb,
  form_draft_count integer NOT NULL DEFAULT 0,
  scroll_position_saved boolean NOT NULL DEFAULT false,
  size_bytes bigint NOT NULL DEFAULT 0,
  checksum_sha256 text NOT NULL,
  storage_object_key text NULL,
  idempotency_key text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT snapshots_name_chk CHECK (char_length(trim(name)) BETWEEN 1 AND 160),
  CONSTRAINT snapshots_status_chk CHECK (
    status IN ('available', 'restoring', 'restored', 'expired')
  ),
  CONSTRAINT snapshots_sync_status_chk CHECK (
    sync_status IN ('synced', 'pending', 'syncing', 'failed')
  ),
  CONSTRAINT snapshots_trigger_chk CHECK (
    trigger IN ('auto', 'manual', 'pre-crash')
  ),
  CONSTRAINT snapshots_tab_count_chk CHECK (tab_count >= 0),
  CONSTRAINT snapshots_preserved_tabs_chk CHECK (
    jsonb_typeof(preserved_tabs) = 'array'
    AND jsonb_array_length(preserved_tabs) <= 100
    AND octet_length(preserved_tabs::text) <= 32768
  ),
  CONSTRAINT snapshots_form_draft_count_chk CHECK (form_draft_count >= 0),
  CONSTRAINT snapshots_size_bytes_chk CHECK (size_bytes >= 0),
  CONSTRAINT snapshots_checksum_chk CHECK (
    checksum_sha256 ~ '^(sha256:)?[a-f0-9]{64}$'
  ),
  CONSTRAINT snapshots_storage_key_chk CHECK (
    storage_object_key IS NULL
    OR (
      char_length(trim(storage_object_key)) BETWEEN 1 AND 512
      AND storage_object_key !~ '\.\.'
      AND storage_object_key LIKE (workspace_id::text || '/' || session_id::text || '/%')
      AND split_part(storage_object_key, '/', 3) <> ''
    )
  ),
  CONSTRAINT snapshots_idempotency_key_chk CHECK (
    char_length(trim(idempotency_key)) BETWEEN 8 AND 128
  ),
  CONSTRAINT snapshots_parent_not_self_chk CHECK (
    parent_snapshot_id IS NULL OR parent_snapshot_id <> id
  ),
  CONSTRAINT snapshots_workspace_idempotency_uniq UNIQUE (workspace_id, idempotency_key),
  CONSTRAINT snapshots_id_workspace_uniq UNIQUE (id, workspace_id),
  CONSTRAINT snapshots_id_workspace_session_uniq UNIQUE (id, workspace_id, session_id),
  CONSTRAINT snapshots_session_workspace_fk FOREIGN KEY (session_id, workspace_id)
    REFERENCES public.sessions(id, workspace_id) ON DELETE RESTRICT,
  CONSTRAINT snapshots_device_owner_fk FOREIGN KEY (device_id, user_id)
    REFERENCES public.devices(id, user_id) ON DELETE RESTRICT,
  CONSTRAINT snapshots_parent_lineage_fk FOREIGN KEY (parent_snapshot_id, workspace_id, session_id)
    REFERENCES public.snapshots(id, workspace_id, session_id) ON DELETE RESTRICT
);

CREATE INDEX idx_snapshots_workspace_created
  ON public.snapshots (workspace_id, created_at DESC);

CREATE INDEX idx_snapshots_session_created
  ON public.snapshots (session_id, created_at DESC);

CREATE INDEX idx_snapshots_workspace_sync_status
  ON public.snapshots (workspace_id, sync_status);

CREATE INDEX idx_snapshots_parent_id
  ON public.snapshots (parent_snapshot_id)
  WHERE parent_snapshot_id IS NOT NULL;

ALTER TABLE public.sessions
  ADD CONSTRAINT sessions_latest_snapshot_fk
  FOREIGN KEY (latest_snapshot_id, workspace_id, id)
  REFERENCES public.snapshots(id, workspace_id, session_id)
  ON DELETE RESTRICT
  DEFERRABLE INITIALLY DEFERRED;

-- Preserve snapshot immutability and enforce client status transition boundaries.
-- Permitted client transitions on status:
--   available -> restoring | restored | expired
--   restoring -> restored | available | expired
--   restored  -> restoring | expired
--   expired   -> expired (no-op only; reactivation is forbidden for clients)
-- Server-authoritative sync_status may only be modified by privileged backend/worker roles.
CREATE OR REPLACE FUNCTION public.enforce_snapshot_immutability()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_jwt_claims_raw text := nullif(trim(coalesce(current_setting('request.jwt.claims', true), '')), '');
  v_jwt_claims_json jsonb;
  v_jwt_claims_role text := NULL;
  v_jwt_claims_malformed boolean := false;
  v_legacy_jwt_role text := nullif(trim(coalesce(current_setting('request.jwt.claim.role', true), '')), '');
  v_jwt_role text;
  v_is_client_role boolean := false;
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id
     OR NEW.workspace_id IS DISTINCT FROM OLD.workspace_id
     OR NEW.session_id IS DISTINCT FROM OLD.session_id
     OR NEW.user_id IS DISTINCT FROM OLD.user_id
     OR NEW.device_id IS DISTINCT FROM OLD.device_id
     OR NEW.parent_snapshot_id IS DISTINCT FROM OLD.parent_snapshot_id
     OR NEW.name IS DISTINCT FROM OLD.name
     OR NEW.description IS DISTINCT FROM OLD.description
     OR NEW.trigger IS DISTINCT FROM OLD.trigger
     OR NEW.tab_count IS DISTINCT FROM OLD.tab_count
     OR NEW.preserved_tabs IS DISTINCT FROM OLD.preserved_tabs
     OR NEW.form_draft_count IS DISTINCT FROM OLD.form_draft_count
     OR NEW.scroll_position_saved IS DISTINCT FROM OLD.scroll_position_saved
     OR NEW.size_bytes IS DISTINCT FROM OLD.size_bytes
     OR NEW.checksum_sha256 IS DISTINCT FROM OLD.checksum_sha256
     OR NEW.storage_object_key IS DISTINCT FROM OLD.storage_object_key
     OR NEW.idempotency_key IS DISTINCT FROM OLD.idempotency_key
     OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'Snapshots are immutable; only status and sync_status may transition';
  END IF;

  IF v_jwt_claims_raw IS NOT NULL THEN
    BEGIN
      v_jwt_claims_json := v_jwt_claims_raw::jsonb;
      IF jsonb_typeof(v_jwt_claims_json) = 'object' THEN
        v_jwt_claims_role := nullif(trim(coalesce(v_jwt_claims_json->>'role', '')), '');
      ELSE
        v_jwt_claims_malformed := true;
      END IF;
    EXCEPTION WHEN OTHERS THEN
      v_jwt_claims_role := NULL;
      v_jwt_claims_malformed := true;
    END;
  END IF;

  v_jwt_role := coalesce(v_jwt_claims_role, v_legacy_jwt_role);

  IF v_jwt_claims_malformed
     OR current_user IN ('authenticated', 'anon')
     OR session_user IN ('authenticated', 'anon')
     OR (v_jwt_role IS NOT NULL AND v_jwt_role <> 'service_role') THEN
    v_is_client_role := true;
  ELSIF v_jwt_role = 'service_role' THEN
    v_is_client_role := false;
  ELSE
    v_is_client_role := (auth.uid() IS NOT NULL);
  END IF;

  IF v_is_client_role THEN
    IF NEW.sync_status IS DISTINCT FROM OLD.sync_status THEN
      RAISE EXCEPTION 'Only backend service roles may update snapshot sync_status';
    END IF;

    IF OLD.status = 'expired' AND NEW.status IS DISTINCT FROM 'expired' THEN
      RAISE EXCEPTION 'Expired snapshots cannot be reactivated by clients';
    END IF;

    IF OLD.status = 'restored' AND NEW.status = 'available' THEN
      RAISE EXCEPTION 'Restored snapshots cannot revert directly to available via client update';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_snapshots_immutable
  BEFORE UPDATE ON public.snapshots
  FOR EACH ROW
  EXECUTE FUNCTION public.enforce_snapshot_immutability();

CREATE TABLE public.recovery_points (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES public.workspaces(id) ON DELETE RESTRICT,
  session_id uuid NOT NULL,
  snapshot_id uuid NOT NULL,
  title text NOT NULL,
  description text NOT NULL DEFAULT '',
  priority text NOT NULL DEFAULT 'healthy',
  readiness_percent integer NOT NULL DEFAULT 100,
  status text NOT NULL DEFAULT 'available',
  is_recommended boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT recovery_points_title_chk CHECK (char_length(trim(title)) BETWEEN 1 AND 160),
  CONSTRAINT recovery_points_priority_chk CHECK (
    priority IN ('critical', 'warning', 'healthy', 'informational')
  ),
  CONSTRAINT recovery_points_readiness_chk CHECK (readiness_percent BETWEEN 0 AND 100),
  CONSTRAINT recovery_points_status_chk CHECK (
    status IN ('available', 'restoring', 'restored', 'expired')
  ),
  CONSTRAINT recovery_points_snapshot_tuple_fk
    FOREIGN KEY (snapshot_id, workspace_id, session_id)
    REFERENCES public.snapshots(id, workspace_id, session_id)
    ON DELETE RESTRICT
);

CREATE INDEX idx_recovery_points_workspace_created
  ON public.recovery_points (workspace_id, created_at DESC);

CREATE INDEX idx_recovery_points_session
  ON public.recovery_points (session_id, is_recommended);

CREATE OR REPLACE FUNCTION public.enforce_recovery_point_immutability()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_jwt_claims_raw text := nullif(trim(coalesce(current_setting('request.jwt.claims', true), '')), '');
  v_jwt_claims_json jsonb;
  v_jwt_claims_role text := NULL;
  v_jwt_claims_malformed boolean := false;
  v_legacy_jwt_role text := nullif(trim(coalesce(current_setting('request.jwt.claim.role', true), '')), '');
  v_jwt_role text;
  v_is_client_role boolean := false;
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id
     OR NEW.workspace_id IS DISTINCT FROM OLD.workspace_id
     OR NEW.session_id IS DISTINCT FROM OLD.session_id
     OR NEW.snapshot_id IS DISTINCT FROM OLD.snapshot_id
     OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'Recovery point identity and linkage (id, workspace_id, session_id, snapshot_id, created_at) are immutable';
  END IF;

  IF v_jwt_claims_raw IS NOT NULL THEN
    BEGIN
      v_jwt_claims_json := v_jwt_claims_raw::jsonb;
      IF jsonb_typeof(v_jwt_claims_json) = 'object' THEN
        v_jwt_claims_role := nullif(trim(coalesce(v_jwt_claims_json->>'role', '')), '');
      ELSE
        v_jwt_claims_malformed := true;
      END IF;
    EXCEPTION WHEN OTHERS THEN
      v_jwt_claims_role := NULL;
      v_jwt_claims_malformed := true;
    END;
  END IF;

  v_jwt_role := coalesce(v_jwt_claims_role, v_legacy_jwt_role);

  IF v_jwt_claims_malformed
     OR current_user IN ('authenticated', 'anon')
     OR session_user IN ('authenticated', 'anon')
     OR (v_jwt_role IS NOT NULL AND v_jwt_role <> 'service_role') THEN
    v_is_client_role := true;
  ELSIF v_jwt_role = 'service_role' THEN
    v_is_client_role := false;
  ELSE
    v_is_client_role := (auth.uid() IS NOT NULL);
  END IF;

  IF v_is_client_role AND OLD.status = 'expired' AND NEW.status IS DISTINCT FROM 'expired' THEN
    RAISE EXCEPTION 'Expired recovery points cannot be reactivated by clients';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_recovery_points_identity_immutable
  BEFORE UPDATE ON public.recovery_points
  FOR EACH ROW
  EXECUTE FUNCTION public.enforce_recovery_point_immutability();

CREATE TRIGGER trg_recovery_points_updated_at
  BEFORE UPDATE ON public.recovery_points
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

-- ---------------------------------------------------------------------------
-- 5. Sync Activities & Notifications
-- ---------------------------------------------------------------------------

CREATE TABLE public.sync_activities (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES public.workspaces(id) ON DELETE RESTRICT,
  session_id uuid NULL,
  snapshot_id uuid NULL,
  actor_user_id uuid NULL REFERENCES public.profiles(id) ON DELETE SET NULL,
  category text NOT NULL,
  title text NOT NULL,
  description text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'pending',
  payload_bytes bigint NULL,
  retry_count integer NOT NULL DEFAULT 0,
  error_message text NULL,
  idempotency_key text NULL,
  correlation_id uuid NOT NULL DEFAULT gen_random_uuid(),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT sync_activities_category_chk CHECK (
    category IN ('capture', 'restore', 'sync', 'recovery', 'connection', 'workspace')
  ),
  CONSTRAINT sync_activities_title_chk CHECK (char_length(trim(title)) BETWEEN 1 AND 160),
  CONSTRAINT sync_activities_status_chk CHECK (
    status IN ('synced', 'pending', 'syncing', 'failed')
  ),
  CONSTRAINT sync_activities_payload_bytes_chk CHECK (
    payload_bytes IS NULL OR payload_bytes >= 0
  ),
  CONSTRAINT sync_activities_retry_count_chk CHECK (retry_count >= 0),
  CONSTRAINT sync_activities_idempotency_key_chk CHECK (
    idempotency_key IS NULL OR char_length(trim(idempotency_key)) BETWEEN 8 AND 128
  ),
  CONSTRAINT sync_activities_session_workspace_fk
    FOREIGN KEY (session_id, workspace_id)
    REFERENCES public.sessions(id, workspace_id)
    ON DELETE RESTRICT,
  CONSTRAINT sync_activities_snapshot_workspace_fk
    FOREIGN KEY (snapshot_id, workspace_id)
    REFERENCES public.snapshots(id, workspace_id)
    ON DELETE RESTRICT
);

CREATE UNIQUE INDEX idx_sync_activities_workspace_idempotency
  ON public.sync_activities (workspace_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

CREATE INDEX idx_sync_activities_workspace_created
  ON public.sync_activities (workspace_id, created_at DESC);

CREATE INDEX idx_sync_activities_workspace_status
  ON public.sync_activities (workspace_id, status);

CREATE INDEX idx_sync_activities_correlation_id
  ON public.sync_activities (correlation_id);

CREATE OR REPLACE FUNCTION public.enforce_sync_activity_immutability()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_jwt_claims_raw text := nullif(trim(coalesce(current_setting('request.jwt.claims', true), '')), '');
  v_jwt_claims_json jsonb;
  v_jwt_claims_role text := NULL;
  v_jwt_claims_malformed boolean := false;
  v_legacy_jwt_role text := nullif(trim(coalesce(current_setting('request.jwt.claim.role', true), '')), '');
  v_jwt_role text;
  v_is_client_context boolean := false;
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id
     OR NEW.workspace_id IS DISTINCT FROM OLD.workspace_id
     OR NEW.session_id IS DISTINCT FROM OLD.session_id
     OR NEW.snapshot_id IS DISTINCT FROM OLD.snapshot_id
     OR NEW.actor_user_id IS DISTINCT FROM OLD.actor_user_id
     OR NEW.category IS DISTINCT FROM OLD.category
     OR NEW.title IS DISTINCT FROM OLD.title
     OR NEW.description IS DISTINCT FROM OLD.description
     OR NEW.payload_bytes IS DISTINCT FROM OLD.payload_bytes
     OR NEW.idempotency_key IS DISTINCT FROM OLD.idempotency_key
     OR NEW.correlation_id IS DISTINCT FROM OLD.correlation_id
     OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'Sync activity audit metadata is immutable; only status, retry_count, and error_message may update';
  END IF;

  IF v_jwt_claims_raw IS NOT NULL THEN
    BEGIN
      v_jwt_claims_json := v_jwt_claims_raw::jsonb;
      IF jsonb_typeof(v_jwt_claims_json) = 'object' THEN
        v_jwt_claims_role := nullif(trim(coalesce(v_jwt_claims_json->>'role', '')), '');
      ELSE
        v_jwt_claims_malformed := true;
      END IF;
    EXCEPTION WHEN OTHERS THEN
      v_jwt_claims_role := NULL;
      v_jwt_claims_malformed := true;
    END;
  END IF;

  -- Prefer modern JSON request.jwt.claims->>'role' and fall back to legacy request.jwt.claim.role.
  v_jwt_role := coalesce(v_jwt_claims_role, v_legacy_jwt_role);

  -- Trust JWT role when present (so service_role JWTs with a sub claim are not misclassified),
  -- fail closed on malformed claims, and block authenticated/anon roles across all contexts.
  IF v_jwt_claims_malformed
     OR current_user IN ('authenticated', 'anon')
     OR session_user IN ('authenticated', 'anon')
     OR (v_jwt_role IS NOT NULL AND v_jwt_role <> 'service_role') THEN
    v_is_client_context := true;
  ELSIF v_jwt_role = 'service_role' THEN
    v_is_client_context := false;
  ELSE
    v_is_client_context := (auth.uid() IS NOT NULL);
  END IF;

  IF v_is_client_context THEN
    IF NEW.status IS DISTINCT FROM OLD.status
       OR NEW.retry_count IS DISTINCT FROM OLD.retry_count
       OR NEW.error_message IS DISTINCT FROM OLD.error_message THEN
      RAISE EXCEPTION 'Only trusted backend service roles may modify sync_activities status, retry_count, or error_message';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_sync_activities_audit_immutable
  BEFORE UPDATE ON public.sync_activities
  FOR EACH ROW
  EXECUTE FUNCTION public.enforce_sync_activity_immutability();

CREATE TRIGGER trg_sync_activities_updated_at
  BEFORE UPDATE ON public.sync_activities
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

CREATE TABLE public.notifications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  type text NOT NULL,
  title text NOT NULL,
  message text NOT NULL DEFAULT '',
  read boolean NOT NULL DEFAULT false,
  read_at timestamptz NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT notifications_type_chk CHECK (type IN ('success', 'error', 'warning', 'info')),
  CONSTRAINT notifications_title_chk CHECK (char_length(trim(title)) BETWEEN 1 AND 160),
  CONSTRAINT notifications_workspace_member_fk
    FOREIGN KEY (workspace_id, user_id)
    REFERENCES public.workspace_members(workspace_id, user_id)
    ON DELETE CASCADE
);

CREATE INDEX idx_notifications_user_workspace_created
  ON public.notifications (user_id, workspace_id, created_at DESC);

CREATE INDEX idx_notifications_user_unread
  ON public.notifications (user_id, read)
  WHERE read = false;

CREATE TRIGGER trg_notifications_updated_at
  BEFORE UPDATE ON public.notifications
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

-- ---------------------------------------------------------------------------
-- 6. Persistent Background Job Queue & Dead-Letter Queue
-- ---------------------------------------------------------------------------

CREATE TABLE public.background_jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  actor_user_id uuid NULL REFERENCES public.profiles(id) ON DELETE SET NULL,
  job_type text NOT NULL,
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  status text NOT NULL DEFAULT 'pending',
  priority integer NOT NULL DEFAULT 100,
  idempotency_key text NOT NULL,
  attempts integer NOT NULL DEFAULT 0,
  max_attempts integer NOT NULL DEFAULT 5,
  run_at timestamptz NOT NULL DEFAULT now(),
  locked_by text NULL,
  last_worker_id text NULL,
  locked_at timestamptz NULL,
  lease_expires_at timestamptz NULL,
  completed_at timestamptz NULL,
  last_error text NULL,
  correlation_id uuid NOT NULL DEFAULT gen_random_uuid(),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT background_jobs_type_chk CHECK (
    job_type IN (
      'verify_snapshot_payload',
      'detect_stale_sessions',
      'enforce_retention_policy',
      'retry_sync_dispatch',
      'deliver_notification'
    )
  ),
  CONSTRAINT background_jobs_payload_object_chk CHECK (jsonb_typeof(payload) = 'object'),
  -- Note: 'failed' is intentionally reserved for future manual-halt/diagnostic states;
  -- automated worker functions currently transition pending <-> running -> completed | dead_letter.
  CONSTRAINT background_jobs_status_chk CHECK (
    status IN ('pending', 'running', 'completed', 'failed', 'dead_letter')
  ),
  CONSTRAINT background_jobs_priority_chk CHECK (priority BETWEEN 1 AND 1000),
  CONSTRAINT background_jobs_idempotency_key_chk CHECK (
    char_length(trim(idempotency_key)) BETWEEN 8 AND 128
  ),
  CONSTRAINT background_jobs_attempts_chk CHECK (attempts >= 0),
  CONSTRAINT background_jobs_max_attempts_chk CHECK (max_attempts BETWEEN 1 AND 25),
  CONSTRAINT background_jobs_running_lease_chk CHECK (
    status <> 'running'
    OR (
      locked_by IS NOT NULL
      AND locked_at IS NOT NULL
      AND lease_expires_at IS NOT NULL
    )
  ),
  CONSTRAINT background_jobs_type_idempotency_uniq UNIQUE (job_type, idempotency_key)
);

CREATE INDEX idx_background_jobs_pending_claim
  ON public.background_jobs (priority ASC, run_at ASC, created_at ASC)
  WHERE status = 'pending';

CREATE INDEX idx_background_jobs_expired_leases
  ON public.background_jobs (lease_expires_at ASC)
  WHERE status = 'running';

CREATE INDEX idx_background_jobs_workspace_created
  ON public.background_jobs (workspace_id, created_at DESC)
  WHERE workspace_id IS NOT NULL;

CREATE INDEX idx_background_jobs_correlation_id
  ON public.background_jobs (correlation_id);

CREATE TRIGGER trg_background_jobs_updated_at
  BEFORE UPDATE ON public.background_jobs
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

CREATE TABLE public.background_job_dlq (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  original_job_id uuid NOT NULL UNIQUE REFERENCES public.background_jobs(id) ON DELETE RESTRICT,
  workspace_id uuid NULL REFERENCES public.workspaces(id) ON DELETE SET NULL,
  job_type text NOT NULL,
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  idempotency_key text NOT NULL,
  attempts integer NOT NULL,
  max_attempts integer NOT NULL,
  final_error text NOT NULL,
  correlation_id uuid NOT NULL,
  failed_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT background_job_dlq_attempts_chk CHECK (attempts >= 1),
  CONSTRAINT background_job_dlq_max_attempts_chk CHECK (max_attempts >= 1),
  CONSTRAINT background_job_dlq_payload_object_chk CHECK (jsonb_typeof(payload) = 'object')
);

CREATE INDEX idx_background_job_dlq_failed_at
  ON public.background_job_dlq (failed_at DESC);

CREATE INDEX idx_background_job_dlq_workspace
  ON public.background_job_dlq (workspace_id, failed_at DESC)
  WHERE workspace_id IS NOT NULL;

-- ###########################################################################
-- MIGRATION 0002: Row Level Security Policies & Grants
-- (Storage DDL guarded against insufficient_privilege in SQL Editor)
-- ###########################################################################
-- RELAY | Stage 10: Row Level Security (RLS) Policies & Access Model
-- Enforces strict user ownership, workspace membership isolation, role boundaries,
-- worker-only queue protection, and guarded private Storage policies.

-- ---------------------------------------------------------------------------
-- 1. Membership & Role Helper Functions
-- ---------------------------------------------------------------------------
-- SECURITY DEFINER with empty search_path avoids recursive RLS evaluation on
-- workspace_members while ensuring only public schema objects are referenced.

CREATE OR REPLACE FUNCTION public.is_workspace_member(p_workspace_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT auth.uid() IS NOT NULL
    AND EXISTS (
      SELECT 1
      FROM public.workspace_members wm
      WHERE wm.workspace_id = p_workspace_id
        AND wm.user_id = auth.uid()
    );
$$;

CREATE OR REPLACE FUNCTION public.has_workspace_role(
  p_workspace_id uuid,
  p_roles text[]
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT auth.uid() IS NOT NULL
    AND EXISTS (
      SELECT 1
      FROM public.workspace_members wm
      WHERE wm.workspace_id = p_workspace_id
        AND wm.user_id = auth.uid()
        AND wm.role = ANY(p_roles)
    );
$$;

REVOKE ALL ON FUNCTION public.is_workspace_member(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_workspace_member(uuid) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.has_workspace_role(uuid, text[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.has_workspace_role(uuid, text[]) TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 2. Enable RLS Across All Tables
-- ---------------------------------------------------------------------------

ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.user_preferences ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.workspaces ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.workspace_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.devices ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.snapshots ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.recovery_points ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sync_activities ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.notifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.background_jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.background_job_dlq ENABLE ROW LEVEL SECURITY;

-- ---------------------------------------------------------------------------
-- 3. Profiles & User Preferences Policies
-- ---------------------------------------------------------------------------

CREATE POLICY profiles_select_own
  ON public.profiles
  FOR SELECT
  TO authenticated
  USING (auth.uid() = id);

CREATE POLICY profiles_insert_own
  ON public.profiles
  FOR INSERT
  TO authenticated
  WITH CHECK (auth.uid() = id);

CREATE POLICY profiles_update_own
  ON public.profiles
  FOR UPDATE
  TO authenticated
  USING (auth.uid() = id)
  WITH CHECK (auth.uid() = id);

CREATE POLICY user_preferences_select_own
  ON public.user_preferences
  FOR SELECT
  TO authenticated
  USING (auth.uid() = user_id);

CREATE POLICY user_preferences_insert_own
  ON public.user_preferences
  FOR INSERT
  TO authenticated
  WITH CHECK (auth.uid() = user_id);

CREATE POLICY user_preferences_update_own
  ON public.user_preferences
  FOR UPDATE
  TO authenticated
  USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);

-- ---------------------------------------------------------------------------
-- 4. Workspaces & Workspace Members Policies
-- ---------------------------------------------------------------------------

-- Workspace owner can always read their own workspace directly (including during
-- INSERT ... RETURNING * before AFTER INSERT trigger inserts workspace_members).
CREATE POLICY workspaces_select_member
  ON public.workspaces
  FOR SELECT
  TO authenticated
  USING (
    auth.uid() = owner_id
    OR public.is_workspace_member(id)
  );

CREATE POLICY workspaces_insert_owner
  ON public.workspaces
  FOR INSERT
  TO authenticated
  WITH CHECK (auth.uid() = owner_id);

-- Note: trg_workspaces_guard_owner_change enforces that admins cannot transfer owner_id.
CREATE POLICY workspaces_update_admin_or_owner
  ON public.workspaces
  FOR UPDATE
  TO authenticated
  USING (public.has_workspace_role(id, ARRAY['owner', 'admin']))
  WITH CHECK (public.has_workspace_role(id, ARRAY['owner', 'admin']));

CREATE POLICY workspaces_delete_owner_only
  ON public.workspaces
  FOR DELETE
  TO authenticated
  USING (auth.uid() = owner_id);

CREATE POLICY workspace_members_select_member
  ON public.workspace_members
  FOR SELECT
  TO authenticated
  USING (public.is_workspace_member(workspace_id));

-- Only owners can add admins; admins may only add standard members; nobody can self-promote.
CREATE POLICY workspace_members_insert_authorized
  ON public.workspace_members
  FOR INSERT
  TO authenticated
  WITH CHECK (
    (
      role = 'member'
      AND public.has_workspace_role(workspace_id, ARRAY['owner', 'admin'])
    )
    OR (
      role = 'admin'
      AND public.has_workspace_role(workspace_id, ARRAY['owner'])
    )
  );

-- Only workspace owners can change member roles, and never directly to 'owner'.
CREATE POLICY workspace_members_update_owner_only
  ON public.workspace_members
  FOR UPDATE
  TO authenticated
  USING (public.has_workspace_role(workspace_id, ARRAY['owner']))
  WITH CHECK (
    public.has_workspace_role(workspace_id, ARRAY['owner'])
    AND role IN ('admin', 'member')
  );

CREATE POLICY workspace_members_delete_authorized
  ON public.workspace_members
  FOR DELETE
  TO authenticated
  USING (
    (
      role <> 'owner'
      AND public.has_workspace_role(workspace_id, ARRAY['owner'])
    )
    OR (
      role = 'member'
      AND public.has_workspace_role(workspace_id, ARRAY['admin'])
    )
    OR (
      role <> 'owner'
      AND auth.uid() = user_id
    )
  );

-- ---------------------------------------------------------------------------
-- 5. Devices & Sessions Policies
-- ---------------------------------------------------------------------------

CREATE POLICY devices_select_own
  ON public.devices
  FOR SELECT
  TO authenticated
  USING (auth.uid() = user_id);

CREATE POLICY devices_insert_own
  ON public.devices
  FOR INSERT
  TO authenticated
  WITH CHECK (auth.uid() = user_id);

CREATE POLICY devices_update_own
  ON public.devices
  FOR UPDATE
  TO authenticated
  USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);

CREATE POLICY devices_delete_own
  ON public.devices
  FOR DELETE
  TO authenticated
  USING (auth.uid() = user_id);

CREATE POLICY sessions_select_member
  ON public.sessions
  FOR SELECT
  TO authenticated
  USING (public.is_workspace_member(workspace_id));

CREATE POLICY sessions_insert_member_own_device
  ON public.sessions
  FOR INSERT
  TO authenticated
  WITH CHECK (
    auth.uid() = user_id
    AND public.is_workspace_member(workspace_id)
    AND EXISTS (
      SELECT 1
      FROM public.devices d
      WHERE d.id = device_id
        AND d.user_id = auth.uid()
    )
  );

CREATE POLICY sessions_update_owner_admin_or_creator
  ON public.sessions
  FOR UPDATE
  TO authenticated
  USING (
    public.is_workspace_member(workspace_id)
    AND (
      auth.uid() = user_id
      OR public.has_workspace_role(workspace_id, ARRAY['owner', 'admin'])
    )
  )
  WITH CHECK (
    public.is_workspace_member(workspace_id)
    AND (
      auth.uid() = user_id
      OR public.has_workspace_role(workspace_id, ARRAY['owner', 'admin'])
    )
  );

CREATE POLICY sessions_delete_admin_or_owner
  ON public.sessions
  FOR DELETE
  TO authenticated
  USING (public.has_workspace_role(workspace_id, ARRAY['owner', 'admin']));

-- ---------------------------------------------------------------------------
-- 6. Snapshots & Recovery Points Policies
-- ---------------------------------------------------------------------------
-- Snapshots have no DELETE policy for clients. Column-level GRANT + trg_snapshots_immutable
-- restrict authenticated clients to updating status only (sync_status is server-authoritative).

CREATE POLICY snapshots_select_member
  ON public.snapshots
  FOR SELECT
  TO authenticated
  USING (public.is_workspace_member(workspace_id));

CREATE POLICY snapshots_insert_member_own_user
  ON public.snapshots
  FOR INSERT
  TO authenticated
  WITH CHECK (
    auth.uid() = user_id
    AND sync_status = 'pending'
    AND public.is_workspace_member(workspace_id)
    AND EXISTS (
      SELECT 1
      FROM public.devices d
      WHERE d.id = device_id
        AND d.user_id = auth.uid()
    )
  );

CREATE POLICY snapshots_update_status_member
  ON public.snapshots
  FOR UPDATE
  TO authenticated
  USING (
    public.is_workspace_member(workspace_id)
    AND (
      auth.uid() = user_id
      OR public.has_workspace_role(workspace_id, ARRAY['owner', 'admin'])
    )
  )
  WITH CHECK (
    public.is_workspace_member(workspace_id)
    AND (
      auth.uid() = user_id
      OR public.has_workspace_role(workspace_id, ARRAY['owner', 'admin'])
    )
  );

REVOKE UPDATE ON public.snapshots FROM authenticated;
GRANT UPDATE (status) ON public.snapshots TO authenticated;

CREATE POLICY recovery_points_select_member
  ON public.recovery_points
  FOR SELECT
  TO authenticated
  USING (public.is_workspace_member(workspace_id));

CREATE POLICY recovery_points_insert_member
  ON public.recovery_points
  FOR INSERT
  TO authenticated
  WITH CHECK (
    public.is_workspace_member(recovery_points.workspace_id)
    AND EXISTS (
      SELECT 1
      FROM public.snapshots s
      WHERE s.id = recovery_points.snapshot_id
        AND s.workspace_id = recovery_points.workspace_id
        AND s.session_id = recovery_points.session_id
        AND s.user_id = auth.uid()
    )
  );

CREATE POLICY recovery_points_update_member
  ON public.recovery_points
  FOR UPDATE
  TO authenticated
  USING (
    public.is_workspace_member(recovery_points.workspace_id)
    AND (
      public.has_workspace_role(recovery_points.workspace_id, ARRAY['owner', 'admin'])
      OR EXISTS (
        SELECT 1
        FROM public.snapshots s
        WHERE s.id = recovery_points.snapshot_id
          AND s.user_id = auth.uid()
      )
    )
  )
  WITH CHECK (
    public.is_workspace_member(recovery_points.workspace_id)
    AND (
      public.has_workspace_role(recovery_points.workspace_id, ARRAY['owner', 'admin'])
      OR EXISTS (
        SELECT 1
        FROM public.snapshots s
        WHERE s.id = recovery_points.snapshot_id
          AND s.user_id = auth.uid()
      )
    )
  );

REVOKE UPDATE ON public.recovery_points FROM authenticated;
GRANT UPDATE (status) ON public.recovery_points TO authenticated;

-- ---------------------------------------------------------------------------
-- 7. Sync Activities & Notifications Policies
-- ---------------------------------------------------------------------------

CREATE POLICY sync_activities_select_member
  ON public.sync_activities
  FOR SELECT
  TO authenticated
  USING (public.is_workspace_member(workspace_id));

-- Client-created audit records must attribute the authenticated actor (never NULL)
-- and cannot assert a server-authoritative 'synced' outcome on insert.
CREATE POLICY sync_activities_insert_member
  ON public.sync_activities
  FOR INSERT
  TO authenticated
  WITH CHECK (
    public.is_workspace_member(workspace_id)
    AND actor_user_id = auth.uid()
    AND status <> 'synced'
  );

-- Authenticated browser clients have no UPDATE or DELETE privileges on sync_activities.
-- Authoritative status, retry_count, and error_message updates belong strictly to service_role.
REVOKE ALL ON public.sync_activities FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT ON public.sync_activities TO authenticated;
GRANT ALL ON public.sync_activities TO service_role;

CREATE POLICY notifications_select_recipient
  ON public.notifications
  FOR SELECT
  TO authenticated
  USING (
    auth.uid() = user_id
    AND public.is_workspace_member(workspace_id)
  );

CREATE POLICY notifications_insert_recipient_or_admin
  ON public.notifications
  FOR INSERT
  TO authenticated
  WITH CHECK (
    public.is_workspace_member(workspace_id)
    AND (
      auth.uid() = user_id
      OR public.has_workspace_role(workspace_id, ARRAY['owner', 'admin'])
    )
  );

CREATE POLICY notifications_update_recipient
  ON public.notifications
  FOR UPDATE
  TO authenticated
  USING (
    auth.uid() = user_id
    AND public.is_workspace_member(workspace_id)
  )
  WITH CHECK (
    auth.uid() = user_id
    AND public.is_workspace_member(workspace_id)
  );

CREATE POLICY notifications_delete_recipient
  ON public.notifications
  FOR DELETE
  TO authenticated
  USING (
    auth.uid() = user_id
    AND public.is_workspace_member(workspace_id)
  );

-- ---------------------------------------------------------------------------
-- 8. Background Jobs & Dead-Letter Queue (Strict Worker/Service-Role Only)
-- ---------------------------------------------------------------------------
-- RLS is enabled with zero permissive policies for anon/authenticated, plus explicit REVOKE.
-- Only service_role (and SECURITY DEFINER queue functions granted to service_role) may access.

REVOKE ALL ON public.background_jobs FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.background_job_dlq FROM PUBLIC, anon, authenticated;

GRANT ALL ON public.background_jobs TO service_role;
GRANT ALL ON public.background_job_dlq TO service_role;

-- ---------------------------------------------------------------------------
-- 9. Guarded Supabase Storage Policies (Private Bucket: snapshot-payloads)
-- ---------------------------------------------------------------------------
-- Expected object path format: <workspace_id>/<session_id>/<snapshot_id>.json.gz
-- Guarded with to_regclass so this migration does not assume Storage schema or bucket pre-exists.
-- Note: On hosted Supabase, executing DDL against storage.objects requires the migration runner
-- to hold ownership/supabase_storage_admin privileges, and the private bucket 'snapshot-payloads'
-- must be provisioned separately during environment setup.

DO $$
BEGIN
  IF to_regclass('storage.objects') IS NOT NULL THEN
    DROP POLICY IF EXISTS snapshot_payloads_select_member ON storage.objects;
    DROP POLICY IF EXISTS snapshot_payloads_insert_member ON storage.objects;
    DROP POLICY IF EXISTS snapshot_payloads_delete_admin ON storage.objects;

    CREATE POLICY snapshot_payloads_select_member
      ON storage.objects
      FOR SELECT
      TO authenticated
      USING (
        CASE
          WHEN bucket_id = 'snapshot-payloads'
               AND name !~ '\.\.'
               AND split_part(name, '/', 1) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
               AND split_part(name, '/', 2) <> ''
               AND split_part(name, '/', 3) <> ''
          THEN public.is_workspace_member((split_part(name, '/', 1))::uuid)
          ELSE false
        END
      );

    CREATE POLICY snapshot_payloads_insert_member
      ON storage.objects
      FOR INSERT
      TO authenticated
      WITH CHECK (
        CASE
          WHEN bucket_id = 'snapshot-payloads'
               AND name !~ '\.\.'
               AND split_part(name, '/', 1) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
               AND split_part(name, '/', 2) <> ''
               AND split_part(name, '/', 3) <> ''
          THEN public.is_workspace_member((split_part(name, '/', 1))::uuid)
          ELSE false
        END
      );

    CREATE POLICY snapshot_payloads_delete_admin
      ON storage.objects
      FOR DELETE
      TO authenticated
      USING (
        CASE
          WHEN bucket_id = 'snapshot-payloads'
               AND name !~ '\.\.'
               AND split_part(name, '/', 1) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
               AND split_part(name, '/', 2) <> ''
               AND split_part(name, '/', 3) <> ''
          THEN public.has_workspace_role((split_part(name, '/', 1))::uuid, ARRAY['owner', 'admin'])
          ELSE false
        END
      );
  END IF;
EXCEPTION WHEN insufficient_privilege THEN
  RAISE NOTICE 'Skipping legacy snapshot-payloads storage policy DDL due to insufficient privilege.';
END
$$;

-- ###########################################################################
-- MIGRATION 0003: Atomic Background Job Queue Functions
-- ###########################################################################
-- RELAY | Stage 10: Atomic Background Job Queue Functions
-- Implements idempotent job enqueueing, SKIP LOCKED claiming, lease extension,
-- worker-owned completion/failure, capped exponential backoff with jitter,
-- dead-letter promotion, expired-lease reclamation, and graceful lease release.

-- ---------------------------------------------------------------------------
-- 1. Idempotent Enqueue
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.enqueue_background_job(
  p_job_type text,
  p_idempotency_key text,
  p_payload jsonb DEFAULT '{}'::jsonb,
  p_workspace_id uuid DEFAULT NULL,
  p_actor_user_id uuid DEFAULT NULL,
  p_priority integer DEFAULT 100,
  p_max_attempts integer DEFAULT 5,
  p_run_at timestamptz DEFAULT now(),
  p_correlation_id uuid DEFAULT gen_random_uuid()
)
RETURNS public.background_jobs
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_job public.background_jobs;
  v_key text := trim(coalesce(p_idempotency_key, ''));
BEGIN
  IF char_length(v_key) < 8 OR char_length(v_key) > 128 THEN
    RAISE EXCEPTION 'idempotency_key must be between 8 and 128 characters';
  END IF;

  IF p_payload IS NULL OR jsonb_typeof(p_payload) <> 'object' THEN
    RAISE EXCEPTION 'payload must be a JSON object';
  END IF;

  IF p_priority IS NULL OR p_priority < 1 OR p_priority > 1000 THEN
    RAISE EXCEPTION 'priority must be between 1 and 1000';
  END IF;

  IF p_max_attempts IS NULL OR p_max_attempts < 1 OR p_max_attempts > 25 THEN
    RAISE EXCEPTION 'max_attempts must be between 1 and 25';
  END IF;

  INSERT INTO public.background_jobs (
    workspace_id,
    actor_user_id,
    job_type,
    payload,
    status,
    priority,
    idempotency_key,
    max_attempts,
    run_at,
    correlation_id
  )
  VALUES (
    p_workspace_id,
    p_actor_user_id,
    p_job_type,
    p_payload,
    'pending',
    p_priority,
    v_key,
    p_max_attempts,
    coalesce(p_run_at, now()),
    coalesce(p_correlation_id, gen_random_uuid())
  )
  ON CONFLICT (job_type, idempotency_key) DO NOTHING
  RETURNING * INTO v_job;

  IF NOT FOUND THEN
    SELECT *
    INTO v_job
    FROM public.background_jobs bj
    WHERE bj.job_type = p_job_type
      AND bj.idempotency_key = v_key;
  END IF;

  RETURN v_job;
END;
$$;

-- ---------------------------------------------------------------------------
-- 2. Atomic Claim (FOR UPDATE SKIP LOCKED)
-- ---------------------------------------------------------------------------
-- Increments attempts at claim time so hard worker crashes before failure
-- reporting still count toward max_attempts and eventually dead-letter.

CREATE OR REPLACE FUNCTION public.claim_next_background_job(
  p_worker_id text,
  p_lease_seconds integer DEFAULT 60,
  p_job_types text[] DEFAULT NULL
)
RETURNS SETOF public.background_jobs
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now timestamptz := now();
  v_worker text := trim(coalesce(p_worker_id, ''));
BEGIN
  IF char_length(v_worker) = 0 THEN
    RAISE EXCEPTION 'worker_id is required';
  END IF;

  IF p_lease_seconds IS NULL OR p_lease_seconds < 5 OR p_lease_seconds > 3600 THEN
    RAISE EXCEPTION 'lease_seconds must be between 5 and 3600';
  END IF;

  RETURN QUERY
  WITH candidate AS (
    SELECT bj.id
    FROM public.background_jobs bj
    WHERE bj.status = 'pending'
      AND bj.run_at <= v_now
      AND bj.attempts < bj.max_attempts
      AND (p_job_types IS NULL OR bj.job_type = ANY(p_job_types))
    ORDER BY bj.priority ASC, bj.run_at ASC, bj.created_at ASC
    FOR UPDATE SKIP LOCKED
    LIMIT 1
  )
  UPDATE public.background_jobs bj
  SET
    status = 'running',
    locked_by = v_worker,
    last_worker_id = v_worker,
    locked_at = v_now,
    lease_expires_at = v_now + make_interval(secs => p_lease_seconds),
    attempts = bj.attempts + 1,
    updated_at = v_now
  FROM candidate
  WHERE bj.id = candidate.id
  RETURNING bj.*;
END;
$$;

-- ---------------------------------------------------------------------------
-- 3. Lease Heartbeat / Extension
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.extend_background_job_lease(
  p_job_id uuid,
  p_worker_id text,
  p_lease_seconds integer DEFAULT 60
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now timestamptz := now();
  v_worker text := trim(coalesce(p_worker_id, ''));
BEGIN
  IF char_length(v_worker) = 0 THEN
    RAISE EXCEPTION 'worker_id is required';
  END IF;

  IF p_lease_seconds IS NULL OR p_lease_seconds < 5 OR p_lease_seconds > 3600 THEN
    RAISE EXCEPTION 'lease_seconds must be between 5 and 3600';
  END IF;

  UPDATE public.background_jobs bj
  SET
    lease_expires_at = v_now + make_interval(secs => p_lease_seconds),
    updated_at = v_now
  WHERE bj.id = p_job_id
    AND bj.status = 'running'
    AND bj.locked_by = v_worker
    AND bj.lease_expires_at > v_now;

  RETURN FOUND;
END;
$$;

-- ---------------------------------------------------------------------------
-- 4. Worker-Verified Completion (Idempotent for Owning Worker)
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.complete_background_job(
  p_job_id uuid,
  p_worker_id text
)
RETURNS public.background_jobs
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now timestamptz := now();
  v_worker text := trim(coalesce(p_worker_id, ''));
  v_job public.background_jobs;
BEGIN
  IF char_length(v_worker) = 0 THEN
    RAISE EXCEPTION 'worker_id is required';
  END IF;

  SELECT *
  INTO v_job
  FROM public.background_jobs bj
  WHERE bj.id = p_job_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Background job % not found', p_job_id;
  END IF;

  IF v_job.status = 'completed' THEN
    IF v_job.last_worker_id = v_worker THEN
      RETURN v_job;
    END IF;
    RAISE EXCEPTION 'Background job % was already completed by another worker (%)',
      p_job_id,
      coalesce(v_job.last_worker_id, 'unknown');
  END IF;

  IF v_job.status <> 'running' OR v_job.locked_by IS DISTINCT FROM v_worker THEN
    RAISE EXCEPTION 'Worker % does not own running background job % (status=%, owner=%)',
      v_worker,
      p_job_id,
      v_job.status,
      coalesce(v_job.locked_by, 'none');
  END IF;

  UPDATE public.background_jobs bj
  SET
    status = 'completed',
    completed_at = v_now,
    locked_by = NULL,
    last_worker_id = v_worker,
    locked_at = NULL,
    lease_expires_at = NULL,
    last_error = NULL,
    updated_at = v_now
  WHERE bj.id = p_job_id
  RETURNING * INTO v_job;

  RETURN v_job;
END;
$$;

-- ---------------------------------------------------------------------------
-- 5. Worker-Verified Failure, Exponential Backoff Retry & Dead-Lettering
-- ---------------------------------------------------------------------------
-- Retry RPC contract: fail_background_job strictly requires status = 'running' and
-- locked_by = p_worker_id. Once a retryable failure returns the job to 'pending' and
-- clears locked_by, a repeated fail_background_job call is rejected rather than
-- ambiguously double-counting backoff or relying on last_worker_id without an attempt token.

CREATE OR REPLACE FUNCTION public.fail_background_job(
  p_job_id uuid,
  p_worker_id text,
  p_error_message text,
  p_retryable boolean DEFAULT true,
  p_base_backoff_seconds integer DEFAULT 15,
  p_max_backoff_seconds integer DEFAULT 1800
)
RETURNS public.background_jobs
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now timestamptz := now();
  v_worker text := trim(coalesce(p_worker_id, ''));
  v_error text := left(coalesce(nullif(trim(p_error_message), ''), 'Unknown worker failure'), 2000);
  v_job public.background_jobs;
  v_exp_seconds double precision;
  v_jitter_seconds double precision;
  v_next_run timestamptz;
BEGIN
  IF char_length(v_worker) = 0 THEN
    RAISE EXCEPTION 'worker_id is required';
  END IF;

  IF p_base_backoff_seconds IS NULL OR p_base_backoff_seconds < 1 OR p_base_backoff_seconds > 3600 THEN
    RAISE EXCEPTION 'base_backoff_seconds must be between 1 and 3600';
  END IF;

  IF p_max_backoff_seconds IS NULL OR p_max_backoff_seconds < p_base_backoff_seconds OR p_max_backoff_seconds > 604800 THEN
    RAISE EXCEPTION 'max_backoff_seconds must be between base_backoff_seconds and 604800';
  END IF;

  SELECT *
  INTO v_job
  FROM public.background_jobs bj
  WHERE bj.id = p_job_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Background job % not found', p_job_id;
  END IF;

  IF v_job.status = 'dead_letter' AND v_job.last_worker_id = v_worker THEN
    RETURN v_job;
  END IF;

  IF v_job.status <> 'running' OR v_job.locked_by IS DISTINCT FROM v_worker THEN
    RAISE EXCEPTION 'Worker % does not own running background job % (status=%, owner=%)',
      v_worker,
      p_job_id,
      v_job.status,
      coalesce(v_job.locked_by, 'none');
  END IF;

  IF NOT coalesce(p_retryable, true) OR v_job.attempts >= v_job.max_attempts THEN
    UPDATE public.background_jobs bj
    SET
      status = 'dead_letter',
      locked_by = NULL,
      last_worker_id = v_worker,
      locked_at = NULL,
      lease_expires_at = NULL,
      last_error = v_error,
      updated_at = v_now
    WHERE bj.id = p_job_id
    RETURNING * INTO v_job;

    INSERT INTO public.background_job_dlq (
      original_job_id,
      workspace_id,
      job_type,
      payload,
      idempotency_key,
      attempts,
      max_attempts,
      final_error,
      correlation_id,
      failed_at
    )
    VALUES (
      v_job.id,
      v_job.workspace_id,
      v_job.job_type,
      v_job.payload,
      v_job.idempotency_key,
      GREATEST(1, v_job.attempts),
      v_job.max_attempts,
      v_error,
      v_job.correlation_id,
      v_now
    )
    ON CONFLICT (original_job_id) DO NOTHING;

    RETURN v_job;
  END IF;

  v_exp_seconds := LEAST(
    p_max_backoff_seconds::double precision,
    p_base_backoff_seconds::double precision * POWER(2::double precision, GREATEST(0, v_job.attempts - 1))
  );
  v_jitter_seconds := random() * LEAST(30.0::double precision, v_exp_seconds * 0.25);
  v_next_run := v_now + make_interval(secs => (v_exp_seconds + v_jitter_seconds));

  UPDATE public.background_jobs bj
  SET
    status = 'pending',
    run_at = v_next_run,
    locked_by = NULL,
    last_worker_id = v_worker,
    locked_at = NULL,
    lease_expires_at = NULL,
    last_error = v_error,
    updated_at = v_now
  WHERE bj.id = p_job_id
  RETURNING * INTO v_job;

  RETURN v_job;
END;
$$;

-- ---------------------------------------------------------------------------
-- 6. Stale-Lease Reclamation Sweeper
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.reclaim_expired_background_jobs(
  p_limit integer DEFAULT 100,
  p_base_backoff_seconds integer DEFAULT 15,
  p_max_backoff_seconds integer DEFAULT 1800
)
RETURNS TABLE (
  job_id uuid,
  action_taken text
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now timestamptz := now();
  v_job public.background_jobs;
  v_exp_seconds double precision;
  v_jitter_seconds double precision;
  v_next_run timestamptz;
  v_timeout_error constant text := 'Worker lease expired before completion';
BEGIN
  IF p_limit IS NULL OR p_limit < 1 OR p_limit > 1000 THEN
    RAISE EXCEPTION 'limit must be between 1 and 1000';
  END IF;

  IF p_base_backoff_seconds IS NULL OR p_base_backoff_seconds < 1 OR p_base_backoff_seconds > 3600 THEN
    RAISE EXCEPTION 'base_backoff_seconds must be between 1 and 3600';
  END IF;

  IF p_max_backoff_seconds IS NULL OR p_max_backoff_seconds < p_base_backoff_seconds OR p_max_backoff_seconds > 604800 THEN
    RAISE EXCEPTION 'max_backoff_seconds must be between base_backoff_seconds and 604800';
  END IF;

  FOR v_job IN
    SELECT *
    FROM public.background_jobs bj
    WHERE bj.status = 'running'
      AND bj.lease_expires_at <= v_now
    ORDER BY bj.lease_expires_at ASC
    FOR UPDATE SKIP LOCKED
    LIMIT p_limit
  LOOP
    IF v_job.attempts >= v_job.max_attempts THEN
      UPDATE public.background_jobs bj
      SET
        status = 'dead_letter',
        locked_by = NULL,
        locked_at = NULL,
        lease_expires_at = NULL,
        last_error = coalesce(bj.last_error, v_timeout_error),
        updated_at = v_now
      WHERE bj.id = v_job.id;

      INSERT INTO public.background_job_dlq (
        original_job_id,
        workspace_id,
        job_type,
        payload,
        idempotency_key,
        attempts,
        max_attempts,
        final_error,
        correlation_id,
        failed_at
      )
      VALUES (
        v_job.id,
        v_job.workspace_id,
        v_job.job_type,
        v_job.payload,
        v_job.idempotency_key,
        GREATEST(1, v_job.attempts),
        v_job.max_attempts,
        coalesce(v_job.last_error, v_timeout_error),
        v_job.correlation_id,
        v_now
      )
      ON CONFLICT (original_job_id) DO NOTHING;

      job_id := v_job.id;
      action_taken := 'dead_lettered';
      RETURN NEXT;
    ELSE
      v_exp_seconds := LEAST(
        p_max_backoff_seconds::double precision,
        p_base_backoff_seconds::double precision * POWER(2::double precision, GREATEST(0, v_job.attempts - 1))
      );
      v_jitter_seconds := random() * LEAST(30.0::double precision, v_exp_seconds * 0.25);
      v_next_run := v_now + make_interval(secs => (v_exp_seconds + v_jitter_seconds));

      UPDATE public.background_jobs bj
      SET
        status = 'pending',
        run_at = v_next_run,
        locked_by = NULL,
        locked_at = NULL,
        lease_expires_at = NULL,
        last_error = v_timeout_error,
        updated_at = v_now
      WHERE bj.id = v_job.id;

      job_id := v_job.id;
      action_taken := 'requeued';
      RETURN NEXT;
    END IF;
  END LOOP;
END;
$$;

-- ---------------------------------------------------------------------------
-- 7. Graceful Shutdown Lease Release
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.release_background_job_lease(
  p_job_id uuid,
  p_worker_id text,
  p_delay_seconds integer DEFAULT 0
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now timestamptz := now();
  v_worker text := trim(coalesce(p_worker_id, ''));
  v_delay integer := GREATEST(0, LEAST(coalesce(p_delay_seconds, 0), 3600));
BEGIN
  IF char_length(v_worker) = 0 THEN
    RAISE EXCEPTION 'worker_id is required';
  END IF;

  UPDATE public.background_jobs bj
  SET
    status = 'pending',
    run_at = v_now + make_interval(secs => v_delay),
    locked_by = NULL,
    locked_at = NULL,
    lease_expires_at = NULL,
    updated_at = v_now
  WHERE bj.id = p_job_id
    AND bj.status = 'running'
    AND bj.locked_by = v_worker;

  RETURN FOUND;
END;
$$;

-- ---------------------------------------------------------------------------
-- 8. Privilege Restrictions (Service-Role Only)
-- ---------------------------------------------------------------------------

REVOKE ALL ON FUNCTION public.enqueue_background_job(text, text, jsonb, uuid, uuid, integer, integer, timestamptz, uuid)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.enqueue_background_job(text, text, jsonb, uuid, uuid, integer, integer, timestamptz, uuid)
  TO service_role;

REVOKE ALL ON FUNCTION public.claim_next_background_job(text, integer, text[])
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_next_background_job(text, integer, text[])
  TO service_role;

REVOKE ALL ON FUNCTION public.extend_background_job_lease(uuid, text, integer)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.extend_background_job_lease(uuid, text, integer)
  TO service_role;

REVOKE ALL ON FUNCTION public.complete_background_job(uuid, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.complete_background_job(uuid, text)
  TO service_role;

REVOKE ALL ON FUNCTION public.fail_background_job(uuid, text, text, boolean, integer, integer)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fail_background_job(uuid, text, text, boolean, integer, integer)
  TO service_role;

REVOKE ALL ON FUNCTION public.reclaim_expired_background_jobs(integer, integer, integer)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reclaim_expired_background_jobs(integer, integer, integer)
  TO service_role;

REVOKE ALL ON FUNCTION public.release_background_job_lease(uuid, text, integer)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.release_background_job_lease(uuid, text, integer)
  TO service_role;

-- ###########################################################################
-- MIGRATION 0004: Private Supabase Storage Bucket (relay-snapshots)
-- (Bucket & Policy DDL guarded against insufficient_privilege in SQL Editor)
-- ###########################################################################
-- RELAY Stage 16: Private Supabase Storage Bucket & RLS Policies for Snapshot Payloads
-- Bucket: 'relay-snapshots' (strictly private, 1 MiB object limit, application/json only).
-- Safe, idempotent provisioning guarded by to_regclass so non-Storage Postgres test instances
-- can run cleanly; hosted Supabase execution requires storage schema privileges.
-- Note: Preserves existing Stage 10 policies on storage.objects (e.g. 'snapshot-payloads') without weakening them.

DO $$
BEGIN
  IF to_regclass('storage.buckets') IS NOT NULL THEN
    INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
    VALUES (
      'relay-snapshots',
      'relay-snapshots',
      false,
      1048576,
      ARRAY['application/json']::text[]
    )
    ON CONFLICT (id) DO UPDATE
    SET
      public = false,
      file_size_limit = EXCLUDED.file_size_limit,
      allowed_mime_types = EXCLUDED.allowed_mime_types;
  END IF;
EXCEPTION WHEN insufficient_privilege THEN
  RAISE NOTICE 'Skipping relay-snapshots bucket DDL due to insufficient privilege; create private bucket relay-snapshots in Supabase Storage UI.';
END
$$;

DO $$
BEGIN
  IF to_regclass('storage.objects') IS NOT NULL THEN
    DROP POLICY IF EXISTS relay_snapshots_select_member ON storage.objects;
    DROP POLICY IF EXISTS relay_snapshots_insert_member ON storage.objects;
    DROP POLICY IF EXISTS relay_snapshots_delete_orphan ON storage.objects;

    -- Object key format: <workspace_uuid>/<session_uuid>/<snapshot_uuid>/payload.json
    CREATE POLICY relay_snapshots_select_member
      ON storage.objects
      FOR SELECT
      TO authenticated
      USING (
        CASE
          WHEN storage.objects.bucket_id = 'relay-snapshots'
               AND storage.objects.name !~ '\.\.'
               AND storage.objects.name ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/payload\.json$'
          THEN public.is_workspace_member((split_part(storage.objects.name, '/', 1))::uuid)
               AND EXISTS (
                 SELECT 1
                 FROM public.snapshots s
                 WHERE s.id = (split_part(storage.objects.name, '/', 3))::uuid
                   AND s.workspace_id = (split_part(storage.objects.name, '/', 1))::uuid
                   AND s.session_id = (split_part(storage.objects.name, '/', 2))::uuid
                   AND s.user_id = auth.uid()
               )
          ELSE false
        END
      );

    -- Upload precedes metadata row creation: verify workspace membership and ownership of target session.
    CREATE POLICY relay_snapshots_insert_member
      ON storage.objects
      FOR INSERT
      TO authenticated
      WITH CHECK (
        CASE
          WHEN storage.objects.bucket_id = 'relay-snapshots'
               AND storage.objects.name !~ '\.\.'
               AND storage.objects.name ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/payload\.json$'
          THEN public.is_workspace_member((split_part(storage.objects.name, '/', 1))::uuid)
               AND EXISTS (
                 SELECT 1
                 FROM public.sessions sess
                 WHERE sess.id = (split_part(storage.objects.name, '/', 2))::uuid
                   AND sess.workspace_id = (split_part(storage.objects.name, '/', 1))::uuid
                   AND sess.user_id = auth.uid()
               )
          ELSE false
        END
      );

    -- Compensating cleanup delete is allowed ONLY for orphaned objects not referenced by any snapshot row,
    -- and strictly scoped to the uploader or workspace admin/owner.
    CREATE POLICY relay_snapshots_delete_orphan
      ON storage.objects
      FOR DELETE
      TO authenticated
      USING (
        CASE
          WHEN storage.objects.bucket_id = 'relay-snapshots'
               AND storage.objects.name !~ '\.\.'
               AND storage.objects.name ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/payload\.json$'
          THEN public.is_workspace_member((split_part(storage.objects.name, '/', 1))::uuid)
               AND NOT EXISTS (
                 SELECT 1
                 FROM public.snapshots s
                 WHERE s.storage_object_key = storage.objects.name
               )
               AND (
                 storage.objects.owner = auth.uid()
                 OR public.has_workspace_role((split_part(storage.objects.name, '/', 1))::uuid, ARRAY['owner', 'admin'])
               )
          ELSE false
        END
      );
  END IF;
EXCEPTION WHEN insufficient_privilege THEN
  RAISE NOTICE 'Skipping relay-snapshots storage.objects policy DDL due to insufficient privilege; configure via Supabase Storage UI.';
END
$$;

-- ###########################################################################
-- MIGRATION 0005: Cross-Device Management, Sync Index & Conflict Resolution
-- ###########################################################################
-- RELAY | Stages 24, 25 & 26: Cross-Device Management, Incremental Sync Support & Conflict Resolution
-- Purely additive schema enhancements preserving Stages 10-16 guarantees, immutability triggers, and RLS isolation.

-- ---------------------------------------------------------------------------
-- 1. Extend public.devices for Cross-Device Continuity & Revocation
-- ---------------------------------------------------------------------------

ALTER TABLE public.devices
  ADD COLUMN IF NOT EXISTS extension_version text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS status text NOT NULL DEFAULT 'active',
  ADD COLUMN IF NOT EXISTS revoked_at timestamptz NULL,
  ADD COLUMN IF NOT EXISTS last_sync_at timestamptz NULL,
  ADD COLUMN IF NOT EXISTS sync_status text NOT NULL DEFAULT 'idle',
  ADD COLUMN IF NOT EXISTS metadata jsonb NOT NULL DEFAULT '{}'::jsonb;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'devices_status_chk'
  ) THEN
    ALTER TABLE public.devices
      ADD CONSTRAINT devices_status_chk CHECK (status IN ('active', 'revoked'));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'devices_sync_status_chk'
  ) THEN
    ALTER TABLE public.devices
      ADD CONSTRAINT devices_sync_status_chk CHECK (
        sync_status IN ('idle', 'syncing', 'synced', 'error', 'offline')
      );
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'devices_revoked_consistency_chk'
  ) THEN
    ALTER TABLE public.devices
      ADD CONSTRAINT devices_revoked_consistency_chk CHECK (
        (status = 'active' AND revoked_at IS NULL)
        OR (status = 'revoked' AND revoked_at IS NOT NULL)
      );
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'devices_metadata_chk'
  ) THEN
    ALTER TABLE public.devices
      ADD CONSTRAINT devices_metadata_chk CHECK (
        jsonb_typeof(metadata) = 'object'
        AND octet_length(metadata::text) <= 4096
      );
  END IF;
END
$$;

CREATE INDEX IF NOT EXISTS idx_devices_user_status
  ON public.devices (user_id, status, last_seen_at DESC);

CREATE OR REPLACE FUNCTION public.enforce_device_identity_and_revocation()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id
     OR NEW.user_id IS DISTINCT FROM OLD.user_id
     OR NEW.fingerprint_hash IS DISTINCT FROM OLD.fingerprint_hash
     OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'Device identity columns (id, user_id, fingerprint_hash, created_at) are immutable';
  END IF;

  IF OLD.status = 'revoked' AND NEW.status <> 'revoked' THEN
    RAISE EXCEPTION 'Revoked devices cannot be reactivated; register a new installation';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_devices_identity_revocation ON public.devices;
CREATE TRIGGER trg_devices_identity_revocation
  BEFORE UPDATE ON public.devices
  FOR EACH ROW
  EXECUTE FUNCTION public.enforce_device_identity_and_revocation();

-- ---------------------------------------------------------------------------
-- 2. Snapshot Sync Incremental Cursor Index
-- ---------------------------------------------------------------------------

CREATE INDEX IF NOT EXISTS idx_snapshots_user_created_id
  ON public.snapshots (user_id, created_at ASC, id ASC);

-- ---------------------------------------------------------------------------
-- 3. Durable Conflict Detection & Resolution Records (Stage 26)
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.snapshot_conflicts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES public.workspaces(id) ON DELETE RESTRICT,
  session_id uuid NOT NULL,
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  conflict_key text NOT NULL,
  classification text NOT NULL,
  local_snapshot_id text NULL,
  remote_snapshot_id uuid NULL,
  local_device_id uuid NULL,
  remote_device_id uuid NULL,
  local_fingerprint text NULL,
  remote_fingerprint text NULL,
  local_summary jsonb NOT NULL DEFAULT '{}'::jsonb,
  remote_summary jsonb NOT NULL DEFAULT '{}'::jsonb,
  resolution_status text NOT NULL DEFAULT 'open',
  resolution_strategy text NULL,
  resolved_snapshot_id text NULL,
  resolved_by_user_id uuid NULL REFERENCES public.profiles(id) ON DELETE SET NULL,
  resolved_at timestamptz NULL,
  audit_log jsonb NOT NULL DEFAULT '[]'::jsonb,
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT snapshot_conflicts_key_chk CHECK (char_length(trim(conflict_key)) BETWEEN 8 AND 160),
  CONSTRAINT snapshot_conflicts_classification_chk CHECK (
    classification IN (
      'concurrent_device_divergence',
      'lineage_divergence',
      'competing_local_newer',
      'competing_remote_newer',
      'idempotency_payload_mismatch',
      'concurrent_upload_race',
      'deleted_or_unavailable_remote',
      'concurrent_restore_conflict'
    )
  ),
  CONSTRAINT snapshot_conflicts_resolution_status_chk CHECK (
    resolution_status IN ('open', 'resolved', 'dismissed')
  ),
  CONSTRAINT snapshot_conflicts_resolution_strategy_chk CHECK (
    resolution_strategy IS NULL
    OR resolution_strategy IN (
      'keep_local',
      'keep_remote',
      'keep_both',
      'restore_checkpoint',
      'dismissed'
    )
  ),
  CONSTRAINT snapshot_conflicts_local_summary_chk CHECK (
    jsonb_typeof(local_summary) = 'object'
    AND octet_length(local_summary::text) <= 8192
  ),
  CONSTRAINT snapshot_conflicts_remote_summary_chk CHECK (
    jsonb_typeof(remote_summary) = 'object'
    AND octet_length(remote_summary::text) <= 8192
  ),
  CONSTRAINT snapshot_conflicts_audit_log_chk CHECK (
    jsonb_typeof(audit_log) = 'array'
    AND octet_length(audit_log::text) <= 16384
  ),
  CONSTRAINT snapshot_conflicts_version_chk CHECK (version >= 1),
  CONSTRAINT snapshot_conflicts_workspace_key_uniq UNIQUE (workspace_id, conflict_key),
  CONSTRAINT snapshot_conflicts_session_workspace_fk
    FOREIGN KEY (session_id, workspace_id)
    REFERENCES public.sessions(id, workspace_id)
    ON DELETE RESTRICT,
  CONSTRAINT snapshot_conflicts_remote_snapshot_fk
    FOREIGN KEY (remote_snapshot_id, workspace_id)
    REFERENCES public.snapshots(id, workspace_id)
    ON DELETE RESTRICT
);

CREATE INDEX IF NOT EXISTS idx_snapshot_conflicts_workspace_status
  ON public.snapshot_conflicts (workspace_id, resolution_status, updated_at DESC);

CREATE INDEX IF NOT EXISTS idx_snapshot_conflicts_session_status
  ON public.snapshot_conflicts (session_id, resolution_status, created_at DESC);

CREATE OR REPLACE FUNCTION public.enforce_snapshot_conflict_immutability()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id
     OR NEW.workspace_id IS DISTINCT FROM OLD.workspace_id
     OR NEW.session_id IS DISTINCT FROM OLD.session_id
     OR NEW.user_id IS DISTINCT FROM OLD.user_id
     OR NEW.conflict_key IS DISTINCT FROM OLD.conflict_key
     OR NEW.classification IS DISTINCT FROM OLD.classification
     OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'Conflict identity columns (id, workspace_id, session_id, user_id, conflict_key, classification, created_at) are immutable';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_snapshot_conflicts_immutability ON public.snapshot_conflicts;
CREATE TRIGGER trg_snapshot_conflicts_immutability
  BEFORE UPDATE ON public.snapshot_conflicts
  FOR EACH ROW
  EXECUTE FUNCTION public.enforce_snapshot_conflict_immutability();

DROP TRIGGER IF EXISTS trg_snapshot_conflicts_version_updated_at ON public.snapshot_conflicts;
CREATE TRIGGER trg_snapshot_conflicts_version_updated_at
  BEFORE UPDATE ON public.snapshot_conflicts
  FOR EACH ROW
  EXECUTE FUNCTION public.bump_version_and_updated_at();

ALTER TABLE public.snapshot_conflicts ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS snapshot_conflicts_select_member ON public.snapshot_conflicts;
CREATE POLICY snapshot_conflicts_select_member
  ON public.snapshot_conflicts
  FOR SELECT
  TO authenticated
  USING (public.is_workspace_member(workspace_id));

DROP POLICY IF EXISTS snapshot_conflicts_insert_member ON public.snapshot_conflicts;
CREATE POLICY snapshot_conflicts_insert_member
  ON public.snapshot_conflicts
  FOR INSERT
  TO authenticated
  WITH CHECK (
    auth.uid() = user_id
    AND public.is_workspace_member(workspace_id)
  );

DROP POLICY IF EXISTS snapshot_conflicts_update_member ON public.snapshot_conflicts;
CREATE POLICY snapshot_conflicts_update_member
  ON public.snapshot_conflicts
  FOR UPDATE
  TO authenticated
  USING (public.is_workspace_member(workspace_id))
  WITH CHECK (public.is_workspace_member(workspace_id));

-- ###########################################################################
-- MIGRATION 0006: Auth Profile Auto-Bootstrap, Sync Status & Realtime
-- ###########################################################################
-- RELAY | Stage 33 (Migration 0006): Live Auth Profile Bootstrap, Verified Sync State & Realtime
-- Purely additive migration preserving 0001-0005 without modifying historical migration files.

-- ---------------------------------------------------------------------------
-- 1. Automatic Profile & Preferences Bootstrap on Supabase Auth Signup
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.handle_new_auth_user()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_display text;
  v_initials text;
BEGIN
  v_display := left(
    coalesce(
      nullif(trim(NEW.raw_user_meta_data->>'full_name'), ''),
      nullif(split_part(coalesce(NEW.email, ''), '@', 1), ''),
      'RELAY User'
    ),
    120
  );

  v_initials := upper(left(regexp_replace(v_display, '[^A-Za-z0-9]', '', 'g'), 2));
  IF char_length(v_initials) = 0 THEN
    v_initials := 'RL';
  END IF;

  INSERT INTO public.profiles (id, display_name, avatar_initials)
  VALUES (NEW.id, v_display, v_initials)
  ON CONFLICT (id) DO NOTHING;

  INSERT INTO public.user_preferences (user_id)
  VALUES (NEW.id)
  ON CONFLICT (user_id) DO NOTHING;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.handle_new_auth_user() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users;
CREATE TRIGGER on_auth_user_created
  AFTER INSERT ON auth.users
  FOR EACH ROW
  EXECUTE FUNCTION public.handle_new_auth_user();

-- Backfill any existing Auth users created prior to installing this trigger.
INSERT INTO public.profiles (id, display_name, avatar_initials)
SELECT
  u.id,
  left(
    coalesce(
      nullif(trim(u.raw_user_meta_data->>'full_name'), ''),
      nullif(split_part(coalesce(u.email, ''), '@', 1), ''),
      'RELAY User'
    ),
    120
  ),
  coalesce(
    nullif(
      upper(
        left(
          regexp_replace(
            coalesce(
              nullif(trim(u.raw_user_meta_data->>'full_name'), ''),
              nullif(split_part(coalesce(u.email, ''), '@', 1), ''),
              'RL'
            ),
            '[^A-Za-z0-9]',
            '',
            'g'
          ),
          2
        )
      ),
      ''
    ),
    'RL'
  )
FROM auth.users u
WHERE NOT EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = u.id)
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.user_preferences (user_id)
SELECT p.id
FROM public.profiles p
WHERE NOT EXISTS (SELECT 1 FROM public.user_preferences up WHERE up.user_id = p.id)
ON CONFLICT (user_id) DO NOTHING;

-- ---------------------------------------------------------------------------
-- 2. Verified Snapshot Upload Sync Status & Session Metadata Sync
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.has_verified_snapshot_storage_object(
  p_workspace_id uuid,
  p_session_id uuid,
  p_snapshot_id uuid,
  p_storage_object_key text,
  p_user_id uuid
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT
    p_workspace_id IS NOT NULL
    AND p_session_id IS NOT NULL
    AND p_snapshot_id IS NOT NULL
    AND p_user_id IS NOT NULL
    AND p_storage_object_key IS NOT NULL
    AND p_storage_object_key = (
      p_workspace_id::text || '/' || p_session_id::text || '/' || p_snapshot_id::text || '/payload.json'
    )
    AND to_regclass('storage.objects') IS NOT NULL
    AND EXISTS (
      SELECT 1
      FROM storage.objects o
      WHERE o.bucket_id = 'relay-snapshots'
        AND o.name = p_storage_object_key
        AND (
          o.owner = p_user_id
          OR (auth.uid() IS NULL AND o.owner IS NULL)
        )
    );
$$;

REVOKE ALL ON FUNCTION public.has_verified_snapshot_storage_object(uuid, uuid, uuid, text, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.has_verified_snapshot_storage_object(uuid, uuid, uuid, text, uuid) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.sync_uploaded_snapshot_status()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF NEW.storage_object_key IS NOT NULL
     AND char_length(trim(NEW.storage_object_key)) > 0
     AND public.has_verified_snapshot_storage_object(
       NEW.workspace_id,
       NEW.session_id,
       NEW.id,
       NEW.storage_object_key,
       NEW.user_id
     ) THEN
    NEW.sync_status := 'synced';
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.sync_uploaded_snapshot_status() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_snapshots_mark_synced_before_insert ON public.snapshots;
CREATE TRIGGER trg_snapshots_mark_synced_before_insert
  BEFORE INSERT ON public.snapshots
  FOR EACH ROW
  EXECUTE FUNCTION public.sync_uploaded_snapshot_status();

DROP POLICY IF EXISTS snapshots_insert_member_own_user ON public.snapshots;
CREATE POLICY snapshots_insert_member_own_user
  ON public.snapshots
  FOR INSERT
  TO authenticated
  WITH CHECK (
    auth.uid() = snapshots.user_id
    AND public.is_workspace_member(snapshots.workspace_id)
    AND EXISTS (
      SELECT 1
      FROM public.devices d
      WHERE d.id = snapshots.device_id
        AND d.user_id = auth.uid()
    )
    AND EXISTS (
      SELECT 1
      FROM public.sessions sess
      WHERE sess.id = snapshots.session_id
        AND sess.workspace_id = snapshots.workspace_id
    )
    AND (
      (snapshots.sync_status = 'pending' AND snapshots.storage_object_key IS NULL)
      OR (
        snapshots.sync_status = 'synced'
        AND public.has_verified_snapshot_storage_object(
          snapshots.workspace_id,
          snapshots.session_id,
          snapshots.id,
          snapshots.storage_object_key,
          auth.uid()
        )
      )
    )
  );

DROP POLICY IF EXISTS sync_activities_insert_member ON public.sync_activities;
CREATE POLICY sync_activities_insert_member
  ON public.sync_activities
  FOR INSERT
  TO authenticated
  WITH CHECK (
    public.is_workspace_member(sync_activities.workspace_id)
    AND sync_activities.actor_user_id = auth.uid()
    AND (
      sync_activities.status <> 'synced'
      OR (
        sync_activities.snapshot_id IS NOT NULL
        AND EXISTS (
          SELECT 1
          FROM public.snapshots s
          WHERE s.id = sync_activities.snapshot_id
            AND s.workspace_id = sync_activities.workspace_id
            AND s.user_id = auth.uid()
            AND s.sync_status = 'synced'
            AND s.storage_object_key IS NOT NULL
        )
      )
    )
  );

-- ---------------------------------------------------------------------------
-- 3. Enable Supabase Realtime Publication for RELAY Operational Tables
-- ---------------------------------------------------------------------------

DO $$
DECLARE
  v_table text;
  v_tables text[] := ARRAY[
    'sessions',
    'snapshots',
    'recovery_points',
    'devices',
    'sync_activities',
    'snapshot_conflicts',
    'notifications'
  ];
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
    FOREACH v_table IN ARRAY v_tables
    LOOP
      IF NOT EXISTS (
        SELECT 1
        FROM pg_publication_tables
        WHERE pubname = 'supabase_realtime'
          AND schemaname = 'public'
          AND tablename = v_table
      ) THEN
        EXECUTE format('ALTER PUBLICATION supabase_realtime ADD TABLE public.%I', v_table);
      END IF;
    END LOOP;
  END IF;
END
$$;

COMMIT;
