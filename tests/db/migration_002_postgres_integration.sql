-- PostgreSQL integration test suite for 002_security_and_evaluation_hardening.sql
-- Expected execution order on a fresh Postgres DB:
--   1. tests/db/fixtures/000_supabase_auth_shim.sql
--   2. supabase/migrations/001_initial_schema.sql
--   3. supabase/seed.sql
--   4. tests/db/fixtures/001_legacy_attempts.sql
--   5. supabase/migrations/002_security_and_evaluation_hardening.sql
--   6. This file (migration_002_postgres_integration.sql)
--
-- Note: Negative tests avoid catch-all exception handlers and instead assert exact SQLSTATE
-- plus MESSAGE_TEXT or CONSTRAINT_NAME, keeping the expected-failure check OUTSIDE the EXCEPTION block.

DO $$
DECLARE
  v_question_count INT;
  v_key_count INT;
  v_mismatch_count INT;
  v_missing_key_count INT;
  v_item_count INT;
  v_status TEXT;
  v_reason TEXT;
  v_is_submitted BOOLEAN;
  v_completed_at TIMESTAMPTZ;
  v_expires_at TIMESTAMPTZ;
  v_session_token TEXT;
  v_eval RECORD;
  v_new_eval_id UUID;
  v_rev2_eval_id UUID;
  v_key_id UUID;
  v_created_attempt_id UUID := 'e0000000-0000-0000-0000-000000000020';
  v_threw BOOLEAN;
  v_msg TEXT;
  v_constraint TEXT;
