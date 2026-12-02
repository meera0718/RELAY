-- RELAY | Stages 24, 25 & 26: Cross-Device Management, Incremental Sync Support & Conflict Resolution
-- Purely additive schema enhancements preserving Stages 10-16 guarantees, immutability triggers, and RLS isolation.

BEGIN;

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
  created_at timestamptz NOT NULL DEFAULT timezone('utc', now()),
  updated_at timestamptz NOT NULL DEFAULT timezone('utc', now()),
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

COMMIT;
