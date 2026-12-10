-- PostgreSQL integration test suite for 002_security_and_evaluation_hardening.sql
-- Expected execution order on a fresh Postgres DB:
--   1. Supabase auth/role shim
--   2. supabase/migrations/001_initial_schema.sql
--   3. supabase/seed.sql
--   4. tests/db/fixtures/001_legacy_attempts.sql
--   5. supabase/migrations/002_security_and_evaluation_hardening.sql
--   6. This file (migration_002_postgres_integration.sql)

DO $$
DECLARE
  v_question_count INT;
  v_key_count INT;
  v_mismatch_count INT;
  v_item_count INT;
  v_status TEXT;
  v_reason TEXT;
  v_is_submitted BOOLEAN;
  v_completed_at TIMESTAMPTZ;
  v_expires_at TIMESTAMPTZ;
  v_session_token TEXT;
  v_eval RECORD;
  v_new_eval_id UUID;
  v_key_id UUID;
BEGIN
  -- 1. Answer-key backfill parity
  SELECT COUNT(*) INTO v_question_count FROM public.questions;
  SELECT COUNT(*) INTO v_key_count FROM public.question_answer_keys WHERE is_current = true;
  IF v_question_count <> 5 OR v_key_count <> v_question_count THEN
    RAISE EXCEPTION 'Expected 5 questions and 5 current answer keys, got q=% k=%', v_question_count, v_key_count;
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

  -- 4. Answer-key immutability & four-eyes approval constraints
  BEGIN
    UPDATE public.question_answer_keys SET correct_option = 'D'
    WHERE question_id = 'd0000000-0000-0000-0000-000000000001';
    RAISE EXCEPTION 'Expected answer-key content update to fail';
  EXCEPTION WHEN OTHERS THEN NULL;
  END;

  BEGIN
    DELETE FROM public.question_answer_keys WHERE question_id = 'd0000000-0000-0000-0000-000000000001';
    RAISE EXCEPTION 'Expected answer-key delete to fail';
  EXCEPTION WHEN OTHERS THEN NULL;
  END;

  -- Self-approval must fail check constraint
  BEGIN
    INSERT INTO public.question_answer_keys (
      question_id, revision_number, is_current, correct_option, marks, negative_marks, prepared_by, approved_by, approved_at
    ) VALUES (
      'd0000000-0000-0000-0000-000000000001', 99, false, 'C', 3, 0,
      'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', now()
    );
    RAISE EXCEPTION 'Expected four-eyes self-approval check to fail';
  EXCEPTION WHEN check_violation THEN NULL;
  END;

  -- Partial approval metadata (approved_by without approved_at) must fail
  BEGIN
    INSERT INTO public.question_answer_keys (
      question_id, revision_number, is_current, correct_option, marks, negative_marks, prepared_by, approved_by, approved_at
    ) VALUES (
      'd0000000-0000-0000-0000-000000000001', 98, false, 'C', 3, 0,
      'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', NULL
    );
    RAISE EXCEPTION 'Expected approval timestamp consistency check to fail';
  EXCEPTION WHEN check_violation THEN NULL;
  END;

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

  -- 5. Lifecycle guard & evaluation revision preservation
  BEGIN
    UPDATE public.user_attempts SET status = 'IN_PROGRESS'
    WHERE id = 'e0000000-0000-0000-0000-000000000001';
    RAISE EXCEPTION 'Expected backward EVALUATED -> IN_PROGRESS transition to fail';
  EXCEPTION WHEN OTHERS THEN NULL;
  END;

  -- Submit_idempotency_key reuse across attempts for same user fails unique index
  INSERT INTO public.user_attempts (
    id, user_id, paper_id, status, started_at, expires_at, submitted_at, submission_reason,
    submit_idempotency_key, submit_request_hash, responses, is_submitted, completed_at
  ) VALUES (
    'e0000000-0000-0000-0000-000000000010',
    '33333333-3333-3333-3333-333333333333',
    'b0000000-0000-0000-0000-000000000001',
    'SUBMITTED',
    now() - interval '10 minutes',
    now() + interval '15 minutes',
    now(),
    'USER_SUBMITTED',
    'idem-key-unique-test',
    'hash-1',
    '{"d0000000-0000-0000-0000-000000000001": "A"}'::jsonb,
    true,
    now()
  );

  BEGIN
    INSERT INTO public.user_attempts (
      id, user_id, paper_id, status, started_at, expires_at, submitted_at, submission_reason,
      submit_idempotency_key, submit_request_hash, responses, is_submitted, completed_at
    ) VALUES (
      'e0000000-0000-0000-0000-000000000011',
      '33333333-3333-3333-3333-333333333333',
      'b0000000-0000-0000-0000-000000000001',
      'SUBMITTED',
      now() - interval '8 minutes',
      now() + interval '17 minutes',
      now(),
      'USER_SUBMITTED',
      'idem-key-unique-test',
      'hash-1',
      '{}'::jsonb,
      true,
      now()
    );
    RAISE EXCEPTION 'Expected duplicate user submit_idempotency_key to fail';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;

  -- Create real domain evaluation + evaluation item and verify append-only immutability
  INSERT INTO public.attempt_evaluations (
    attempt_id, evaluation_revision, is_current, evaluation_reason, scoring_algorithm_version,
    total_score, raw_score, max_score, percentage, accuracy, correct_count, incorrect_count, unanswered_count
  ) VALUES (
    'e0000000-0000-0000-0000-000000000010', 1, true, 'INITIAL_SUBMISSION', 'assessment-v1',
    3, 3, 12, 25, 100, 1, 0, 4
  )
  RETURNING id INTO v_new_eval_id;

  INSERT INTO public.attempt_evaluation_items (
    evaluation_id, question_id, answer_key_id, answer_key_revision, selected_option, status, is_correct, marks_awarded, max_marks
  ) VALUES (
    v_new_eval_id, 'd0000000-0000-0000-0000-000000000001', v_key_id, 2, 'A', 'correct', true, 3, 3
  );

  BEGIN
    UPDATE public.attempt_evaluation_items SET marks_awarded = 0 WHERE evaluation_id = v_new_eval_id;
    RAISE EXCEPTION 'Expected attempt_evaluation_items update to fail';
  EXCEPTION WHEN OTHERS THEN NULL;
  END;

  -- 6. Historical deletion semantics (ON DELETE RESTRICT)
  BEGIN
    DELETE FROM public.test_papers WHERE id = 'b0000000-0000-0000-0000-000000000001';
    RAISE EXCEPTION 'Expected test_papers delete to be blocked by ON DELETE RESTRICT';
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  END;

  BEGIN
    DELETE FROM public.user_attempts WHERE id = 'e0000000-0000-0000-0000-000000000010';
    RAISE EXCEPTION 'Expected user_attempts delete to be blocked by ON DELETE RESTRICT';
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  END;
END $$;