BEGIN
  -- 1. Answer-key backfill parity and row-by-row set-difference invariant
  SELECT COUNT(*) INTO v_question_count FROM public.questions;
  SELECT COUNT(*) INTO v_key_count FROM public.question_answer_keys WHERE is_current = true;
  IF v_question_count <> 5 OR v_key_count <> v_question_count THEN
    RAISE EXCEPTION 'Expected 5 questions and 5 current answer keys, got q=% k=%', v_question_count, v_key_count;
  END IF;

  SELECT COUNT(*) INTO v_missing_key_count
  FROM public.questions q
  WHERE NOT EXISTS (
    SELECT 1 FROM public.question_answer_keys k
    WHERE k.question_id = q.id AND k.is_current = true
  );
  IF v_missing_key_count <> 0 THEN
    RAISE EXCEPTION 'Found % questions missing a current answer key', v_missing_key_count;
  END IF;

  SELECT COUNT(*) INTO v_mismatch_count
  FROM public.questions q
  JOIN public.question_answer_keys k ON k.question_id = q.id AND k.is_current = true
  WHERE k.correct_option IS DISTINCT FROM q.correct_option
     OR k.marks IS DISTINCT FROM q.marks
     OR k.negative_marks IS DISTINCT FROM q.negative_marks
     OR k.explanation IS DISTINCT FROM q.explanation;
  IF v_mismatch_count <> 0 THEN
    RAISE EXCEPTION 'Found % mismatched backfilled answer keys', v_mismatch_count;
  END IF;

  -- Verify deferred trigger catches a newly inserted question without a current answer key at constraint check / commit time
  v_threw := false;
  BEGIN
    INSERT INTO public.questions (
      id, paper_id, section, question_number, question_text, options, correct_option, marks
    ) VALUES (
      'd0000000-0000-0000-0000-000000000099',
      'b0000000-0000-0000-0000-000000000001',
      'Mathematics',
      99,
      'Invariant probe',
      '{"A": "1", "B": "2"}'::jsonb,
      'A',
      1
    );

    SET CONSTRAINTS public.trg_questions_require_current_answer_key IMMEDIATE;
  EXCEPTION WHEN raise_exception THEN
    GET STACKED DIAGNOSTICS v_msg = MESSAGE_TEXT;
    IF v_msg NOT LIKE '%must have a current question_answer_keys revision (found 0)%' THEN
      RAISE EXCEPTION 'Unexpected missing-key trigger message: %', v_msg;
    END IF;
    v_threw := true;
  END;
  IF NOT v_threw THEN
    RAISE EXCEPTION 'Expected trg_questions_require_current_answer_key to fail when a question lacks a current key';
  END IF;

  -- Also verify assert_all_questions_have_current_answer_key() directly when an existing key is missing
  v_threw := false;
  BEGIN
    INSERT INTO public.questions (
      id, paper_id, section, question_number, question_text, options, correct_option, marks
    ) VALUES (
      'd0000000-0000-0000-0000-000000000098',
      'b0000000-0000-0000-0000-000000000001',
      'Mathematics',
      98,
      'Invariant helper probe',
      '{"A": "1", "B": "2"}'::jsonb,
      'A',
      1
    );
    PERFORM public.assert_all_questions_have_current_answer_key();
  EXCEPTION WHEN raise_exception THEN
    GET STACKED DIAGNOSTICS v_msg = MESSAGE_TEXT;
    IF v_msg NOT LIKE '%missing a current question_answer_keys revision%' THEN
      RAISE EXCEPTION 'Unexpected missing-key invariant message: %', v_msg;
    END IF;
    v_threw := true;
  END;
  IF NOT v_threw THEN
    RAISE EXCEPTION 'Expected assert_all_questions_have_current_answer_key() to fail when a question lacks a current key';
  END IF;

  -- 2. Historical evaluation backfill classification & zero fabricated items
  SELECT COUNT(*) INTO v_item_count FROM public.attempt_evaluation_items;
  IF v_item_count <> 0 THEN
    RAISE EXCEPTION 'Expected 0 fabricated attempt_evaluation_items for legacy rows, found %', v_item_count;
  END IF;

  SELECT * INTO v_eval FROM public.attempt_evaluations WHERE attempt_id = 'e0000000-0000-0000-0000-000000000001';
  IF v_eval.scoring_algorithm_version <> 'legacy-001-recomputed-match'
     OR v_eval.total_score <> 12 OR v_eval.correct_count <> 5 OR v_eval.incorrect_count <> 0 OR v_eval.unanswered_count <> 0 THEN
    RAISE EXCEPTION 'Legacy recomputed-match backfill failed: %', row_to_json(v_eval);
  END IF;

  SELECT * INTO v_eval FROM public.attempt_evaluations WHERE attempt_id = 'e0000000-0000-0000-0000-000000000002';
  IF v_eval.scoring_algorithm_version <> 'legacy-001-aggregate-only'
     OR v_eval.total_score <> 99 OR v_eval.max_score <> 13 OR v_eval.correct_count IS NOT NULL THEN
    RAISE EXCEPTION 'Legacy aggregate-only backfill failed: %', row_to_json(v_eval);
  END IF;

  SELECT * INTO v_eval FROM public.attempt_evaluations WHERE attempt_id = 'e0000000-0000-0000-0000-000000000003';
  IF v_eval.scoring_algorithm_version <> 'legacy-001-unrecoverable'
     OR v_eval.total_score <> -2 OR v_eval.correct_count IS NOT NULL THEN
    RAISE EXCEPTION 'Legacy unrecoverable backfill failed: %', row_to_json(v_eval);
  END IF;

  -- 3. Expired & unexpired legacy unsubmitted attempts (no placeholder tokens)
  SELECT status, submission_reason, is_submitted, completed_at, expires_at, active_session_token
    INTO v_status, v_reason, v_is_submitted, v_completed_at, v_expires_at, v_session_token
  FROM public.user_attempts WHERE id = 'e0000000-0000-0000-0000-000000000004';
  IF v_status <> 'SUBMITTED' OR v_reason <> 'TIME_EXPIRED' OR v_is_submitted IS NOT true
     OR v_completed_at IS DISTINCT FROM v_expires_at OR v_session_token IS NOT NULL THEN
    RAISE EXCEPTION 'Expired legacy attempt not synced properly: status=% reason=% sub=% token=%', v_status, v_reason, v_is_submitted, v_session_token;
  END IF;

  IF EXISTS (SELECT 1 FROM public.attempt_evaluations WHERE attempt_id = 'e0000000-0000-0000-0000-000000000004') THEN
    RAISE EXCEPTION 'Expired legacy attempt should not have fabricated evaluations';
  END IF;

  SELECT status, submission_reason, is_submitted, active_session_token
    INTO v_status, v_reason, v_is_submitted, v_session_token
  FROM public.user_attempts WHERE id = 'e0000000-0000-0000-0000-000000000005';
  IF v_status <> 'IN_PROGRESS' OR v_reason IS NOT NULL OR v_is_submitted IS NOT false OR v_session_token IS NOT NULL THEN
    RAISE EXCEPTION 'Active legacy attempt handling failed: status=% reason=% sub=% token=%', v_status, v_reason, v_is_submitted, v_session_token;
  END IF;

  -- 4. Answer-key immutability & four-eyes approval constraints (precise SQLSTATE + message/constraint checks)
  v_threw := false;
  BEGIN
    UPDATE public.question_answer_keys SET correct_option = 'D'
    WHERE question_id = 'd0000000-0000-0000-0000-000000000001';
  EXCEPTION WHEN raise_exception THEN
    GET STACKED DIAGNOSTICS v_msg = MESSAGE_TEXT;
    IF v_msg NOT LIKE '%question_answer_keys revision content is immutable%' THEN
      RAISE EXCEPTION 'Unexpected answer-key update error: %', v_msg;
    END IF;
    v_threw := true;
  END;
  IF NOT v_threw THEN
    RAISE EXCEPTION 'Expected answer-key content update to fail';
  END IF;

  v_threw := false;
  BEGIN
    DELETE FROM public.question_answer_keys WHERE question_id = 'd0000000-0000-0000-0000-000000000001';
  EXCEPTION WHEN raise_exception THEN
    GET STACKED DIAGNOSTICS v_msg = MESSAGE_TEXT;
    IF v_msg NOT LIKE '%question_answer_keys revisions are immutable and cannot be deleted directly%' THEN
      RAISE EXCEPTION 'Unexpected answer-key delete error: %', v_msg;
    END IF;
    v_threw := true;
  END;
  IF NOT v_threw THEN
    RAISE EXCEPTION 'Expected answer-key delete to fail';
  END IF;

  -- Self-approval must fail exact check constraint
  v_threw := false;
  BEGIN
    INSERT INTO public.question_answer_keys (
      question_id, revision_number, is_current, correct_option, marks, negative_marks, prepared_by, approved_by, approved_at
    ) VALUES (
      'd0000000-0000-0000-0000-000000000001', 99, false, 'C', 3, 0,
      'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', now()
    );
  EXCEPTION WHEN check_violation THEN
    GET STACKED DIAGNOSTICS v_constraint = CONSTRAINT_NAME;
    IF v_constraint <> 'chk_question_answer_keys_approval_consistency' THEN
      RAISE EXCEPTION 'Unexpected constraint for self-approval: %', v_constraint;
    END IF;
    v_threw := true;
  END;
  IF NOT v_threw THEN
    RAISE EXCEPTION 'Expected four-eyes self-approval check to fail';
  END IF;

  -- Partial approval metadata (approved_by without approved_at) must fail exact check constraint
  v_threw := false;
  BEGIN
    INSERT INTO public.question_answer_keys (
      question_id, revision_number, is_current, correct_option, marks, negative_marks, prepared_by, approved_by, approved_at
    ) VALUES (
      'd0000000-0000-0000-0000-000000000001', 98, false, 'C', 3, 0,
      'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', NULL
    );
  EXCEPTION WHEN check_violation THEN
    GET STACKED DIAGNOSTICS v_constraint = CONSTRAINT_NAME;
    IF v_constraint <> 'chk_question_answer_keys_approval_consistency' THEN
      RAISE EXCEPTION 'Unexpected constraint for partial approval metadata: %', v_constraint;
    END IF;
    v_threw := true;
  END;
  IF NOT v_threw THEN
    RAISE EXCEPTION 'Expected approval timestamp consistency check to fail';
  END IF;

  -- Controlled transactional supersession (rev 1 -> false, rev 2 -> true with four-eyes) succeeds
  UPDATE public.question_answer_keys SET is_current = false
  WHERE question_id = 'd0000000-0000-0000-0000-000000000001' AND revision_number = 1;

  INSERT INTO public.question_answer_keys (
    question_id, revision_number, is_current, correct_option, marks, negative_marks, explanation, prepared_by, approved_by, approved_at
  ) VALUES (
    'd0000000-0000-0000-0000-000000000001', 2, true, 'A', 3, 0, 'Verified revision 2',
    'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', now()
  )
  RETURNING id INTO v_key_id;

  -- 5. Full legitimate lifecycle flow: CREATED -> IN_PROGRESS -> SUBMITTED -> EVALUATED + re-evaluation rev 2
  INSERT INTO public.user_attempts (
    id, user_id, paper_id, status, started_at, created_at
  ) VALUES (
    v_created_attempt_id,
    '44444444-4444-4444-4444-444444444444',
    'b0000000-0000-0000-0000-000000000001',
    'CREATED',
    NULL,
    now() - interval '15 minutes'
  );

  -- CREATED -> IN_PROGRESS
  UPDATE public.user_attempts
  SET
    status = 'IN_PROGRESS',
    started_at = now() - interval '14 minutes',
    expires_at = now() + interval '11 minutes',
    active_session_token = 'sess-live-1'
  WHERE id = v_created_attempt_id;

  -- IN_PROGRESS response sync + prohibited result mutation check while IN_PROGRESS
  UPDATE public.user_attempts
  SET responses = '{"d0000000-0000-0000-0000-000000000001": "A"}'::jsonb, last_sync_version = 1
  WHERE id = v_created_attempt_id;

  v_threw := false;
  BEGIN
    UPDATE public.user_attempts SET score = 100 WHERE id = v_created_attempt_id;
  EXCEPTION WHEN raise_exception THEN
    GET STACKED DIAGNOSTICS v_msg = MESSAGE_TEXT;
    IF v_msg NOT LIKE '%Result columns cannot be modified before SUBMITTED -> EVALUATED%' THEN
      RAISE EXCEPTION 'Unexpected IN_PROGRESS result mutation error: %', v_msg;
    END IF;
    v_threw := true;
  END;
  IF NOT v_threw THEN
    RAISE EXCEPTION 'Expected IN_PROGRESS score mutation to fail';
  END IF;

  -- IN_PROGRESS -> SUBMITTED
  UPDATE public.user_attempts
  SET
    status = 'SUBMITTED',
    submitted_at = now() - interval '2 minutes',
    submission_reason = 'USER_SUBMITTED',
    submit_idempotency_key = 'idem-live-1',
    submit_request_hash = 'sha256-live-1',
    is_submitted = true,
    completed_at = now() - interval '2 minutes'
  WHERE id = v_created_attempt_id;

  -- SUBMITTED -> SUBMITTED tampering (score, is_submitted, completed_at) must fail
  v_threw := false;
  BEGIN
    UPDATE public.user_attempts SET score = 99 WHERE id = v_created_attempt_id;
  EXCEPTION WHEN raise_exception THEN
    GET STACKED DIAGNOSTICS v_msg = MESSAGE_TEXT;
    IF v_msg NOT LIKE '%Result columns cannot be modified before SUBMITTED -> EVALUATED%' THEN
      RAISE EXCEPTION 'Unexpected SUBMITTED score mutation error: %', v_msg;
    END IF;
    v_threw := true;
  END;
  IF NOT v_threw THEN
    RAISE EXCEPTION 'Expected SUBMITTED score mutation without EVALUATED transition to fail';
  END IF;

  v_threw := false;
  BEGIN
    UPDATE public.user_attempts SET is_submitted = false WHERE id = v_created_attempt_id;
  EXCEPTION WHEN raise_exception THEN
    GET STACKED DIAGNOSTICS v_msg = MESSAGE_TEXT;
    IF v_msg NOT LIKE '%Submitted attempt responses and submission metadata are immutable%' THEN
      RAISE EXCEPTION 'Unexpected SUBMITTED is_submitted mutation error: %', v_msg;
    END IF;
    v_threw := true;
  END;
  IF NOT v_threw THEN
    RAISE EXCEPTION 'Expected SUBMITTED is_submitted tampering to fail';
  END IF;

  -- SUBMITTED -> EVALUATED permitted to set evaluated_at, score, max_score
  UPDATE public.user_attempts
  SET
    status = 'EVALUATED',
    evaluated_at = now() - interval '1 minute',
    score = 3,
    max_score = 12
  WHERE id = v_created_attempt_id;

  -- EVALUATED -> IN_PROGRESS backward transition must fail
  v_threw := false;
  BEGIN
    UPDATE public.user_attempts SET status = 'IN_PROGRESS' WHERE id = v_created_attempt_id;
  EXCEPTION WHEN raise_exception THEN
    GET STACKED DIAGNOSTICS v_msg = MESSAGE_TEXT;
    IF v_msg NOT LIKE '%Invalid attempt transition from EVALUATED%' THEN
      RAISE EXCEPTION 'Unexpected backward transition error: %', v_msg;
    END IF;
    v_threw := true;
  END;
  IF NOT v_threw THEN
    RAISE EXCEPTION 'Expected backward EVALUATED -> IN_PROGRESS transition to fail';
  END IF;

  -- EVALUATED attempt result & legacy field tampering (score, max_score, completed_at, is_submitted, evaluated_at, palette_status) must all fail
  v_threw := false;
  BEGIN
    UPDATE public.user_attempts SET score = 12 WHERE id = v_created_attempt_id;
  EXCEPTION WHEN raise_exception THEN
    GET STACKED DIAGNOSTICS v_msg = MESSAGE_TEXT;
    IF v_msg NOT LIKE '%Evaluated attempt result and legacy summary fields are immutable%' THEN
      RAISE EXCEPTION 'Unexpected EVALUATED score tamper error: %', v_msg;
    END IF;
    v_threw := true;
  END;
  IF NOT v_threw THEN
    RAISE EXCEPTION 'Expected EVALUATED score mutation to fail';
  END IF;

  v_threw := false;
  BEGIN
    UPDATE public.user_attempts SET max_score = 50 WHERE id = v_created_attempt_id;
  EXCEPTION WHEN raise_exception THEN
    GET STACKED DIAGNOSTICS v_msg = MESSAGE_TEXT;
    IF v_msg NOT LIKE '%Evaluated attempt result and legacy summary fields are immutable%' THEN
      RAISE EXCEPTION 'Unexpected EVALUATED max_score tamper error: %', v_msg;
    END IF;
    v_threw := true;
  END;
  IF NOT v_threw THEN
    RAISE EXCEPTION 'Expected EVALUATED max_score mutation to fail';
  END IF;

  v_threw := false;
  BEGIN
    UPDATE public.user_attempts SET completed_at = now() WHERE id = v_created_attempt_id;
  EXCEPTION WHEN raise_exception THEN
    GET STACKED DIAGNOSTICS v_msg = MESSAGE_TEXT;
    IF v_msg NOT LIKE '%Submitted attempt responses and submission metadata are immutable%' THEN
      RAISE EXCEPTION 'Unexpected EVALUATED completed_at tamper error: %', v_msg;
    END IF;
    v_threw := true;
  END;
  IF NOT v_threw THEN
    RAISE EXCEPTION 'Expected EVALUATED completed_at mutation to fail';
  END IF;

  v_threw := false;
  BEGIN
    UPDATE public.user_attempts SET evaluated_at = now() WHERE id = v_created_attempt_id;
  EXCEPTION WHEN raise_exception THEN
    GET STACKED DIAGNOSTICS v_msg = MESSAGE_TEXT;
    IF v_msg NOT LIKE '%Evaluated attempt result and legacy summary fields are immutable%' THEN
      RAISE EXCEPTION 'Unexpected EVALUATED evaluated_at tamper error: %', v_msg;
    END IF;
    v_threw := true;
  END;
  IF NOT v_threw THEN
    RAISE EXCEPTION 'Expected EVALUATED evaluated_at mutation to fail';
  END IF;

  v_threw := false;
  BEGIN
    UPDATE public.user_attempts SET palette_status = '{"q1": "answered"}'::jsonb WHERE id = v_created_attempt_id;
  EXCEPTION WHEN raise_exception THEN
    GET STACKED DIAGNOSTICS v_msg = MESSAGE_TEXT;
    IF v_msg NOT LIKE '%Submitted attempt responses and submission metadata are immutable%' THEN
      RAISE EXCEPTION 'Unexpected EVALUATED palette_status tamper error: %', v_msg;
    END IF;
    v_threw := true;
  END;
  IF NOT v_threw THEN
    RAISE EXCEPTION 'Expected EVALUATED palette_status mutation to fail';
  END IF;

  -- Submit_idempotency_key reuse across attempts for same user fails exact unique index
  v_threw := false;
  BEGIN
    INSERT INTO public.user_attempts (
      id, user_id, paper_id, status, started_at, expires_at, submitted_at, submission_reason,
      submit_idempotency_key, submit_request_hash, responses, is_submitted, completed_at
    ) VALUES (
      'e0000000-0000-0000-0000-000000000021',
      '44444444-4444-4444-4444-444444444444',
      'b0000000-0000-0000-0000-000000000001',
      'SUBMITTED',
      now() - interval '8 minutes',
      now() + interval '17 minutes',
      now(),
      'USER_SUBMITTED',
      'idem-live-1',
      'sha256-live-1',
      '{}'::jsonb,
      true,
      now()
    );
  EXCEPTION WHEN unique_violation THEN
    GET STACKED DIAGNOSTICS v_constraint = CONSTRAINT_NAME;
    IF v_constraint <> 'uq_user_attempts_user_submit_key' THEN
      RAISE EXCEPTION 'Unexpected unique constraint for duplicate submit key: %', v_constraint;
    END IF;
    v_threw := true;
  END;
  IF NOT v_threw THEN
    RAISE EXCEPTION 'Expected duplicate user submit_idempotency_key to fail';
  END IF;

  -- Evaluation revision workflow (rev 1 -> rev 2 supersession preserves rev 1 without touching EVALUATED user_attempts)
  INSERT INTO public.attempt_evaluations (
    attempt_id, evaluation_revision, is_current, evaluation_reason, scoring_algorithm_version,
    total_score, raw_score, max_score, percentage, accuracy, correct_count, incorrect_count, unanswered_count
  ) VALUES (
    v_created_attempt_id, 1, true, 'INITIAL_SUBMISSION', 'assessment-v1',
    3, 3, 12, 25, 100, 1, 0, 4
  )
  RETURNING id INTO v_new_eval_id;

  INSERT INTO public.attempt_evaluation_items (
    evaluation_id, question_id, answer_key_id, answer_key_revision, selected_option, status, is_correct, marks_awarded, max_marks
  ) VALUES (
    v_new_eval_id, 'd0000000-0000-0000-0000-000000000001', v_key_id, 2, 'A', 'correct', true, 3, 3
  );

  UPDATE public.attempt_evaluations SET is_current = false WHERE id = v_new_eval_id;
  INSERT INTO public.attempt_evaluations (
    attempt_id, evaluation_revision, is_current, supersedes_evaluation_id, evaluation_reason, scoring_algorithm_version,
    total_score, raw_score, max_score, percentage, accuracy, correct_count, incorrect_count, unanswered_count
  ) VALUES (
    v_created_attempt_id, 2, true, v_new_eval_id, 'ANSWER_KEY_REVISION', 'assessment-v1',
    3, 3, 12, 25, 100, 1, 0, 4
  )
  RETURNING id INTO v_rev2_eval_id;

  v_threw := false;
  BEGIN
    UPDATE public.attempt_evaluation_items SET marks_awarded = 0 WHERE evaluation_id = v_new_eval_id;
  EXCEPTION WHEN raise_exception THEN
    GET STACKED DIAGNOSTICS v_msg = MESSAGE_TEXT;
    IF v_msg NOT LIKE '%attempt_evaluation_items rows are strictly append-only%' THEN
      RAISE EXCEPTION 'Unexpected item mutation error: %', v_msg;
    END IF;
    v_threw := true;
  END;
  IF NOT v_threw THEN
    RAISE EXCEPTION 'Expected attempt_evaluation_items update to fail';
  END IF;

  -- 6. Historical deletion semantics (exact ON DELETE RESTRICT constraint names)
  v_threw := false;
  BEGIN
    DELETE FROM public.test_papers WHERE id = 'b0000000-0000-0000-0000-000000000001';
  EXCEPTION WHEN foreign_key_violation THEN
    GET STACKED DIAGNOSTICS v_constraint = CONSTRAINT_NAME;
    IF v_constraint NOT IN ('questions_paper_id_fkey', 'user_attempts_paper_id_fkey', 'passages_paper_id_fkey') THEN
      RAISE EXCEPTION 'Unexpected FK constraint on test_papers delete: %', v_constraint;
    END IF;
    v_threw := true;
  END;
  IF NOT v_threw THEN
    RAISE EXCEPTION 'Expected test_papers delete to fail with ON DELETE RESTRICT';
  END IF;

  v_threw := false;
  BEGIN
    DELETE FROM public.user_attempts WHERE id = v_created_attempt_id;
  EXCEPTION WHEN foreign_key_violation THEN
    GET STACKED DIAGNOSTICS v_constraint = CONSTRAINT_NAME;
    IF v_constraint <> 'attempt_evaluations_attempt_id_fkey' THEN
      RAISE EXCEPTION 'Unexpected FK constraint on user_attempts delete: %', v_constraint;
    END IF;
    v_threw := true;
  END;
  IF NOT v_threw THEN
    RAISE EXCEPTION 'Expected user_attempts delete to fail with ON DELETE RESTRICT';
  END IF;
