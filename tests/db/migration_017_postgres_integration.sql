-- PostgreSQL 16 integration tests for 017_student_performance_summary.sql
-- Verifies:
--   1. public.get_student_performance_summary(uuid, text, int) is SECURITY INVOKER, fixes search_path,
--      revokes PUBLIC & anon EXECUTE, grants EXECUTE to authenticated & service_role, and installs indexes.
--   2. Zero-attempt and zero-completed-attempt (IN_PROGRESS / SUBMITTED / missing evaluation) edge cases.
--   3. Zero-question / zero-max-score evaluation edge case (no division by zero).
--   4. Excludes unfinalized attempts from completed_attempts/scores and deduplicates superseded revisions.
--   5. Derives metrics from persisted attempt_evaluations + attempt_evaluation_items and preserves
--      historical question-version provenance after subsequent question-version updates.
--   6. Enforces examSlug & targetClass filtering, plus role isolation across anon, authenticated, and service_role.

DO $$
DECLARE
  v_proc_oid OID := 'public.get_student_performance_summary(uuid,text,int)'::regprocedure;
  v_prosecdef BOOLEAN;
  v_proconfig TEXT[];
  v_stu_a UUID := '77777777-7777-7777-7777-777777770171';
  v_stu_b UUID := '77777777-7777-7777-7777-777777770172';
  v_stu_zero UUID := '77777777-7777-7777-7777-777777770173';
  v_cm_id UUID := '88888888-8888-8888-8888-888888880171';
  v_rev_id UUID := '88888888-8888-8888-8888-888888880172';
  v_aissee_exam_id UUID := 'a0000000-0000-0000-0000-000000000001';
  v_jnvst_exam_id UUID := 'a0170000-0000-0000-0000-000000000002';
  v_paper_aissee_6 UUID := 'b0170000-0000-0000-0000-000000000001';
  v_paper_jnvst_9 UUID := 'b0170000-0000-0000-0000-000000000002';
  v_paper_zero_q UUID := 'b0170000-0000-0000-0000-000000000003';
  v_subj6_id UUID;
  v_sec6_id UUID;
  v_q1 public.question_versions%ROWTYPE;
  v_q2 public.question_versions%ROWTYPE;
  v_ak1_id UUID;
  v_ak2_id UUID;
  v_att_1 UUID := 'c0170000-0000-0000-0000-000000000001';
  v_att_2 UUID := 'c0170000-0000-0000-0000-000000000002';
  v_att_zero_q UUID := 'c0170000-0000-0000-0000-000000000003';
  v_att_in_prog UUID := 'c0170000-0000-0000-0000-000000000004';
  v_att_missing_eval UUID := 'c0170000-0000-0000-0000-000000000005';
  v_att_stu_b UUID := 'c0170000-0000-0000-0000-000000000006';
  v_eval_1_rev1 UUID := 'e0170000-0000-0000-0000-000000000001';
  v_eval_1_rev2 UUID := 'e0170000-0000-0000-0000-000000000002';
  v_eval_2 UUID := 'e0170000-0000-0000-0000-000000000003';
  v_eval_zero_q UUID := 'e0170000-0000-0000-0000-000000000004';
  v_eval_stu_b UUID := 'e0170000-0000-0000-0000-000000000005';
  v_q1_v2 public.question_versions%ROWTYPE;
  v_res RECORD;
  v_idx_count INT;
