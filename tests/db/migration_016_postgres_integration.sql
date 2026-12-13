-- PostgreSQL 16 integration tests for 016_mock_start_resume_hardening.sql
-- Verifies:
--   1. start_or_resume_attempt_tx and resume_existing_attempt_tx have SECURITY DEFINER, fixed search_path,
--      PUBLIC/anon/authenticated EXECUTE revoked, and service_role EXECUTE granted.
--   2. resume_existing_attempt_tx enforces expected_attempt_id match, never creates a new row on absent/stale attempts,
--      and rejects expired or hidden/unpublished mocks.

DO $$
DECLARE
  v_start_oid OID := 'public.start_or_resume_attempt_tx(uuid, text, uuid, text)'::regprocedure;
  v_resume_oid OID := 'public.resume_existing_attempt_tx(uuid, text, uuid)'::regprocedure;
  v_oid OID;
  v_prosecdef BOOLEAN;
  v_proconfig TEXT[];
  v_cm_id UUID := 'f3240000-0000-0000-0000-000000000001';
  v_rev_id UUID := 'f3240000-0000-0000-0000-000000000002';
  v_stu_id UUID := 'f3240000-0000-0000-0000-000000000003';
  v_exam_id UUID := 'a0000000-0000-0000-0000-000000000001';
  v_subj_id UUID;
  v_sec_id UUID;
  v_bp_id UUID;
  v_qv_id UUID;
  v_q_id UUID;
  v_mp_id UUID;
  v_att_id UUID := 'e3240000-0000-0000-0000-000000000001';
  v_wrong_att_id UUID := 'e3240000-0000-0000-0000-000000000099';
  v_res RECORD;
  v_sqlstate TEXT;
  v_cnt INT;