END $$;

-- 7. Stage A RLS Checks under anon, authenticated, and privileged service_role
-- Note: service_role has BYPASSRLS; HTTP route handlers MUST authenticate callers and authorize
-- attempt/role ownership before calling service_role queries.
BEGIN;
  SELECT set_config('request.jwt.claim.sub', '', true);
  SET LOCAL ROLE anon;

  DO $$
  DECLARE
    v_cnt INT;
    v_threw BOOLEAN;
  BEGIN
    SELECT COUNT(*) INTO v_cnt FROM public.questions;
    IF v_cnt <> 5 THEN
      RAISE EXCEPTION 'Stage A anon should still read 5 questions, got %', v_cnt;
    END IF;

    SELECT COUNT(*) INTO v_cnt FROM public.user_attempts;
    IF v_cnt <> 0 THEN
      RAISE EXCEPTION 'Anon read % user_attempts rows, expected 0', v_cnt;
    END IF;

    v_threw := false;
    BEGIN
      PERFORM 1 FROM public.question_answer_keys LIMIT 1;
    EXCEPTION WHEN insufficient_privilege THEN
      v_threw := true;
    END;
    IF NOT v_threw THEN
      RAISE EXCEPTION 'Anon was permitted to read question_answer_keys';
    END IF;
  END $$;
