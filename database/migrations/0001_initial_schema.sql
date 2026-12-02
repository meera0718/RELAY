-- RELAY | Stage 10 / 10.2: Initial Database Schema (Supabase-compatible PostgreSQL)
-- Creates core continuity entities, immutable snapshot metadata, sync audit logs,
-- notifications, persistent job queue, dead-letter queue, indexes, and triggers.

BEGIN;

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
  NEW.updated_at := timezone('utc', now());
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
  NEW.updated_at := timezone('utc', now());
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
  created_at timestamptz NOT NULL DEFAULT timezone('utc', now()),
  updated_at timestamptz NOT NULL DEFAULT timezone('utc', now()),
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
  created_at timestamptz NOT NULL DEFAULT timezone('utc', now()),
  updated_at timestamptz NOT NULL DEFAULT timezone('utc', now()),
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
  created_at timestamptz NOT NULL DEFAULT timezone('utc', now()),
  updated_at timestamptz NOT NULL DEFAULT timezone('utc', now()),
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
  created_at timestamptz NOT NULL DEFAULT timezone('utc', now()),
  updated_at timestamptz NOT NULL DEFAULT timezone('utc', now()),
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
  DO UPDATE SET role = 'owner', updated_at = timezone('utc', now());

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
    DO UPDATE SET role = 'owner', updated_at = timezone('utc', now());

    UPDATE public.workspace_members
    SET role = 'admin', updated_at = timezone('utc', now())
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
  WHERE id = COALESCE(NEW.workspace_id, OLD.workspace_id);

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
  last_seen_at timestamptz NOT NULL DEFAULT timezone('utc', now()),
  created_at timestamptz NOT NULL DEFAULT timezone('utc', now()),
  updated_at timestamptz NOT NULL DEFAULT timezone('utc', now()),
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
  last_activity_at timestamptz NOT NULL DEFAULT timezone('utc', now()),
  captured_at timestamptz NULL,
  heartbeat_at timestamptz NOT NULL DEFAULT timezone('utc', now()),
  is_recoverable boolean NOT NULL DEFAULT false,
  recovery_readiness_percent integer NOT NULL DEFAULT 100,
  tab_count integer NOT NULL DEFAULT 0,
  form_draft_count integer NOT NULL DEFAULT 0,
  scroll_restorable boolean NOT NULL DEFAULT true,
  interruption_reason text NULL,
  latest_snapshot_id uuid NULL,
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT timezone('utc', now()),
  updated_at timestamptz NOT NULL DEFAULT timezone('utc', now()),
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
  created_at timestamptz NOT NULL DEFAULT timezone('utc', now()),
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
  v_is_client_role boolean := (
    current_user IN ('authenticated', 'anon')
    OR coalesce(nullif(current_setting('request.jwt.claim.role', true), ''), '') IN ('authenticated', 'anon')
  );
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
  created_at timestamptz NOT NULL DEFAULT timezone('utc', now()),
  updated_at timestamptz NOT NULL DEFAULT timezone('utc', now()),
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
  v_is_client_role boolean := (
    current_user IN ('authenticated', 'anon')
    OR coalesce(nullif(current_setting('request.jwt.claim.role', true), ''), '') IN ('authenticated', 'anon')
  );
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id
     OR NEW.workspace_id IS DISTINCT FROM OLD.workspace_id
     OR NEW.session_id IS DISTINCT FROM OLD.session_id
     OR NEW.snapshot_id IS DISTINCT FROM OLD.snapshot_id
     OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'Recovery point identity and linkage (id, workspace_id, session_id, snapshot_id, created_at) are immutable';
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
  created_at timestamptz NOT NULL DEFAULT timezone('utc', now()),
  updated_at timestamptz NOT NULL DEFAULT timezone('utc', now()),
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
  created_at timestamptz NOT NULL DEFAULT timezone('utc', now()),
  updated_at timestamptz NOT NULL DEFAULT timezone('utc', now()),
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
  run_at timestamptz NOT NULL DEFAULT timezone('utc', now()),
  locked_by text NULL,
  last_worker_id text NULL,
  locked_at timestamptz NULL,
  lease_expires_at timestamptz NULL,
  completed_at timestamptz NULL,
  last_error text NULL,
  correlation_id uuid NOT NULL DEFAULT gen_random_uuid(),
  created_at timestamptz NOT NULL DEFAULT timezone('utc', now()),
  updated_at timestamptz NOT NULL DEFAULT timezone('utc', now()),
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
  failed_at timestamptz NOT NULL DEFAULT timezone('utc', now()),
  CONSTRAINT background_job_dlq_attempts_chk CHECK (attempts >= 1),
  CONSTRAINT background_job_dlq_max_attempts_chk CHECK (max_attempts >= 1),
  CONSTRAINT background_job_dlq_payload_object_chk CHECK (jsonb_typeof(payload) = 'object')
);

CREATE INDEX idx_background_job_dlq_failed_at
  ON public.background_job_dlq (failed_at DESC);

CREATE INDEX idx_background_job_dlq_workspace
  ON public.background_job_dlq (workspace_id, failed_at DESC)
  WHERE workspace_id IS NOT NULL;

COMMIT;
