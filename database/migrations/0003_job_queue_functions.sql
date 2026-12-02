-- RELAY | Stage 10: Atomic Background Job Queue Functions
-- Implements idempotent job enqueueing, SKIP LOCKED claiming, lease extension,
-- worker-owned completion/failure, capped exponential backoff with jitter,
-- dead-letter promotion, expired-lease reclamation, and graceful lease release.

BEGIN;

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
  p_run_at timestamptz DEFAULT timezone('utc', now()),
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
    coalesce(p_run_at, timezone('utc', now())),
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
  v_now timestamptz := timezone('utc', now());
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
  v_now timestamptz := timezone('utc', now());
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
  v_now timestamptz := timezone('utc', now());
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
  v_now timestamptz := timezone('utc', now());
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
  v_now timestamptz := timezone('utc', now());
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
  v_now timestamptz := timezone('utc', now());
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

COMMIT;