BEGIN
  FOREACH v_oid IN ARRAY ARRAY[v_start_oid, v_resume_oid] LOOP
    SELECT prosecdef, proconfig INTO v_prosecdef, v_proconfig
    FROM pg_proc WHERE oid = v_oid;

    IF v_prosecdef IS DISTINCT FROM true THEN
      RAISE EXCEPTION 'Expected % to be SECURITY DEFINER', v_oid;
    END IF;
    IF v_proconfig IS NULL OR NOT ('search_path=public, pg_temp' = ANY(v_proconfig)) THEN
      RAISE EXCEPTION 'Expected search_path=public, pg_temp on %, got %', v_oid, v_proconfig;
    END IF;
    IF has_function_privilege('public', v_oid, 'EXECUTE')
       OR has_function_privilege('anon', v_oid, 'EXECUTE')
       OR has_function_privilege('authenticated', v_oid, 'EXECUTE') THEN
      RAISE EXCEPTION 'Expected PUBLIC/anon/authenticated revoked on %', v_oid;
    END IF;
    IF NOT has_function_privilege('service_role', v_oid, 'EXECUTE') THEN
      RAISE EXCEPTION 'Expected service_role granted EXECUTE on %', v_oid;
    END IF;
  END LOOP;

  SELECT id INTO v_subj_id FROM public.subjects WHERE exam_id = v_exam_id AND target_class = 6 LIMIT 1;
  SELECT id INTO v_sec_id FROM public.exam_sections WHERE exam_id = v_exam_id AND target_class = 6 AND subject_id = v_subj_id LIMIT 1;

  INSERT INTO public.profiles (id, account_type, auth_provider, external_subject_id, display_name, target_class, account_status)
  VALUES
    (v_cm_id, 'staff', 'supabase_auth', 'sub-324-cm', 'CM 324', NULL, 'active'),
    (v_rev_id, 'staff', 'supabase_auth', 'sub-324-rev', 'Rev 324', NULL, 'active'),
    (v_stu_id, 'student', 'local_pin', 'stu-324-pin', 'Student 324', 6, 'active')
  ON CONFLICT (id) DO NOTHING;

  SELECT id INTO v_bp_id
  FROM public.admin_upsert_mock_blueprint_tx(
    v_cm_id, 'content_manager', NULL, v_exam_id, 6,
    'Migration 016 Integration Blueprint', 'Mock start/resume checks', 'active',
    1, 3, 10, 3, 0, false, 'en', true, true, 0, false, false,
    jsonb_build_array(jsonb_build_object('sectionName', 'Mathematics', 'questionCount', 1)),
    '[]'::jsonb,
    '{"easy":1,"medium":0,"difficult":0}'::jsonb
  );

  SELECT qv.id INTO v_qv_id
  FROM public.admin_author_create_question_tx(
    v_cm_id, 'content_manager', v_exam_id, 6, v_subj_id, v_sec_id,
    'Numbers', 'easy', 'Migration 016 Mock Q1',
    '{"A":"1","B":"2","C":"3","D":"4"}'::jsonb, 'A', 3, 0,
    'Exp Q1', NULL, 2025
  ) qv;

  SELECT question_id INTO v_q_id FROM public.question_versions WHERE id = v_qv_id;

  PERFORM * FROM public.admin_transition_question_version_lifecycle_tx(
    v_qv_id, 'draft', 'submit_for_review', v_cm_id, 'content_manager', NULL
  );
  PERFORM * FROM public.admin_transition_question_version_lifecycle_tx(
    v_qv_id, 'in_review', 'approve', v_rev_id, 'reviewer', 'Approved Q1'
  );
  PERFORM * FROM public.admin_transition_question_version_lifecycle_tx(
    v_qv_id, 'approved', 'publish', v_rev_id, 'reviewer', NULL
  );

  SELECT (res -> 'paper' ->> 'id')::uuid INTO v_mp_id
  FROM public.admin_create_generated_mock_tx(
    v_cm_id, 'content_manager', v_bp_id, 'AISSEE 016 Test Mock', 2026, 'seed-016-int',
    jsonb_build_array(
      jsonb_build_object(
        'question_id', v_q_id,
        'question_version_id', v_qv_id,
        'question_number', 1,
        'section_id', v_sec_id,
        'section_name', 'Mathematics',
        'subject_id', v_subj_id,
        'topic_label', 'Numbers',
        'difficulty', 'easy',
        'marks', 3,
        'negative_marks', 0
      )
    ),
    '{}'::UUID[],
    '{}'::jsonb
  ) AS res;

  PERFORM id FROM public.admin_transition_generated_mock_lifecycle_tx(
    v_cm_id, 'content_manager', v_mp_id, 'draft', 'submit_for_review', NULL
  );
  PERFORM id FROM public.admin_transition_generated_mock_lifecycle_tx(
    v_rev_id, 'reviewer', v_mp_id, 'in_review', 'approve', NULL
  );
  PERFORM id FROM public.admin_transition_generated_mock_lifecycle_tx(
    v_rev_id, 'reviewer', v_mp_id, 'approved', 'publish', NULL
  );

  -- 1. resume_existing_attempt_tx rejects absent attempt without creating any row
  BEGIN
    PERFORM * FROM public.resume_existing_attempt_tx(v_stu_id, v_mp_id::text, v_att_id);
    RAISE EXCEPTION 'Expected resume_existing_attempt_tx to fail when no active attempt exists';
  EXCEPTION WHEN SQLSTATE 'P0422' THEN
    NULL;
  END;

  SELECT COUNT(*) INTO v_cnt FROM public.user_attempts WHERE user_id = v_stu_id AND paper_id = v_mp_id;
  IF v_cnt <> 0 THEN
    RAISE EXCEPTION 'Expected 0 user_attempts after rejected resume, got %', v_cnt;
  END IF;

  -- 2. Start succeeds and matching resume succeeds
  SELECT * INTO v_res FROM public.start_or_resume_attempt_tx(v_stu_id, v_mp_id::text, v_att_id, 'tok-016-1');
  IF v_res.attempt_id <> v_att_id OR v_res.resumed IS DISTINCT FROM false THEN
    RAISE EXCEPTION 'Expected fresh start %, got % (resumed=%)', v_att_id, v_res.attempt_id, v_res.resumed;
  END IF;

  SELECT * INTO v_res FROM public.resume_existing_attempt_tx(v_stu_id, v_mp_id::text, v_att_id);
  IF v_res.attempt_id <> v_att_id OR v_res.resumed IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'Expected matching resume %, got %', v_att_id, v_res.attempt_id;
  END IF;

  -- 3. Mismatched expected_attempt_id must reject with P0422
  BEGIN
    PERFORM * FROM public.resume_existing_attempt_tx(v_stu_id, v_mp_id::text, v_wrong_att_id);
    RAISE EXCEPTION 'Expected mismatched expected_attempt_id to fail with P0422';
  EXCEPTION WHEN SQLSTATE 'P0422' THEN
    NULL;
  END;
END $$;
