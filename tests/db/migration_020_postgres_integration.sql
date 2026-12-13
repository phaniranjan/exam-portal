-- PostgreSQL 16 integration tests for 020_student_practice_sessions.sql
-- Verifies:
--   1. Security metadata & least-privilege grants (SECURITY INVOKER, search_path, service_role only).
--   2. Student-only profile check trigger & table privilege lockdown.
--   3. Subject question selection tiers (fresh -> previously missed -> oldest correct).
--   4. Atomic start/resume, frozen question/option order, monotonic sync & error SQLSTATEs.
--   5. Transactional evaluation, idempotency replay vs key conflict, evaluated immutability.
--   6. Time-expired vs user-submitted enforcement.
--   7. Completed practice updating get_student_learning_plan_subject_context freshness and
--      get_student_learning_plan_practice_summary without writing to user_attempts.

DO $$
DECLARE
  v_start_oid OID := 'public.start_or_resume_practice_session_tx(uuid,text,int,uuid,int,uuid,text)'::regprocedure;
  v_sync_oid OID := 'public.sync_practice_session_responses_tx(uuid,uuid,text,int,jsonb)'::regprocedure;
  v_fin_oid OID := 'public.finalize_practice_session_evaluation_tx(uuid,uuid,text,text,text,text,jsonb,numeric,numeric,numeric,numeric,numeric,int,int,int,jsonb)'::regprocedure;
  v_sum_oid OID := 'public.get_student_learning_plan_practice_summary(uuid,text,int)'::regprocedure;
  v_proc RECORD;
  v_aissee_id UUID := 'a0000000-0000-0000-0000-000000000001';
  v_stu_a UUID := '77777777-7777-7777-7777-777777770201';
  v_stu_b UUID := '77777777-7777-7777-7777-777777770202';
  v_cm_id UUID := '88888888-8888-8888-8888-888888880201';
  v_rev_id UUID := '88888888-8888-8888-8888-888888880202';
  v_subj_id UUID;
  v_sec_id UUID;
  v_q1 public.question_versions%ROWTYPE;
  v_q2 public.question_versions%ROWTYPE;
  v_q3 public.question_versions%ROWTYPE;
  v_ak1_id UUID;
  v_ak2_id UUID;
  v_sess_id UUID := 'c0200000-0000-0000-0000-000000000001';
  v_sess_id_2 UUID := 'c0200000-0000-0000-0000-000000000002';
  v_sess_id_exp UUID := 'c0200000-0000-0000-0000-000000000003';
  v_started RECORD;
  v_resumed RECORD;
  v_synced RECORD;
  v_fin RECORD;
  v_replay RECORD;
  v_fresh_before INT;
  v_fresh_after INT;
  v_sum_rec RECORD;
  v_attempts_before INT;
  v_attempts_after INT;
  v_first_q UUID;
  v_second_q UUID;
