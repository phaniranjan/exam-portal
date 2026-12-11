-- PostgreSQL 16 integration tests for 003_transactional_attempt_lifecycle_rpcs.sql
-- Verifies DB-authoritative clock_timestamp() timing, non-null active_session_token enforcement,
-- start/resume concurrency lock, monotonic sync + expiry rejection,
-- atomic evaluation + items commit, transaction rollback on item failure, and idempotent replay.

DO $$
DECLARE
  v_user_id UUID := '77777777-7777-7777-7777-777777777771';
  v_other_user_id UUID := '77777777-7777-7777-7777-777777777772';
  v_user_exp_id UUID := '77777777-7777-7777-7777-777777777773';
  v_user_null_tok_id UUID := '77777777-7777-7777-7777-777777777774';
  v_paper_id UUID := 'b0000000-0000-0000-0000-000000000001';
  v_q1_id UUID := 'd0000000-0000-0000-0000-000000000001';
  v_q2_id UUID := 'd0000000-0000-0000-0000-000000000002';
  v_q1_key_id UUID;
  v_attempt_id_1 UUID := 'e1000000-0000-0000-0000-000000000001';
  v_attempt_id_2 UUID := 'e1000000-0000-0000-0000-000000000002';
  v_expired_attempt_id UUID := 'e1000000-0000-0000-0000-000000000003';
  v_null_tok_attempt_id UUID := 'e1000000-0000-0000-0000-000000000004';
  v_start_res RECORD;
  v_resume_res RECORD;
  v_sync_res RECORD;
  v_eval_res RECORD;
  v_replay_res RECORD;
  v_exp_res RECORD;
  v_eval_count INT;
  v_item_count INT;
  v_status TEXT;
  v_saved_responses JSONB;
  v_threw BOOLEAN;
  v_sqlstate TEXT;
  v_msg TEXT;
