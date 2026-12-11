-- PostgreSQL 16 integration test for 008_published_paper_summaries.sql
-- Verifies database-side COUNT(questions) aggregation and published-only visibility across roles.

DO $$
DECLARE
  v_seeded_count INT;
  v_question_count INT;
  v_unpublished_paper UUID := 'b0000000-0000-0000-0000-000000000099';
  v_exam_id UUID := 'a0000000-0000-0000-0000-000000000001';
  v_unpub_present INT;
BEGIN
  -- Seeded published paper returns exact DB-aggregated question count (5 questions)
  SELECT COUNT(*), MAX(question_count)
  INTO v_seeded_count, v_question_count
  FROM public.list_published_paper_summaries()
  WHERE id = 'b0000000-0000-0000-0000-000000000001';

  IF v_seeded_count <> 1 OR v_question_count <> 5 THEN
    RAISE EXCEPTION 'Expected seeded published paper summary with question_count = 5, got count=%, q=%',
      v_seeded_count, v_question_count;
  END IF;

  -- Unpublished paper is strictly excluded even when it exists
  BEGIN
    SET LOCAL ROLE service_role;
    INSERT INTO public.test_papers (
      id, exam_id, title, year, target_class, duration_minutes, total_marks, sections, is_published
    ) VALUES (
      v_unpublished_paper, v_exam_id, 'Draft Unpublished Paper 008', 2025, 6, 30, 10, '{Mathematics}', false
    ) ON CONFLICT (id) DO NOTHING;

    SELECT COUNT(*) INTO v_unpub_present
    FROM public.list_published_paper_summaries()
    WHERE id = v_unpublished_paper;

    IF v_unpub_present <> 0 THEN
      RAISE EXCEPTION 'Expected unpublished paper to be excluded from list_published_paper_summaries()';
    END IF;

    DELETE FROM public.test_papers WHERE id = v_unpublished_paper;
    RESET ROLE;
  EXCEPTION WHEN OTHERS THEN
    RESET ROLE;
    RAISE;
  END;

  -- Verify anon role can execute public summary catalog RPC safely
  BEGIN
    SET LOCAL ROLE anon;
    SELECT COUNT(*) INTO v_seeded_count FROM public.list_published_paper_summaries();
    IF v_seeded_count < 1 THEN
      RAISE EXCEPTION 'Expected anon execute on list_published_paper_summaries() to return published summaries';
    END IF;
    RESET ROLE;
  EXCEPTION WHEN OTHERS THEN
    RESET ROLE;
    RAISE;
  END;
END $$;
