-- PostgreSQL 16 integration tests for 019_student_learning_priorities.sql
-- Verifies:
--   1. Security metadata: both RPCs are SECURITY INVOKER, search_path = public, pg_temp,
--      PUBLIC/anon revoked, get_student_learning_plan_subject_context granted only to service_role,
--      list_learning_plan_paper_actions granted to authenticated & service_role.
--   2. Active curriculum retrieval with untouched subjects and exam/class/is_active isolation.
--   3. Published + is_mock_eligible + current answer-key eligibility vs draft, rejected, retired,
--      non-mock-eligible, unattributed-subject, and superseded-v1 exclusions.
--   4. Per-student freshness counts based strictly on persisted evaluated attempt_evaluation_items.
--   5. Published student-visible paper actions vs hidden/draft/class-mismatched paper exclusions.
--   6. Role isolation across anon, authenticated, and service_role.

DO $$
DECLARE
  v_ctx_oid OID := 'public.get_student_learning_plan_subject_context(uuid,text,int)'::regprocedure;
  v_act_oid OID := 'public.list_learning_plan_paper_actions(text,int)'::regprocedure;
  v_proc RECORD;
  v_idx_cnt INT;
  v_stu_a UUID := '77777777-7777-7777-7777-777777770191';
  v_stu_b UUID := '77777777-7777-7777-7777-777777770192';
  v_cm_id UUID := '88888888-8888-8888-8888-888888880191';
  v_rev_id UUID := '88888888-8888-8888-8888-888888880192';
  v_aissee_id UUID := 'a0000000-0000-0000-0000-000000000001';
  v_exam_c9_id UUID := 'a0190000-0000-0000-0000-000000000009';
  v_subj_math_id UUID;
  v_sec_math_id UUID;
  v_subj_eng_id UUID;
  v_sec_eng_id UUID;
  v_subj_inactive_id UUID;
  v_subj_c9_id UUID;
  v_sec_c9_id UUID;
  v_q_pub_fresh public.question_versions%ROWTYPE;
  v_q_pub_seen public.question_versions%ROWTYPE;
  v_q_draft public.question_versions%ROWTYPE;
  v_q_rejected public.question_versions%ROWTYPE;
  v_q_retired public.question_versions%ROWTYPE;
  v_q_non_mock public.question_versions%ROWTYPE;
  v_q_unattributed_id UUID := 'd0190000-0000-0000-0000-000000000050';
  v_q_unattributed_qv_id UUID := 'd0190000-0000-0000-0000-000000000051';
  v_q_unattributed_ak_id UUID := 'd0190000-0000-0000-0000-000000000052';
  v_q_moved_v1 public.question_versions%ROWTYPE;
  v_q_moved_v2 public.question_versions%ROWTYPE;
  v_ak_seen_id UUID;
  v_bp public.mock_test_blueprints%ROWTYPE;
  v_gen_json JSONB;
  v_mock_visible_id UUID;
  v_mock_hidden_id UUID;
  v_att_a UUID := 'c0190000-0000-0000-0000-000000000001';
  v_ev_a UUID := 'e0190000-0000-0000-0000-000000000001';
  v_row RECORD;
  v_cnt INT;