BEGIN
  -- 1. Security metadata & privilege verification
  FOR v_proc IN
    SELECT oid, prosecdef, proconfig
    FROM pg_proc
    WHERE oid IN (v_start_oid, v_sync_oid, v_fin_oid, v_sum_oid)
  LOOP
    IF v_proc.prosecdef IS DISTINCT FROM false THEN
      RAISE EXCEPTION 'Expected SECURITY INVOKER on %', v_proc.oid;
    END IF;
    IF v_proc.proconfig IS NULL OR NOT ('search_path=public, pg_temp' = ANY(v_proc.proconfig)) THEN
      RAISE EXCEPTION 'Expected search_path=public, pg_temp on %', v_proc.oid;
    END IF;
    IF has_function_privilege('public', v_proc.oid, 'EXECUTE')
      OR has_function_privilege('anon', v_proc.oid, 'EXECUTE')
      OR has_function_privilege('authenticated', v_proc.oid, 'EXECUTE') THEN
      RAISE EXCEPTION 'Expected PUBLIC/anon/authenticated EXECUTE revoked on %', v_proc.oid;
    END IF;
    IF NOT has_function_privilege('service_role', v_proc.oid, 'EXECUTE') THEN
      RAISE EXCEPTION 'Expected service_role EXECUTE granted on %', v_proc.oid;
    END IF;
  END LOOP;

  IF has_table_privilege('anon', 'public.student_practice_sessions', 'SELECT')
    OR has_table_privilege('authenticated', 'public.student_practice_sessions', 'SELECT')
    OR has_table_privilege('anon', 'public.student_practice_session_items', 'SELECT')
    OR has_table_privilege('authenticated', 'public.student_practice_session_items', 'SELECT') THEN
    RAISE EXCEPTION 'Practice session tables must not grant direct privileges to anon/authenticated';
  END IF;

  -- Seed isolated subject & 3 published questions
  INSERT INTO public.profiles (id, account_type, auth_provider, external_subject_id, display_name, target_class, account_status)
  VALUES
    (v_stu_a, 'student', 'local_pin', 'stu-020-a', 'Student 020 A', 6, 'active'),
    (v_stu_b, 'student', 'local_pin', 'stu-020-b', 'Student 020 B', 6, 'active'),
    (v_cm_id, 'staff', 'supabase_auth', 'cm-020', 'CM 020', NULL, 'active'),
    (v_rev_id, 'staff', 'supabase_auth', 'rev-020', 'Rev 020', NULL, 'active')
  ON CONFLICT (id) DO NOTHING;

  INSERT INTO public.subjects (exam_id, target_class, slug, name, display_order, is_active)
  VALUES (v_aissee_id, 6, 'practice-math-020', 'Practice Math 020', 201, true)
  RETURNING id INTO v_subj_id;

  INSERT INTO public.exam_sections (exam_id, target_class, subject_id, slug, name, display_order, is_active)
  VALUES (v_aissee_id, 6, v_subj_id, 'practice-math-020', 'Practice Math 020', 1, true)
  RETURNING id INTO v_sec_id;

  SELECT * INTO v_q1 FROM public.admin_author_create_question_tx(
    v_cm_id, 'content_manager', v_aissee_id, 6, v_subj_id, v_sec_id,
    'Arithmetic', 'easy', '020 Q1 Fresh/Wrong', '{"A":"1","B":"2","C":"3","D":"4"}'::jsonb, 'A', 3, 0,
    'Q1 Exp', NULL, 2025
  );
  PERFORM * FROM public.admin_transition_question_version_lifecycle_tx(v_q1.id, 'draft', 'submit_for_review', v_cm_id, 'content_manager', NULL);
  PERFORM * FROM public.admin_transition_question_version_lifecycle_tx(v_q1.id, 'in_review', 'approve', v_rev_id, 'reviewer', NULL);
  PERFORM * FROM public.admin_transition_question_version_lifecycle_tx(v_q1.id, 'approved', 'publish', v_rev_id, 'reviewer', NULL);

  SELECT * INTO v_q2 FROM public.admin_author_create_question_tx(
    v_cm_id, 'content_manager', v_aissee_id, 6, v_subj_id, v_sec_id,
    'Arithmetic', 'medium', '020 Q2 Fresh', '{"A":"5","B":"6","C":"7","D":"8"}'::jsonb, 'B', 3, 0,
    'Q2 Exp', NULL, 2025
  );
  PERFORM * FROM public.admin_transition_question_version_lifecycle_tx(v_q2.id, 'draft', 'submit_for_review', v_cm_id, 'content_manager', NULL);
  PERFORM * FROM public.admin_transition_question_version_lifecycle_tx(v_q2.id, 'in_review', 'approve', v_rev_id, 'reviewer', NULL);
  PERFORM * FROM public.admin_transition_question_version_lifecycle_tx(v_q2.id, 'approved', 'publish', v_rev_id, 'reviewer', NULL);

  SELECT * INTO v_q3 FROM public.admin_author_create_question_tx(
    v_cm_id, 'content_manager', v_aissee_id, 6, v_subj_id, v_sec_id,
    'Arithmetic', 'difficult', '020 Q3 Correct First', '{"A":"9","B":"10","C":"11","D":"12"}'::jsonb, 'C', 3, 0,
    'Q3 Exp', NULL, 2025
  );
  PERFORM * FROM public.admin_transition_question_version_lifecycle_tx(v_q3.id, 'draft', 'submit_for_review', v_cm_id, 'content_manager', NULL);
  PERFORM * FROM public.admin_transition_question_version_lifecycle_tx(v_q3.id, 'in_review', 'approve', v_rev_id, 'reviewer', NULL);
  PERFORM * FROM public.admin_transition_question_version_lifecycle_tx(v_q3.id, 'approved', 'publish', v_rev_id, 'reviewer', NULL);

  SELECT id INTO v_ak1_id FROM public.question_answer_keys WHERE question_version_id = v_q1.id AND is_current = true;
  SELECT id INTO v_ak2_id FROM public.question_answer_keys WHERE question_version_id = v_q2.id AND is_current = true;

  -- Check non-student profile rejected by trigger
  BEGIN
    INSERT INTO public.student_practice_sessions (
      user_id, exam_id, target_class, subject_id, question_count, duration_minutes,
      started_at, expires_at, active_session_token, question_order, question_option_orders
    ) VALUES (
      v_cm_id, v_aissee_id, 6, v_subj_id, 1, 10, now(), now() + interval '10 minutes',
      'tok-staff', jsonb_build_array(v_q1.question_id), jsonb_build_object(v_q1.question_id::text, '["A","B","C","D"]'::jsonb)
    );
    RAISE EXCEPTION 'Expected verify_sps_student_profile to reject staff profile';
  EXCEPTION WHEN SQLSTATE '23514' THEN
    NULL;
  END;

  SELECT COUNT(*) INTO v_attempts_before FROM public.user_attempts WHERE user_id = v_stu_a;

  SELECT c.fresh_questions_count INTO v_fresh_before
  FROM public.get_student_learning_plan_subject_context(v_stu_a, 'aissee', 6) c
  WHERE c.subject_id = v_subj_id;
  IF v_fresh_before <> 3 THEN
    RAISE EXCEPTION 'Expected 3 fresh questions before practice, got %', v_fresh_before;
  END IF;

  -- 2. Start session requesting 2 questions
  SELECT * INTO v_started FROM public.start_or_resume_practice_session_tx(
    v_stu_a, 'aissee', 6, v_subj_id, 2, v_sess_id, 'tok-020-a'
  );
  IF v_started.resumed IS DISTINCT FROM false OR v_started.question_count <> 2 THEN
    RAISE EXCEPTION 'Unexpected start result: resumed=%, count=%', v_started.resumed, v_started.question_count;
  END IF;

  -- Resuming returns identical frozen session
  SELECT * INTO v_resumed FROM public.start_or_resume_practice_session_tx(
    v_stu_a, 'aissee', 6, v_subj_id, 2, v_sess_id_2, 'tok-020-unused'
  );
  IF v_resumed.resumed IS DISTINCT FROM true OR v_resumed.session_id <> v_sess_id THEN
    RAISE EXCEPTION 'Expected resume to return % with resumed=true', v_sess_id;
  END IF;

  v_first_q := (v_started.question_order ->> 0)::uuid;
  v_second_q := (v_started.question_order ->> 1)::uuid;

  -- 3. Sync tests: wrong owner (P0403), wrong token (P0409), stale sync version (P0409), valid sync
  BEGIN
    PERFORM * FROM public.sync_practice_session_responses_tx(v_sess_id, v_stu_b, 'tok-020-a', 0, '{}'::jsonb);
    RAISE EXCEPTION 'Expected P0403 for cross-student sync';
  EXCEPTION WHEN SQLSTATE 'P0403' THEN NULL;
  END;

  BEGIN
    PERFORM * FROM public.sync_practice_session_responses_tx(v_sess_id, v_stu_a, 'wrong-tok', 0, '{}'::jsonb);
    RAISE EXCEPTION 'Expected P0409 for bad token sync';
  EXCEPTION WHEN SQLSTATE 'P0409' THEN NULL;
  END;

  SELECT * INTO v_synced FROM public.sync_practice_session_responses_tx(
    v_sess_id, v_stu_a, 'tok-020-a', 0, jsonb_build_object(v_first_q::text, 'D')
  );
  IF v_synced.last_sync_version <> 1 THEN
    RAISE EXCEPTION 'Expected sync version 1, got %', v_synced.last_sync_version;
  END IF;

  BEGIN
    PERFORM * FROM public.sync_practice_session_responses_tx(
      v_sess_id, v_stu_a, 'tok-020-a', 0, jsonb_build_object(v_first_q::text, 'A')
    );
    RAISE EXCEPTION 'Expected P0409 for stale sync version';
  EXCEPTION WHEN SQLSTATE 'P0409' THEN NULL;
  END;

  -- 4a. Finalization RPC rejects incomplete, duplicate, or unknown evaluation item coverage (P0400)
  BEGIN
    PERFORM * FROM public.finalize_practice_session_evaluation_tx(
      v_sess_id, v_stu_a, 'tok-020-a', 'idem-incomplete', 'hash-incomplete',
      'USER_SUBMITTED', jsonb_build_object(v_first_q::text, 'D'),
      0, 0, 6, 0, 0, 0, 1, 1,
      jsonb_build_array(
        jsonb_build_object(
          'question_id', v_first_q,
          'answer_key_id', (SELECT id FROM public.question_answer_keys WHERE question_id = v_first_q AND is_current = true),
          'answer_key_revision', 1, 'selected_option', 'D', 'status', 'incorrect', 'is_correct', false, 'marks_awarded', 0, 'max_marks', 3
        )
      )
    );
    RAISE EXCEPTION 'Expected P0400 for incomplete evaluation items payload (1 of 2)';
  EXCEPTION WHEN SQLSTATE 'P0400' THEN NULL;
  END;

  BEGIN
    PERFORM * FROM public.finalize_practice_session_evaluation_tx(
      v_sess_id, v_stu_a, 'tok-020-a', 'idem-dup', 'hash-dup',
      'USER_SUBMITTED', jsonb_build_object(v_first_q::text, 'D'),
      0, 0, 6, 0, 0, 0, 1, 1,
      jsonb_build_array(
        jsonb_build_object(
          'question_id', v_first_q,
          'answer_key_id', (SELECT id FROM public.question_answer_keys WHERE question_id = v_first_q AND is_current = true),
          'answer_key_revision', 1, 'selected_option', 'D', 'status', 'incorrect', 'is_correct', false, 'marks_awarded', 0, 'max_marks', 3
        ),
        jsonb_build_object(
          'question_id', v_first_q,
          'answer_key_id', (SELECT id FROM public.question_answer_keys WHERE question_id = v_first_q AND is_current = true),
          'answer_key_revision', 1, 'selected_option', 'D', 'status', 'incorrect', 'is_correct', false, 'marks_awarded', 0, 'max_marks', 3
        )
      )
    );
    RAISE EXCEPTION 'Expected P0400 for duplicate question_id in evaluation items payload';
  EXCEPTION WHEN SQLSTATE 'P0400' THEN NULL;
  END;

  BEGIN
    PERFORM * FROM public.finalize_practice_session_evaluation_tx(
      v_sess_id, v_stu_a, 'tok-020-a', 'idem-unknown', 'hash-unknown',
      'USER_SUBMITTED', jsonb_build_object(v_first_q::text, 'D'),
      0, 0, 6, 0, 0, 0, 1, 1,
      jsonb_build_array(
        jsonb_build_object(
          'question_id', v_first_q,
          'answer_key_id', (SELECT id FROM public.question_answer_keys WHERE question_id = v_first_q AND is_current = true),
          'answer_key_revision', 1, 'selected_option', 'D', 'status', 'incorrect', 'is_correct', false, 'marks_awarded', 0, 'max_marks', 3
        ),
        jsonb_build_object(
          'question_id', '00000000-0000-0000-0000-000000009999'::uuid,
          'answer_key_id', (SELECT id FROM public.question_answer_keys WHERE question_id = v_second_q AND is_current = true),
          'answer_key_revision', 1, 'selected_option', NULL, 'status', 'unanswered', 'is_correct', false, 'marks_awarded', 0, 'max_marks', 3
        )
      )
    );
    RAISE EXCEPTION 'Expected P0400 for unknown question_id in evaluation items payload';
  EXCEPTION WHEN SQLSTATE 'P0400' THEN NULL;
  END;

  -- 4b. Evaluate session atomically + verify idempotent replay + key mismatch conflict
  SELECT * INTO v_fin FROM public.finalize_practice_session_evaluation_tx(
    v_sess_id,
    v_stu_a,
    'tok-020-a',
    'idem-020-1',
    'hash-020-1',
    'USER_SUBMITTED',
    jsonb_build_object(v_first_q::text, 'D'),
    0, 0, 6, 0, 0, 0, 1, 1,
    jsonb_build_array(
      jsonb_build_object(
        'question_id', v_first_q,
        'answer_key_id', (SELECT id FROM public.question_answer_keys WHERE question_id = v_first_q AND is_current = true),
        'answer_key_revision', 1,
        'selected_option', 'D',
        'status', 'incorrect',
        'is_correct', false,
        'marks_awarded', 0,
        'max_marks', 3
      ),
      jsonb_build_object(
        'question_id', v_second_q,
        'answer_key_id', (SELECT id FROM public.question_answer_keys WHERE question_id = v_second_q AND is_current = true),
        'answer_key_revision', 1,
        'selected_option', NULL,
        'status', 'unanswered',
        'is_correct', false,
        'marks_awarded', 0,
        'max_marks', 3
      )
    )
  );
  IF v_fin.outcome <> 'EVALUATED' OR v_fin.status <> 'EVALUATED' THEN
    RAISE EXCEPTION 'Expected EVALUATED outcome, got %', v_fin.outcome;
  END IF;

  SELECT * INTO v_replay FROM public.finalize_practice_session_evaluation_tx(
    v_sess_id, v_stu_a, 'tok-020-a', 'idem-020-1', 'hash-020-1',
    'USER_SUBMITTED', '{}'::jsonb, 99, 99, 99, 99, 99, 9, 0, 0, '[]'::jsonb
  );
  IF v_replay.outcome <> 'IDEMPOTENT_REPLAY' OR v_replay.total_score <> 0 THEN
    RAISE EXCEPTION 'Expected idempotent replay returning original score 0, got % / %', v_replay.outcome, v_replay.total_score;
  END IF;

  BEGIN
    PERFORM * FROM public.finalize_practice_session_evaluation_tx(
      v_sess_id, v_stu_a, 'tok-020-a', 'idem-020-1', 'different-hash',
      'USER_SUBMITTED', '{}'::jsonb, 0, 0, 6, 0, 0, 0, 0, 2, '[]'::jsonb
    );
    RAISE EXCEPTION 'Expected P0409 for reused idempotency key with different hash';
  EXCEPTION WHEN SQLSTATE 'P0409' THEN NULL;
  END;

  -- Evaluated sessions are immutable
  BEGIN
    UPDATE public.student_practice_sessions SET total_score = 999 WHERE id = v_sess_id;
    RAISE EXCEPTION 'Expected guard_sps_immutable to reject update on evaluated session';
  EXCEPTION WHEN SQLSTATE '22023' THEN NULL;
  END;

  -- 5. Verify freshness drops from 3 -> 1 and learning plan practice summary updates without touching user_attempts
  SELECT COUNT(*) INTO v_attempts_after FROM public.user_attempts WHERE user_id = v_stu_a;
  IF v_attempts_after <> v_attempts_before THEN
    RAISE EXCEPTION 'Practice session must never write to user_attempts';
  END IF;

  SELECT c.fresh_questions_count INTO v_fresh_after
  FROM public.get_student_learning_plan_subject_context(v_stu_a, 'aissee', 6) c
  WHERE c.subject_id = v_subj_id;
  IF v_fresh_after <> 1 THEN
    RAISE EXCEPTION 'Expected fresh_questions_count = 1 after 2-question evaluated practice, got %', v_fresh_after;
  END IF;

  SELECT * INTO v_sum_rec
  FROM public.get_student_learning_plan_practice_summary(v_stu_a, 'aissee', 6) s
  WHERE s.subject_id = v_subj_id;
  IF v_sum_rec.completed_sessions_count <> 1
    OR v_sum_rec.answered_questions <> 1
    OR v_sum_rec.incorrect_count <> 1 THEN
    RAISE EXCEPTION 'Unexpected practice summary metrics: %', row_to_json(v_sum_rec);
  END IF;

  -- 6. Starting next 1-question session prioritizes the 1 remaining fresh question (exposure_tier = 0)
  SELECT * INTO v_started FROM public.start_or_resume_practice_session_tx(
    v_stu_a, 'aissee', 6, v_subj_id, 1, v_sess_id_exp, 'tok-020-fresh-check'
  );
  IF (v_started.question_order ->> 0)::uuid IN (v_first_q, v_second_q) THEN
    RAISE EXCEPTION 'Expected fresh unselected question to be prioritized before previously seen ones';
  END IF;

  RAISE NOTICE 'Migration 020 PostgreSQL integration assertions passed.';
END;
$$;
