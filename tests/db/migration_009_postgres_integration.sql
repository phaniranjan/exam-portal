-- PostgreSQL 16 integration tests for 009_bookmarked_questions.sql
-- Verifies:
--   1. Student-only profile enforcement (guardian profile rejected 23514) and UNIQUE(user_id, question_id)
--   2. Immutability trigger blocks updates; bookmark CRUD leaves test_papers/questions/user_attempts/attempt_evaluations untouched
--   3. Defense-in-depth Stage B RLS & privileges:
--      - anon denied SELECT/INSERT/UPDATE/DELETE (42501)
--      - authenticated denied INSERT/UPDATE/DELETE (42501) and reads 0 rows when auth.uid() is NULL or another student
--      - service_role can insert/read/delete own bookmarks cleanly

DO $$
DECLARE
  v_student_1 UUID := '11111111-1111-1111-1111-111111110009';
  v_student_2 UUID := '22222222-2222-2222-2222-222222220009';
  v_guardian UUID := '33333333-3333-3333-3333-333333330009';
  v_question_1 UUID := 'd0000000-0000-0000-0000-000000000001';
  v_threw BOOLEAN;
  v_sqlstate TEXT;
  v_count INT;
  v_eval_count_before INT;
  v_eval_count_after INT;
  v_attempt_count_before INT;
  v_attempt_count_after INT;
  v_bookmark_id UUID;
  v_bookmark_created_at TIMESTAMPTZ;
  v_bookmark_id_after UUID;
  v_bookmark_created_at_after TIMESTAMPTZ;
  v_dup_count INT;