ROLLBACK;

BEGIN;
  SELECT set_config('request.jwt.claim.sub', '11111111-1111-1111-1111-111111111111', true);
  SET LOCAL ROLE authenticated;

  DO $$
  DECLARE
    v_cnt INT;
    v_threw BOOLEAN;
  BEGIN
    SELECT COUNT(*) INTO v_cnt FROM public.user_attempts;
    IF v_cnt <> 2 THEN
      RAISE EXCEPTION 'Expected 2 own user_attempts for Student 1, got %', v_cnt;
    END IF;

    SELECT COUNT(*) INTO v_cnt FROM public.attempt_evaluations;
    IF v_cnt <> 1 THEN
      RAISE EXCEPTION 'Expected 1 own attempt_evaluations for Student 1, got %', v_cnt;
    END IF;

    v_threw := false;
    BEGIN
      PERFORM 1 FROM public.question_answer_keys LIMIT 1;
    EXCEPTION WHEN insufficient_privilege THEN
      v_threw := true;
    END;
    IF NOT v_threw THEN
      RAISE EXCEPTION 'Authenticated student was permitted to read question_answer_keys';
    END IF;
  END $$;
ROLLBACK;

BEGIN;
  SET LOCAL ROLE service_role;

  DO $$
  DECLARE
    v_key_cnt INT;
    v_attempt_cnt INT;
    v_threw BOOLEAN;
    v_msg TEXT;
  BEGIN
    -- Privileged server role bypasses RLS to read protected keys and cross-user attempts
    SELECT COUNT(*) INTO v_key_cnt FROM public.question_answer_keys WHERE is_current = true;
    IF v_key_cnt <> 5 THEN
      RAISE EXCEPTION 'Expected service_role to read 5 current answer keys, got %', v_key_cnt;
    END IF;

    SELECT COUNT(*) INTO v_attempt_cnt FROM public.user_attempts;
    IF v_attempt_cnt < 6 THEN
      RAISE EXCEPTION 'Expected service_role to see all attempts via BYPASSRLS, got %', v_attempt_cnt;
    END IF;

    -- Immutability triggers still enforce integrity even for service_role
    v_threw := false;
    BEGIN
      UPDATE public.user_attempts SET score = 999 WHERE id = 'e0000000-0000-0000-0000-000000000020';
    EXCEPTION WHEN raise_exception THEN
      GET STACKED DIAGNOSTICS v_msg = MESSAGE_TEXT;
      IF v_msg NOT LIKE '%Evaluated attempt result and legacy summary fields are immutable%' THEN
        RAISE EXCEPTION 'Unexpected service_role trigger error: %', v_msg;
      END IF;
      v_threw := true;
    END;
    IF NOT v_threw THEN
      RAISE EXCEPTION 'Expected immutability trigger to protect evaluated score even from service_role';
    END IF;
  END $$;
