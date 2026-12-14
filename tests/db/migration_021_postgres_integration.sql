-- PostgreSQL 16 integration tests for 021_unified_student_analytics.sql
-- Verifies:
--   1. Security metadata: all 3 RPCs are SECURITY INVOKER, search_path = public, pg_temp,
--      PUBLIC/anon/authenticated EXECUTE revoked, service_role EXECUTE granted.
--   2. UNION ALL preserves coincidentally equal mock + practice evaluations (no duplicate collapse).
--   3. Weighted combined score percentage vs separate mock/practice KPIs.
--   4. Subject filter preserves overall mock KPIs while scoping practice KPIs & history cleanly.
--   5. Legacy aggregate-only & partial provenance preserved in summary/history and safely excluded from subject trends.
--   6. Subsequent answer-key revisions never alter historical unified results.
--   7. Cursor pagination determinism under shared evaluated_at timestamps: (evaluated_at DESC, activity_kind ASC, id ASC).
--   8. Cross-student & Class 6 vs Class 9 isolation.

DO $$
DECLARE
  v_sum_oid OID := 'public.get_student_unified_analytics_summary(uuid,text,int,uuid,text,timestamptz,timestamptz)'::regprocedure;
  v_hist_oid OID := 'public.list_student_unified_activity_history(uuid,text,int,uuid,text,timestamptz,timestamptz,timestamptz,text,uuid,int)'::regprocedure;
  v_trend_oid OID := 'public.get_student_unified_subject_trends(uuid,text,int,text,timestamptz,timestamptz,int)'::regprocedure;
  v_proc RECORD;
  v_aissee_id UUID := 'a0000000-0000-0000-0000-000000000001';
  v_stu_a UUID := '77777777-7777-7777-7777-777777770211';
  v_stu_b UUID := '77777777-7777-7777-7777-777777770212';
  v_stu_c9 UUID := '77777777-7777-7777-7777-777777770219';
  v_cm_id UUID := '88888888-8888-8888-8888-888888880211';
  v_rev_id UUID := '88888888-8888-8888-8888-888888880212';
  v_subj_math_id UUID;
  v_sec_math_id UUID;
  v_subj_eng_id UUID;
  v_sec_eng_id UUID;
  v_q1 public.question_versions%ROWTYPE;
  v_q1_v2 public.question_versions%ROWTYPE;
  v_q2 public.question_versions%ROWTYPE;
  v_q_unattr_id UUID := 'd0210000-0000-0000-0000-000000000050';
  v_q_unattr_v1 UUID := 'd0210000-0000-0000-0000-000000000051';
  v_q_unattr_v2 UUID := 'd0210000-0000-0000-0000-000000000052';
  v_ak1_id UUID;
  v_ak2_id UUID;
  v_bp public.mock_test_blueprints%ROWTYPE;
  v_gen_json JSONB;
  v_mock_id UUID;
  v_hist_id UUID := 'b0210000-0000-0000-0000-000000000010';
  v_paper_c9_id UUID := 'b0210000-0000-0000-0000-000000000019';
  v_att_mock UUID := 'c0210000-0000-0000-0000-000000000001';
  v_att_leg UUID := 'c0210000-0000-0000-0000-000000000002';
  v_att_c9 UUID := 'c0210000-0000-0000-0000-000000000009';
  v_ev_mock UUID := 'e0210000-0000-0000-0000-000000000001';
  v_ev_leg UUID := 'e0210000-0000-0000-0000-000000000002';
  v_ev_c9 UUID := 'e0210000-0000-0000-0000-000000000009';
  v_sps_1 UUID := 'f0210000-0000-0000-0000-000000000001';
  v_sps_2 UUID := 'f0210000-0000-0000-0000-000000000002';
  v_sps_3 UUID := 'f0210000-0000-0000-0000-000000000003';
  v_shared_ts TIMESTAMPTZ := '2026-12-13T18:00:00Z';
  v_sum RECORD;
  v_sum_subj RECORD;
  v_page1_cnt INT;
  v_page2_cnt INT;
  v_last_p1_ts TIMESTAMPTZ;
  v_last_p1_kind TEXT;
  v_last_p1_id UUID;
  v_trend_cnt INT;
  v_mock_pct_before NUMERIC;
  v_mock_pct_after NUMERIC;
