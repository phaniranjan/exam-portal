-- PostgreSQL 16 integration tests for 003_transactional_attempt_lifecycle_rpcs.sql
-- Verifies start/resume concurrency lock, monotonic sync version + deadline checks,
-- atomic evaluation + items commit, transaction rollback on item failure, and idempotent replay.

DO $$
DECLARE
  v_user_id UUID := '77777777-7777-7777-7777-777777777771';
  v_other_user_id UUID := '77777777-7777-7777-7777-777777777772';
  v_paper_id UUID := 'b0000000-0000-0000-0000-000000000001';
  v_q1_id UUID := 'd0000000-0000-0000-0000-000000000001';
  v_q1_key_id UUID;
  v_attempt_id_1 UUID := 'e1000000-0000-0000-0000-000000000001';
  v_attempt_id_2 UUID := 'e1000000-0000-0000-0000-000000000002';
  v_start_res RECORD;
  v_resume_res RECORD;
  v_sync_res RECORD;
  v_eval_res RECORD;
  v_replay_res RECORD;
  v_eval_count INT;
  v_item_count INT;
  v_status TEXT;
  v_threw BOOLEAN;
  v_sqlstate TEXT;
  v_msg TEXT;
BEGIN
  SELECT id INTO v_q1_key_id
  FROM public.question_answer_keys
  WHERE question_id = v_q1_id AND is_current = true;

  -- 1. Start attempt and verify duplicate start resumes existing active attempt cleanly
  SELECT * INTO v_start_res
  FROM public.start_or_resume_attempt_tx(
    v_user_id,
    'aissee',
    v_attempt_id_1,
    'session-tok-1',
    '2026-12-11T10:00:00Z'::timestamptz
  );

  IF v_start_res.attempt_id <> v_attempt_id_1 OR v_start_res.resumed IS DISTINCT FROM false THEN
    RAISE EXCEPTION 'Expected fresh attempt %, got % (resumed=%)', v_attempt_id_1, v_start_res.attempt_id, v_start_res.resumed;
  END IF;

  SELECT * INTO v_resume_res
  FROM public.start_or_resume_attempt_tx(
    v_user_id,
    'b0000000-0000-0000-0000-000000000001',
    v_attempt_id_2,
    'session-tok-2',
    '2026-12-11T10:02:00Z'::timestamptz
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
    jsonb_build_object(v_q1_id::text, 'answered'),
    '2026-12-11T10:05:00Z'::timestamptz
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
      '{}'::jsonb,
      '2026-12-11T10:06:00Z'::timestamptz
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

  -- Wrong session token sync must fail with P0409
  v_threw := false;
  BEGIN
    PERFORM *
    FROM public.sync_attempt_responses_tx(
      v_attempt_id_1,
      v_user_id,
      'wrong-session-tok',
      1,
      jsonb_build_object(v_q1_id::text, 'B'),
      '{}'::jsonb,
      '2026-12-11T10:06:00Z'::timestamptz
    );
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_sqlstate = RETURNED_SQLSTATE, v_msg = MESSAGE_TEXT;
    IF v_sqlstate = 'P0409' THEN
      v_threw := true;
    ELSE
      RAISE EXCEPTION 'Unexpected session sync error (%): %', v_sqlstate, v_msg;
    END IF;
  END;
  IF NOT v_threw THEN
    RAISE EXCEPTION 'Expected wrong session token sync to fail';
  END IF;

  -- Late sync at exact expires_at (10:25:00Z) must fail with P0422
  v_threw := false;
  BEGIN
    PERFORM *
    FROM public.sync_attempt_responses_tx(
      v_attempt_id_1,
      v_user_id,
      'session-tok-1',
      1,
      jsonb_build_object(v_q1_id::text, 'C'),
      '{}'::jsonb,
      v_start_res.expires_at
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
    RAISE EXCEPTION 'Expected sync at exact expires_at deadline to fail';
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
      '2026-12-11T10:10:00Z'::timestamptz,
      'USER_SUBMITTED',
      jsonb_build_object(v_q1_id::text, 'A'),
      jsonb_build_object(v_q1_id::text, 'answered'),
      '2026-12-11T10:10:00Z'::timestamptz,
      3, 3, 12, 25, 100, 1, 0, 4,
      '[]'::jsonb,
      -- Invalid nonexistent question_id FK triggers rollback of evaluation + SUBMITTED/EVALUATED status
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
    '2026-12-11T10:12:00Z'::timestamptz,
    'USER_SUBMITTED',
    jsonb_build_object(v_q1_id::text, 'A'),
    jsonb_build_object(v_q1_id::text, 'answered'),
    '2026-12-11T10:12:00Z'::timestamptz,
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

  IF v_eval_res.outcome <> 'EVALUATED' THEN
    RAISE EXCEPTION 'Expected outcome EVALUATED, got %', v_eval_res.outcome;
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
    '2026-12-11T10:13:00Z'::timestamptz,
    'USER_SUBMITTED',
    jsonb_build_object(v_q1_id::text, 'A'),
    jsonb_build_object(v_q1_id::text, 'answered'),
    '2026-12-11T10:13:00Z'::timestamptz,
    3, 3, 12, 25, 100, 1, 0, 4,
    '[]'::jsonb,
    '[]'::jsonb
  );

  IF v_replay_res.outcome <> 'REPLAY_EVALUATED' OR v_replay_res.evaluation_id <> v_eval_res.evaluation_id THEN
    RAISE EXCEPTION 'Expected REPLAY_EVALUATED for eval %, got % / %', v_eval_res.evaluation_id, v_replay_res.outcome, v_replay_res.evaluation_id;
  END IF;

  SELECT COUNT(*) INTO v_eval_count FROM public.attempt_evaluations WHERE attempt_id = v_attempt_id_1;
  IF v_eval_count <> 1 THEN
    RAISE EXCEPTION 'Expected replay to keep exactly 1 evaluation, found %', v_eval_count;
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
      '2026-12-11T10:13:00Z'::timestamptz,
      'USER_SUBMITTED',
      '{}'::jsonb,
      '{}'::jsonb,
      '2026-12-11T10:13:00Z'::timestamptz,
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
  IF has_function_privilege('anon', 'public.finalize_attempt_submission_and_evaluation_tx(uuid,uuid,text,text,text,timestamptz,text,jsonb,jsonb,timestamptz,numeric,numeric,numeric,numeric,numeric,int,int,int,jsonb,jsonb)', 'EXECUTE') THEN
    RAISE EXCEPTION 'anon must not have EXECUTE on finalize_attempt_submission_and_evaluation_tx';
  END IF;
  IF has_function_privilege('authenticated', 'public.finalize_attempt_submission_and_evaluation_tx(uuid,uuid,text,text,text,timestamptz,text,jsonb,jsonb,timestamptz,numeric,numeric,numeric,numeric,numeric,int,int,int,jsonb,jsonb)', 'EXECUTE') THEN
    RAISE EXCEPTION 'authenticated must not have EXECUTE on finalize_attempt_submission_and_evaluation_tx';
  END IF;
  IF has_function_privilege('anon', 'public.sync_attempt_responses_tx(uuid,uuid,text,int,jsonb,jsonb,timestamptz)', 'EXECUTE') THEN
    RAISE EXCEPTION 'anon must not have EXECUTE on sync_attempt_responses_tx';
  END IF;
  IF has_function_privilege('authenticated', 'public.sync_attempt_responses_tx(uuid,uuid,text,int,jsonb,jsonb,timestamptz)', 'EXECUTE') THEN
    RAISE EXCEPTION 'authenticated must not have EXECUTE on sync_attempt_responses_tx';
  END IF;
END $$;