ROLLBACK;

-- 8. Future Question Creation & Revision Supersession Across Real Transactions
-- Test 1: A question and its initial answer key inserted in separate statements within one transaction COMMIT cleanly
BEGIN;
  INSERT INTO public.questions (
    id, paper_id, section, question_number, question_text, options, correct_option, marks
  ) VALUES (
    'd0000000-0000-0000-0000-000000000088',
    'b0000000-0000-0000-0000-000000000001',
    'Mathematics',
    88,
    'Future committed question',
    '{"A": "10", "B": "20"}'::jsonb,
    'B',
    4
  );

  INSERT INTO public.question_answer_keys (
    question_id, revision_number, is_current, correct_option, marks, negative_marks, explanation,
    prepared_by, approved_by, approved_at
  ) VALUES (
    'd0000000-0000-0000-0000-000000000088',
    1,
    true,
    'B',
    4,
    1,
    'Inserted atomically in same transaction',
    'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
    'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb',
    now()
  );
COMMIT;

-- Test 3 & Test 4: Second current answer key fails exact unique constraint, while valid supersession commits
DO $$
DECLARE
  v_threw BOOLEAN;
  v_constraint TEXT;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.questions q
    JOIN public.question_answer_keys k ON k.question_id = q.id AND k.is_current = true
    WHERE q.id = 'd0000000-0000-0000-0000-000000000088' AND k.revision_number = 1
  ) THEN
    RAISE EXCEPTION 'Expected committed question d...88 with revision 1 current key';
  END IF;

  -- Inserting a second is_current = true row while rev 1 is current must fail exact partial unique index
  v_threw := false;
  BEGIN
    INSERT INTO public.question_answer_keys (
      question_id, revision_number, is_current, correct_option, marks, negative_marks,
      prepared_by, approved_by, approved_at
    ) VALUES (
      'd0000000-0000-0000-0000-000000000088',
      2,
      true,
      'A',
      4,
      1,
      'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
      'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb',
      now()
    );
  EXCEPTION WHEN unique_violation THEN
    GET STACKED DIAGNOSTICS v_constraint = CONSTRAINT_NAME;
    IF v_constraint <> 'uq_question_answer_keys_current' THEN
      RAISE EXCEPTION 'Unexpected constraint for duplicate current key: %', v_constraint;
    END IF;
    v_threw := true;
  END;
  IF NOT v_threw THEN
    RAISE EXCEPTION 'Expected inserting a second current answer key to fail';
  END IF;
