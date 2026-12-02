-- RELAY | Stage 33 (Migration 0006): Live Auth Profile Bootstrap, Verified Sync State & Realtime
-- Purely additive migration preserving 0001-0005 without modifying historical migration files.

BEGIN;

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

DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users;
CREATE TRIGGER on_auth_user_created
  AFTER INSERT ON auth.users
  FOR EACH ROW
  EXECUTE FUNCTION public.handle_new_auth_user();

-- Backfill any existing Auth users created prior to installing this trigger.
INSERT INTO public.profiles (id, display_name, avatar_initials)
SELECT
  u.id,
  left(coalesce(nullif(split_part(coalesce(u.email, ''), '@', 1), ''), 'RELAY User'), 120),
  coalesce(
    nullif(upper(left(regexp_replace(coalesce(split_part(u.email, '@', 1), 'RL'), '[^A-Za-z0-9]', '', 'g'), 2)), ''),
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

CREATE OR REPLACE FUNCTION public.sync_uploaded_snapshot_status()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF NEW.storage_object_key IS NOT NULL AND char_length(trim(NEW.storage_object_key)) > 0 THEN
    NEW.sync_status := 'synced';
  END IF;
  RETURN NEW;
END;
$$;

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
    auth.uid() = user_id
    AND (
      sync_status = 'pending'
      OR (
        sync_status = 'synced'
        AND storage_object_key IS NOT NULL
        AND char_length(trim(storage_object_key)) > 0
      )
    )
    AND public.is_workspace_member(workspace_id)
    AND EXISTS (
      SELECT 1
      FROM public.devices d
      WHERE d.id = device_id
        AND d.user_id = auth.uid()
    )
  );

DROP POLICY IF EXISTS sync_activities_insert_member ON public.sync_activities;
CREATE POLICY sync_activities_insert_member
  ON public.sync_activities
  FOR INSERT
  TO authenticated
  WITH CHECK (
    public.is_workspace_member(workspace_id)
    AND actor_user_id = auth.uid()
    AND (
      status <> 'synced'
      OR (
        snapshot_id IS NOT NULL
        AND EXISTS (
          SELECT 1
          FROM public.snapshots s
          WHERE s.id = snapshot_id
            AND s.workspace_id = workspace_id
            AND s.user_id = auth.uid()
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
