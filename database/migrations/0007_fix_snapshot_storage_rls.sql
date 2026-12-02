-- RELAY | Migration 0007: Fix Qualified storage.objects References in Snapshot Storage RLS Policies
-- Purely additive migration preserving 0001-0006 without altering bucket privacy,
-- 1 MiB file size limit, application/json MIME restriction, workspace membership,
-- or session/snapshot ownership isolation.
--
-- Root cause fixed:
--   Both public.sessions and public.snapshots define a `name` column.
--   Inside EXISTS subqueries on storage.objects policies, unqualified `name` resolves
--   to sessions.name / snapshots.name instead of storage.objects.name, causing
--   (split_part(..., '/', N))::uuid to fail with SQLSTATE 22P02.
--   All storage.objects columns are explicitly qualified with `storage.objects.` below.

BEGIN;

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
  RAISE NOTICE 'Skipping relay-snapshots storage.objects policy DDL due to insufficient privilege; update via Supabase Storage UI.';
END
$$;

COMMIT;