END $$;

-- Real committed supersession on question d...88 (rev 1 false -> rev 2 true)
BEGIN;
  UPDATE public.question_answer_keys
  SET is_current = false
  WHERE question_id = 'd0000000-0000-0000-0000-000000000088' AND revision_number = 1;

  INSERT INTO public.question_answer_keys (
    question_id, revision_number, is_current, correct_option, marks, negative_marks, explanation,
    prepared_by, approved_by, approved_at
  ) VALUES (
    'd0000000-0000-0000-0000-000000000088',
    2,
    true,
    'B',
    4,
    1,
    'Controlled revision 2 supersession',
    'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
    'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb',
    now()
  );
COMMIT;

DO $$
DECLARE
  v_current_rev INT;
  v_total_revs INT;
BEGIN
  SELECT COUNT(*) INTO v_total_revs
  FROM public.question_answer_keys
  WHERE question_id = 'd0000000-0000-0000-0000-000000000088';

  SELECT revision_number INTO v_current_rev
  FROM public.question_answer_keys
  WHERE question_id = 'd0000000-0000-0000-0000-000000000088' AND is_current = true;

  IF v_total_revs <> 2 OR v_current_rev <> 2 THEN
    RAISE EXCEPTION 'Expected 2 revisions with revision 2 current, got total=% current=%', v_total_revs, v_current_rev;
  END IF;
