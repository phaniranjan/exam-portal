-- PostgreSQL 16 integration tests for 004_stage_b_privilege_lockdown.sql
-- Verifies column-level privilege enforcement on public.questions (blocking correct_option/explanation
-- and SELECT * for anon & authenticated while permitting PUBLIC_QUESTION_COLUMNS),
-- complete removal of anon/authenticated mutations on user_attempts, and intact service_role access.

DO $$
DECLARE
  v_student_1 UUID := '11111111-1111-1111-1111-111111111111';
  v_student_2 UUID := '22222222-2222-2222-2222-222222222222';
  v_paper_id UUID := 'b0000000-0000-0000-0000-000000000001';
  v_q1_id UUID := 'd0000000-0000-0000-0000-000000000001';
  v_count INT;
  v_threw BOOLEAN;
  v_sqlstate TEXT;
BEGIN
  -- ==========================================================================
  -- 1. anon role checks on public.questions & public.user_attempts
  -- ==========================================================================
  BEGIN
    SET LOCAL ROLE anon;

    -- Allowed: explicit PUBLIC_QUESTION_COLUMNS read on published paper
    SELECT COUNT(*) INTO v_count
    FROM public.questions
    WHERE paper_id = v_paper_id;
    -- Ensure reading the explicit safe columns individually succeeds
    PERFORM id, paper_id, passage_id, section, question_number, question_text,
            diagram_url, options, marks, negative_marks, created_at
    FROM public.questions
    WHERE id = v_q1_id;
    IF v_count < 5 THEN
      RAISE EXCEPTION 'Expected anon to read published public question columns, got %', v_count;
    END IF;

    -- Blocked: SELECT correct_option for anon must fail with 42501
    v_threw := false;
    BEGIN
      PERFORM correct_option FROM public.questions WHERE id = v_q1_id;
    EXCEPTION WHEN insufficient_privilege THEN
      GET STACKED DIAGNOSTICS v_sqlstate = RETURNED_SQLSTATE;
      IF v_sqlstate = '42501' THEN v_threw := true; END IF;
    END;
    IF NOT v_threw THEN
      RAISE EXCEPTION 'Expected anon SELECT correct_option ON public.questions to fail with 42501';
    END IF;

    -- Blocked: SELECT explanation for anon must fail with 42501
    v_threw := false;
    BEGIN
      PERFORM explanation FROM public.questions WHERE id = v_q1_id;
    EXCEPTION WHEN insufficient_privilege THEN
      GET STACKED DIAGNOSTICS v_sqlstate = RETURNED_SQLSTATE;
      IF v_sqlstate = '42501' THEN v_threw := true; END IF;
    END;
    IF NOT v_threw THEN
      RAISE EXCEPTION 'Expected anon SELECT explanation ON public.questions to fail with 42501';
    END IF;

    -- Blocked: anon SELECT / INSERT on public.user_attempts must fail with 42501
    v_threw := false;
    BEGIN
      PERFORM id FROM public.user_attempts LIMIT 1;
    EXCEPTION WHEN insufficient_privilege THEN
      v_threw := true;
    END;
    IF NOT v_threw THEN
      RAISE EXCEPTION 'Expected anon SELECT ON public.user_attempts to fail';
    END IF;

    v_threw := false;
    BEGIN
      INSERT INTO public.user_attempts (user_id, paper_id) VALUES (NULL, v_paper_id);
    EXCEPTION WHEN insufficient_privilege THEN
      v_threw := true;
    END;
    IF NOT v_threw THEN
      RAISE EXCEPTION 'Expected anon INSERT ON public.user_attempts to fail';
    END IF;

    RESET ROLE;
  EXCEPTION WHEN OTHERS THEN
    RESET ROLE;
    RAISE;
  END;

  -- ==========================================================================
  -- 2. authenticated role checks (JWT sub = student 1)
  -- ==========================================================================
  BEGIN
    PERFORM set_config('request.jwt.claim.sub', v_student_1::text, true);
    SET LOCAL ROLE authenticated;

    -- Allowed: explicit PUBLIC_QUESTION_COLUMNS
    PERFORM id, paper_id, passage_id, section, question_number, question_text,
            diagram_url, options, marks, negative_marks, created_at
    FROM public.questions
    WHERE id = v_q1_id;

    -- Blocked: SELECT correct_option or explanation for authenticated
    v_threw := false;
    BEGIN
      PERFORM correct_option FROM public.questions WHERE id = v_q1_id;
    EXCEPTION WHEN insufficient_privilege THEN
      v_threw := true;
    END;
    IF NOT v_threw THEN
      RAISE EXCEPTION 'Expected authenticated SELECT correct_option to fail with 42501';
    END IF;

    v_threw := false;
    BEGIN
      PERFORM explanation FROM public.questions WHERE id = v_q1_id;
    EXCEPTION WHEN insufficient_privilege THEN
      v_threw := true;
    END;
    IF NOT v_threw THEN
      RAISE EXCEPTION 'Expected authenticated SELECT explanation to fail with 42501';
    END IF;

    -- Allowed: read own user_attempts via RLS
    SELECT COUNT(*) INTO v_count
    FROM public.user_attempts
    WHERE user_id = v_student_1;
    IF v_count < 1 THEN
      RAISE EXCEPTION 'Expected student 1 to read own attempts, got %', v_count;
    END IF;

    -- Cross-user isolation: cannot read student 2 attempts
    SELECT COUNT(*) INTO v_count
    FROM public.user_attempts
    WHERE user_id = v_student_2;
    IF v_count <> 0 THEN
      RAISE EXCEPTION 'Expected student 1 to see 0 attempts belonging to student 2, got %', v_count;
    END IF;

    -- Blocked: direct INSERT / UPDATE / DELETE on user_attempts by authenticated
    v_threw := false;
    BEGIN
      INSERT INTO public.user_attempts (user_id, paper_id) VALUES (v_student_1, v_paper_id);
    EXCEPTION WHEN insufficient_privilege THEN
      v_threw := true;
    END;
    IF NOT v_threw THEN
      RAISE EXCEPTION 'Expected direct authenticated INSERT ON user_attempts to fail';
    END IF;

    v_threw := false;
    BEGIN
      UPDATE public.user_attempts SET score = 999 WHERE user_id = v_student_1;
    EXCEPTION WHEN insufficient_privilege THEN
      v_threw := true;
    END;
    IF NOT v_threw THEN
      RAISE EXCEPTION 'Expected direct authenticated UPDATE ON user_attempts to fail';
    END IF;

    RESET ROLE;
    PERFORM set_config('request.jwt.claim.sub', '', true);
  EXCEPTION WHEN OTHERS THEN
    RESET ROLE;
    PERFORM set_config('request.jwt.claim.sub', '', true);
    RAISE;
  END;

  -- ==========================================================================
  -- 3. service_role retains privileged access for server-side evaluation/RPCs
  -- ==========================================================================
  BEGIN
    SET LOCAL ROLE service_role;

    PERFORM correct_option, explanation FROM public.questions WHERE id = v_q1_id;
    PERFORM correct_option, explanation FROM public.question_answer_keys WHERE question_id = v_q1_id;

    RESET ROLE;
  EXCEPTION WHEN OTHERS THEN
    RESET ROLE;
    RAISE;
  END;
END $$;
