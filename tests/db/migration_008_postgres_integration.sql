-- PostgreSQL 16 integration test for 008_published_paper_summaries.sql
-- Verifies:
--   1. Explicit SECURITY INVOKER definition, fixed search_path, PUBLIC revoke, and least-privilege grants
--   2. Accurate DB-side COUNT(questions) aggregation and published-only visibility across service_role, anon, authenticated
--   3. Exclusion of unpublished drafts (including associated questions/answer keys) across all roles
--   4. Continued Stage B isolation of protected question columns and question_answer_keys

DO $$
DECLARE
  v_proc_oid OID := 'public.list_published_paper_summaries()'::regprocedure;
  v_prosecdef BOOLEAN;
  v_proconfig TEXT[];
  v_result_cols TEXT;
  v_seeded_count INT;
  v_question_count INT;
  v_expected_count INT;
  v_unpublished_paper UUID := 'b0000000-0000-0000-0000-000000000099';
  v_unpublished_question UUID := 'd0000000-0000-0000-0000-000000000099';
  v_unpublished_key UUID := 'aa000000-0000-0000-0000-000000000099';
  v_exam_id UUID := 'a0000000-0000-0000-0000-000000000001';
  v_unpub_present INT;
  v_threw BOOLEAN;
  v_sqlstate TEXT;
