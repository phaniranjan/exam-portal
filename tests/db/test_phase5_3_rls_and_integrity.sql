-- Phase 5.3 PostgreSQL 16 Real RLS Multi-Student Isolation, Privilege & Immutability Verification
-- Executed inside an explicit transaction that rolls back cleanly so subsequent CI rollback checks remain deterministic.

BEGIN;

DO $$
DECLARE
  v_student_1 UUID := '53000000-0000-0000-0000-000000000001';
  v_student_2 UUID := '53000000-0000-0000-0000-000000000002';
  v_guardian UUID := '53000000-0000-0000-0000-000000000003';
  v_question_1 UUID := 'd0000000-0000-0000-0000-000000000001';
  v_question_2 UUID := 'd0000000-0000-0000-0000-000000000002';
  v_paper_1 UUID := 'b0000000-0000-0000-0000-000000000001';
  v_attempt_1 UUID := 'e5300000-0000-0000-0000-000000000001';
  v_attempt_2 UUID := 'e5300000-0000-0000-0000-000000000002';
  v_count INT;
  v_threw BOOLEAN;
  v_sqlstate TEXT;
  v_tbl TEXT;
  v_recovery_id UUID;
BEGIN
  -- 1. Provision isolated Student 1, Student 2, Guardian, bookmarks & attempts under service_role
  SET LOCAL ROLE service_role;

  INSERT INTO public.profiles (id, account_type, auth_provider, display_name, target_class, account_status)
  VALUES
    (v_student_1, 'student', 'local_pin', 'Phase53 Student One', 6, 'active'),
    (v_student_2, 'student', 'local_pin', 'Phase53 Student Two', 9, 'active'),
    (v_guardian, 'guardian', 'supabase_auth', 'Phase53 Guardian', NULL, 'active')
  ON CONFLICT (id) DO NOTHING;

  INSERT INTO public.bookmarked_questions (user_id, question_id)
  VALUES
    (v_student_1, v_question_1),
    (v_student_2, v_question_2)
  ON CONFLICT (user_id, question_id) DO NOTHING;

  INSERT INTO public.user_attempts (
    id, user_id, paper_id, status, started_at, expires_at, active_session_token
  )
  VALUES
    (v_attempt_1, v_student_1, v_paper_1, 'IN_PROGRESS', now(), now() + interval '25 minutes', 'tok-phase53-1'),
    (v_attempt_2, v_student_2, v_paper_1, 'IN_PROGRESS', now(), now() + interval '25 minutes', 'tok-phase53-2')
  ON CONFLICT (id) DO NOTHING;

  -- Sensitive metadata JSONB check + append-only trigger check on account_recovery_events
  v_threw := false;
  BEGIN
    INSERT INTO public.account_recovery_events (actor_user_id, target_user_id, event_type, metadata_json)
    VALUES (v_guardian, v_student_1, 'PIN_RESET', '{"rawPin":"123456"}'::jsonb);
  EXCEPTION WHEN check_violation THEN
    v_threw := true;
  END;
  IF NOT v_threw THEN
    RAISE EXCEPTION 'Expected account_recovery_events to reject sensitive metadata key rawPin';
  END IF;

  INSERT INTO public.account_recovery_events (actor_user_id, target_user_id, event_type, metadata_json)
  VALUES (v_guardian, v_student_1, 'PIN_RESET', '{"reason":"phase53_rls_test"}'::jsonb)
  RETURNING id INTO v_recovery_id;

  v_threw := false;
  BEGIN
    UPDATE public.account_recovery_events SET event_type = 'UNLOCK' WHERE id = v_recovery_id;
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_sqlstate = RETURNED_SQLSTATE;
    IF v_sqlstate = '55000' THEN v_threw := true; END IF;
  END;
  IF NOT v_threw THEN
    RAISE EXCEPTION 'Expected append-only trigger on account_recovery_events to reject UPDATE';
  END IF;

  v_threw := false;
  BEGIN
    UPDATE public.bookmarked_questions SET created_at = now() + interval '1 day' WHERE user_id = v_student_1;
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_sqlstate = RETURNED_SQLSTATE;
    IF v_sqlstate = '22023' THEN v_threw := true; END IF;
  END;
  IF NOT v_threw THEN
    RAISE EXCEPTION 'Expected immutability trigger on bookmarked_questions to reject UPDATE';
  END IF;

  RESET ROLE;

  -- 2. Verify anon cannot SELECT any private/server-only tables or answer-key columns
  BEGIN
    SET LOCAL ROLE anon;

    FOREACH v_tbl IN ARRAY ARRAY[
      'profiles',
      'user_roles',
      'guardian_student_links',
      'consent_records',
      'student_credentials',
      'auth_sessions',
      'account_recovery_events',
      'bookmarked_questions',
      'user_attempts',
      'question_answer_keys',
      'admin_audit_logs',
      'student_practice_sessions',
      'student_practice_session_items'
    ]
    LOOP
      v_threw := false;
      BEGIN
        EXECUTE format('SELECT COUNT(*) FROM public.%I LIMIT 1', v_tbl) INTO v_count;
      EXCEPTION WHEN insufficient_privilege THEN
        GET STACKED DIAGNOSTICS v_sqlstate = RETURNED_SQLSTATE;
        IF v_sqlstate = '42501' THEN v_threw := true; END IF;
      END;
      IF NOT v_threw THEN
        RAISE EXCEPTION 'Expected anon SELECT on public.% to fail with 42501', v_tbl;
      END IF;
    END LOOP;

    SELECT COUNT(*) INTO v_count FROM public.attempt_evaluations;
    IF v_count <> 0 THEN
      RAISE EXCEPTION 'Expected anon SELECT on RLS-protected attempt_evaluations to return 0 rows, got %', v_count;
    END IF;

    SELECT COUNT(*) INTO v_count FROM public.attempt_evaluation_items;
    IF v_count <> 0 THEN
      RAISE EXCEPTION 'Expected anon SELECT on RLS-protected attempt_evaluation_items to return 0 rows, got %', v_count;
    END IF;

    v_threw := false;
    BEGIN
      PERFORM correct_option FROM public.questions WHERE id = v_question_1;
    EXCEPTION WHEN insufficient_privilege THEN
      v_threw := true;
    END;
    IF NOT v_threw THEN
      RAISE EXCEPTION 'Expected anon SELECT correct_option ON public.questions to fail';
    END IF;

    RESET ROLE;
  EXCEPTION WHEN OTHERS THEN
    RESET ROLE;
    RAISE;
  END;

  -- 3. Multi-student authenticated RLS isolation (Student 1 JWT sub)
  BEGIN
    PERFORM set_config('request.jwt.claim.sub', v_student_1::text, true);
    SET LOCAL ROLE authenticated;

    SELECT COUNT(*) INTO v_count FROM public.bookmarked_questions;
    IF v_count <> 1 THEN
      RAISE EXCEPTION 'Expected Student 1 authenticated SELECT to see exactly 1 own bookmark, got %', v_count;
    END IF;

    SELECT COUNT(*) INTO v_count FROM public.bookmarked_questions WHERE user_id = v_student_2;
    IF v_count <> 0 THEN
      RAISE EXCEPTION 'Cross-student RLS violation: Student 1 saw % bookmarks belonging to Student 2', v_count;
    END IF;

    v_threw := false;
    BEGIN
      INSERT INTO public.bookmarked_questions (user_id, question_id) VALUES (v_student_2, v_question_1);
    EXCEPTION WHEN insufficient_privilege THEN
      v_threw := true;
    END;
    IF NOT v_threw THEN
      RAISE EXCEPTION 'Expected authenticated direct INSERT on bookmarked_questions to fail';
    END IF;

    SELECT COUNT(*) INTO v_count FROM public.user_attempts WHERE user_id = v_student_1;
    IF v_count <> 1 THEN
      RAISE EXCEPTION 'Expected Student 1 authenticated SELECT to see 1 own user_attempt, got %', v_count;
    END IF;

    SELECT COUNT(*) INTO v_count FROM public.user_attempts WHERE user_id = v_student_2;
    IF v_count <> 0 THEN
      RAISE EXCEPTION 'Cross-student RLS violation: Student 1 saw % user_attempts belonging to Student 2', v_count;
    END IF;

    v_threw := false;
    BEGIN
      INSERT INTO public.user_attempts (user_id, paper_id) VALUES (v_student_1, v_paper_1);
    EXCEPTION WHEN insufficient_privilege THEN
      v_threw := true;
    END;
    IF NOT v_threw THEN
      RAISE EXCEPTION 'Expected authenticated direct INSERT on user_attempts to fail';
    END IF;

    FOREACH v_tbl IN ARRAY ARRAY[
      'profiles',
      'user_roles',
      'guardian_student_links',
      'consent_records',
      'student_credentials',
      'auth_sessions',
      'account_recovery_events',
      'question_answer_keys',
      'admin_audit_logs',
      'student_practice_sessions',
      'student_practice_session_items'
    ]
    LOOP
      v_threw := false;
      BEGIN
        EXECUTE format('SELECT COUNT(*) FROM public.%I LIMIT 1', v_tbl) INTO v_count;
      EXCEPTION WHEN insufficient_privilege THEN
        v_threw := true;
      END;
      IF NOT v_threw THEN
        RAISE EXCEPTION 'Expected authenticated SELECT on privileged table public.% to fail with 42501', v_tbl;
      END IF;
    END LOOP;

    v_threw := false;
    BEGIN
      PERFORM explanation FROM public.questions WHERE id = v_question_1;
    EXCEPTION WHEN insufficient_privilege THEN
      v_threw := true;
    END;
    IF NOT v_threw THEN
      RAISE EXCEPTION 'Expected authenticated SELECT explanation ON public.questions to fail';
    END IF;

    RESET ROLE;
  EXCEPTION WHEN OTHERS THEN
    RESET ROLE;
    RAISE;
  END;

  -- 4. Multi-student authenticated RLS isolation (Student 2 JWT sub)
  BEGIN
    PERFORM set_config('request.jwt.claim.sub', v_student_2::text, true);
    SET LOCAL ROLE authenticated;

    SELECT COUNT(*) INTO v_count FROM public.bookmarked_questions WHERE user_id = v_student_2;
    IF v_count <> 1 THEN
      RAISE EXCEPTION 'Expected Student 2 to read 1 own bookmark, got %', v_count;
    END IF;

    SELECT COUNT(*) INTO v_count FROM public.bookmarked_questions WHERE user_id = v_student_1;
    IF v_count <> 0 THEN
      RAISE EXCEPTION 'Cross-student RLS violation: Student 2 saw % bookmarks belonging to Student 1', v_count;
    END IF;

    SELECT COUNT(*) INTO v_count FROM public.user_attempts WHERE user_id = v_student_2;
    IF v_count <> 1 THEN
      RAISE EXCEPTION 'Expected Student 2 to read 1 own user_attempt, got %', v_count;
    END IF;

    SELECT COUNT(*) INTO v_count FROM public.user_attempts WHERE user_id = v_student_1;
    IF v_count <> 0 THEN
      RAISE EXCEPTION 'Cross-student RLS violation: Student 2 saw % user_attempts belonging to Student 1', v_count;
    END IF;

    RESET ROLE;
  EXCEPTION WHEN OTHERS THEN
    RESET ROLE;
    RAISE;
  END;

  -- 5. Unbound authenticated session (NULL auth.uid()) sees 0 rows in bookmarked_questions
  BEGIN
    PERFORM set_config('request.jwt.claim.sub', '', true);
    SET LOCAL ROLE authenticated;

    SELECT COUNT(*) INTO v_count FROM public.bookmarked_questions;
    IF v_count <> 0 THEN
      RAISE EXCEPTION 'Expected NULL auth.uid() authenticated session to see 0 bookmarks, got %', v_count;
    END IF;

    RESET ROLE;
  EXCEPTION WHEN OTHERS THEN
    RESET ROLE;
    RAISE;
  END;

  RAISE NOTICE 'Phase 5.3 PG16 multi-student RLS, privilege lockdown & immutability verification passed.';
END $$;

ROLLBACK;
