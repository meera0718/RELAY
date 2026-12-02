-- RELAY Stage 16: Private Supabase Storage Bucket & RLS Policies for Snapshot Payloads
-- Bucket: 'relay-snapshots' (strictly private, 1 MiB object limit, application/json only).
-- Safe, idempotent provisioning guarded by to_regclass so non-Storage Postgres test instances
-- can run cleanly; hosted Supabase execution requires storage schema privileges.
-- Note: Preserves existing Stage 10 policies on storage.objects (e.g. 'snapshot-payloads') without weakening them.

BEGIN;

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
        bucket_id = 'relay-snapshots'
        AND name !~ '\.\.'
        AND name ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/payload\.json$'
        AND public.is_workspace_member((split_part(name, '/', 1))::uuid)
        AND EXISTS (
          SELECT 1
          FROM public.snapshots s
          WHERE s.id = (split_part(name, '/', 3))::uuid
            AND s.workspace_id = (split_part(name, '/', 1))::uuid
            AND s.session_id = (split_part(name, '/', 2))::uuid
            AND s.user_id = auth.uid()
        )
      );

    -- Upload precedes metadata row creation: verify workspace membership and ownership of target session.
    CREATE POLICY relay_snapshots_insert_member
      ON storage.objects
      FOR INSERT
      TO authenticated
      WITH CHECK (
        bucket_id = 'relay-snapshots'
        AND name !~ '\.\.'
        AND name ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/payload\.json$'
        AND public.is_workspace_member((split_part(name, '/', 1))::uuid)
        AND EXISTS (
          SELECT 1
          FROM public.sessions sess
          WHERE sess.id = (split_part(name, '/', 2))::uuid
            AND sess.workspace_id = (split_part(name, '/', 1))::uuid
            AND sess.user_id = auth.uid()
        )
      );

    -- Compensating cleanup delete is allowed ONLY for orphaned objects not referenced by any snapshot row,
    -- and strictly scoped to the uploader or workspace admin/owner.
    CREATE POLICY relay_snapshots_delete_orphan
      ON storage.objects
      FOR DELETE
      TO authenticated
      USING (
        bucket_id = 'relay-snapshots'
        AND name !~ '\.\.'
        AND name ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/payload\.json$'
        AND public.is_workspace_member((split_part(name, '/', 1))::uuid)
        AND NOT EXISTS (
          SELECT 1
          FROM public.snapshots s
          WHERE s.storage_object_key = name
        )
        AND (
          owner_id = auth.uid()::text
          OR public.has_workspace_role((split_part(name, '/', 1))::uuid, ARRAY['owner', 'admin'])
        )
      );
  END IF;
END
$$;

COMMIT;
