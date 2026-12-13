-- PostgreSQL 16 integration tests for 015_student_published_mock_listing.sql
-- Verifies:
--   1. public.list_published_mock_summaries() is SECURITY INVOKER, fixes search_path, revokes PUBLIC, grants anon/authenticated/service_role, and omits internal admin/key columns.
--   2. test_papers RLS enforces is_published = true AND is_student_visible = true (blocking hidden papers from anon/authenticated while keeping visible historical papers readable).
--   3. list_published_mock_summaries() includes only published, student-visible GENERATED_MOCK papers with >= 1 question, excluding historical papers, drafts, hidden mocks, and empty mocks.

DO $$
DECLARE
  v_proc_oid OID := 'public.list_published_mock_summaries()'::regprocedure;
  v_prosecdef BOOLEAN;
  v_proconfig TEXT[];
  v_result_cols TEXT;
  v_cm_id UUID := '88888888-8888-8888-8888-888888880150';
  v_rev_id UUID := '88888888-8888-8888-8888-888888880151';
  v_exam_id UUID := 'a0000000-0000-0000-0000-000000000001';
  v_subj6_id UUID;
  v_sec6_id UUID;
  v_bp public.mock_test_blueprints%ROWTYPE;
  v_pub_q public.question_versions%ROWTYPE;
  v_gen_res JSONB;
  v_visible_mock_id UUID;
  v_hidden_mock_id UUID;
  v_draft_mock_id UUID;
  v_empty_mock_id UUID := 'b0150000-0000-0000-0000-000000000099';
  v_count INT;
  v_q_count INT;
