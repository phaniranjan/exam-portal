-- PostgreSQL 16 integration tests for 018_student_subject_analytics.sql
-- Verifies:
--   1. Both RPCs are SECURITY INVOKER with fixed search_path, PUBLIC/anon revoked, authenticated/service_role granted, and idx_attempt_eval_items_eval_qv present.
--   2. Pinned question_version_id attribution preserves original subject & marks even after a new question_versions revision is published under a different subject.
--   3. Legacy historical question attribution (question_version_id IS NULL) resolves cleanly via version_number=1 / subjects without fabricating scores on missing evaluations.
--   4. Excludes superseded evaluations (is_current = false) and unfinalized attempts; respects examSlug, targetClass, date range, and bounded chronological trend p_limit.
--   5. Role isolation across anon, authenticated (own vs cross-student), and service_role.

DO $$
DECLARE
  v_sum_oid OID := 'public.get_student_subject_analytics_summary(uuid,text,int,timestamptz,timestamptz)'::regprocedure;
  v_trd_oid OID := 'public.get_student_subject_trends(uuid,text,int,timestamptz,timestamptz,int)'::regprocedure;
  v_prosecdef BOOLEAN;
  v_proconfig TEXT[];
  v_idx_cnt INT;
  v_stu_a UUID := '77777777-7777-7777-7777-777777770181';
  v_stu_b UUID := '77777777-7777-7777-7777-777777770182';
  v_stu_empty UUID := '77777777-7777-7777-7777-777777770183';
  v_cm_id UUID := '88888888-8888-8888-8888-888888880181';
  v_rev_id UUID := '88888888-8888-8888-8888-888888880182';
  v_aissee_id UUID := 'a0000000-0000-0000-0000-000000000001';
  v_subj_rows RECORD;
  v_subj_math_id UUID;
  v_sec_math_id UUID;
  v_subj_alt_id UUID;
  v_sec_alt_id UUID;
  v_q1 public.question_versions%ROWTYPE;
  v_q2 public.question_versions%ROWTYPE;
  v_q1_v2 public.question_versions%ROWTYPE;
  v_q_multi public.question_versions%ROWTYPE;
  v_q_multi_v2 public.question_versions%ROWTYPE;
  v_q_seed_id UUID := 'd0180000-0000-0000-0000-000000000010';
  v_q_seed_qv_id UUID := 'd0180000-0000-0000-0000-000000000011';
  v_ak1_id UUID;
  v_ak2_id UUID;
  v_ak_seed_id UUID := 'd0180000-0000-0000-0000-000000000012';
  v_ak_multi_id UUID;
  v_bp public.mock_test_blueprints%ROWTYPE;
  v_gen_json JSONB;
  v_mock_id UUID;
  v_hist_id UUID := 'b0180000-0000-0000-0000-000000000002';
  v_hist_unpinned_id UUID := 'b0180000-0000-0000-0000-000000000003';
  v_att_mock UUID := 'c0180000-0000-0000-0000-000000000001';
  v_att_hist UUID := 'c0180000-0000-0000-0000-000000000002';
  v_att_missing UUID := 'c0180000-0000-0000-0000-000000000003';
  v_att_stu_b UUID := 'c0180000-0000-0000-0000-000000000004';
  v_att_unpinned UUID := 'c0180000-0000-0000-0000-000000000005';
  v_ev_sup UUID := 'e0180000-0000-0000-0000-000000000001';
  v_ev_mock UUID := 'e0180000-0000-0000-0000-000000000002';
  v_ev_hist UUID := 'e0180000-0000-0000-0000-000000000003';
  v_ev_stu_b UUID := 'e0180000-0000-0000-0000-000000000004';
  v_ev_unpinned UUID := 'e0180000-0000-0000-0000-000000000005';
  v_math_row RECORD;
  v_intel_row RECORD;
  v_legacy_row RECORD;
  v_trend_unpinned RECORD;
  v_cnt INT;