END $$;

-- 9. Security Verification of ensure_question_has_current_answer_key() & questions.id Immutability
DO $$
DECLARE
  v_proc RECORD;
  v_threw BOOLEAN;
  v_msg TEXT;
BEGIN
  SELECT
    r.rolname AS owner_name,
    r.rolsuper AS owner_is_super,
    p.prosecdef AS is_security_definer,
    p.proconfig AS func_config
  INTO v_proc
  FROM pg_proc p
  JOIN pg_namespace n ON n.oid = p.pronamespace
  JOIN pg_roles r ON r.oid = p.proowner
  WHERE n.nspname = 'public' AND p.proname = 'ensure_question_has_current_answer_key';

  IF v_proc.owner_name IS NULL OR NOT v_proc.owner_is_super OR v_proc.owner_name IN ('anon', 'authenticated') THEN
    RAISE EXCEPTION 'Expected trusted superuser/migration owner, got % (super=%)', v_proc.owner_name, v_proc.owner_is_super;
  END IF;

  IF NOT v_proc.is_security_definer THEN
    RAISE EXCEPTION 'Expected SECURITY DEFINER on ensure_question_has_current_answer_key()';
  END IF;

  IF v_proc.func_config IS NULL OR NOT ('search_path=public, pg_temp' = ANY(v_proc.func_config)) THEN
    RAISE EXCEPTION 'Expected fixed search_path=public, pg_temp, got %', v_proc.func_config;
  END IF;

  -- Verify PUBLIC and application roles cannot execute the trigger function directly
  IF has_function_privilege('public', 'public.ensure_question_has_current_answer_key()', 'EXECUTE')
    OR has_function_privilege('anon', 'public.ensure_question_has_current_answer_key()', 'EXECUTE')
    OR has_function_privilege('authenticated', 'public.ensure_question_has_current_answer_key()', 'EXECUTE')
    OR has_function_privilege('service_role', 'public.ensure_question_has_current_answer_key()', 'EXECUTE') THEN
    RAISE EXCEPTION 'Direct EXECUTE privilege on ensure_question_has_current_answer_key() must be revoked from PUBLIC and app roles';
  END IF;

  -- Verify questions.id immutability guard blocks PK changes directly before UPDATE finishes
  v_threw := false;
  BEGIN
    UPDATE public.questions
    SET id = 'd0000000-0000-0000-0000-000000000077'
    WHERE id = 'd0000000-0000-0000-0000-000000000088';
  EXCEPTION WHEN raise_exception THEN
    GET STACKED DIAGNOSTICS v_msg = MESSAGE_TEXT;
    IF v_msg NOT LIKE '%questions.id is immutable%' THEN
      RAISE EXCEPTION 'Unexpected question id mutation error: %', v_msg;
    END IF;
    v_threw := true;
  END;
  IF NOT v_threw THEN
    RAISE EXCEPTION 'Expected questions.id update to fail via prevent_question_id_mutation()';
  END IF;