BEGIN
  SELECT id INTO v_q1_key_id
  FROM public.question_answer_keys
  WHERE question_id = v_q1_id AND is_current = true;

  -- 0. Empty session token rejected at attempt start (P0400)
  v_threw := false;
  BEGIN
    PERFORM *
    FROM public.start_or_resume_attempt_tx(
      v_user_id,
      'aissee',
      v_attempt_id_1,
      '   '
    );
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_sqlstate = RETURNED_SQLSTATE, v_msg = MESSAGE_TEXT;
    IF v_sqlstate = 'P0400' THEN
      v_threw := true;
    ELSE
      RAISE EXCEPTION 'Unexpected empty start session error (%): %', v_sqlstate, v_msg;
    END IF;
  END;
  IF NOT v_threw THEN
    RAISE EXCEPTION 'Expected empty session token on start_or_resume_attempt_tx to fail';
  END IF;

  -- 1. Start attempt using DB clock and verify duplicate start resumes existing active attempt cleanly
  SELECT * INTO v_start_res
  FROM public.start_or_resume_attempt_tx(
    v_user_id,
    'aissee',
    v_attempt_id_1,
    'session-tok-1'
  );

  IF v_start_res.attempt_id <> v_attempt_id_1 OR v_start_res.resumed IS DISTINCT FROM false THEN
    RAISE EXCEPTION 'Expected fresh attempt %, got % (resumed=%)', v_attempt_id_1, v_start_res.attempt_id, v_start_res.resumed;
  END IF;
  IF v_start_res.expires_at <> v_start_res.started_at + make_interval(mins => v_start_res.duration_minutes) THEN
    RAISE EXCEPTION 'Expected DB-derived expires_at = started_at + duration';
  END IF;

  SELECT * INTO v_resume_res
  FROM public.start_or_resume_attempt_tx(
    v_user_id,
    'b0000000-0000-0000-0000-000000000001',
    v_attempt_id_2,
    'session-tok-2'
  );

  IF v_resume_res.attempt_id <> v_attempt_id_1 OR v_resume_res.resumed IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'Expected second start to resume %, got % (resumed=%)', v_attempt_id_1, v_resume_res.attempt_id, v_resume_res.resumed;
  END IF;

  -- 2. Valid sync succeeds and increments last_sync_version monotonically
  SELECT * INTO v_sync_res
  FROM public.sync_attempt_responses_tx(
    v_attempt_id_1,
    v_user_id,
    'session-tok-1',
    0,
    jsonb_build_object(v_q1_id::text, 'A'),
    jsonb_build_object(v_q1_id::text, 'answered')
  );

  IF v_sync_res.last_sync_version <> 1 THEN
    RAISE EXCEPTION 'Expected last_sync_version 1, got %', v_sync_res.last_sync_version;
  END IF;

  -- Stale sync version must fail with SQLSTATE P0409
  v_threw := false;
  BEGIN
    PERFORM *
    FROM public.sync_attempt_responses_tx(
      v_attempt_id_1,
      v_user_id,
      'session-tok-1',
      0,
      jsonb_build_object(v_q1_id::text, 'B'),
      '{}'::jsonb
    );
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_sqlstate = RETURNED_SQLSTATE, v_msg = MESSAGE_TEXT;
    IF v_sqlstate = 'P0409' THEN
      v_threw := true;
    ELSE
      RAISE EXCEPTION 'Unexpected stale sync error (%): %', v_sqlstate, v_msg;
    END IF;
  END;
  IF NOT v_threw THEN
    RAISE EXCEPTION 'Expected stale sync version 0 to fail';
  END IF;

  -- Wrong/empty session token on sync must fail with P0409
  v_threw := false;
  BEGIN
    PERFORM *
    FROM public.sync_attempt_responses_tx(
      v_attempt_id_1,
      v_user_id,
      '',
      1,
      jsonb_build_object(v_q1_id::text, 'B'),
      '{}'::jsonb
    );
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_sqlstate = RETURNED_SQLSTATE, v_msg = MESSAGE_TEXT;
    IF v_sqlstate = 'P0409' THEN
      v_threw := true;
    ELSE
      RAISE EXCEPTION 'Unexpected empty session sync error (%): %', v_sqlstate, v_msg;
    END IF;
  END;
  IF NOT v_threw THEN
    RAISE EXCEPTION 'Expected empty session token sync to fail';
  END IF;

  -- TIME_EXPIRED submission BEFORE DB expires_at must fail with P0422
  v_threw := false;
  BEGIN
    PERFORM *
    FROM public.finalize_attempt_submission_and_evaluation_tx(
      v_attempt_id_1,
      v_user_id,
      'session-tok-1',
      'idem-early-expiry',
      'hash-early-expiry',
      'TIME_EXPIRED',
      jsonb_build_object(v_q1_id::text, 'A'),
      jsonb_build_object(v_q1_id::text, 'answered'),
      3, 3, 12, 25, 100, 1, 0, 4,
      '[]'::jsonb,
      '[]'::jsonb
    );
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_sqlstate = RETURNED_SQLSTATE, v_msg = MESSAGE_TEXT;
    IF v_sqlstate = 'P0422' THEN
      v_threw := true;
    ELSE
      RAISE EXCEPTION 'Unexpected early TIME_EXPIRED error (%): %', v_sqlstate, v_msg;
    END IF;
  END;
  IF NOT v_threw THEN
    RAISE EXCEPTION 'Expected TIME_EXPIRED before deadline to raise P0422';
  END IF;

  -- Wrong session token on USER_SUBMITTED must fail with P0409
  v_threw := false;
  BEGIN
    PERFORM *
    FROM public.finalize_attempt_submission_and_evaluation_tx(
      v_attempt_id_1,
      v_user_id,
      'wrong-session-tok',
      'idem-bad-session',
      'hash-bad-session',
      'USER_SUBMITTED',
      jsonb_build_object(v_q1_id::text, 'A'),
      '{}'::jsonb,
      3, 3, 12, 25, 100, 1, 0, 4,
      '[]'::jsonb,
      '[]'::jsonb
    );
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_sqlstate = RETURNED_SQLSTATE, v_msg = MESSAGE_TEXT;
    IF v_sqlstate = 'P0409' THEN
      v_threw := true;
    ELSE
      RAISE EXCEPTION 'Unexpected bad session submit error (%): %', v_sqlstate, v_msg;
    END IF;
  END;
  IF NOT v_threw THEN
    RAISE EXCEPTION 'Expected wrong session token manual submit to fail';
  END IF;

  -- NULL stored active_session_token rejected cleanly by both sync and manual submit RPCs
  INSERT INTO public.user_attempts (
    id, user_id, paper_id, status, started_at, expires_at, active_session_token,
    responses, palette_status, last_sync_version, score, max_score, is_submitted
  ) VALUES (
    v_null_tok_attempt_id,
    v_user_null_tok_id,
    v_paper_id,
    'IN_PROGRESS',
    clock_timestamp(),
    clock_timestamp() + interval '25 minutes',
    NULL,
    '{}'::jsonb,
    '{}'::jsonb,
    0, 0, 12, false
  );

  v_threw := false;
  BEGIN
    PERFORM *
    FROM public.sync_attempt_responses_tx(
      v_null_tok_attempt_id,
      v_user_null_tok_id,
      'any-token',
      0,
      '{}'::jsonb,
      '{}'::jsonb
    );
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_sqlstate = RETURNED_SQLSTATE, v_msg = MESSAGE_TEXT;
    IF v_sqlstate = 'P0409' THEN
      v_threw := true;
    ELSE
      RAISE EXCEPTION 'Unexpected null-token sync error (%): %', v_sqlstate, v_msg;
    END IF;
  END;
  IF NOT v_threw THEN
    RAISE EXCEPTION 'Expected sync on null stored active_session_token to fail';
  END IF;

  v_threw := false;
  BEGIN
    PERFORM *
    FROM public.finalize_attempt_submission_and_evaluation_tx(
      v_null_tok_attempt_id,
      v_user_null_tok_id,
      'any-token',
      'idem-null-tok',
      'hash-null-tok',
      'USER_SUBMITTED',
      '{}'::jsonb,
      '{}'::jsonb,
      0, 0, 12, 0, 0, 0, 0, 5,
      '[]'::jsonb,
      '[]'::jsonb
    );
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_sqlstate = RETURNED_SQLSTATE, v_msg = MESSAGE_TEXT;
    IF v_sqlstate = 'P0409' THEN
      v_threw := true;
    ELSE
      RAISE EXCEPTION 'Unexpected null-token manual submit error (%): %', v_sqlstate, v_msg;
    END IF;
  END;
  IF NOT v_threw THEN
    RAISE EXCEPTION 'Expected manual submit on null stored active_session_token to fail';
  END IF;

  -- DB-expired attempt rejects sync (P0422) AND USER_SUBMITTED (P0422), accepts TIME_EXPIRED preserving DB-synced snapshot
  INSERT INTO public.user_attempts (
    id, user_id, paper_id, status, started_at, expires_at, active_session_token,
    responses, palette_status, last_sync_version, score, max_score, is_submitted
  ) VALUES (
    v_expired_attempt_id,
    v_user_exp_id,
    v_paper_id,
    'IN_PROGRESS',
    clock_timestamp() - interval '30 minutes',
    clock_timestamp() - interval '1 second',
    'exp-session-tok',
    jsonb_build_object(v_q1_id::text, 'A'),
    jsonb_build_object(v_q1_id::text, 'answered'),
    1, 0, 12, false
  );

  v_threw := false;
  BEGIN
    PERFORM *
    FROM public.sync_attempt_responses_tx(
      v_expired_attempt_id,
      v_user_exp_id,
      'exp-session-tok',
      1,
      jsonb_build_object(v_q2_id::text, 'B'),
      '{}'::jsonb
    );
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_sqlstate = RETURNED_SQLSTATE, v_msg = MESSAGE_TEXT;
    IF v_sqlstate = 'P0422' THEN
      v_threw := true;
    ELSE
      RAISE EXCEPTION 'Unexpected expired sync error (%): %', v_sqlstate, v_msg;
    END IF;
  END;
  IF NOT v_threw THEN
    RAISE EXCEPTION 'Expected sync after DB expires_at to fail with P0422';
  END IF;

  v_threw := false;
  BEGIN
    PERFORM *
    FROM public.finalize_attempt_submission_and_evaluation_tx(
      v_expired_attempt_id,
      v_user_exp_id,
      'exp-session-tok',
      'idem-exp-manual',
      'hash-exp-manual',
      'USER_SUBMITTED',
      jsonb_build_object(v_q1_id::text, 'A', v_q2_id::text, 'B'),
      '{}'::jsonb,
      6, 6, 12, 50, 100, 2, 0, 3,
      '[]'::jsonb,
      '[]'::jsonb
    );
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_sqlstate = RETURNED_SQLSTATE, v_msg = MESSAGE_TEXT;
    IF v_sqlstate = 'P0422' THEN
      v_threw := true;
    ELSE
      RAISE EXCEPTION 'Unexpected manual submit after expiry error (%): %', v_sqlstate, v_msg;
    END IF;
  END;
  IF NOT v_threw THEN
    RAISE EXCEPTION 'Expected USER_SUBMITTED after DB expires_at to fail with P0422';
  END IF;

  -- TIME_EXPIRED preserves DB-synced responses even if caller attempts to pass extra p_responses
  SELECT * INTO v_exp_res
  FROM public.finalize_attempt_submission_and_evaluation_tx(
    v_expired_attempt_id,
    v_user_exp_id,
    'exp-session-tok',
    'idem-exp-auto',
    'hash-exp-auto',
    'TIME_EXPIRED',
    jsonb_build_object(v_q1_id::text, 'A', v_q2_id::text, 'B'),
    '{}'::jsonb,
    3, 3, 12, 25, 100, 1, 0, 4,
    '[]'::jsonb,
    jsonb_build_array(
      jsonb_build_object(
        'question_id', v_q1_id,
        'answer_key_id', v_q1_key_id,
        'answer_key_revision', 1,
        'selected_option', 'A',
        'status', 'correct',
        'is_correct', true,
        'marks_awarded', 3,
        'max_marks', 3
      )
    )
  );

  SELECT responses INTO v_saved_responses FROM public.user_attempts WHERE id = v_expired_attempt_id;
  IF v_saved_responses ? v_q2_id::text THEN
    RAISE EXCEPTION 'Expected TIME_EXPIRED to ignore late un-synced Q2 response, got %', v_saved_responses;
  END IF;

  -- 3. Failure during evaluation-item persistence MUST roll back the entire finalize RPC cleanly
  v_threw := false;
  BEGIN
    PERFORM *
    FROM public.finalize_attempt_submission_and_evaluation_tx(
      v_attempt_id_1,
      v_user_id,
      'session-tok-1',
      'idem-fail-rollback',
      'hash-rollback',
      'USER_SUBMITTED',
      jsonb_build_object(v_q1_id::text, 'A'),
      jsonb_build_object(v_q1_id::text, 'answered'),
      3, 3, 12, 25, 100, 1, 0, 4,
      '[]'::jsonb,
      jsonb_build_array(
        jsonb_build_object(
          'question_id', 'd0000000-0000-0000-0000-999999999999',
          'answer_key_id', v_q1_key_id,
          'answer_key_revision', 1,
          'selected_option', 'A',
          'status', 'correct',
          'is_correct', true,
          'marks_awarded', 3,
          'max_marks', 3
        )
      )
    );
  EXCEPTION WHEN foreign_key_violation THEN
    v_threw := true;
  END;
  IF NOT v_threw THEN
    RAISE EXCEPTION 'Expected FK failure on evaluation item to raise foreign_key_violation';
  END IF;

  SELECT status INTO v_status FROM public.user_attempts WHERE id = v_attempt_id_1;
  SELECT COUNT(*) INTO v_eval_count FROM public.attempt_evaluations WHERE attempt_id = v_attempt_id_1;
  IF v_status <> 'IN_PROGRESS' OR v_eval_count <> 0 THEN
    RAISE EXCEPTION 'Expected full transaction rollback leaving status=IN_PROGRESS and 0 evals, got status=% evals=%', v_status, v_eval_count;
  END IF;

  -- 4. Valid atomic finalize persists evaluation + items + transitions to EVALUATED
  SELECT * INTO v_eval_res
  FROM public.finalize_attempt_submission_and_evaluation_tx(
    v_attempt_id_1,
    v_user_id,
    'session-tok-1',
    'idem-valid-1',
    'hash-valid-1',
    'USER_SUBMITTED',
    jsonb_build_object(v_q1_id::text, 'A'),
    jsonb_build_object(v_q1_id::text, 'answered'),
    3, 3, 12, 25, 100, 1, 0, 4,
    '[]'::jsonb,
    jsonb_build_array(
      jsonb_build_object(
        'question_id', v_q1_id,
        'answer_key_id', v_q1_key_id,
        'answer_key_revision', 1,
        'selected_option', 'A',
        'status', 'correct',
        'is_correct', true,
        'marks_awarded', 3,
        'max_marks', 3
      )
    )
  );

  IF v_eval_res.outcome <> 'EVALUATED' OR v_eval_res.evaluated_at IS NULL THEN
    RAISE EXCEPTION 'Expected outcome EVALUATED with DB evaluated_at, got %', v_eval_res.outcome;
  END IF;

  SELECT COUNT(*) INTO v_eval_count FROM public.attempt_evaluations WHERE attempt_id = v_attempt_id_1;
  SELECT COUNT(*) INTO v_item_count FROM public.attempt_evaluation_items WHERE evaluation_id = v_eval_res.evaluation_id;
  IF v_eval_count <> 1 OR v_item_count <> 1 THEN
    RAISE EXCEPTION 'Expected 1 evaluation and 1 item, got evals=% items=%', v_eval_count, v_item_count;
  END IF;

  -- 5. Idempotent replay returns REPLAY_EVALUATED without creating a second evaluation
  SELECT * INTO v_replay_res
  FROM public.finalize_attempt_submission_and_evaluation_tx(
    v_attempt_id_1,
    v_user_id,
    'session-tok-1',
    'idem-valid-1',
    'hash-valid-1',
    'USER_SUBMITTED',
    jsonb_build_object(v_q1_id::text, 'A'),
    jsonb_build_object(v_q1_id::text, 'answered'),
    3, 3, 12, 25, 100, 1, 0, 4,
    '[]'::jsonb,
    '[]'::jsonb
  );

  IF v_replay_res.outcome <> 'REPLAY_EVALUATED' OR v_replay_res.evaluation_id <> v_eval_res.evaluation_id THEN
    RAISE EXCEPTION 'Expected REPLAY_EVALUATED for eval %, got % / %', v_eval_res.evaluation_id, v_replay_res.outcome, v_replay_res.evaluation_id;
  END IF;

  -- Mismatched payload on retry must raise P0409
  v_threw := false;
  BEGIN
    PERFORM *
    FROM public.finalize_attempt_submission_and_evaluation_tx(
      v_attempt_id_1,
      v_user_id,
      'session-tok-1',
      'idem-valid-1',
      'DIFFERENT-HASH',
      'USER_SUBMITTED',
      '{}'::jsonb,
      '{}'::jsonb,
      0, 0, 12, 0, 0, 0, 0, 5,
      '[]'::jsonb,
      '[]'::jsonb
    );
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_sqlstate = RETURNED_SQLSTATE, v_msg = MESSAGE_TEXT;
    IF v_sqlstate = 'P0409' THEN
      v_threw := true;
    ELSE
      RAISE EXCEPTION 'Unexpected idempotency mismatch error (%): %', v_sqlstate, v_msg;
    END IF;
  END;
  IF NOT v_threw THEN
    RAISE EXCEPTION 'Expected idempotency hash mismatch to raise P0409';
  END IF;

  -- Verify privilege isolation: anon/authenticated cannot directly execute privileged RPCs
  IF has_function_privilege('anon', 'public.finalize_attempt_submission_and_evaluation_tx(uuid,uuid,text,text,text,text,jsonb,jsonb,numeric,numeric,numeric,numeric,numeric,int,int,int,jsonb,jsonb)', 'EXECUTE') THEN
    RAISE EXCEPTION 'anon must not have EXECUTE on finalize_attempt_submission_and_evaluation_tx';
  END IF;
  IF has_function_privilege('authenticated', 'public.finalize_attempt_submission_and_evaluation_tx(uuid,uuid,text,text,text,text,jsonb,jsonb,numeric,numeric,numeric,numeric,numeric,int,int,int,jsonb,jsonb)', 'EXECUTE') THEN
    RAISE EXCEPTION 'authenticated must not have EXECUTE on finalize_attempt_submission_and_evaluation_tx';
  END IF;
  IF has_function_privilege('anon', 'public.sync_attempt_responses_tx(uuid,uuid,text,int,jsonb,jsonb)', 'EXECUTE') THEN
    RAISE EXCEPTION 'anon must not have EXECUTE on sync_attempt_responses_tx';
  END IF;
  IF has_function_privilege('authenticated', 'public.sync_attempt_responses_tx(uuid,uuid,text,int,jsonb,jsonb)', 'EXECUTE') THEN
    RAISE EXCEPTION 'authenticated must not have EXECUTE on sync_attempt_responses_tx';
  END IF;
END $$;