BEGIN
  -- 1. Verify pg_proc metadata: explicit SECURITY INVOKER, fixed search_path, zero answer-key columns, PUBLIC revoked
  SELECT prosecdef, proconfig, pg_get_function_result(oid)
  INTO v_prosecdef, v_proconfig, v_result_cols
  FROM pg_proc
  WHERE oid = v_proc_oid;

  IF v_prosecdef IS DISTINCT FROM false THEN
    RAISE EXCEPTION 'Expected list_published_paper_summaries() to be SECURITY INVOKER (prosecdef=false), got %', v_prosecdef;
  END IF;

  IF v_proconfig IS NULL OR NOT ('search_path=public, pg_temp' = ANY(v_proconfig)) THEN
    RAISE EXCEPTION 'Expected list_published_paper_summaries() to set fixed search_path=public, pg_temp, got %', v_proconfig;
  END IF;

  IF v_result_cols ~* '(correct_option|explanation|answer_key)' THEN
    RAISE EXCEPTION 'Unexpected protected column leaked in function result signature: %', v_result_cols;
  END IF;

  IF has_function_privilege('public', v_proc_oid, 'EXECUTE') THEN
    RAISE EXCEPTION 'Expected PUBLIC EXECUTE privilege to be revoked on list_published_paper_summaries()';
  END IF;

  IF NOT (
    has_function_privilege('anon', v_proc_oid, 'EXECUTE')
    AND has_function_privilege('authenticated', v_proc_oid, 'EXECUTE')
    AND has_function_privilege('service_role', v_proc_oid, 'EXECUTE')
  ) THEN
    RAISE EXCEPTION 'Expected anon, authenticated, and service_role EXECUTE privileges on list_published_paper_summaries()';
  END IF;

  -- 2. Run role & unpublished-draft isolation assertions inside a savepoint-backed subtransaction
  --    so immutable fixture rows (question_answer_keys / questions) roll back cleanly on P0999.
  BEGIN
    BEGIN
      SET LOCAL ROLE service_role;

      SELECT COUNT(*)::INT
      INTO v_expected_count
      FROM public.questions
      WHERE paper_id = 'b0000000-0000-0000-0000-000000000001';

      SELECT COUNT(*)::INT, MAX(question_count)
      INTO v_seeded_count, v_question_count
      FROM public.list_published_paper_summaries()
      WHERE id = 'b0000000-0000-0000-0000-000000000001';

      IF v_expected_count < 5 OR v_seeded_count <> 1 OR v_question_count <> v_expected_count THEN
        RAISE EXCEPTION 'Expected seeded published paper summary with question_count = %, got count=%, q=%',
          v_expected_count, v_seeded_count, v_question_count;
      END IF;

      INSERT INTO public.test_papers (
        id, exam_id, title, year, target_class, duration_minutes, total_marks, sections, is_published
      ) VALUES (
        v_unpublished_paper, v_exam_id, 'Draft Unpublished Paper 008', 2025, 6, 30, 10, '{Mathematics}', false
      ) ON CONFLICT (id) DO NOTHING;

      INSERT INTO public.questions (
        id, paper_id, section, question_number, question_text, options, correct_option, marks, negative_marks, explanation
      ) VALUES (
        v_unpublished_question,
        v_unpublished_paper,
        'Mathematics',
        1,
        'Draft secret question 008',
        '{"A":"1","B":"2","C":"3","D":"4"}'::jsonb,
        'B',
        2,
        0,
        'Draft secret explanation'
      ) ON CONFLICT (id) DO NOTHING;

      INSERT INTO public.question_answer_keys (
        id, question_id, revision_number, is_current, correct_option, marks, negative_marks, explanation
      ) VALUES (
        v_unpublished_key,
        v_unpublished_question,
        1,
        true,
        'B',
        2,
        0,
        'Draft secret explanation'
      ) ON CONFLICT (id) DO NOTHING;

      -- Unpublished paper must remain excluded even for service_role (BYPASSRLS)
      SELECT COUNT(*) INTO v_unpub_present
      FROM public.list_published_paper_summaries()
      WHERE id = v_unpublished_paper;

      IF v_unpub_present <> 0 THEN
        RAISE EXCEPTION 'Expected unpublished paper to be excluded from list_published_paper_summaries() for service_role';
      END IF;

      RESET ROLE;
    EXCEPTION WHEN OTHERS THEN
      RESET ROLE;
      RAISE;
    END;

    -- 3. Verify anon role behavior: published summaries succeed, draft excluded, protected columns/tables stay blocked
    BEGIN
      SET LOCAL ROLE anon;

      SELECT COUNT(*)::INT, MAX(question_count)
      INTO v_seeded_count, v_question_count
      FROM public.list_published_paper_summaries()
      WHERE id = 'b0000000-0000-0000-0000-000000000001';

      IF v_seeded_count <> 1 OR v_question_count <> v_expected_count THEN
        RAISE EXCEPTION 'Expected anon execute to see seeded summary (q=%), got count=%, q=%',
          v_expected_count, v_seeded_count, v_question_count;
      END IF;

      SELECT COUNT(*) INTO v_unpub_present
      FROM public.list_published_paper_summaries()
      WHERE id = v_unpublished_paper;

      IF v_unpub_present <> 0 THEN
        RAISE EXCEPTION 'Expected unpublished paper to be excluded from list_published_paper_summaries() for anon';
      END IF;

      v_threw := false;
      BEGIN
        PERFORM correct_option FROM public.questions LIMIT 1;
      EXCEPTION WHEN insufficient_privilege THEN
        GET STACKED DIAGNOSTICS v_sqlstate = RETURNED_SQLSTATE;
        IF v_sqlstate = '42501' THEN v_threw := true; END IF;
      END;
      IF NOT v_threw THEN
        RAISE EXCEPTION 'Expected anon SELECT correct_option ON public.questions to remain denied (42501)';
      END IF;

      v_threw := false;
      BEGIN
        PERFORM explanation FROM public.questions LIMIT 1;
      EXCEPTION WHEN insufficient_privilege THEN
        GET STACKED DIAGNOSTICS v_sqlstate = RETURNED_SQLSTATE;
        IF v_sqlstate = '42501' THEN v_threw := true; END IF;
      END;
      IF NOT v_threw THEN
        RAISE EXCEPTION 'Expected anon SELECT explanation ON public.questions to remain denied (42501)';
      END IF;

      v_threw := false;
      BEGIN
        PERFORM id FROM public.question_answer_keys LIMIT 1;
      EXCEPTION WHEN insufficient_privilege THEN
        GET STACKED DIAGNOSTICS v_sqlstate = RETURNED_SQLSTATE;
        IF v_sqlstate = '42501' THEN v_threw := true; END IF;
      END;
      IF NOT v_threw THEN
        RAISE EXCEPTION 'Expected anon SELECT ON public.question_answer_keys to remain denied (42501)';
      END IF;

      RESET ROLE;
    EXCEPTION WHEN OTHERS THEN
      RESET ROLE;
      RAISE;
    END;

    -- 4. Verify authenticated role behavior: published summaries succeed, draft excluded, protected columns/tables stay blocked
    BEGIN
      PERFORM set_config('request.jwt.claim.sub', '11111111-1111-1111-1111-111111111111', true);
      SET LOCAL ROLE authenticated;

      SELECT COUNT(*)::INT, MAX(question_count)
      INTO v_seeded_count, v_question_count
      FROM public.list_published_paper_summaries()
      WHERE id = 'b0000000-0000-0000-0000-000000000001';

      IF v_seeded_count <> 1 OR v_question_count <> v_expected_count THEN
        RAISE EXCEPTION 'Expected authenticated execute to see seeded summary (q=%), got count=%, q=%',
          v_expected_count, v_seeded_count, v_question_count;
      END IF;

      SELECT COUNT(*) INTO v_unpub_present
      FROM public.list_published_paper_summaries()
      WHERE id = v_unpublished_paper;

      IF v_unpub_present <> 0 THEN
        RAISE EXCEPTION 'Expected unpublished paper to be excluded from list_published_paper_summaries() for authenticated';
      END IF;

      v_threw := false;
      BEGIN
        PERFORM correct_option FROM public.questions LIMIT 1;
      EXCEPTION WHEN insufficient_privilege THEN
        GET STACKED DIAGNOSTICS v_sqlstate = RETURNED_SQLSTATE;
        IF v_sqlstate = '42501' THEN v_threw := true; END IF;
      END;
      IF NOT v_threw THEN
        RAISE EXCEPTION 'Expected authenticated SELECT correct_option ON public.questions to remain denied (42501)';
      END IF;

      v_threw := false;
      BEGIN
        PERFORM explanation FROM public.questions LIMIT 1;
      EXCEPTION WHEN insufficient_privilege THEN
        GET STACKED DIAGNOSTICS v_sqlstate = RETURNED_SQLSTATE;
        IF v_sqlstate = '42501' THEN v_threw := true; END IF;
      END;
      IF NOT v_threw THEN
        RAISE EXCEPTION 'Expected authenticated SELECT explanation ON public.questions to remain denied (42501)';
      END IF;

      v_threw := false;
      BEGIN
        PERFORM id FROM public.question_answer_keys LIMIT 1;
      EXCEPTION WHEN insufficient_privilege THEN
        GET STACKED DIAGNOSTICS v_sqlstate = RETURNED_SQLSTATE;
        IF v_sqlstate = '42501' THEN v_threw := true; END IF;
      END;
      IF NOT v_threw THEN
        RAISE EXCEPTION 'Expected authenticated SELECT ON public.question_answer_keys to remain denied (42501)';
      END IF;

      RESET ROLE;
    EXCEPTION WHEN OTHERS THEN
      RESET ROLE;
      RAISE;
    END;

    -- Intentionally trigger savepoint rollback of the unpublished test fixture
    RAISE EXCEPTION 'migration 008 fixture rollback' USING ERRCODE = 'P0999';
  EXCEPTION
    WHEN SQLSTATE 'P0999' THEN
      RESET ROLE;
  END;
END $$;