END $$;

-- Verify shadow temp table in pg_temp cannot hijack ensure_question_has_current_answer_key()
BEGIN;
  CREATE TEMP TABLE question_answer_keys (
    question_id UUID,
    is_current BOOLEAN
  ) ON COMMIT DROP;

  INSERT INTO pg_temp.question_answer_keys VALUES ('d0000000-0000-0000-0000-000000000076', true);

  DO $$
  DECLARE
    v_threw BOOLEAN := false;
    v_msg TEXT;
  BEGIN
    BEGIN
      INSERT INTO public.questions (
        id, paper_id, section, question_number, question_text, options, correct_option, marks
      ) VALUES (
        'd0000000-0000-0000-0000-000000000076',
        'b0000000-0000-0000-0000-000000000001',
        'Mathematics',
        76,
        'Temp table shadow attack probe',
        '{"A": "1", "B": "2"}'::jsonb,
        'A',
        1
      );
      SET CONSTRAINTS public.trg_questions_require_current_answer_key IMMEDIATE;
    EXCEPTION WHEN raise_exception THEN
      GET STACKED DIAGNOSTICS v_msg = MESSAGE_TEXT;
      IF v_msg NOT LIKE '%must have a current question_answer_keys revision (found 0)%' THEN
        RAISE EXCEPTION 'Unexpected shadow-test error: %', v_msg;
      END IF;
      v_threw := true;
    END;
    IF NOT v_threw THEN
      RAISE EXCEPTION 'Expected pg_temp shadow table to be ignored and trigger to raise';
    END IF;
  END $$;
ROLLBACK;

-- Verify direct SELECT invocation under anon, authenticated, and service_role is denied
BEGIN;
  SET LOCAL ROLE anon;
  DO $$
  DECLARE v_threw BOOLEAN := false;
  BEGIN
    BEGIN
      PERFORM public.ensure_question_has_current_answer_key();
    EXCEPTION WHEN insufficient_privilege THEN
      v_threw := true;
    END;
    IF NOT v_threw THEN
      RAISE EXCEPTION 'anon was able to invoke ensure_question_has_current_answer_key() directly';
    END IF;
  END $$;
ROLLBACK;

BEGIN;
  SET LOCAL ROLE authenticated;
  DO $$
  DECLARE v_threw BOOLEAN := false;
  BEGIN
    BEGIN
      PERFORM public.ensure_question_has_current_answer_key();
    EXCEPTION WHEN insufficient_privilege THEN
      v_threw := true;
    END;
    IF NOT v_threw THEN
      RAISE EXCEPTION 'authenticated was able to invoke ensure_question_has_current_answer_key() directly';
    END IF;
  END $$;
ROLLBACK;

BEGIN;
  SET LOCAL ROLE service_role;
  DO $$
  DECLARE v_threw BOOLEAN := false;
  BEGIN
    BEGIN
      PERFORM public.ensure_question_has_current_answer_key();
    EXCEPTION WHEN insufficient_privilege THEN
      v_threw := true;
    END;
    IF NOT v_threw THEN
      RAISE EXCEPTION 'service_role was able to invoke ensure_question_has_current_answer_key() directly';
    END IF;
  END $$;
ROLLBACK;