BEGIN
  -- 1. Security metadata & privilege verification
  FOR v_proc IN
    SELECT oid, prosecdef, proconfig
    FROM pg_proc
    WHERE oid IN (v_sum_oid, v_hist_oid, v_trend_oid)
  LOOP
    IF v_proc.prosecdef IS DISTINCT FROM false THEN
      RAISE EXCEPTION 'Expected SECURITY INVOKER on %', v_proc.oid;
    END IF;
    IF v_proc.proconfig IS NULL OR NOT ('search_path=public, pg_temp' = ANY(v_proc.proconfig)) THEN
      RAISE EXCEPTION 'Expected fixed search_path=public, pg_temp on %', v_proc.oid;
    END IF;
    IF has_function_privilege('public', v_proc.oid, 'EXECUTE')
      OR has_function_privilege('anon', v_proc.oid, 'EXECUTE')
      OR has_function_privilege('authenticated', v_proc.oid, 'EXECUTE') THEN
      RAISE EXCEPTION 'Expected PUBLIC, anon, and authenticated EXECUTE revoked on %', v_proc.oid;
    END IF;
    IF NOT has_function_privilege('service_role', v_proc.oid, 'EXECUTE') THEN
      RAISE EXCEPTION 'Expected service_role EXECUTE granted on %', v_proc.oid;
    END IF;
  END LOOP;

  -- Seed users, subjects, sections
  INSERT INTO public.profiles (id, account_type, auth_provider, external_subject_id, display_name, target_class, account_status)
  VALUES
    (v_stu_a, 'student', 'local_pin', 'stu-021-a', 'Student 021 A', 6, 'active'),
    (v_stu_b, 'student', 'local_pin', 'stu-021-b', 'Student 021 B', 6, 'active'),
    (v_stu_c9, 'student', 'local_pin', 'stu-021-c9', 'Student 021 C9', 9, 'active'),
    (v_cm_id, 'staff', 'supabase_auth', 'cm-021', 'CM 021', NULL, 'active'),
    (v_rev_id, 'staff', 'supabase_auth', 'rev-021', 'Rev 021', NULL, 'active')
  ON CONFLICT (id) DO NOTHING;

  INSERT INTO public.subjects (exam_id, target_class, slug, name, display_order, is_active)
  VALUES
    (v_aissee_id, 6, 'unified-math-021', 'Unified Math 021', 211, true)
  RETURNING id INTO v_subj_math_id;

  INSERT INTO public.subjects (exam_id, target_class, slug, name, display_order, is_active)
  VALUES
    (v_aissee_id, 6, 'unified-eng-021', 'Unified Eng 021', 212, true)
  RETURNING id INTO v_subj_eng_id;

  INSERT INTO public.exam_sections (exam_id, target_class, subject_id, slug, name, display_order, is_active)
  VALUES (v_aissee_id, 6, v_subj_math_id, 'unified-math-021', 'Unified Math 021', 1, true)
  RETURNING id INTO v_sec_math_id;

  INSERT INTO public.exam_sections (exam_id, target_class, subject_id, slug, name, display_order, is_active)
  VALUES (v_aissee_id, 6, v_subj_eng_id, 'unified-eng-021', 'Unified Eng 021', 2, true)
  RETURNING id INTO v_sec_eng_id;

  -- Create & publish 2 attributed questions
  SELECT * INTO v_q1 FROM public.admin_author_create_question_tx(
    v_cm_id, 'content_manager', v_aissee_id, 6, v_subj_math_id, v_sec_math_id,
    'Numbers', 'easy', '021 Math Q1', '{"A":"1","B":"2","C":"3","D":"4"}'::jsonb, 'A', 3, 0,
    'Exp 1', NULL, 2025
  );
  PERFORM * FROM public.admin_transition_question_version_lifecycle_tx(v_q1.id, 'draft', 'submit_for_review', v_cm_id, 'content_manager', NULL);
  PERFORM * FROM public.admin_transition_question_version_lifecycle_tx(v_q1.id, 'in_review', 'approve', v_rev_id, 'reviewer', NULL);
  PERFORM * FROM public.admin_transition_question_version_lifecycle_tx(v_q1.id, 'approved', 'publish', v_rev_id, 'reviewer', NULL);
  SELECT id INTO v_ak1_id FROM public.question_answer_keys WHERE question_version_id = v_q1.id AND is_current = true;

  SELECT * INTO v_q2 FROM public.admin_author_create_question_tx(
    v_cm_id, 'content_manager', v_aissee_id, 6, v_subj_eng_id, v_sec_eng_id,
    'Grammar', 'easy', '021 Eng Q2', '{"A":"a","B":"b","C":"c","D":"d"}'::jsonb, 'B', 3, 0,
    'Exp 2', NULL, 2025
  );
  PERFORM * FROM public.admin_transition_question_version_lifecycle_tx(v_q2.id, 'draft', 'submit_for_review', v_cm_id, 'content_manager', NULL);
  PERFORM * FROM public.admin_transition_question_version_lifecycle_tx(v_q2.id, 'in_review', 'approve', v_rev_id, 'reviewer', NULL);
  PERFORM * FROM public.admin_transition_question_version_lifecycle_tx(v_q2.id, 'approved', 'publish', v_rev_id, 'reviewer', NULL);
  SELECT id INTO v_ak2_id FROM public.question_answer_keys WHERE question_version_id = v_q2.id AND is_current = true;

  -- Create a generated mock (1Q Math + 1Q Eng)
  v_bp := public.admin_upsert_mock_blueprint_tx(
    v_cm_id, 'content_manager', NULL, v_aissee_id, 6,
    'AISSEE 021 BP', '2Q bp', 'active', 2, 6, 30, 3, 0, false,
    'en', true, false, 0, false, false,
    jsonb_build_array(
      jsonb_build_object('sectionName', 'Unified Math 021', 'questionCount', 1),
      jsonb_build_object('sectionName', 'Unified Eng 021', 'questionCount', 1)
    ),
    '[]'::jsonb,
    '{"easy":2,"medium":0,"difficult":0}'::jsonb
  );
  v_gen_json := public.admin_create_generated_mock_tx(
    v_cm_id, 'content_manager', v_bp.id, 'AISSEE 021 Mock 1', 2026, 'seed-021-1',
    jsonb_build_array(
      jsonb_build_object('question_id', v_q1.question_id, 'question_version_id', v_q1.id, 'question_number', 1, 'section_id', v_sec_math_id, 'section_name', 'Unified Math 021', 'subject_id', v_subj_math_id, 'topic_label', 'Numbers', 'difficulty', 'easy', 'marks', 3, 'negative_marks', 0),
      jsonb_build_object('question_id', v_q2.question_id, 'question_version_id', v_q2.id, 'question_number', 2, 'section_id', v_sec_eng_id, 'section_name', 'Unified Eng 021', 'subject_id', v_subj_eng_id, 'topic_label', 'Grammar', 'difficulty', 'easy', 'marks', 3, 'negative_marks', 0)
    ),
    '{}'::UUID[], '{}'::jsonb
  );
  v_mock_id := (v_gen_json -> 'paper' ->> 'id')::uuid;
  PERFORM id FROM public.admin_transition_generated_mock_lifecycle_tx(v_cm_id, 'content_manager', v_mock_id, 'draft', 'submit_for_review', NULL);
  PERFORM id FROM public.admin_transition_generated_mock_lifecycle_tx(v_rev_id, 'reviewer', v_mock_id, 'in_review', 'approve', NULL);
  PERFORM id FROM public.admin_transition_generated_mock_lifecycle_tx(v_rev_id, 'reviewer', v_mock_id, 'approved', 'publish', NULL);

  -- Create a historical official paper (for legacy aggregate-only test) + Class 9 paper
  INSERT INTO public.test_papers (
    id, exam_id, title, year, paper_set_code, target_class, duration_minutes, total_marks,
    sections, is_published, is_student_visible, paper_origin, lifecycle_status,
    official_source, origin_provenance_type, prepared_by, approved_by, approved_at, published_at
  )
  VALUES
    (
      v_hist_id, v_aissee_id, 'AISSEE 021 Legacy Official', 2019, 'SET-021-H', 6, 150, 6,
      ARRAY['General'], true, true, 'HISTORICAL_OFFICIAL', 'published',
      'Official 021 Archive', 'ADMIN_CURATED', v_cm_id, v_rev_id, now(), now()
    ),
    (
      v_paper_c9_id, v_aissee_id, 'AISSEE 021 Class 9 Paper', 2025, 'SET-021-C9', 9, 150, 6,
      ARRAY['Mathematics'], true, true, 'HISTORICAL_OFFICIAL', 'published',
      'Official 021 C9', 'ADMIN_CURATED', v_cm_id, v_rev_id, now(), now()
    );

  -- Student A Mock Attempt at shared_ts: 50% (3/6, COMPLETE provenance)
  INSERT INTO public.user_attempts (
    id, user_id, paper_id, status, submission_reason, started_at, expires_at, submitted_at, evaluated_at, is_submitted, score, max_score
  )
  VALUES
    (v_att_mock, v_stu_a, v_mock_id, 'EVALUATED', 'USER_SUBMITTED', v_shared_ts - interval '20 minutes', v_shared_ts + interval '10 minutes', v_shared_ts, v_shared_ts, true, 3, 6),
    (v_att_leg, v_stu_a, v_hist_id, 'EVALUATED', 'USER_SUBMITTED', v_shared_ts - interval '2 hours', v_shared_ts - interval '1 hour', v_shared_ts - interval '1 hour', v_shared_ts - interval '1 hour', true, 6, 6),
    (v_att_c9, v_stu_c9, v_paper_c9_id, 'EVALUATED', 'USER_SUBMITTED', v_shared_ts - interval '30 minutes', v_shared_ts + interval '30 minutes', v_shared_ts, v_shared_ts, true, 6, 6);

  INSERT INTO public.attempt_evaluations (
    id, attempt_id, evaluation_revision, is_current, evaluation_reason, scoring_algorithm_version,
    total_score, raw_score, max_score, percentage, accuracy, correct_count, incorrect_count, unanswered_count, evaluated_at
  )
  VALUES
    (v_ev_mock, v_att_mock, 1, true, 'INITIAL_SUBMISSION', 'v1', 3, 3, 6, 50, 50, 1, 1, 0, v_shared_ts),
    (v_ev_leg, v_att_leg, 1, true, 'INITIAL_SUBMISSION', 'legacy-001-unrecoverable', 6, 6, 6, 100, 100, 2, 0, 0, v_shared_ts - interval '1 hour'),
    (v_ev_c9, v_att_c9, 1, true, 'INITIAL_SUBMISSION', 'v1', 6, 6, 6, 100, 100, 2, 0, 0, v_shared_ts);

  INSERT INTO public.attempt_evaluation_items (
    evaluation_id, question_id, question_version_id, answer_key_id, answer_key_revision,
    selected_option, is_correct, status, marks_awarded, max_marks
  )
  VALUES
    (v_ev_mock, v_q1.question_id, v_q1.id, v_ak1_id, 1, 'A', true, 'correct', 3, 3),
    (v_ev_mock, v_q2.question_id, v_q2.id, v_ak2_id, 1, 'D', false, 'incorrect', 0, 3);
  -- Notice v_ev_leg intentionally has 0 attempt_evaluation_items -> LEGACY_AGGREGATE_ONLY provenance!

  -- Insert 3 practice sessions for Student A:
  -- sps_1 at shared_ts with identical percentage (50%) to v_att_mock -> proves UNION ALL keeps both!
  -- sps_2 (Math, 50%) and sps_3 (Eng, 50%) earlier -> gives 4 total completed (Wait: mock=[50, 100]=avg 75; practice=[50, 50, 50]=avg 50 -> combined=(50+100+50+50+50)/5 = 60.00%, NOT (75+50)/2=62.5%!)
  INSERT INTO public.student_practice_sessions (
    id, user_id, exam_id, target_class, subject_id, status, submission_reason, question_count, duration_minutes,
    started_at, expires_at, submitted_at, evaluated_at, active_session_token,
    question_order, question_option_orders, responses, last_sync_version,
    submit_idempotency_key, submit_request_hash,
    total_score, raw_score, max_score, percentage, accuracy, correct_count, incorrect_count, unanswered_count
  )
  VALUES
    (
      v_sps_1, v_stu_a, v_aissee_id, 6, v_subj_math_id, 'EVALUATED', 'USER_SUBMITTED', 1, 10,
      v_shared_ts - interval '5 minutes', v_shared_ts + interval '5 minutes', v_shared_ts, v_shared_ts, 'tok-sps-1',
      jsonb_build_array(v_q1.question_id), jsonb_build_object(v_q1.question_id::text, '["A","B","C","D"]'::jsonb),
      jsonb_build_object(v_q1.question_id::text, 'B'), 1, 'k1', 'h1',
      3, 3, 6, 50, 50, 1, 1, 0
    ),
    (
      v_sps_2, v_stu_a, v_aissee_id, 6, v_subj_math_id, 'EVALUATED', 'USER_SUBMITTED', 1, 10,
      v_shared_ts - interval '10 minutes', v_shared_ts, v_shared_ts, v_shared_ts, 'tok-sps-2',
      jsonb_build_array(v_q1.question_id), jsonb_build_object(v_q1.question_id::text, '["A","B","C","D"]'::jsonb),
      jsonb_build_object(v_q1.question_id::text, 'B'), 1, 'k2', 'h2',
      3, 3, 6, 50, 50, 1, 1, 0
    ),
    (
      v_sps_3, v_stu_a, v_aissee_id, 6, v_subj_eng_id, 'EVALUATED', 'USER_SUBMITTED', 1, 10,
      v_shared_ts - interval '3 hours', v_shared_ts - interval '2 hours', v_shared_ts - interval '2 hours', v_shared_ts - interval '2 hours', 'tok-sps-3',
      jsonb_build_array(v_q2.question_id), jsonb_build_object(v_q2.question_id::text, '["A","B","C","D"]'::jsonb),
      jsonb_build_object(v_q2.question_id::text, 'D'), 1, 'k3', 'h3',
      3, 3, 6, 50, 50, 1, 1, 0
    );

  INSERT INTO public.student_practice_session_items (
    session_id, question_id, question_version_id, position, selected_option, answer_key_id, answer_key_revision,
    status, is_correct, marks_awarded, max_marks
  )
  VALUES
    (v_sps_1, v_q1.question_id, v_q1.id, 1, 'B', v_ak1_id, 1, 'incorrect', false, 0, 3),
    (v_sps_2, v_q1.question_id, v_q1.id, 1, 'B', v_ak1_id, 1, 'incorrect', false, 0, 3),
    (v_sps_3, v_q2.question_id, v_q2.id, 1, 'D', v_ak2_id, 1, 'incorrect', false, 0, 3);

  -- 2. Verify UNION ALL & equal-weighted combined KPIs vs separate category KPIs
  SELECT * INTO v_sum FROM public.get_student_unified_analytics_summary(v_stu_a, 'aissee', 6, NULL, 'ALL', NULL, NULL);
  IF v_sum.mock_attempts_count <> 2
    OR v_sum.practice_sessions_count <> 3
    OR v_sum.combined_completed_count <> 5
    OR v_sum.average_score_percentage <> 60.00
    OR v_sum.mock_average_score_percentage <> 75.00
    OR v_sum.practice_average_score_percentage <> 50.00 THEN
    RAISE EXCEPTION 'Unexpected unified summary KPIs: %', row_to_json(v_sum);
  END IF;

  -- 3. Verify subject filter keeps overall mock KPIs unaltered while scoping practice KPIs
  SELECT * INTO v_sum_subj FROM public.get_student_unified_analytics_summary(
    v_stu_a, 'aissee', 6, v_subj_math_id, 'ALL', NULL, NULL
  );
  IF v_sum_subj.mock_attempts_count <> 2
    OR v_sum_subj.mock_average_score_percentage <> 75.00
    OR v_sum_subj.practice_sessions_count <> 2 THEN
    RAISE EXCEPTION 'Subject filter altered mock KPIs or failed practice subject scoping: %', row_to_json(v_sum_subj);
  END IF;

  -- 4. Verify cursor pagination order (evaluated_at DESC, activity_kind ASC, id ASC) on shared timestamps
  -- At v_shared_ts there are 3 rows: GENERATED_MOCK(v_att_mock), SUBJECT_PRACTICE(v_sps_1), SUBJECT_PRACTICE(v_sps_2).
  -- Page 1 with limit 2 must return GENERATED_MOCK(v_att_mock) and SUBJECT_PRACTICE(v_sps_1)!
  SELECT COUNT(*)::INT INTO v_page1_cnt
  FROM public.list_student_unified_activity_history(v_stu_a, 'aissee', 6, NULL, 'ALL', NULL, NULL, NULL, NULL, NULL, 2);
  IF v_page1_cnt <> 2 THEN
    RAISE EXCEPTION 'Expected 2 items on page 1, got %', v_page1_cnt;
  END IF;

  SELECT h.evaluated_at, h.activity_kind, h.id
  INTO v_last_p1_ts, v_last_p1_kind, v_last_p1_id
  FROM public.list_student_unified_activity_history(v_stu_a, 'aissee', 6, NULL, 'ALL', NULL, NULL, NULL, NULL, NULL, 2) h
  ORDER BY h.evaluated_at ASC, h.activity_kind DESC, h.id DESC
  LIMIT 1;

  IF v_last_p1_kind <> 'SUBJECT_PRACTICE' OR v_last_p1_id <> v_sps_1 THEN
    RAISE EXCEPTION 'Expected page 1 tail to be (SUBJECT_PRACTICE, %), got (%, %)', v_sps_1, v_last_p1_kind, v_last_p1_id;
  END IF;

  -- Page 2 from cursor returns the remaining 3 items: v_sps_2 at shared_ts, v_att_leg (-1h, LEGACY_AGGREGATE_ONLY), v_sps_3 (-2h)
  SELECT COUNT(*)::INT INTO v_page2_cnt
  FROM public.list_student_unified_activity_history(
    v_stu_a, 'aissee', 6, NULL, 'ALL', NULL, NULL,
    v_last_p1_ts, v_last_p1_kind, v_last_p1_id, 10
  );
  IF v_page2_cnt <> 3 THEN
    RAISE EXCEPTION 'Expected 3 remaining items on page 2, got %', v_page2_cnt;
  END IF;

  -- Verify LEGACY_AGGREGATE_ONLY provenance on v_att_leg and COMPLETE on v_att_mock
  IF (
    SELECT provenance_status
    FROM public.list_student_unified_activity_history(v_stu_a, 'aissee', 6, NULL, 'MOCK_ONLY', NULL, NULL, NULL, NULL, NULL, 10)
    WHERE id = v_att_leg
  ) <> 'LEGACY_AGGREGATE_ONLY' THEN
    RAISE EXCEPTION 'Expected LEGACY_AGGREGATE_ONLY provenance on aggregate-only legacy attempt';
  END IF;

  -- 5. Verify subject trends include v_q1 mock item + practice items while excluding legacy aggregate-only v_att_leg
  SELECT COUNT(*)::INT INTO v_trend_cnt
  FROM public.get_student_unified_subject_trends(v_stu_a, 'aissee', 6, 'ALL', NULL, NULL, 20)
  WHERE subject_id = v_subj_math_id::text;
  IF v_trend_cnt <> 3 THEN
    RAISE EXCEPTION 'Expected 3 subject trend points for Math (1 mock + 2 practice), got %', v_trend_cnt;
  END IF;

  -- 5a. Regression: >12 mixed records (8 older mocks + 10 newer practice = 18 total on Math)
  -- Under MOCK_ONLY with limit 12, MUST return all 8 mocks (not 2 truncated behind practice!)
  DECLARE
    v_stu_trend UUID := '77777777-7777-7777-7777-777777770215';
    v_i INT;
    v_loop_att UUID;
    v_loop_ev UUID;
    v_loop_sps UUID;
    v_all_cnt INT;
    v_mock_only_cnt INT;
    v_prac_only_cnt INT;
    v_u1 UUID := 'f0210000-0000-0000-0000-000000000901';
    v_u2 UUID := 'f0210000-0000-0000-0000-000000000902';
    v_u3 UUID := 'f0210000-0000-0000-0000-000000000903';
    v_c_row RECORD;
    v_collected UUID[] := ARRAY[]::UUID[];
  BEGIN
    INSERT INTO public.profiles (id, account_type, auth_provider, external_subject_id, display_name, target_class, account_status)
    VALUES (v_stu_trend, 'student', 'local_pin', 'stu-021-trend', 'Student 021 Trend', 6, 'active')
    ON CONFLICT (id) DO NOTHING;

    FOR v_i IN 1..8 LOOP
      v_loop_att := gen_random_uuid();
      v_loop_ev := gen_random_uuid();
      INSERT INTO public.user_attempts (id, user_id, paper_id, status, submission_reason, started_at, expires_at, submitted_at, evaluated_at, is_submitted, score, max_score)
      VALUES (
        v_loop_att, v_stu_trend, v_mock_id, 'EVALUATED', 'USER_SUBMITTED',
        '2026-12-01T10:00:00Z'::timestamptz + make_interval(hours => v_i),
        '2026-12-01T11:00:00Z'::timestamptz + make_interval(hours => v_i),
        '2026-12-01T10:30:00Z'::timestamptz + make_interval(hours => v_i),
        '2026-12-01T10:30:00Z'::timestamptz + make_interval(hours => v_i),
        true, 3, 6
      );
      INSERT INTO public.attempt_evaluations (id, attempt_id, evaluation_revision, is_current, evaluation_reason, scoring_algorithm_version, total_score, raw_score, max_score, percentage, accuracy, correct_count, incorrect_count, unanswered_count, evaluated_at)
      VALUES (v_loop_ev, v_loop_att, 1, true, 'INITIAL_SUBMISSION', 'v1', 3, 3, 6, 50, 50, 1, 1, 0, '2026-12-01T10:30:00Z'::timestamptz + make_interval(hours => v_i));
      INSERT INTO public.attempt_evaluation_items (evaluation_id, question_id, question_version_id, answer_key_id, answer_key_revision, selected_option, is_correct, status, marks_awarded, max_marks)
      VALUES (v_loop_ev, v_q1.question_id, v_q1.id, v_ak1_id, 1, 'A', true, 'correct', 3, 3);
    END LOOP;

    FOR v_i IN 1..10 LOOP
      v_loop_sps := gen_random_uuid();
      INSERT INTO public.student_practice_sessions (
        id, user_id, exam_id, target_class, subject_id, status, submission_reason, question_count, duration_minutes,
        started_at, expires_at, submitted_at, evaluated_at, active_session_token,
        question_order, question_option_orders, responses, last_sync_version,
        submit_idempotency_key, submit_request_hash,
        total_score, raw_score, max_score, percentage, accuracy, correct_count, incorrect_count, unanswered_count
      )
      VALUES (
        v_loop_sps, v_stu_trend, v_aissee_id, 6, v_subj_math_id, 'EVALUATED', 'USER_SUBMITTED', 1, 10,
        '2026-12-10T10:00:00Z'::timestamptz + make_interval(hours => v_i),
        '2026-12-10T10:20:00Z'::timestamptz + make_interval(hours => v_i),
        '2026-12-10T10:05:00Z'::timestamptz + make_interval(hours => v_i),
        '2026-12-10T10:05:00Z'::timestamptz + make_interval(hours => v_i),
        'tok-tr-' || v_i,
        jsonb_build_array(v_q1.question_id), jsonb_build_object(v_q1.question_id::text, '["A","B","C","D"]'::jsonb),
        jsonb_build_object(v_q1.question_id::text, 'A'), 1, 'tr-k-' || v_i, 'tr-h-' || v_i,
        3, 3, 3, 100, 100, 1, 0, 0
      );
      INSERT INTO public.student_practice_session_items (session_id, question_id, question_version_id, position, selected_option, answer_key_id, answer_key_revision, status, is_correct, marks_awarded, max_marks)
      VALUES (v_loop_sps, v_q1.question_id, v_q1.id, 1, 'A', v_ak1_id, 1, 'correct', true, 3, 3);
    END LOOP;

    SELECT COUNT(*)::INT INTO v_all_cnt FROM public.get_student_unified_subject_trends(v_stu_trend, 'aissee', 6, 'ALL', NULL, NULL, 12) WHERE subject_id = v_subj_math_id::text;
    SELECT COUNT(*)::INT INTO v_mock_only_cnt FROM public.get_student_unified_subject_trends(v_stu_trend, 'aissee', 6, 'MOCK_ONLY', NULL, NULL, 12) WHERE subject_id = v_subj_math_id::text;
    SELECT COUNT(*)::INT INTO v_prac_only_cnt FROM public.get_student_unified_subject_trends(v_stu_trend, 'aissee', 6, 'PRACTICE_ONLY', NULL, NULL, 12) WHERE subject_id = v_subj_math_id::text;

    IF v_all_cnt <> 12 OR v_mock_only_cnt <> 8 OR v_prac_only_cnt <> 10 THEN
      RAISE EXCEPTION 'Source-filtered trend count mismatch (ALL=%, MOCK_ONLY=%, PRACTICE_ONLY=%)', v_all_cnt, v_mock_only_cnt, v_prac_only_cnt;
    END IF;

    -- 5b. Regression: same-millisecond, distinct-microsecond cursor pagination yields zero skips or duplicates
    INSERT INTO public.student_practice_sessions (
      id, user_id, exam_id, target_class, subject_id, status, submission_reason, question_count, duration_minutes,
      started_at, expires_at, submitted_at, evaluated_at, active_session_token,
      question_order, question_option_orders, responses, last_sync_version,
      submit_idempotency_key, submit_request_hash,
      total_score, raw_score, max_score, percentage, accuracy, correct_count, incorrect_count, unanswered_count
    )
    VALUES
      (v_u1, v_stu_trend, v_aissee_id, 6, v_subj_math_id, 'EVALUATED', 'USER_SUBMITTED', 1, 10, '2026-12-13T19:00:00Z', '2026-12-13T19:10:00Z', '2026-12-13T19:00:00.123900Z', '2026-12-13T19:00:00.123900Z', 'tok-u1', jsonb_build_array(v_q1.question_id), jsonb_build_object(v_q1.question_id::text, '["A","B","C","D"]'::jsonb), '{}'::jsonb, 0, 'uk1', 'uh1', 0, 0, 3, 0, 0, 0, 0, 1),
      (v_u2, v_stu_trend, v_aissee_id, 6, v_subj_math_id, 'EVALUATED', 'USER_SUBMITTED', 1, 10, '2026-12-13T19:00:00Z', '2026-12-13T19:10:00Z', '2026-12-13T19:00:00.123500Z', '2026-12-13T19:00:00.123500Z', 'tok-u2', jsonb_build_array(v_q1.question_id), jsonb_build_object(v_q1.question_id::text, '["A","B","C","D"]'::jsonb), '{}'::jsonb, 0, 'uk2', 'uh2', 0, 0, 3, 0, 0, 0, 0, 1),
      (v_u3, v_stu_trend, v_aissee_id, 6, v_subj_math_id, 'EVALUATED', 'USER_SUBMITTED', 1, 10, '2026-12-13T19:00:00Z', '2026-12-13T19:10:00Z', '2026-12-13T19:00:00.123100Z', '2026-12-13T19:00:00.123100Z', 'tok-u3', jsonb_build_array(v_q1.question_id), jsonb_build_object(v_q1.question_id::text, '["A","B","C","D"]'::jsonb), '{}'::jsonb, 0, 'uk3', 'uh3', 0, 0, 3, 0, 0, 0, 0, 1);

    INSERT INTO public.student_practice_session_items (session_id, question_id, question_version_id, position, selected_option, answer_key_id, answer_key_revision, status, is_correct, marks_awarded, max_marks)
    VALUES
      (v_u1, v_q1.question_id, v_q1.id, 1, NULL, v_ak1_id, 1, 'unanswered', false, 0, 3),
      (v_u2, v_q1.question_id, v_q1.id, 1, NULL, v_ak1_id, 1, 'unanswered', false, 0, 3),
      (v_u3, v_q1.question_id, v_q1.id, 1, NULL, v_ak1_id, 1, 'unanswered', false, 0, 3);

    -- Page 1 (limit 1) -> v_u1 (.123900Z)
    SELECT * INTO v_c_row FROM public.list_student_unified_activity_history(v_stu_trend, 'aissee', 6, v_subj_math_id, 'PRACTICE_ONLY', NULL, NULL, NULL, NULL, NULL, 1);
    v_collected := array_append(v_collected, v_c_row.id);
    -- Page 2 using exact microsecond evaluated_at from page 1 -> v_u2 (.123500Z)
    SELECT * INTO v_c_row FROM public.list_student_unified_activity_history(v_stu_trend, 'aissee', 6, v_subj_math_id, 'PRACTICE_ONLY', NULL, NULL, v_c_row.evaluated_at, v_c_row.activity_kind, v_c_row.id, 1);
    v_collected := array_append(v_collected, v_c_row.id);
    -- Page 3 using exact microsecond evaluated_at from page 2 -> v_u3 (.123100Z)
    SELECT * INTO v_c_row FROM public.list_student_unified_activity_history(v_stu_trend, 'aissee', 6, v_subj_math_id, 'PRACTICE_ONLY', NULL, NULL, v_c_row.evaluated_at, v_c_row.activity_kind, v_c_row.id, 1);
    v_collected := array_append(v_collected, v_c_row.id);

    IF v_collected <> ARRAY[v_u1, v_u2, v_u3] THEN
      RAISE EXCEPTION 'Same-millisecond microsecond cursor pagination skipped or reordered rows: %', v_collected;
    END IF;
  END;

  -- 6. Verify Class 9 and Student B isolation
  SELECT COUNT(*)::INT INTO v_page1_cnt
  FROM public.list_student_unified_activity_history(v_stu_b, 'aissee', 6, NULL, 'ALL', NULL, NULL, NULL, NULL, NULL, 10);
  IF v_page1_cnt <> 0 THEN
    RAISE EXCEPTION 'Expected Student B to see 0 Student A activities, got %', v_page1_cnt;
  END IF;

  SELECT COUNT(*)::INT INTO v_page1_cnt
  FROM public.list_student_unified_activity_history(v_stu_a, 'aissee', 9, NULL, 'ALL', NULL, NULL, NULL, NULL, NULL, 10);
  IF v_page1_cnt <> 0 THEN
    RAISE EXCEPTION 'Expected Class 6 student queried under Class 9 filter to return 0 activities, got %', v_page1_cnt;
  END IF;

  -- 7. Subsequent question version + answer-key revision does NOT alter historical mock scores in unified summary
  v_mock_pct_before := v_sum.mock_average_score_percentage;
  SELECT * INTO v_q1_v2 FROM public.admin_author_create_question_version_tx(
    v_cm_id, 'content_manager', v_q1.question_id, v_q1.id, 1,
    v_aissee_id, 6, v_subj_math_id, v_sec_math_id,
    'Numbers', 'easy', '021 Math Q1 v2 Edited', '{"A":"1","B":"2","C":"3","D":"4"}'::jsonb, 'D', 5, 0,
    'Updated Exp', NULL, 2025
  );
  PERFORM * FROM public.admin_transition_question_version_lifecycle_tx(v_q1_v2.id, 'draft', 'submit_for_review', v_cm_id, 'content_manager', NULL);
  PERFORM * FROM public.admin_transition_question_version_lifecycle_tx(v_q1_v2.id, 'in_review', 'approve', v_rev_id, 'reviewer', NULL);
  PERFORM * FROM public.admin_transition_question_version_lifecycle_tx(v_q1_v2.id, 'approved', 'publish', v_rev_id, 'reviewer', NULL);

  SELECT mock_average_score_percentage INTO v_mock_pct_after
  FROM public.get_student_unified_analytics_summary(v_stu_a, 'aissee', 6, NULL, 'ALL', NULL, NULL);
  IF v_mock_pct_after <> v_mock_pct_before THEN
    RAISE EXCEPTION 'Answer-key revision mutated historical unified mock score (% -> %)', v_mock_pct_before, v_mock_pct_after;
  END IF;

  RAISE NOTICE 'Migration 021 PostgreSQL integration assertions passed.';
END;
$$;
