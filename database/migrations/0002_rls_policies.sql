-- RELAY | Stage 10: Row Level Security (RLS) Policies & Access Model
-- Enforces strict user ownership, workspace membership isolation, role boundaries,
-- worker-only queue protection, and guarded private Storage policies.

BEGIN;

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
    public.is_workspace_member(workspace_id)
    AND EXISTS (
      SELECT 1
      FROM public.snapshots s
      WHERE s.id = snapshot_id
        AND s.workspace_id = workspace_id
        AND s.session_id = session_id
        AND s.user_id = auth.uid()
    )
  );

CREATE POLICY recovery_points_update_member
  ON public.recovery_points
  FOR UPDATE
  TO authenticated
  USING (
    public.is_workspace_member(workspace_id)
    AND (
      public.has_workspace_role(workspace_id, ARRAY['owner', 'admin'])
      OR EXISTS (
        SELECT 1
        FROM public.snapshots s
        WHERE s.id = snapshot_id
          AND s.user_id = auth.uid()
      )
    )
  )
  WITH CHECK (
    public.is_workspace_member(workspace_id)
    AND (
      public.has_workspace_role(workspace_id, ARRAY['owner', 'admin'])
      OR EXISTS (
        SELECT 1
        FROM public.snapshots s
        WHERE s.id = snapshot_id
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
        bucket_id = 'snapshot-payloads'
        AND name !~ '\.\.'
        AND split_part(name, '/', 1) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        AND split_part(name, '/', 2) <> ''
        AND split_part(name, '/', 3) <> ''
        AND public.is_workspace_member((split_part(name, '/', 1))::uuid)
      );

    CREATE POLICY snapshot_payloads_insert_member
      ON storage.objects
      FOR INSERT
      TO authenticated
      WITH CHECK (
        bucket_id = 'snapshot-payloads'
        AND name !~ '\.\.'
        AND split_part(name, '/', 1) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        AND split_part(name, '/', 2) <> ''
        AND split_part(name, '/', 3) <> ''
        AND public.is_workspace_member((split_part(name, '/', 1))::uuid)
      );

    CREATE POLICY snapshot_payloads_delete_admin
      ON storage.objects
      FOR DELETE
      TO authenticated
      USING (
        bucket_id = 'snapshot-payloads'
        AND name !~ '\.\.'
        AND split_part(name, '/', 1) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        AND split_part(name, '/', 2) <> ''
        AND split_part(name, '/', 3) <> ''
        AND public.has_workspace_role((split_part(name, '/', 1))::uuid, ARRAY['owner', 'admin'])
      );
  END IF;
END
$$;

COMMIT;
