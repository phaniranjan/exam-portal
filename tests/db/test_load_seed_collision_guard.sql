-- PostgreSQL 16 integration test for Phase 5.1 run-scoped synthetic seed collision guard & manifest cleanup
DO $$
DECLARE
  v_run_id TEXT := 'pg16guard';
  v_ns TEXT := 'd5a1b2c3';
  v_exam_id UUID := 'd5a1b2c3-0000-4000-a001-000000000001';
  v_exam_slug TEXT := 'load-pg16guard-aissee';
  v_paper_id UUID := 'd5a1b2c3-0000-4000-a000-000000000101';
  v_guard_id UUID := 'd5a1b2c3-0000-4000-8100-000000000001';
  v_stu_id UUID := 'd5a1b2c3-0000-4000-8000-000000000001';
  v_username TEXT := 'load_s_pg16guard_0001';
  v_collision_code TEXT;
  v_remaining_exam INT;
  v_remaining_cred INT;
BEGIN
  BEGIN
    SET LOCAL ROLE service_role;

    -- 1. Preflight check + clean insert succeeds when namespace is empty
    IF EXISTS (SELECT 1 FROM public.exams WHERE id = v_exam_id OR slug = v_exam_slug)
       OR EXISTS (SELECT 1 FROM public.test_papers WHERE id = v_paper_id)
       OR EXISTS (SELECT 1 FROM public.profiles WHERE id IN (v_guard_id, v_stu_id))
       OR EXISTS (SELECT 1 FROM public.student_credentials WHERE student_user_id = v_stu_id OR LOWER(username) = v_username) THEN
      RAISE EXCEPTION 'Refusing load seed: unexpected pre-existing rows before clean test' USING ERRCODE = 'P0409';
    END IF;

    INSERT INTO public.exams (id, slug, name, target_classes)
    VALUES (v_exam_id, v_exam_slug, 'AISSEE Load (pg16guard)', ARRAY[6,9]);

    INSERT INTO public.test_papers (id, exam_id, title, year, target_class, duration_minutes, total_marks, sections, is_published, is_student_visible, paper_origin)
    VALUES (v_paper_id, v_exam_id, 'Synthetic Load pg16guard', 2025, 6, 150, 150, ARRAY['Mathematics'], true, true, 'CURATED_CUSTOM');

    INSERT INTO public.profiles (id, account_type, auth_provider, external_subject_id, display_name, target_class, account_status)
    VALUES
      (v_guard_id, 'guardian', 'supabase_auth', 'load-guard-pg16', 'Load Guardian', NULL, 'active'),
      (v_stu_id, 'student', 'local_pin', NULL, 'Load Student 0001', 6, 'active');

    INSERT INTO public.user_roles (user_id, role)
    VALUES (v_guard_id, 'guardian'), (v_stu_id, 'student');

    INSERT INTO public.guardian_student_links (guardian_user_id, student_user_id, relationship_label, status)
    VALUES (v_guard_id, v_stu_id, 'parent', 'active');

    INSERT INTO public.consent_records (student_user_id, guardian_user_id, consent_version, verification_method, legal_assurance_level, consent_status, granted_at)
    VALUES (v_stu_id, v_guard_id, 'dpdp-load-v1', 'statutory_dpdp_verified', 'statutory_dpdp_verified', 'granted', now());

    INSERT INTO public.student_credentials (student_user_id, username, pin_hash, pin_updated_at, pin_reset_required, failed_pin_attempts)
    VALUES (v_stu_id, v_username, '$argon2id$v=19$m=19456,t=2,p=1$SYNTHETIC_LOAD_HASH_PLACEHOLDER', now(), false, 0);

    -- 2. Re-running seed preflight against pre-existing namespace MUST fail closed with P0409
    BEGIN
      IF EXISTS (SELECT 1 FROM public.exams WHERE id = v_exam_id OR slug = v_exam_slug)
         OR EXISTS (SELECT 1 FROM public.test_papers WHERE id = v_paper_id)
         OR EXISTS (SELECT 1 FROM public.profiles WHERE id IN (v_guard_id, v_stu_id))
         OR EXISTS (SELECT 1 FROM public.student_credentials WHERE student_user_id = v_stu_id OR LOWER(username) = v_username) THEN
        RAISE EXCEPTION 'Refusing load seed: pre-existing rows found for run % (namespace %)', v_run_id, v_ns USING ERRCODE = 'P0409';
      END IF;
      RAISE EXCEPTION 'Expected pre-existing namespace preflight to abort with P0409';
    EXCEPTION
      WHEN SQLSTATE 'P0409' THEN
        v_collision_code := SQLSTATE;
    END;

    IF v_collision_code IS DISTINCT FROM 'P0409' THEN
      RAISE EXCEPTION 'Expected collision preflight SQLSTATE P0409, got %', v_collision_code;
    END IF;

    -- 3. Ownership-verified manifest cleanup removes run rows cleanly
    IF EXISTS (
      SELECT 1 FROM public.student_credentials sc
      WHERE sc.student_user_id IN (v_stu_id)
        AND sc.username NOT LIKE 'load_s_pg16guard_%'
    ) THEN
      RAISE EXCEPTION 'Refusing teardown: ownership mismatch';
    END IF;

    DELETE FROM public.student_credentials WHERE student_user_id IN (v_stu_id) AND username LIKE 'load_s_pg16guard_%';
    DELETE FROM public.consent_records WHERE student_user_id IN (v_stu_id);
    DELETE FROM public.guardian_student_links WHERE student_user_id IN (v_stu_id);
    DELETE FROM public.user_roles WHERE user_id IN (v_stu_id, v_guard_id);
    DELETE FROM public.profiles WHERE id IN (v_stu_id, v_guard_id);
    DELETE FROM public.test_papers WHERE id = v_paper_id AND exam_id = v_exam_id;
    DELETE FROM public.exams WHERE id = v_exam_id AND slug = v_exam_slug;

    SELECT COUNT(*)::INT INTO v_remaining_exam FROM public.exams WHERE id = v_exam_id;
    SELECT COUNT(*)::INT INTO v_remaining_cred FROM public.student_credentials WHERE student_user_id = v_stu_id;
    IF v_remaining_exam <> 0 OR v_remaining_cred <> 0 THEN
      RAISE EXCEPTION 'Expected clean manifest teardown, got exam=%, cred=%', v_remaining_exam, v_remaining_cred;
    END IF;

    RAISE EXCEPTION 'test_load_seed_collision_guard fixture rollback' USING ERRCODE = 'P0999';
  EXCEPTION
    WHEN SQLSTATE 'P0999' THEN
      RESET ROLE;
  END;
END $$;