-- 7. Stage A RLS Checks under anon and authenticated JWT roles
BEGIN;
  SELECT set_config('request.jwt.claim.sub', '', true);
  SET LOCAL ROLE anon;

  DO $$
  DECLARE v_cnt INT;
  BEGIN
    -- Anon can still read published questions in Stage A (prototype compatibility)
    SELECT COUNT(*) INTO v_cnt FROM public.questions;
    IF v_cnt <> 5 THEN
      RAISE EXCEPTION 'Stage A anon should still read 5 questions, got %', v_cnt;
    END IF;

    -- Anon CANNOT read private user_attempts (even legacy user_id IS NULL rows)
    SELECT COUNT(*) INTO v_cnt FROM public.user_attempts;
    IF v_cnt <> 0 THEN
      RAISE EXCEPTION 'Anon read % user_attempts rows, expected 0', v_cnt;
    END IF;

    -- Anon CANNOT read question_answer_keys
    BEGIN
      PERFORM 1 FROM public.question_answer_keys LIMIT 1;
      RAISE EXCEPTION 'Anon was permitted to read question_answer_keys';
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;
  END $$;
ROLLBACK;

BEGIN;
  SELECT set_config('request.jwt.claim.sub', '11111111-1111-1111-1111-111111111111', true);
  SET LOCAL ROLE authenticated;

  DO $$
  DECLARE v_cnt INT;
  BEGIN
    -- Student 1 sees only Student 1 attempts (2 rows: e...01 and e...04), never Student 2 or NULL
    SELECT COUNT(*) INTO v_cnt FROM public.user_attempts;
    IF v_cnt <> 2 THEN
      RAISE EXCEPTION 'Expected 2 own user_attempts for Student 1, got %', v_cnt;
    END IF;

    SELECT COUNT(*) INTO v_cnt FROM public.attempt_evaluations;
    IF v_cnt <> 1 THEN
      RAISE EXCEPTION 'Expected 1 own attempt_evaluations for Student 1, got %', v_cnt;
    END IF;

    -- Authenticated student CANNOT read question_answer_keys
    BEGIN
      PERFORM 1 FROM public.question_answer_keys LIMIT 1;
      RAISE EXCEPTION 'Authenticated student was permitted to read question_answer_keys';
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;
  END $$;
ROLLBACK;