BEGIN
  SELECT prosecdef, proconfig, pg_get_function_result(oid)
  INTO v_prosecdef, v_proconfig, v_result_cols
  FROM pg_proc
  WHERE oid = v_proc_oid;

  IF v_prosecdef IS DISTINCT FROM false THEN
    RAISE EXCEPTION 'Expected list_published_mock_summaries() to be SECURITY INVOKER, got prosecdef=%', v_prosecdef;
  END IF;

  IF v_proconfig IS NULL OR NOT ('search_path=public, pg_temp' = ANY(v_proconfig)) THEN
    RAISE EXCEPTION 'Expected fixed search_path=public, pg_temp on list_published_mock_summaries(), got %', v_proconfig;
  END IF;

  IF v_result_cols ~* '(blueprint_id|prepared_by|reviewed_by|approved_by|review_notes|correct_option|explanation|answer_key)' THEN
    RAISE EXCEPTION 'Unexpected sensitive column in list_published_mock_summaries() result: %', v_result_cols;
  END IF;

  IF has_function_privilege('public', v_proc_oid, 'EXECUTE') THEN
    RAISE EXCEPTION 'Expected PUBLIC EXECUTE revoked on list_published_mock_summaries()';
  END IF;

  IF NOT (
    has_function_privilege('anon', v_proc_oid, 'EXECUTE')
    AND has_function_privilege('authenticated', v_proc_oid, 'EXECUTE')
    AND has_function_privilege('service_role', v_proc_oid, 'EXECUTE')
  ) THEN
    RAISE EXCEPTION 'Expected anon, authenticated, and service_role EXECUTE grants on list_published_mock_summaries()';
  END IF;

  BEGIN
    BEGIN
      SET LOCAL ROLE service_role;

      INSERT INTO public.profiles (id, account_type, auth_provider, external_subject_id, display_name, account_status)
      VALUES
        (v_cm_id, 'staff', 'supabase_auth', 'sub-015-cm', 'Mock CM 015', 'active'),
        (v_rev_id, 'staff', 'supabase_auth', 'sub-015-rev', 'Mock Rev 015', 'active')
      ON CONFLICT (id) DO NOTHING;

      SELECT s.id, es.id INTO v_subj6_id, v_sec6_id
      FROM public.subjects s
      JOIN public.exam_sections es ON es.subject_id = s.id
      WHERE s.exam_id = v_exam_id AND s.target_class = 6
      LIMIT 1;

      v_bp := public.admin_upsert_mock_blueprint_tx(
        v_cm_id, 'content_manager', NULL, v_exam_id, 6,
        'AISSEE C6 Mock Listing Test 015', '1-question blueprint', 'active', 1, 3, 15, 3, 0, false,
        'en', true, true, 0, false, false,
        jsonb_build_array(jsonb_build_object('sectionName', 'Mathematics', 'questionCount', 1)),
        '[]'::jsonb,
        '{"easy":1,"medium":0,"difficult":0}'::jsonb
      );

      SELECT * INTO v_pub_q FROM public.admin_author_create_question_tx(
        v_cm_id, 'content_manager', v_exam_id, 6, v_subj6_id, v_sec6_id,
        'Numbers', 'easy', 'Mock Listing Q 015',
        '{"A":"1","B":"2","C":"3","D":"4"}'::jsonb, 'A', 3, 0, 'Explanation', null, 2026
      );
      PERFORM * FROM public.admin_transition_question_version_lifecycle_tx(
        v_pub_q.id, 'draft', 'submit_for_review', v_cm_id, 'content_manager', 'Ready'
      );
      PERFORM * FROM public.admin_transition_question_version_lifecycle_tx(
        v_pub_q.id, 'in_review', 'approve', v_rev_id, 'reviewer', 'OK'
      );
      PERFORM * FROM public.admin_transition_question_version_lifecycle_tx(
        v_pub_q.id, 'approved', 'publish', v_rev_id, 'reviewer', 'Pub'
      );

      -- 1) Published, student-visible mock
      v_gen_res := public.admin_create_generated_mock_tx(
        v_cm_id, 'content_manager', v_bp.id, 'Visible Mock 015', 2026, 'seed-015-vis',
        jsonb_build_array(
          jsonb_build_object('question_id', v_pub_q.question_id, 'question_version_id', v_pub_q.id, 'question_number', 1, 'section_id', v_sec6_id, 'section_name', 'Mathematics', 'subject_id', v_subj6_id, 'topic_label', 'Numbers', 'difficulty', 'easy', 'marks', 3, 'negative_marks', 0)
        ),
        '{}'::UUID[], '{}'::jsonb
      );
      v_visible_mock_id := (v_gen_res -> 'paper' ->> 'id')::UUID;
      PERFORM public.admin_transition_generated_mock_lifecycle_tx(v_cm_id, 'content_manager', v_visible_mock_id, 'draft', 'submit_for_review', 'R');
      PERFORM public.admin_transition_generated_mock_lifecycle_tx(v_rev_id, 'reviewer', v_visible_mock_id, 'in_review', 'approve', 'A');
      PERFORM public.admin_transition_generated_mock_lifecycle_tx(v_rev_id, 'reviewer', v_visible_mock_id, 'approved', 'publish', 'P');

      -- 2) Published, hidden (is_student_visible = false) mock
      v_gen_res := public.admin_create_generated_mock_tx(
        v_cm_id, 'content_manager', v_bp.id, 'Hidden Mock 015', 2026, 'seed-015-hid',
        jsonb_build_array(
          jsonb_build_object('question_id', v_pub_q.question_id, 'question_version_id', v_pub_q.id, 'question_number', 1, 'section_id', v_sec6_id, 'section_name', 'Mathematics', 'subject_id', v_subj6_id, 'topic_label', 'Numbers', 'difficulty', 'easy', 'marks', 3, 'negative_marks', 0)
        ),
        '{}'::UUID[], '{}'::jsonb
      );
      v_hidden_mock_id := (v_gen_res -> 'paper' ->> 'id')::UUID;
      UPDATE public.test_papers SET is_student_visible = false WHERE id = v_hidden_mock_id;
      PERFORM public.admin_transition_generated_mock_lifecycle_tx(v_cm_id, 'content_manager', v_hidden_mock_id, 'draft', 'submit_for_review', 'R');
      PERFORM public.admin_transition_generated_mock_lifecycle_tx(v_rev_id, 'reviewer', v_hidden_mock_id, 'in_review', 'approve', 'A');
      PERFORM public.admin_transition_generated_mock_lifecycle_tx(v_rev_id, 'reviewer', v_hidden_mock_id, 'approved', 'publish', 'P');

      -- 3) Draft mock
      v_gen_res := public.admin_create_generated_mock_tx(
        v_cm_id, 'content_manager', v_bp.id, 'Draft Mock 015', 2026, 'seed-015-dft',
        jsonb_build_array(
          jsonb_build_object('question_id', v_pub_q.question_id, 'question_version_id', v_pub_q.id, 'question_number', 1, 'section_id', v_sec6_id, 'section_name', 'Mathematics', 'subject_id', v_subj6_id, 'topic_label', 'Numbers', 'difficulty', 'easy', 'marks', 3, 'negative_marks', 0)
        ),
        '{}'::UUID[], '{}'::jsonb
      );
      v_draft_mock_id := (v_gen_res -> 'paper' ->> 'id')::UUID;

      -- 4) Published visible mock with zero questions
      INSERT INTO public.test_papers (
        id, exam_id, blueprint_id, blueprint_version, title, year, target_class,
        duration_minutes, total_marks, sections, language_code, paper_origin,
        lifecycle_status, is_published, is_student_visible, prepared_by, approved_by, approved_at, published_by, published_at
      ) VALUES (
        v_empty_mock_id, v_exam_id, v_bp.id, v_bp.blueprint_version, 'Zero Question Mock 015', 2026, 6,
        15, 3, '{Mathematics}', 'en', 'GENERATED_MOCK', 'published', true, true, v_cm_id, v_rev_id, clock_timestamp(), v_rev_id, clock_timestamp()
      );

      -- Verify service_role only sees v_visible_mock_id via list_published_mock_summaries()
      SELECT COUNT(*), COALESCE(MAX(question_count), 0)
      INTO v_count, v_q_count
      FROM public.list_published_mock_summaries()
      WHERE id = v_visible_mock_id;
      IF v_count <> 1 OR v_q_count <> 1 THEN
        RAISE EXCEPTION 'Expected visible mock % in list_published_mock_summaries(), got count=%, q=%', v_visible_mock_id, v_count, v_q_count;
      END IF;

      SELECT COUNT(*) INTO v_count
      FROM public.list_published_mock_summaries()
      WHERE id IN (v_hidden_mock_id, v_draft_mock_id, v_empty_mock_id, 'b0000000-0000-0000-0000-000000000001');
      IF v_count <> 0 THEN
        RAISE EXCEPTION 'Expected hidden/draft/empty/historical papers excluded from list_published_mock_summaries(), found %', v_count;
      END IF;

      RESET ROLE;
    EXCEPTION WHEN OTHERS THEN
      RESET ROLE;
      RAISE;
    END;

    -- Verify anon and authenticated enforce test_papers RLS (is_published AND is_student_visible) & see only visible mocks
    BEGIN
      SET LOCAL ROLE anon;

      SELECT COUNT(*) INTO v_count FROM public.test_papers WHERE id = v_hidden_mock_id;
      IF v_count <> 0 THEN
        RAISE EXCEPTION 'Expected anon direct SELECT on hidden test_papers row to return 0 via RLS, got %', v_count;
      END IF;

      SELECT COUNT(*) INTO v_count FROM public.test_papers WHERE id = 'b0000000-0000-0000-0000-000000000001';
      IF v_count <> 1 THEN
        RAISE EXCEPTION 'Expected historical visible test_papers row to stay readable by anon, got %', v_count;
      END IF;

      SELECT COUNT(*) INTO v_count FROM public.list_published_mock_summaries() WHERE id = v_visible_mock_id;
      IF v_count <> 1 THEN
        RAISE EXCEPTION 'Expected anon list_published_mock_summaries() to include visible mock, got %', v_count;
      END IF;

      SELECT COUNT(*) INTO v_count FROM public.list_published_mock_summaries() WHERE id IN (v_hidden_mock_id, v_draft_mock_id, v_empty_mock_id);
      IF v_count <> 0 THEN
        RAISE EXCEPTION 'Expected anon list_published_mock_summaries() to exclude hidden/draft/empty mocks, got %', v_count;
      END IF;

      SELECT COUNT(*) INTO v_count FROM public.test_paper_questions WHERE paper_id = v_hidden_mock_id;
      IF v_count <> 0 THEN
        RAISE EXCEPTION 'Expected anon test_paper_questions RLS to exclude hidden mock, got %', v_count;
      END IF;

      SELECT COUNT(*) INTO v_count FROM public.list_published_paper_summaries() WHERE id = 'b0000000-0000-0000-0000-000000000001';
      IF v_count <> 1 THEN
        RAISE EXCEPTION 'Expected anon list_published_paper_summaries() to keep historical paper visible after 015, got %', v_count;
      END IF;

      SELECT COUNT(*) INTO v_count FROM public.list_published_paper_summaries() WHERE id = v_hidden_mock_id;
      IF v_count <> 0 THEN
        RAISE EXCEPTION 'Expected anon list_published_paper_summaries() to exclude hidden mock, got %', v_count;
      END IF;

      RESET ROLE;

      SET LOCAL ROLE authenticated;

      SELECT COUNT(*) INTO v_count FROM public.test_papers WHERE id = v_hidden_mock_id;
      IF v_count <> 0 THEN
        RAISE EXCEPTION 'Expected authenticated direct SELECT on hidden test_papers row to return 0 via RLS, got %', v_count;
      END IF;

      SELECT COUNT(*) INTO v_count FROM public.test_papers WHERE id = 'b0000000-0000-0000-0000-000000000001';
      IF v_count <> 1 THEN
        RAISE EXCEPTION 'Expected historical visible test_papers row to stay readable by authenticated, got %', v_count;
      END IF;

      SELECT COUNT(*) INTO v_count FROM public.test_paper_questions WHERE paper_id = v_hidden_mock_id;
      IF v_count <> 0 THEN
        RAISE EXCEPTION 'Expected authenticated test_paper_questions RLS to exclude hidden mock, got %', v_count;
      END IF;

      SELECT COUNT(*) INTO v_count FROM public.list_published_mock_summaries() WHERE id = v_visible_mock_id;
      IF v_count <> 1 THEN
        RAISE EXCEPTION 'Expected authenticated list_published_mock_summaries() to include visible mock, got %', v_count;
      END IF;

      SELECT COUNT(*) INTO v_count FROM public.list_published_mock_summaries() WHERE id IN (v_hidden_mock_id, v_draft_mock_id, v_empty_mock_id, 'b0000000-0000-0000-0000-000000000001');
      IF v_count <> 0 THEN
        RAISE EXCEPTION 'Expected authenticated list_published_mock_summaries() to exclude hidden/draft/empty/historical rows, got %', v_count;
      END IF;

      SELECT COUNT(*) INTO v_count FROM public.list_published_paper_summaries() WHERE id = 'b0000000-0000-0000-0000-000000000001';
      IF v_count <> 1 THEN
        RAISE EXCEPTION 'Expected authenticated list_published_paper_summaries() to keep historical paper visible after 015, got %', v_count;
      END IF;

      SELECT COUNT(*) INTO v_count FROM public.list_published_paper_summaries() WHERE id = v_hidden_mock_id;
      IF v_count <> 0 THEN
        RAISE EXCEPTION 'Expected authenticated list_published_paper_summaries() to exclude hidden mock, got %', v_count;
      END IF;

      RESET ROLE;
    EXCEPTION WHEN OTHERS THEN
      RESET ROLE;
      RAISE;
    END;

    RAISE EXCEPTION 'migration 015 fixture rollback' USING ERRCODE = 'P0999';
  EXCEPTION
    WHEN SQLSTATE 'P0999' THEN
      RESET ROLE;
  END;
END $$;