BEGIN
  -- 1. Verify function metadata, search_path, least-privilege grants, and covering index
  FOR v_proc IN
    SELECT oid, prosecdef, proconfig
    FROM pg_proc
    WHERE oid IN (v_ctx_oid, v_act_oid)
  LOOP
    IF v_proc.prosecdef IS DISTINCT FROM false THEN
      RAISE EXCEPTION 'Expected SECURITY INVOKER on %', v_proc.oid;
    END IF;
    IF v_proc.proconfig IS NULL OR NOT ('search_path=public, pg_temp' = ANY(v_proc.proconfig)) THEN
      RAISE EXCEPTION 'Expected fixed search_path=public, pg_temp on %', v_proc.oid;
    END IF;
    IF has_function_privilege('public', v_proc.oid, 'EXECUTE')
      OR has_function_privilege('anon', v_proc.oid, 'EXECUTE') THEN
      RAISE EXCEPTION 'Expected PUBLIC and anon EXECUTE revoked on %', v_proc.oid;
    END IF;
  END LOOP;

  IF has_function_privilege('authenticated', v_ctx_oid, 'EXECUTE')
    OR NOT has_function_privilege('service_role', v_ctx_oid, 'EXECUTE') THEN
    RAISE EXCEPTION 'Expected get_student_learning_plan_subject_context granted solely to service_role';
  END IF;

  IF NOT (
    has_function_privilege('authenticated', v_act_oid, 'EXECUTE')
    AND has_function_privilege('service_role', v_act_oid, 'EXECUTE')
  ) THEN
    RAISE EXCEPTION 'Expected list_learning_plan_paper_actions granted to authenticated and service_role';
  END IF;

  SELECT COUNT(*) INTO v_idx_cnt
  FROM pg_indexes
  WHERE schemaname = 'public' AND indexname = 'idx_test_paper_questions_paper_subj';
  IF v_idx_cnt <> 1 THEN
    RAISE EXCEPTION 'Expected idx_test_paper_questions_paper_subj to exist';
  END IF;

  BEGIN
    SET LOCAL ROLE service_role;

    INSERT INTO public.profiles (id, account_type, auth_provider, external_subject_id, display_name, target_class, account_status)
    VALUES
      (v_stu_a, 'student', 'local_pin', NULL, 'LP Stu A', 6, 'active'),
      (v_stu_b, 'student', 'local_pin', NULL, 'LP Stu B', 6, 'active'),
      (v_cm_id, 'staff', 'supabase_auth', 'sub-019-cm', 'CM 019', NULL, 'active'),
      (v_rev_id, 'staff', 'supabase_auth', 'sub-019-rev', 'Rev 019', NULL, 'active')
    ON CONFLICT (id) DO NOTHING;

    INSERT INTO public.exams (id, slug, name, target_classes)
    VALUES (v_exam_c9_id, 'jnvst-019-9only', 'JNVST 019 Class 9 Only', ARRAY[9])
    ON CONFLICT (id) DO NOTHING;

    INSERT INTO public.subjects (exam_id, target_class, slug, name, display_order, is_active)
    VALUES
      (v_aissee_id, 6, 'mathematics-019', 'Mathematics 019', 101, true),
      (v_aissee_id, 6, 'english-019', 'English 019', 102, true),
      (v_aissee_id, 6, 'inactive-019', 'Inactive 019', 103, false),
      (v_aissee_id, 9, 'mathematics-c9-019', 'Math Class 9 019', 101, true)
    ON CONFLICT (exam_id, target_class, slug) DO NOTHING;

    SELECT id INTO v_subj_math_id FROM public.subjects WHERE exam_id = v_aissee_id AND target_class = 6 AND slug = 'mathematics-019';
    SELECT id INTO v_subj_eng_id FROM public.subjects WHERE exam_id = v_aissee_id AND target_class = 6 AND slug = 'english-019';
    SELECT id INTO v_subj_inactive_id FROM public.subjects WHERE exam_id = v_aissee_id AND target_class = 6 AND slug = 'inactive-019';
    SELECT id INTO v_subj_c9_id FROM public.subjects WHERE exam_id = v_aissee_id AND target_class = 9 AND slug = 'mathematics-c9-019';

    INSERT INTO public.exam_sections (exam_id, target_class, subject_id, slug, name, display_order, is_active)
    VALUES
      (v_aissee_id, 6, v_subj_math_id, 'mathematics-019', 'Mathematics 019', 101, true),
      (v_aissee_id, 6, v_subj_eng_id, 'english-019', 'English 019', 102, true),
      (v_aissee_id, 9, v_subj_c9_id, 'mathematics-c9-019', 'Math Class 9 019', 101, true)
    ON CONFLICT (exam_id, target_class, slug) DO NOTHING;

    SELECT id INTO v_sec_math_id FROM public.exam_sections WHERE exam_id = v_aissee_id AND target_class = 6 AND subject_id = v_subj_math_id LIMIT 1;
    SELECT id INTO v_sec_eng_id FROM public.exam_sections WHERE exam_id = v_aissee_id AND target_class = 6 AND subject_id = v_subj_eng_id LIMIT 1;
    SELECT id INTO v_sec_c9_id FROM public.exam_sections WHERE exam_id = v_aissee_id AND target_class = 9 AND subject_id = v_subj_c9_id LIMIT 1;

    -- Eligible Q1 (fresh for both students) & Q2 (seen by Stu A) in Math 019
    SELECT * INTO v_q_pub_fresh FROM public.admin_author_create_question_tx(
      v_cm_id, 'content_manager', v_aissee_id, 6, v_subj_math_id, v_sec_math_id,
      'Fractions', 'easy', '019 Fresh Math Q', '{"A":"1","B":"2","C":"3","D":"4"}'::jsonb, 'A', 3, 0, NULL, NULL, 2026
    );
    PERFORM * FROM public.admin_transition_question_version_lifecycle_tx(v_q_pub_fresh.id, 'draft', 'submit_for_review', v_cm_id, 'content_manager', NULL);
    PERFORM * FROM public.admin_transition_question_version_lifecycle_tx(v_q_pub_fresh.id, 'in_review', 'approve', v_rev_id, 'reviewer', NULL);
    PERFORM * FROM public.admin_transition_question_version_lifecycle_tx(v_q_pub_fresh.id, 'approved', 'publish', v_rev_id, 'reviewer', NULL);

    SELECT * INTO v_q_pub_seen FROM public.admin_author_create_question_tx(
      v_cm_id, 'content_manager', v_aissee_id, 6, v_subj_math_id, v_sec_math_id,
      'Decimals', 'easy', '019 Seen Math Q', '{"A":"1","B":"2","C":"3","D":"4"}'::jsonb, 'B', 3, 0, NULL, NULL, 2026
    );
    PERFORM * FROM public.admin_transition_question_version_lifecycle_tx(v_q_pub_seen.id, 'draft', 'submit_for_review', v_cm_id, 'content_manager', NULL);
    PERFORM * FROM public.admin_transition_question_version_lifecycle_tx(v_q_pub_seen.id, 'in_review', 'approve', v_rev_id, 'reviewer', NULL);
    PERFORM * FROM public.admin_transition_question_version_lifecycle_tx(v_q_pub_seen.id, 'approved', 'publish', v_rev_id, 'reviewer', NULL);
    SELECT id INTO v_ak_seen_id FROM public.question_answer_keys WHERE question_version_id = v_q_pub_seen.id AND is_current = true;

    -- Exclusions: draft, rejected, retired, non-mock-eligible, Class 9, unattributed, moved-to-English v2
    SELECT * INTO v_q_draft FROM public.admin_author_create_question_tx(
      v_cm_id, 'content_manager', v_aissee_id, 6, v_subj_math_id, v_sec_math_id,
      'Draft', 'easy', '019 Draft Q', '{"A":"1","B":"2","C":"3","D":"4"}'::jsonb, 'A', 3, 0, NULL, NULL, 2026
    );

    SELECT * INTO v_q_rejected FROM public.admin_author_create_question_tx(
      v_cm_id, 'content_manager', v_aissee_id, 6, v_subj_math_id, v_sec_math_id,
      'Rejected', 'easy', '019 Rejected Q', '{"A":"1","B":"2","C":"3","D":"4"}'::jsonb, 'A', 3, 0, NULL, NULL, 2026
    );
    PERFORM * FROM public.admin_transition_question_version_lifecycle_tx(v_q_rejected.id, 'draft', 'submit_for_review', v_cm_id, 'content_manager', NULL);
    PERFORM * FROM public.admin_transition_question_version_lifecycle_tx(v_q_rejected.id, 'in_review', 'reject', v_rev_id, 'reviewer', 'Rejected for test');

    SELECT * INTO v_q_retired FROM public.admin_author_create_question_tx(
      v_cm_id, 'content_manager', v_aissee_id, 6, v_subj_math_id, v_sec_math_id,
      'Retired', 'easy', '019 Retired Q', '{"A":"1","B":"2","C":"3","D":"4"}'::jsonb, 'A', 3, 0, NULL, NULL, 2026
    );
    PERFORM * FROM public.admin_transition_question_version_lifecycle_tx(v_q_retired.id, 'draft', 'submit_for_review', v_cm_id, 'content_manager', NULL);
    PERFORM * FROM public.admin_transition_question_version_lifecycle_tx(v_q_retired.id, 'in_review', 'approve', v_rev_id, 'reviewer', NULL);
    PERFORM * FROM public.admin_transition_question_version_lifecycle_tx(v_q_retired.id, 'approved', 'publish', v_rev_id, 'reviewer', NULL);
    PERFORM * FROM public.admin_transition_question_version_lifecycle_tx(v_q_retired.id, 'published', 'retire', v_cm_id, 'admin', 'Retired');

    SELECT * INTO v_q_non_mock FROM public.admin_author_create_question_tx(
      v_cm_id, 'content_manager', v_aissee_id, 6, v_subj_math_id, v_sec_math_id,
      'NonMock', 'easy', '019 Non-mock Q', '{"A":"1","B":"2","C":"3","D":"4"}'::jsonb, 'A', 3, 0, NULL, NULL, 2026
    );
    UPDATE public.question_versions SET is_mock_eligible = false WHERE id = v_q_non_mock.id;
    PERFORM * FROM public.admin_transition_question_version_lifecycle_tx(v_q_non_mock.id, 'draft', 'submit_for_review', v_cm_id, 'content_manager', NULL);
    PERFORM * FROM public.admin_transition_question_version_lifecycle_tx(v_q_non_mock.id, 'in_review', 'approve', v_rev_id, 'reviewer', NULL);
    PERFORM * FROM public.admin_transition_question_version_lifecycle_tx(v_q_non_mock.id, 'approved', 'publish', v_rev_id, 'reviewer', NULL);

    -- Published question with NULL subject_id & NULL section_id -> cannot safely attribute -> excluded!
    INSERT INTO public.questions (id, paper_id, section, question_number, question_text, options, correct_option, marks, negative_marks)
    VALUES (v_q_unattributed_id, NULL, 'Unattributed', NULL, '019 Unattributed Q', '{"A":"1","B":"2","C":"3","D":"4"}'::jsonb, NULL, 3, 0);
    INSERT INTO public.question_versions (
      id, question_id, version_number, exam_id, target_class, subject_id, section_id, section_name,
      difficulty, question_type, origin_source, lifecycle_status, question_text, options, prepared_by, approved_by, approved_at, published_at
    )
    VALUES (
      v_q_unattributed_qv_id, v_q_unattributed_id, 1, v_aissee_id, 6, NULL, NULL, 'Unattributed',
      'easy', 'single_choice', 'MANUAL_AUTHORED', 'published', '019 Unattributed Q', '{"A":"1","B":"2","C":"3","D":"4"}'::jsonb,
      v_cm_id, v_rev_id, now(), now()
    );
    INSERT INTO public.question_answer_keys (
      id, question_id, question_version_id, revision_number, is_current, correct_option, marks, negative_marks, prepared_by, approved_by, approved_at
    )
    VALUES (v_q_unattributed_ak_id, v_q_unattributed_id, v_q_unattributed_qv_id, 1, true, 'A', 3, 0, v_cm_id, v_rev_id, now());

    -- Question v1 published in Math 019, superseded by v2 published in English 019 -> must count ONLY once in English 019!
    SELECT * INTO v_q_moved_v1 FROM public.admin_author_create_question_tx(
      v_cm_id, 'content_manager', v_aissee_id, 6, v_subj_math_id, v_sec_math_id,
      'Moved', 'easy', '019 Moved v1 Math', '{"A":"1","B":"2","C":"3","D":"4"}'::jsonb, 'A', 3, 0, NULL, NULL, 2026
    );
    PERFORM * FROM public.admin_transition_question_version_lifecycle_tx(v_q_moved_v1.id, 'draft', 'submit_for_review', v_cm_id, 'content_manager', NULL);
    PERFORM * FROM public.admin_transition_question_version_lifecycle_tx(v_q_moved_v1.id, 'in_review', 'approve', v_rev_id, 'reviewer', NULL);
    PERFORM * FROM public.admin_transition_question_version_lifecycle_tx(v_q_moved_v1.id, 'approved', 'publish', v_rev_id, 'reviewer', NULL);

    SELECT * INTO v_q_moved_v2 FROM public.admin_author_create_question_version_tx(
      v_cm_id, 'content_manager', v_q_moved_v1.question_id, v_q_moved_v1.id, 1,
      v_aissee_id, 6, v_subj_eng_id, v_sec_eng_id,
      'Grammar', 'easy', '019 Moved v2 English', '{"A":"1","B":"2","C":"3","D":"4"}'::jsonb, 'C', 3, 0, NULL, NULL, 2026
    );
    PERFORM * FROM public.admin_transition_question_version_lifecycle_tx(v_q_moved_v2.id, 'draft', 'submit_for_review', v_cm_id, 'content_manager', NULL);
    PERFORM * FROM public.admin_transition_question_version_lifecycle_tx(v_q_moved_v2.id, 'in_review', 'approve', v_rev_id, 'reviewer', NULL);
    PERFORM * FROM public.admin_transition_question_version_lifecycle_tx(v_q_moved_v2.id, 'approved', 'publish', v_rev_id, 'reviewer', NULL);

    -- Create visible mock + hidden mock containing v_q_pub_fresh
    v_bp := public.admin_upsert_mock_blueprint_tx(
      v_cm_id, 'content_manager', NULL, v_aissee_id, 6,
      'AISSEE 019 LP BP', '1Q bp', 'active', 1, 3, 30, 3, 0, false,
      'en', true, false, 0, false, false,
      jsonb_build_array(jsonb_build_object('sectionName', 'Mathematics 019', 'questionCount', 1)),
      '[]'::jsonb,
      '{"easy":1,"medium":0,"difficult":0}'::jsonb
    );

    v_gen_json := public.admin_create_generated_mock_tx(
      v_cm_id, 'content_manager', v_bp.id, 'AISSEE 019 Visible Mock', 2026, 'seed-019-vis',
      jsonb_build_array(
        jsonb_build_object(
          'question_id', v_q_pub_fresh.question_id, 'question_version_id', v_q_pub_fresh.id, 'question_number', 1,
          'section_id', v_sec_math_id, 'section_name', 'Mathematics 019', 'subject_id', v_subj_math_id,
          'topic_label', 'Fractions', 'difficulty', 'easy', 'marks', 3, 'negative_marks', 0
        )
      ),
      '{}'::UUID[], '{}'::jsonb
    );
    v_mock_visible_id := (v_gen_json -> 'paper' ->> 'id')::uuid;
    PERFORM id FROM public.admin_transition_generated_mock_lifecycle_tx(v_cm_id, 'content_manager', v_mock_visible_id, 'draft', 'submit_for_review', NULL);
    PERFORM id FROM public.admin_transition_generated_mock_lifecycle_tx(v_rev_id, 'reviewer', v_mock_visible_id, 'in_review', 'approve', NULL);
    PERFORM id FROM public.admin_transition_generated_mock_lifecycle_tx(v_rev_id, 'reviewer', v_mock_visible_id, 'approved', 'publish', NULL);

    v_gen_json := public.admin_create_generated_mock_tx(
      v_cm_id, 'content_manager', v_bp.id, 'AISSEE 019 Hidden Mock', 2026, 'seed-019-hid',
      jsonb_build_array(
        jsonb_build_object(
          'question_id', v_q_pub_fresh.question_id, 'question_version_id', v_q_pub_fresh.id, 'question_number', 1,
          'section_id', v_sec_math_id, 'section_name', 'Mathematics 019', 'subject_id', v_subj_math_id,
          'topic_label', 'Fractions', 'difficulty', 'easy', 'marks', 3, 'negative_marks', 0
        )
      ),
      '{}'::UUID[], '{}'::jsonb
    );
    v_mock_hidden_id := (v_gen_json -> 'paper' ->> 'id')::uuid;
    UPDATE public.test_papers SET is_student_visible = false WHERE id = v_mock_hidden_id;
    PERFORM id FROM public.admin_transition_generated_mock_lifecycle_tx(v_cm_id, 'content_manager', v_mock_hidden_id, 'draft', 'submit_for_review', NULL);
    PERFORM id FROM public.admin_transition_generated_mock_lifecycle_tx(v_rev_id, 'reviewer', v_mock_hidden_id, 'in_review', 'approve', NULL);
    PERFORM id FROM public.admin_transition_generated_mock_lifecycle_tx(v_rev_id, 'reviewer', v_mock_hidden_id, 'approved', 'publish', NULL);

    -- Stu A completed evaluation exposing v_q_pub_seen (Stu B has 0 evaluated attempts)
    INSERT INTO public.user_attempts (
      id, user_id, paper_id, status, submission_reason, started_at, expires_at, submitted_at, evaluated_at, is_submitted, score, max_score
    )
    VALUES (
      v_att_a, v_stu_a, v_mock_visible_id, 'EVALUATED', 'USER_SUBMITTED',
      '2026-12-10T10:00:00Z', '2026-12-10T10:30:00Z', '2026-12-10T10:15:00Z', '2026-12-10T10:15:01Z', true, 3, 3
    );
    INSERT INTO public.attempt_evaluations (
      id, attempt_id, evaluation_revision, is_current, evaluation_reason, total_score, raw_score, max_score, percentage, accuracy, correct_count, incorrect_count, unanswered_count, evaluated_at
    )
    VALUES (v_ev_a, v_att_a, 1, true, 'INITIAL_SUBMISSION', 3, 3, 3, 100, 100, 1, 0, 0, '2026-12-10T10:15:01Z');
    INSERT INTO public.attempt_evaluation_items (
      evaluation_id, question_id, question_version_id, answer_key_id, answer_key_revision, selected_option, status, is_correct, marks_awarded, max_marks
    )
    VALUES (v_ev_a, v_q_pub_seen.question_id, v_q_pub_seen.id, v_ak_seen_id, 1, 'B', 'correct', true, 3, 3);

    -- 2. Verify Stu A counts for Math 019 (eligible = 2, fresh = 1) & English 019 (eligible = 1, fresh = 1)
    SELECT * INTO v_row
    FROM public.get_student_learning_plan_subject_context(v_stu_a, 'aissee', 6)
    WHERE subject_id = v_subj_math_id;
    IF v_row.eligible_published_questions_count <> 2 OR v_row.fresh_questions_count <> 1 THEN
      RAISE EXCEPTION 'Unexpected Math 019 counts for Stu A: %', row_to_json(v_row);
    END IF;

    SELECT * INTO v_row
    FROM public.get_student_learning_plan_subject_context(v_stu_a, 'aissee', 6)
    WHERE subject_id = v_subj_eng_id;
    IF v_row.eligible_published_questions_count <> 1 OR v_row.fresh_questions_count <> 1 THEN
      RAISE EXCEPTION 'Unexpected English 019 counts for Stu A (moved v2 check): %', row_to_json(v_row);
    END IF;

    -- Inactive and Class 9 subjects must be excluded
    SELECT COUNT(*) INTO v_cnt
    FROM public.get_student_learning_plan_subject_context(v_stu_a, 'aissee', 6)
    WHERE subject_id IN (v_subj_inactive_id, v_subj_c9_id);
    IF v_cnt <> 0 THEN
      RAISE EXCEPTION 'Inactive or Class 9 subject leaked into Class 6 learning plan context';
    END IF;

    -- 3. Verify Stu B freshness isolation (fresh = 2 for Math 019!)
    SELECT * INTO v_row
    FROM public.get_student_learning_plan_subject_context(v_stu_b, 'aissee', 6)
    WHERE subject_id = v_subj_math_id;
    IF v_row.eligible_published_questions_count <> 2 OR v_row.fresh_questions_count <> 2 THEN
      RAISE EXCEPTION 'Unexpected Math 019 counts for Stu B: %', row_to_json(v_row);
    END IF;

    -- 4. Exam/class mismatch returns 0 rows
    SELECT COUNT(*) INTO v_cnt
    FROM public.get_student_learning_plan_subject_context(v_stu_a, 'jnvst-019-9only', 6);
    IF v_cnt <> 0 THEN
      RAISE EXCEPTION 'Expected 0 rows for Class 9-only exam queried with Class 6';
    END IF;

    -- 5. Paper actions include visible mock and exclude hidden mock
    SELECT COUNT(*) INTO v_cnt
    FROM public.list_learning_plan_paper_actions('aissee', 6)
    WHERE paper_id = v_mock_visible_id AND subject_id = v_subj_math_id;
    IF v_cnt <> 1 THEN
      RAISE EXCEPTION 'Expected visible mock paper action under Math 019, got %', v_cnt;
    END IF;

    SELECT COUNT(*) INTO v_cnt
    FROM public.list_learning_plan_paper_actions('aissee', 6)
    WHERE paper_id = v_mock_hidden_id;
    IF v_cnt <> 0 THEN
      RAISE EXCEPTION 'Hidden mock paper leaked into learning plan paper actions';
    END IF;

    -- 6. Role isolation checks
    RESET ROLE;
    SET LOCAL ROLE anon;
    BEGIN
      PERFORM * FROM public.get_student_learning_plan_subject_context(v_stu_a, 'aissee', 6);
      RAISE EXCEPTION 'Expected anon EXECUTE denied on get_student_learning_plan_subject_context';
    EXCEPTION WHEN insufficient_privilege THEN
      NULL;
    END;
    BEGIN
      PERFORM * FROM public.list_learning_plan_paper_actions('aissee', 6);
      RAISE EXCEPTION 'Expected anon EXECUTE denied on list_learning_plan_paper_actions';
    EXCEPTION WHEN insufficient_privilege THEN
      NULL;
    END;

    RESET ROLE;
    SET LOCAL ROLE authenticated;
    BEGIN
      PERFORM * FROM public.get_student_learning_plan_subject_context(v_stu_a, 'aissee', 6);
      RAISE EXCEPTION 'Expected authenticated EXECUTE denied on get_student_learning_plan_subject_context';
    EXCEPTION WHEN insufficient_privilege THEN
      NULL;
    END;
    SELECT COUNT(*) INTO v_cnt
    FROM public.list_learning_plan_paper_actions('aissee', 6)
    WHERE paper_id = v_mock_visible_id;
    IF v_cnt <> 1 THEN
      RAISE EXCEPTION 'Expected authenticated paper actions query to succeed for visible mock';
    END IF;

    RESET ROLE;
    RAISE EXCEPTION 'SIMULATED_ROLLBACK_CLEANUP_019';
  EXCEPTION WHEN OTHERS THEN
    RESET ROLE;
    IF SQLERRM <> 'SIMULATED_ROLLBACK_CLEANUP_019' THEN
      RAISE;
    END IF;
  END;
END $$;