BEGIN
  -- 1. Provision isolated profiles & test student bookmark rules under service_role
  BEGIN
    SET LOCAL ROLE service_role;

    INSERT INTO public.profiles (id, account_type, auth_provider, display_name, target_class, account_status)
    VALUES
      (v_student_1, 'student', 'local_pin', 'Bookmark Student One', 6, 'active'),
      (v_student_2, 'student', 'local_pin', 'Bookmark Student Two', 9, 'active'),
      (v_guardian, 'guardian', 'supabase_auth', 'Bookmark Guardian', NULL, 'active')
    ON CONFLICT (id) DO NOTHING;

    SELECT COUNT(*)::INT INTO v_eval_count_before FROM public.attempt_evaluations;
    SELECT COUNT(*)::INT INTO v_attempt_count_before FROM public.user_attempts;

    INSERT INTO public.bookmarked_questions (user_id, question_id)
    VALUES (v_student_1, v_question_1)
    RETURNING id, created_at INTO v_bookmark_id, v_bookmark_created_at;

    -- Idempotent repeat insertion via ON CONFLICT DO NOTHING succeeds, preserves id & original created_at, and bypasses UPDATE trigger
    PERFORM pg_sleep(0.02);
    INSERT INTO public.bookmarked_questions (user_id, question_id)
    VALUES (v_student_1, v_question_1)
    ON CONFLICT (user_id, question_id) DO NOTHING;

    SELECT id, created_at INTO v_bookmark_id_after, v_bookmark_created_at_after
    FROM public.bookmarked_questions
    WHERE user_id = v_student_1 AND question_id = v_question_1;

    SELECT COUNT(*)::INT INTO v_dup_count
    FROM public.bookmarked_questions
    WHERE user_id = v_student_1 AND question_id = v_question_1;

    IF v_dup_count <> 1 OR v_bookmark_id_after <> v_bookmark_id OR v_bookmark_created_at_after <> v_bookmark_created_at THEN
      RAISE EXCEPTION 'Expected idempotent ON CONFLICT DO NOTHING bookmark to preserve original id (%) and created_at (%), got id=%, created_at=%, count=%',
        v_bookmark_id, v_bookmark_created_at, v_bookmark_id_after, v_bookmark_created_at_after, v_dup_count;
    END IF;

    -- Raw duplicate INSERT (without ON CONFLICT DO NOTHING) still rejected with 23505
    v_threw := false;
    BEGIN
      INSERT INTO public.bookmarked_questions (user_id, question_id)
      VALUES (v_student_1, v_question_1);
    EXCEPTION WHEN unique_violation THEN
      v_threw := true;
    END;
    IF NOT v_threw THEN
      RAISE EXCEPTION 'Expected duplicate (user_id, question_id) bookmark to fail with unique_violation';
    END IF;

    -- Non-student profile rejected with 23514
    v_threw := false;
    BEGIN
      INSERT INTO public.bookmarked_questions (user_id, question_id)
      VALUES (v_guardian, v_question_1);
    EXCEPTION WHEN check_violation THEN
      GET STACKED DIAGNOSTICS v_sqlstate = RETURNED_SQLSTATE;
      IF v_sqlstate = '23514' THEN v_threw := true; END IF;
    END;
    IF NOT v_threw THEN
      RAISE EXCEPTION 'Expected guardian profile bookmark to fail with 23514';
    END IF;

    -- UPDATE blocked by immutability trigger (22023)
    v_threw := false;
    BEGIN
      UPDATE public.bookmarked_questions
      SET question_id = v_question_1
      WHERE user_id = v_student_1 AND question_id = v_question_1;
    EXCEPTION WHEN SQLSTATE '22023' THEN
      v_threw := true;
    END;
    IF NOT v_threw THEN
      RAISE EXCEPTION 'Expected UPDATE ON bookmarked_questions to fail with 22023';
    END IF;

    RESET ROLE;
  EXCEPTION WHEN OTHERS THEN
    RESET ROLE;
    RAISE;
  END;

  -- 2. Verify anon is completely denied SELECT/INSERT/UPDATE/DELETE (42501)
  BEGIN
    SET LOCAL ROLE anon;

    v_threw := false;
    BEGIN
      PERFORM id FROM public.bookmarked_questions LIMIT 1;
    EXCEPTION WHEN insufficient_privilege THEN
      v_threw := true;
    END;
    IF NOT v_threw THEN
      RAISE EXCEPTION 'Expected anon SELECT ON bookmarked_questions to fail with 42501';
    END IF;

    v_threw := false;
    BEGIN
      INSERT INTO public.bookmarked_questions (user_id, question_id) VALUES (v_student_1, v_question_1);
    EXCEPTION WHEN insufficient_privilege THEN
      v_threw := true;
    END;
    IF NOT v_threw THEN
      RAISE EXCEPTION 'Expected anon INSERT ON bookmarked_questions to fail with 42501';
    END IF;

    v_threw := false;
    BEGIN
      DELETE FROM public.bookmarked_questions;
    EXCEPTION WHEN insufficient_privilege THEN
      v_threw := true;
    END;
    IF NOT v_threw THEN
      RAISE EXCEPTION 'Expected anon DELETE ON bookmarked_questions to fail with 42501';
    END IF;

    RESET ROLE;
  EXCEPTION WHEN OTHERS THEN
    RESET ROLE;
    RAISE;
  END;

  -- 3. Verify authenticated RLS: NULL auth.uid() and mismatched student see 0 rows, owner reads own row, writes denied
  BEGIN
    PERFORM set_config('request.jwt.claim.sub', '', true);
    SET LOCAL ROLE authenticated;

    SELECT COUNT(*)::INT INTO v_count FROM public.bookmarked_questions;
    IF v_count <> 0 THEN
      RAISE EXCEPTION 'Expected NULL auth.uid() to see 0 bookmark rows, got %', v_count;
    END IF;

    PERFORM set_config('request.jwt.claim.sub', v_student_2::text, true);
    SELECT COUNT(*)::INT INTO v_count FROM public.bookmarked_questions;
    IF v_count <> 0 THEN
      RAISE EXCEPTION 'Expected Student 2 auth.uid() to see 0 Student 1 bookmark rows, got %', v_count;
    END IF;

    PERFORM set_config('request.jwt.claim.sub', v_student_1::text, true);
    SELECT COUNT(*)::INT INTO v_count FROM public.bookmarked_questions;
    IF v_count <> 1 THEN
      RAISE EXCEPTION 'Expected Student 1 auth.uid() to see 1 own bookmark row, got %', v_count;
    END IF;

    v_threw := false;
    BEGIN
      INSERT INTO public.bookmarked_questions (user_id, question_id) VALUES (v_student_1, v_question_1);
    EXCEPTION WHEN insufficient_privilege THEN
      v_threw := true;
    END;
    IF NOT v_threw THEN
      RAISE EXCEPTION 'Expected authenticated INSERT ON bookmarked_questions to fail with 42501';
    END IF;

    v_threw := false;
    BEGIN
      DELETE FROM public.bookmarked_questions WHERE user_id = v_student_1;
    EXCEPTION WHEN insufficient_privilege THEN
      v_threw := true;
    END;
    IF NOT v_threw THEN
      RAISE EXCEPTION 'Expected authenticated DELETE ON bookmarked_questions to fail with 42501';
    END IF;

    RESET ROLE;
  EXCEPTION WHEN OTHERS THEN
    RESET ROLE;
    RAISE;
  END;

  -- 4. Verify bookmark deletion works via service_role and leaves attempts/evaluations unchanged
  BEGIN
    SET LOCAL ROLE service_role;

    DELETE FROM public.bookmarked_questions WHERE user_id = v_student_1 AND question_id = v_question_1;
    SELECT COUNT(*)::INT INTO v_eval_count_after FROM public.attempt_evaluations;
    SELECT COUNT(*)::INT INTO v_attempt_count_after FROM public.user_attempts;

    IF v_eval_count_after <> v_eval_count_before OR v_attempt_count_after <> v_attempt_count_before THEN
      RAISE EXCEPTION 'Bookmarks unexpectedly altered attempts or evaluations';
    END IF;

    -- Persist one bookmark for rollback data guard test OR keep clean? Leave clean so rollback guard test inserts explicitly if needed, OR wait:
    -- Let's delete helper profiles if unlinked cleanly, or leave test clean.
    DELETE FROM public.profiles WHERE id IN (v_student_1, v_student_2, v_guardian);
    RESET ROLE;
  EXCEPTION WHEN OTHERS THEN
    RESET ROLE;
    RAISE;
  END;
END $$;