BEGIN
  -- 1. Security metadata & index verification
  FOR v_subj_rows IN
    SELECT oid, prosecdef, proconfig
    FROM pg_proc
    WHERE oid IN (v_sum_oid, v_trd_oid)
  LOOP
    IF v_subj_rows.prosecdef IS DISTINCT FROM false THEN
      RAISE EXCEPTION 'Expected SECURITY INVOKER on subject analytics RPC %', v_subj_rows.oid;
    END IF;
    IF v_subj_rows.proconfig IS NULL OR NOT ('search_path=public, pg_temp' = ANY(v_subj_rows.proconfig)) THEN
      RAISE EXCEPTION 'Expected fixed search_path=public, pg_temp on %', v_subj_rows.oid;
    END IF;
    IF has_function_privilege('public', v_subj_rows.oid, 'EXECUTE')
      OR has_function_privilege('anon', v_subj_rows.oid, 'EXECUTE') THEN
      RAISE EXCEPTION 'Expected PUBLIC and anon EXECUTE revoked on %', v_subj_rows.oid;
    END IF;
    IF NOT (
      has_function_privilege('authenticated', v_subj_rows.oid, 'EXECUTE')
      AND has_function_privilege('service_role', v_subj_rows.oid, 'EXECUTE')
    ) THEN
      RAISE EXCEPTION 'Expected authenticated & service_role EXECUTE granted on %', v_subj_rows.oid;
    END IF;
  END LOOP;

  SELECT COUNT(*) INTO v_idx_cnt
  FROM pg_indexes
  WHERE schemaname = 'public' AND indexname = 'idx_attempt_eval_items_eval_qv';
  IF v_idx_cnt <> 1 THEN
    RAISE EXCEPTION 'Expected idx_attempt_eval_items_eval_qv to exist';
  END IF;

  BEGIN
    SET LOCAL ROLE service_role;

    INSERT INTO public.profiles (id, account_type, auth_provider, external_subject_id, display_name, target_class, account_status)
    VALUES
      (v_stu_a, 'student', 'local_pin', NULL, 'Subj Stu A', 6, 'active'),
      (v_stu_b, 'student', 'local_pin', NULL, 'Subj Stu B', 6, 'active'),
      (v_stu_empty, 'student', 'local_pin', NULL, 'Subj Stu Empty', 6, 'active'),
      (v_cm_id, 'staff', 'supabase_auth', 'sub-018-cm', 'CM 018', NULL, 'active'),
      (v_rev_id, 'staff', 'supabase_auth', 'sub-018-rev', 'Rev 018', NULL, 'active')
    ON CONFLICT (id) DO NOTHING;

    -- Ensure two distinct subjects exist for AISSEE Class 6
    INSERT INTO public.subjects (exam_id, target_class, slug, name, display_order, is_active)
    VALUES
      (v_aissee_id, 6, 'mathematics', 'Mathematics', 1, true),
      (v_aissee_id, 6, 'intelligence-018', 'Intelligence 018', 2, true)
    ON CONFLICT (exam_id, target_class, slug) DO NOTHING;

    SELECT id INTO v_subj_math_id
    FROM public.subjects
    WHERE exam_id = v_aissee_id AND target_class = 6 AND slug = 'mathematics';

    SELECT id INTO v_subj_alt_id
    FROM public.subjects
    WHERE exam_id = v_aissee_id AND target_class = 6 AND slug = 'intelligence-018';

    INSERT INTO public.exam_sections (exam_id, target_class, subject_id, slug, name, display_order, is_active)
    VALUES
      (v_aissee_id, 6, v_subj_math_id, 'mathematics', 'Mathematics', 1, true),
      (v_aissee_id, 6, v_subj_alt_id, 'intelligence-018', 'Intelligence 018', 2, true)
    ON CONFLICT (exam_id, target_class, slug) DO NOTHING;

    SELECT id INTO v_sec_math_id
    FROM public.exam_sections
    WHERE exam_id = v_aissee_id AND target_class = 6 AND subject_id = v_subj_math_id
    LIMIT 1;

    SELECT id INTO v_sec_alt_id
    FROM public.exam_sections
    WHERE exam_id = v_aissee_id AND target_class = 6 AND subject_id = v_subj_alt_id
    LIMIT 1;

    -- Author Q1 (Math) & Q2 (Intelligence 018) and publish v1
    SELECT * INTO v_q1 FROM public.admin_author_create_question_tx(
      v_cm_id, 'content_manager', v_aissee_id, 6, v_subj_math_id, v_sec_math_id,
      'Arithmetic', 'easy', '018 Math Q1', '{"A":"1","B":"2","C":"3","D":"4"}'::jsonb, 'A', 3, 0, 'Math exp', NULL, 2026
    );
    PERFORM * FROM public.admin_transition_question_version_lifecycle_tx(v_q1.id, 'draft', 'submit_for_review', v_cm_id, 'content_manager', NULL);
    PERFORM * FROM public.admin_transition_question_version_lifecycle_tx(v_q1.id, 'in_review', 'approve', v_rev_id, 'reviewer', NULL);
    PERFORM * FROM public.admin_transition_question_version_lifecycle_tx(v_q1.id, 'approved', 'publish', v_rev_id, 'reviewer', NULL);

    SELECT * INTO v_q2 FROM public.admin_author_create_question_tx(
      v_cm_id, 'content_manager', v_aissee_id, 6, v_subj_alt_id, v_sec_alt_id,
      'Series', 'easy', '018 Intel Q2', '{"A":"1","B":"2","C":"3","D":"4"}'::jsonb, 'B', 2, 0, 'Intel exp', NULL, 2026
    );
    PERFORM * FROM public.admin_transition_question_version_lifecycle_tx(v_q2.id, 'draft', 'submit_for_review', v_cm_id, 'content_manager', NULL);
    PERFORM * FROM public.admin_transition_question_version_lifecycle_tx(v_q2.id, 'in_review', 'approve', v_rev_id, 'reviewer', NULL);
    PERFORM * FROM public.admin_transition_question_version_lifecycle_tx(v_q2.id, 'approved', 'publish', v_rev_id, 'reviewer', NULL);

    SELECT id INTO v_ak1_id FROM public.question_answer_keys WHERE question_version_id = v_q1.id AND is_current = true;
    SELECT id INTO v_ak2_id FROM public.question_answer_keys WHERE question_version_id = v_q2.id AND is_current = true;

    -- Create generated mock with Q1 & Q2
    v_bp := public.admin_upsert_mock_blueprint_tx(
      v_cm_id, 'content_manager', NULL, v_aissee_id, 6,
      'AISSEE 018 Subject Analytics BP', '2Q bp', 'active', 2, 5, 30, 2, 0, false,
      'en', true, false, 0, false, false,
      jsonb_build_array(
        jsonb_build_object('sectionName', 'Mathematics', 'questionCount', 1),
        jsonb_build_object('sectionName', 'Intelligence 018', 'questionCount', 1)
      ),
      '[]'::jsonb,
      '{"easy":2,"medium":0,"difficult":0}'::jsonb
    );

    v_gen_json := public.admin_create_generated_mock_tx(
      v_cm_id, 'content_manager', v_bp.id, 'AISSEE 018 Subject Mock', 2026, 'seed-018-subj',
      jsonb_build_array(
        jsonb_build_object(
          'question_id', v_q1.question_id, 'question_version_id', v_q1.id, 'question_number', 1,
          'section_id', v_sec_math_id, 'section_name', 'Mathematics', 'subject_id', v_subj_math_id,
          'topic_label', 'Arithmetic', 'difficulty', 'easy', 'marks', 3, 'negative_marks', 0
        ),
        jsonb_build_object(
          'question_id', v_q2.question_id, 'question_version_id', v_q2.id, 'question_number', 2,
          'section_id', v_sec_alt_id, 'section_name', 'Intelligence 018', 'subject_id', v_subj_alt_id,
          'topic_label', 'Series', 'difficulty', 'easy', 'marks', 2, 'negative_marks', 0
        )
      ),
      '{}'::UUID[], '{}'::jsonb
    );
    v_mock_id := (v_gen_json -> 'paper' ->> 'id')::uuid;
    PERFORM id FROM public.admin_transition_generated_mock_lifecycle_tx(v_cm_id, 'content_manager', v_mock_id, 'draft', 'submit_for_review', NULL);
    PERFORM id FROM public.admin_transition_generated_mock_lifecycle_tx(v_rev_id, 'reviewer', v_mock_id, 'in_review', 'approve', NULL);
    PERFORM id FROM public.admin_transition_generated_mock_lifecycle_tx(v_rev_id, 'reviewer', v_mock_id, 'approved', 'publish', NULL);

    -- Historical paper with verified SEED_IMPORT legacy question (paper_id = v_hist_id)
    INSERT INTO public.test_papers (
      id, exam_id, title, year, paper_set_code, target_class, duration_minutes, total_marks, sections,
      is_published, is_student_visible, paper_origin, lifecycle_status,
      official_source, origin_provenance_type, prepared_by, approved_by, approved_at, published_at
    )
    VALUES (
      v_hist_id, v_aissee_id, 'AISSEE 018 Historical Paper', 2024, 'SET-018', 6, 150, 3, ARRAY['Mathematics'],
      true, true, 'HISTORICAL_OFFICIAL', 'published',
      'Official 018 Archive', 'ADMIN_CURATED', v_cm_id, v_rev_id, now(), now()
    );

    INSERT INTO public.questions (
      id, paper_id, section, question_number, question_text, options, correct_option, marks, negative_marks
    )
    VALUES (
      v_q_seed_id, v_hist_id, 'Mathematics', 1, '018 Seed Legacy Math Q',
      '{"A":"1","B":"2","C":"3","D":"4"}'::jsonb, 'A', 3, 0
    );

    INSERT INTO public.question_versions (
      id, question_id, version_number, exam_id, target_class, subject_id, section_id, section_name,
      difficulty, question_type, origin_source, lifecycle_status, question_text, options, origin_year, published_at
    )
    VALUES (
      v_q_seed_qv_id, v_q_seed_id, 1, v_aissee_id, 6, v_subj_math_id, v_sec_math_id, 'Mathematics',
      'medium', 'single_choice', 'SEED_IMPORT', 'published', '018 Seed Legacy Math Q',
      '{"A":"1","B":"2","C":"3","D":"4"}'::jsonb, 2024, now()
    );

    INSERT INTO public.question_answer_keys (
      id, question_id, question_version_id, revision_number, is_current, correct_option, marks, negative_marks
    )
    VALUES (
      v_ak_seed_id, v_q_seed_id, v_q_seed_qv_id, 1, true, 'A', 3, 0
    );

    -- P1 Fixture: Unpinned paper-question row (public.questions with paper_id = v_hist_unpinned_id,
    -- NO test_paper_questions row, NULL evaluation question_version_id) where the question has
    -- multiple published versions with DIFFERENT subjects (v1 Math, v2 Intelligence 018).
    SELECT * INTO v_q_multi FROM public.admin_author_create_question_tx(
      v_cm_id, 'content_manager', v_aissee_id, 6, v_subj_math_id, v_sec_math_id,
      'Geometry', 'easy', '018 Multi-Version Math v1', '{"A":"1","B":"2","C":"3","D":"4"}'::jsonb, 'A', 4, 0, 'v1 exp', NULL, 2023
    );
    PERFORM * FROM public.admin_transition_question_version_lifecycle_tx(v_q_multi.id, 'draft', 'submit_for_review', v_cm_id, 'content_manager', NULL);
    PERFORM * FROM public.admin_transition_question_version_lifecycle_tx(v_q_multi.id, 'in_review', 'approve', v_rev_id, 'reviewer', NULL);
    PERFORM * FROM public.admin_transition_question_version_lifecycle_tx(v_q_multi.id, 'approved', 'publish', v_rev_id, 'reviewer', NULL);

    SELECT * INTO v_q_multi_v2 FROM public.admin_author_create_question_version_tx(
      v_cm_id, 'content_manager', v_q_multi.question_id, v_q_multi.id, 1,
      v_aissee_id, 6, v_subj_alt_id, v_sec_alt_id,
      'Series', 'medium', '018 Multi-Version Intel v2', '{"A":"1","B":"2","C":"3","D":"4"}'::jsonb, 'B', 4, 0, 'v2 exp', NULL, 2023
    );
    PERFORM * FROM public.admin_transition_question_version_lifecycle_tx(v_q_multi_v2.id, 'draft', 'submit_for_review', v_cm_id, 'content_manager', NULL);
    PERFORM * FROM public.admin_transition_question_version_lifecycle_tx(v_q_multi_v2.id, 'in_review', 'approve', v_rev_id, 'reviewer', NULL);
    PERFORM * FROM public.admin_transition_question_version_lifecycle_tx(v_q_multi_v2.id, 'approved', 'publish', v_rev_id, 'reviewer', NULL);

    SELECT id INTO v_ak_multi_id
    FROM public.question_answer_keys
    WHERE question_version_id = v_q_multi_v2.id AND is_current = true;

    INSERT INTO public.test_papers (
      id, exam_id, title, year, paper_set_code, target_class, duration_minutes, total_marks, sections,
      is_published, is_student_visible, paper_origin, lifecycle_status,
      official_source, origin_provenance_type, prepared_by
    )
    VALUES (
      v_hist_unpinned_id, v_aissee_id, 'AISSEE 018 Unpinned Multi-Version Paper', 2023, 'SET-018-U', 6, 150, 4, ARRAY['Mathematics'],
      false, true, 'HISTORICAL_OFFICIAL', 'draft',
      'Official 018 Archive', 'ADMIN_CURATED', v_cm_id
    );
    PERFORM public.admin_link_question_to_historical_paper_tx(v_cm_id, 'content_manager', v_hist_unpinned_id, v_q_multi.question_id, 1);
    PERFORM * FROM public.admin_transition_historical_paper_lifecycle_tx(v_hist_unpinned_id, 'draft', 'submit_for_review', v_cm_id, 'content_manager', NULL);
    PERFORM * FROM public.admin_transition_historical_paper_lifecycle_tx(v_hist_unpinned_id, 'in_review', 'approve', v_rev_id, 'reviewer', NULL);
    PERFORM * FROM public.admin_transition_historical_paper_lifecycle_tx(v_hist_unpinned_id, 'approved', 'publish', v_rev_id, 'reviewer', NULL);

    -- Attempts for Stu A:
    --   1) v_att_mock (EVALUATED, superseded rev 1 + current rev 2 with pinned question_version_id -> Math 0/3 incorrect + Intel 2/2 correct)
    --   2) v_att_hist (EVALUATED, question_version_id = NULL on SEED_IMPORT paper-question -> verified Math 3/3)
    --   3) v_att_unpinned (EVALUATED, question_version_id = NULL on MANUAL_AUTHORED multi-version paper-question -> Legacy / Unattributed Subject 4/4)
    --   4) v_att_missing (EVALUATED without attempt_evaluations -> excluded!)
    -- Attempts for Stu B:
    --   5) v_att_stu_b (must never appear in Stu A results)
    INSERT INTO public.user_attempts (
      id, user_id, paper_id, status, submission_reason, started_at, expires_at, submitted_at, evaluated_at, is_submitted, score, max_score
    )
    VALUES
      (v_att_mock, v_stu_a, v_mock_id, 'EVALUATED', 'USER_SUBMITTED', '2026-12-10T10:00:00Z', '2026-12-10T10:30:00Z', '2026-12-10T10:15:00Z', '2026-12-10T10:15:01Z', true, 2, 5),
      (v_att_hist, v_stu_a, v_hist_id, 'EVALUATED', 'USER_SUBMITTED', '2026-12-12T10:00:00Z', '2026-12-12T12:30:00Z', '2026-12-12T10:20:00Z', '2026-12-12T10:20:01Z', true, 3, 3),
      (v_att_unpinned, v_stu_a, v_hist_unpinned_id, 'EVALUATED', 'USER_SUBMITTED', '2026-12-09T10:00:00Z', '2026-12-09T12:30:00Z', '2026-12-09T10:20:00Z', '2026-12-09T10:20:01Z', true, 4, 4),
      (v_att_missing, v_stu_a, v_hist_id, 'EVALUATED', 'USER_SUBMITTED', '2026-12-13T09:00:00Z', '2026-12-13T11:30:00Z', '2026-12-13T09:10:00Z', '2026-12-13T09:10:01Z', true, 0, 0),
      (v_att_stu_b, v_stu_b, v_mock_id, 'EVALUATED', 'USER_SUBMITTED', '2026-12-12T11:00:00Z', '2026-12-12T11:30:00Z', '2026-12-12T11:10:00Z', '2026-12-12T11:10:01Z', true, 5, 5);

    INSERT INTO public.attempt_evaluations (
      id, attempt_id, evaluation_revision, is_current, evaluation_reason, total_score, raw_score, max_score, percentage, accuracy, correct_count, incorrect_count, unanswered_count, evaluated_at
    )
    VALUES
      (v_ev_sup, v_att_mock, 1, false, 'INITIAL_SUBMISSION', 99, 99, 99, 100, 100, 5, 0, 0, '2026-12-10T10:15:01Z'),
      (v_ev_mock, v_att_mock, 2, true, 'ANSWER_KEY_REVISION', 2, 2, 5, 40, 50, 1, 1, 0, '2026-12-10T10:45:00Z'),
      (v_ev_hist, v_att_hist, 1, true, 'INITIAL_SUBMISSION', 3, 3, 3, 100, 100, 1, 0, 0, '2026-12-12T10:20:01Z'),
      (v_ev_unpinned, v_att_unpinned, 1, true, 'INITIAL_SUBMISSION', 4, 4, 4, 100, 100, 1, 0, 0, '2026-12-09T10:20:01Z'),
      (v_ev_stu_b, v_att_stu_b, 1, true, 'INITIAL_SUBMISSION', 5, 5, 5, 100, 100, 2, 0, 0, '2026-12-12T11:10:01Z');

    INSERT INTO public.attempt_evaluation_items (
      evaluation_id, question_id, question_version_id, answer_key_id, answer_key_revision, selected_option, status, is_correct, marks_awarded, max_marks
    )
    VALUES
      (v_ev_sup, v_q1.question_id, v_q1.id, v_ak1_id, 1, 'A', 'correct', true, 99, 99),
      (v_ev_mock, v_q1.question_id, v_q1.id, v_ak1_id, 1, 'B', 'incorrect', false, 0, 3),
      (v_ev_mock, v_q2.question_id, v_q2.id, v_ak2_id, 1, 'B', 'correct', true, 2, 2),
      -- Legacy SEED_IMPORT paper-owned item intentionally leaves question_version_id NULL
      (v_ev_hist, v_q_seed_id, NULL, v_ak_seed_id, 1, 'A', 'correct', true, 3, 3),
      -- Unpinned multi-version historical paper-question item leaves question_version_id NULL
      (v_ev_unpinned, v_q_multi.question_id, NULL, v_ak_multi_id, 2, 'B', 'correct', true, 4, 4),
      (v_ev_stu_b, v_q1.question_id, v_q1.id, v_ak1_id, 1, 'A', 'correct', true, 3, 3);

    -- Historical provenance test: edit & publish v2 of Q1 moved to Intelligence 018 with marks=10!
    -- Both v_ev_mock (pinned v1) and v_ev_hist (fallback v1) MUST stay attributed to Mathematics with original marks.
    SELECT * INTO v_q1_v2 FROM public.admin_author_create_question_version_tx(
      v_cm_id, 'content_manager', v_q1.question_id, v_q1.id, 1,
      v_aissee_id, 6, v_subj_alt_id, v_sec_alt_id,
      'Series', 'medium', '018 Edited Stem v2 Moved Subject',
      '{"A":"1","B":"2","C":"3","D":"4"}'::jsonb, 'D', 10, 0, 'Moved subj v2', NULL, 2026
    );
    PERFORM * FROM public.admin_transition_question_version_lifecycle_tx(v_q1_v2.id, 'draft', 'submit_for_review', v_cm_id, 'content_manager', NULL);
    PERFORM * FROM public.admin_transition_question_version_lifecycle_tx(v_q1_v2.id, 'in_review', 'approve', v_rev_id, 'reviewer', NULL);
    PERFORM * FROM public.admin_transition_question_version_lifecycle_tx(v_q1_v2.id, 'approved', 'publish', v_rev_id, 'reviewer', NULL);

    -- A. Zero-attempt student yields 0 rows
    SELECT COUNT(*) INTO v_cnt FROM public.get_student_subject_analytics_summary(v_stu_empty, NULL, NULL, NULL, NULL);
    IF v_cnt <> 0 THEN
      RAISE EXCEPTION 'Expected 0 subject summary rows for empty student, got %', v_cnt;
    END IF;

    -- B. Verify Math summary for Stu A (3 completed attempts in scope; 2 Math attempts: 0/3 + 3/3 = 3/6 = 50% acc & avg score)
    SELECT * INTO v_math_row
    FROM public.get_student_subject_analytics_summary(v_stu_a, 'aissee', 6, NULL, NULL)
    WHERE subject_id = v_subj_math_id::text;

    IF v_math_row.total_completed_attempts_in_scope <> 3
      OR v_math_row.completed_attempts_count <> 2
      OR v_math_row.total_questions <> 2
      OR v_math_row.correct_count <> 1
      OR v_math_row.incorrect_count <> 1
      OR v_math_row.marks_obtained <> 3
      OR v_math_row.total_marks_available <> 6
      OR v_math_row.accuracy_percentage <> 50.00
      OR v_math_row.average_score_percentage <> 50.00
      OR v_math_row.best_attempt_id <> v_att_hist
      OR v_math_row.latest_attempt_id <> v_att_hist THEN
      RAISE EXCEPTION 'Unexpected Mathematics summary metrics (provenance/dedup check): %', row_to_json(v_math_row);
    END IF;

    -- B2. Verify Intelligence 018 summary is NOT contaminated by unpinned multi-version question v2
    SELECT * INTO v_intel_row
    FROM public.get_student_subject_analytics_summary(v_stu_a, 'aissee', 6, NULL, NULL)
    WHERE subject_id = v_subj_alt_id::text;
    IF v_intel_row.completed_attempts_count <> 1
      OR v_intel_row.marks_obtained <> 2
      OR v_intel_row.total_marks_available <> 2 THEN
      RAISE EXCEPTION 'Unexpected Intelligence 018 contamination: %', row_to_json(v_intel_row);
    END IF;

    -- B3. Verify unpinned multi-version paper-question surfaces explicit legacy/unattributed bucket
    SELECT * INTO v_legacy_row
    FROM public.get_student_subject_analytics_summary(v_stu_a, 'aissee', 6, NULL, NULL)
    WHERE subject_id = 'legacy:unattributed';
    IF v_legacy_row.subject_slug <> 'legacy-unattributed'
      OR v_legacy_row.subject_name <> 'Legacy / Unattributed Subject'
      OR v_legacy_row.completed_attempts_count <> 1
      OR v_legacy_row.marks_obtained <> 4
      OR v_legacy_row.total_marks_available <> 4
      OR v_legacy_row.latest_attempt_id <> v_att_unpinned THEN
      RAISE EXCEPTION 'Expected explicit legacy:unattributed bucket for multi-version unpinned item: %', row_to_json(v_legacy_row);
    END IF;

    SELECT * INTO v_trend_unpinned
    FROM public.get_student_subject_trends(v_stu_a, 'aissee', 6, NULL, NULL, 20)
    WHERE attempt_id = v_att_unpinned;
    IF v_trend_unpinned.subject_id <> 'legacy:unattributed'
      OR v_trend_unpinned.subject_name <> 'Legacy / Unattributed Subject' THEN
      RAISE EXCEPTION 'Expected trend RPC to surface legacy:unattributed for multi-version unpinned item: %', row_to_json(v_trend_unpinned);
    END IF;

    -- C. Date range + bounded trend limit
    SELECT COUNT(DISTINCT attempt_id) INTO v_cnt
    FROM public.get_student_subject_trends(v_stu_a, NULL, NULL, '2026-12-11T00:00:00Z'::timestamptz, '2026-12-13T00:00:00Z'::timestamptz, 1);
    IF v_cnt <> 1 THEN
      RAISE EXCEPTION 'Expected 1 bounded trend attempt after date filter, got %', v_cnt;
    END IF;

    -- D. Role & RLS isolation
    RESET ROLE;
    SET LOCAL ROLE authenticated;
    PERFORM set_config('request.jwt.claim.sub', v_stu_a::text, true);
    SELECT COUNT(*) INTO v_cnt FROM public.get_student_subject_analytics_summary(v_stu_a, 'aissee', 6, NULL, NULL);
    IF v_cnt <> 3 THEN
      RAISE EXCEPTION 'Expected authenticated own subject rows = 3, got %', v_cnt;
    END IF;

    BEGIN
      PERFORM * FROM public.get_student_subject_analytics_summary(v_stu_b, NULL, NULL, NULL, NULL);
      RAISE EXCEPTION 'Expected authenticated cross-student subject summary to reject with P0403';
    EXCEPTION WHEN SQLSTATE 'P0403' THEN
      NULL;
    END;

    RESET ROLE;
    SET LOCAL ROLE anon;
    BEGIN
      PERFORM * FROM public.get_student_subject_trends(v_stu_a, NULL, NULL, NULL, NULL, 20);
      RAISE EXCEPTION 'Expected anon EXECUTE to be denied';
    EXCEPTION WHEN insufficient_privilege THEN
      NULL;
    END;

    RESET ROLE;
    RAISE EXCEPTION 'SIMULATED_ROLLBACK_CLEANUP_018';
  EXCEPTION WHEN OTHERS THEN
    RESET ROLE;
    IF SQLERRM <> 'SIMULATED_ROLLBACK_CLEANUP_018' THEN
      RAISE;
    END IF;
  END;
END $$;