BEGIN
  -- 1. Security metadata & index verification
  SELECT prosecdef, proconfig INTO v_prosecdef, v_proconfig
  FROM pg_proc
  WHERE oid = v_proc_oid;

  IF v_prosecdef IS DISTINCT FROM false THEN
    RAISE EXCEPTION 'Expected get_student_performance_summary to be SECURITY INVOKER';
  END IF;

  IF v_proconfig IS NULL OR NOT ('search_path=public, pg_temp' = ANY(v_proconfig)) THEN
    RAISE EXCEPTION 'Expected fixed search_path=public, pg_temp, got %', v_proconfig;
  END IF;

  IF has_function_privilege('public', v_proc_oid, 'EXECUTE')
    OR has_function_privilege('anon', v_proc_oid, 'EXECUTE') THEN
    RAISE EXCEPTION 'Expected PUBLIC and anon EXECUTE revoked on get_student_performance_summary';
  END IF;

  IF NOT (
    has_function_privilege('authenticated', v_proc_oid, 'EXECUTE')
    AND has_function_privilege('service_role', v_proc_oid, 'EXECUTE')
  ) THEN
    RAISE EXCEPTION 'Expected authenticated and service_role EXECUTE granted on get_student_performance_summary';
  END IF;

  SELECT COUNT(*) INTO v_idx_count
  FROM pg_indexes
  WHERE schemaname = 'public'
    AND indexname IN (
      'idx_user_attempts_user_status_submitted',
      'idx_attempt_evaluation_items_eval_status',
      'idx_exams_slug_lower',
      'idx_test_papers_target_class_id'
    );
  IF v_idx_count <> 4 THEN
    RAISE EXCEPTION 'Expected all 4 migration 017 indexes, found %', v_idx_count;
  END IF;

  -- Setup test fixtures as service_role inside rolled-back savepoint block
  BEGIN
    SET LOCAL ROLE service_role;

    INSERT INTO public.profiles (id, account_type, auth_provider, external_subject_id, display_name, target_class, account_status)
    VALUES
      (v_stu_a, 'student', 'local_pin', NULL, 'Analytics Stu A', 6, 'active'),
      (v_stu_b, 'student', 'local_pin', NULL, 'Analytics Stu B', 6, 'active'),
      (v_stu_zero, 'student', 'local_pin', NULL, 'Analytics Stu Zero', 6, 'active'),
      (v_cm_id, 'staff', 'supabase_auth', 'sub-017-cm', 'CM 017', NULL, 'active'),
      (v_rev_id, 'staff', 'supabase_auth', 'sub-017-rev', 'Rev 017', NULL, 'active')
    ON CONFLICT (id) DO NOTHING;

    INSERT INTO public.exams (id, slug, name, target_classes)
    VALUES (v_jnvst_exam_id, 'jnvst-017', 'JNVST Test 017', '{6, 9}')
    ON CONFLICT (id) DO NOTHING;

    INSERT INTO public.test_papers (
      id, exam_id, title, year, paper_set_code, target_class, duration_minutes, total_marks, sections,
      is_published, is_student_visible, paper_origin, lifecycle_status,
      official_source, origin_provenance_type, prepared_by, approved_by, approved_at, published_at
    )
    VALUES
      (
        v_paper_aissee_6, v_aissee_exam_id, 'AISSEE 017 Class 6 Paper', 2026, 'SET-A', 6, 150, 12, ARRAY['Mathematics'],
        true, true, 'HISTORICAL_OFFICIAL', 'published',
        'Official 017 Test Archive', 'ADMIN_CURATED', v_cm_id, v_rev_id, now(), now()
      ),
      (
        v_paper_jnvst_9, v_jnvst_exam_id, 'JNVST 017 Class 9 Paper', 2026, 'SET-B', 9, 150, 12, ARRAY['Science'],
        true, true, 'HISTORICAL_OFFICIAL', 'published',
        'Official 017 Test Archive', 'ADMIN_CURATED', v_cm_id, v_rev_id, now(), now()
      ),
      (
        v_paper_zero_q, v_aissee_exam_id, 'AISSEE 017 Zero Q Edge Paper', 2025, 'SET-EMPTY', 6, 30, 10, ARRAY['Mathematics'],
        true, true, 'HISTORICAL_OFFICIAL', 'published',
        'Official 017 Test Archive', 'ADMIN_CURATED', v_cm_id, v_rev_id, now(), now()
      );

    SELECT s.id, es.id INTO v_subj6_id, v_sec6_id
    FROM public.subjects s
    JOIN public.exam_sections es ON es.subject_id = s.id
    WHERE s.exam_id = v_aissee_exam_id AND s.target_class = 6
    LIMIT 1;

    SELECT * INTO v_q1 FROM public.admin_author_create_question_tx(
      v_cm_id, 'content_manager', v_aissee_exam_id, 6, v_subj6_id, v_sec6_id,
      'Numbers', 'easy', '017 Stem 1', '{"A":"1","B":"2","C":"3","D":"4"}'::jsonb, 'A', 3, 1, 'Exp 1', null, 2026
    );
    PERFORM * FROM public.admin_transition_question_version_lifecycle_tx(v_q1.id, 'draft', 'submit_for_review', v_cm_id, 'content_manager', NULL);
    PERFORM * FROM public.admin_transition_question_version_lifecycle_tx(v_q1.id, 'in_review', 'approve', v_rev_id, 'reviewer', NULL);
    PERFORM * FROM public.admin_transition_question_version_lifecycle_tx(v_q1.id, 'approved', 'publish', v_rev_id, 'reviewer', NULL);

    SELECT * INTO v_q2 FROM public.admin_author_create_question_tx(
      v_cm_id, 'content_manager', v_aissee_exam_id, 6, v_subj6_id, v_sec6_id,
      'Fractions', 'easy', '017 Stem 2', '{"A":"1","B":"2","C":"3","D":"4"}'::jsonb, 'B', 3, 1, 'Exp 2', null, 2026
    );
    PERFORM * FROM public.admin_transition_question_version_lifecycle_tx(v_q2.id, 'draft', 'submit_for_review', v_cm_id, 'content_manager', NULL);
    PERFORM * FROM public.admin_transition_question_version_lifecycle_tx(v_q2.id, 'in_review', 'approve', v_rev_id, 'reviewer', NULL);
    PERFORM * FROM public.admin_transition_question_version_lifecycle_tx(v_q2.id, 'approved', 'publish', v_rev_id, 'reviewer', NULL);

    SELECT id INTO v_ak1_id FROM public.question_answer_keys WHERE question_version_id = v_q1.id AND is_current = true;
    SELECT id INTO v_ak2_id FROM public.question_answer_keys WHERE question_version_id = v_q2.id AND is_current = true;

    -- Attempts for Stu A:
    --   1) v_att_1 (AISSEE C6): superseded rev 1 (is_current=false) + current rev 2 (score 6/12, 50%, 2 items: 1 correct + 1 incorrect => 50% item accuracy)
    --   2) v_att_2 (JNVST C9): current eval (score 9/12, 75%, 2 items: 2 correct => 100% accuracy)
    --   3) v_att_zero_q (AISSEE C6): zero questions / zero max score (score 0/0, 0%, 0 items)
    --   4) v_att_in_prog (AISSEE C6): IN_PROGRESS -> must count in total_attempts ONLY
    --   5) v_att_missing_eval (AISSEE C6): SUBMITTED without evaluation -> must count in total_attempts ONLY
    INSERT INTO public.user_attempts (
      id, user_id, paper_id, status, submission_reason, started_at, expires_at, submitted_at, evaluated_at, is_submitted, score, max_score
    )
    VALUES
      (v_att_1, v_stu_a, v_paper_aissee_6, 'EVALUATED', 'USER_SUBMITTED', '2026-12-10T10:00:00Z', '2026-12-10T12:30:00Z', '2026-12-10T10:20:00Z', '2026-12-10T10:20:01Z', true, 6, 12),
      (v_att_2, v_stu_a, v_paper_jnvst_9, 'EVALUATED', 'USER_SUBMITTED', '2026-12-12T10:00:00Z', '2026-12-12T12:30:00Z', '2026-12-12T10:25:00Z', '2026-12-12T10:25:01Z', true, 9, 12),
      (v_att_zero_q, v_stu_a, v_paper_zero_q, 'EVALUATED', 'USER_SUBMITTED', '2026-12-11T10:00:00Z', '2026-12-11T10:30:00Z', '2026-12-11T10:05:00Z', '2026-12-11T10:05:01Z', true, 0, 0),
      (v_att_in_prog, v_stu_a, v_paper_aissee_6, 'IN_PROGRESS', NULL, '2026-12-13T10:00:00Z', '2026-12-13T12:30:00Z', NULL, NULL, false, 0, 0),
      (v_att_missing_eval, v_stu_a, v_paper_aissee_6, 'SUBMITTED', 'USER_SUBMITTED', '2026-12-13T11:00:00Z', '2026-12-13T13:30:00Z', '2026-12-13T11:10:00Z', NULL, true, 0, 0),
      (v_att_stu_b, v_stu_b, v_paper_aissee_6, 'EVALUATED', 'USER_SUBMITTED', '2026-12-13T12:00:00Z', '2026-12-13T14:30:00Z', '2026-12-13T12:20:00Z', '2026-12-13T12:20:01Z', true, 12, 12);

    -- Create rev 1 (is_current=true initially, then superseded by rev 2 in single statement order)
    INSERT INTO public.attempt_evaluations (
      id, attempt_id, evaluation_revision, is_current, evaluation_reason, total_score, raw_score, max_score, percentage, accuracy, correct_count, incorrect_count, unanswered_count, evaluated_at
    )
    VALUES
      (v_eval_1_rev1, v_att_1, 1, false, 'INITIAL_SUBMISSION', 99, 99, 100, 99, 99, 10, 0, 0, '2026-12-10T10:20:01Z'),
      (v_eval_1_rev2, v_att_1, 2, true, 'ANSWER_KEY_REVISION', 6, 6, 12, 50, 50, 1, 1, 0, '2026-12-10T11:00:00Z'),
      (v_eval_2, v_att_2, 1, true, 'INITIAL_SUBMISSION', 9, 9, 12, 75, 100, 2, 0, 0, '2026-12-12T10:25:01Z'),
      (v_eval_zero_q, v_att_zero_q, 1, true, 'INITIAL_SUBMISSION', 0, 0, 0, 0, 0, 0, 0, 0, '2026-12-11T10:05:01Z'),
      (v_eval_stu_b, v_att_stu_b, 1, true, 'INITIAL_SUBMISSION', 12, 12, 12, 100, 100, 2, 0, 0, '2026-12-13T12:20:01Z');

    -- Evaluation items (pinned to v_q1.id / v_q2.id) including superseded rev 1 items
    INSERT INTO public.attempt_evaluation_items (
      evaluation_id, question_id, question_version_id, answer_key_id, answer_key_revision, selected_option, status, is_correct, marks_awarded, max_marks
    )
    VALUES
      (v_eval_1_rev1, v_q1.question_id, v_q1.id, v_ak1_id, 1, 'A', 'correct', true, 99, 100),
      (v_eval_1_rev2, v_q1.question_id, v_q1.id, v_ak1_id, 1, 'A', 'correct', true, 7, 6),
      (v_eval_1_rev2, v_q2.question_id, v_q2.id, v_ak2_id, 1, 'C', 'incorrect', false, -1, 6),
      (v_eval_2, v_q1.question_id, v_q1.id, v_ak1_id, 1, 'A', 'correct', true, 6, 6),
      (v_eval_2, v_q2.question_id, v_q2.id, v_ak2_id, 1, 'B', 'correct', true, 3, 6),
      (v_eval_stu_b, v_q1.question_id, v_q1.id, v_ak1_id, 1, 'A', 'correct', true, 12, 12);

    -- Historical provenance test: create & publish a brand-new question version v2 on v_q1 with changed marks/answer key!
    -- Summary metrics MUST NOT recalculate old evaluation records.
    SELECT * INTO v_q1_v2 FROM public.admin_author_create_question_version_tx(
      v_cm_id, 'content_manager', v_q1.question_id, v_q1.id, 1,
      v_aissee_exam_id, 6, v_subj6_id, v_sec6_id,
      'Numbers', 'difficult', '017 Edited Stem v2',
      '{"A":"1","B":"2","C":"3","D":"4"}'::jsonb, 'D', 10, 5, 'New key v2', NULL, 2026
    );
    PERFORM * FROM public.admin_transition_question_version_lifecycle_tx(v_q1_v2.id, 'draft', 'submit_for_review', v_cm_id, 'content_manager', NULL);
    PERFORM * FROM public.admin_transition_question_version_lifecycle_tx(v_q1_v2.id, 'in_review', 'approve', v_rev_id, 'reviewer', NULL);
    PERFORM * FROM public.admin_transition_question_version_lifecycle_tx(v_q1_v2.id, 'approved', 'publish', v_rev_id, 'reviewer', NULL);

    -- A. Zero-attempt student returns 0s safely
    SELECT * INTO v_res FROM public.get_student_performance_summary(v_stu_zero, NULL, NULL);
    IF v_res.total_attempts <> 0 OR v_res.completed_attempts <> 0 OR v_res.accuracy <> 0 OR v_res.completion_rate <> 0 OR v_res.latest_attempt_id IS NOT NULL THEN
      RAISE EXCEPTION 'Zero-attempt summary mismatch: %', row_to_json(v_res);
    END IF;

    -- B. Full summary for Stu A across all exams/classes
    SELECT * INTO v_res FROM public.get_student_performance_summary(v_stu_a, NULL, NULL);
    IF v_res.total_attempts <> 5 OR v_res.completed_attempts <> 3 THEN
      RAISE EXCEPTION 'Expected total=5 completed=3 for Stu A, got total=% completed=%', v_res.total_attempts, v_res.completed_attempts;
    END IF;
    -- scores: (6 + 9 + 0) / 3 = 5.00; pct: (50 + 75 + 0) / 3 = 41.67; items: 3 correct, 1 incorrect => 75.00%; completionRate: 3/5 = 60.00%
    IF v_res.average_score <> 5.00 OR v_res.average_percentage <> 41.67 OR v_res.best_score <> 9 OR v_res.latest_score <> 9 OR v_res.accuracy <> 75.00 OR v_res.completion_rate <> 60.00 THEN
      RAISE EXCEPTION 'Unexpected aggregated metrics for Stu A: %', row_to_json(v_res);
    END IF;
    IF v_res.latest_attempt_id <> v_att_2 OR v_res.best_attempt_id <> v_att_2 THEN
      RAISE EXCEPTION 'Unexpected latest/best attempt IDs: latest=% best=%', v_res.latest_attempt_id, v_res.best_attempt_id;
    END IF;

    -- C. Exam + Class filter isolation (AISSEE Class 6 only for Stu A: 4 attempts total, 2 evaluated (att_1=6, zero_q=0))
    SELECT * INTO v_res FROM public.get_student_performance_summary(v_stu_a, 'AISSEE', 6);
    IF v_res.total_attempts <> 4 OR v_res.completed_attempts <> 2 OR v_res.average_score <> 3.00 OR v_res.accuracy <> 50.00 OR v_res.completion_rate <> 50.00 THEN
      RAISE EXCEPTION 'Unexpected AISSEE Class 6 filtered metrics: %', row_to_json(v_res);
    END IF;

    -- D. Class 6 filter when Stu A only has JNVST in Class 9 => zero completed under JNVST Class 6
    SELECT * INTO v_res FROM public.get_student_performance_summary(v_stu_a, 'jnvst-017', 6);
    IF v_res.total_attempts <> 0 OR v_res.completed_attempts <> 0 THEN
      RAISE EXCEPTION 'Expected 0/0 for jnvst-017 Class 6, got %', row_to_json(v_res);
    END IF;

    -- E. authenticated role with matching auth.uid() reads own visible attempts under RLS,
    --    and is rejected for another student UUID
    RESET ROLE;
    SET LOCAL ROLE authenticated;
    PERFORM set_config('request.jwt.claim.sub', v_stu_a::text, true);
    SELECT * INTO v_res FROM public.get_student_performance_summary(v_stu_a, 'aissee', 6);
    IF v_res.completed_attempts <> 2 OR v_res.best_score <> 6 THEN
      RAISE EXCEPTION 'Expected authenticated own summary completed=2 best=6, got %', row_to_json(v_res);
    END IF;

    BEGIN
      PERFORM * FROM public.get_student_performance_summary(v_stu_b, NULL, NULL);
      RAISE EXCEPTION 'Expected authenticated cross-student query to fail with P0403';
    EXCEPTION WHEN SQLSTATE 'P0403' THEN
      NULL;
    END;

    -- F. anon role cannot execute RPC
    RESET ROLE;
    SET LOCAL ROLE anon;
    BEGIN
      PERFORM * FROM public.get_student_performance_summary(v_stu_a, NULL, NULL);
      RAISE EXCEPTION 'Expected anon EXECUTE to be denied';
    EXCEPTION WHEN insufficient_privilege THEN
      NULL;
    END;

    RESET ROLE;
    RAISE EXCEPTION 'SIMULATED_ROLLBACK_CLEANUP_017';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM <> 'SIMULATED_ROLLBACK_CLEANUP_017' THEN
      RAISE;
    END IF;
  END;
END $$;
