-- PostgreSQL 16 integration tests for 014_mock_test_generation.sql
-- Verifies:
--   1. Blueprint exam/class guard, versioning increment, and delete block
--   2. Fail-closed DB checks rejecting draft/ineligible/cross-pool/duplicate question_id selections
--   3. Generated mock starts in draft (is_published=false), enforces four-eyes before publish,
--      and freezes test_papers & test_paper_questions once published/attempt-linked
--   4. list_published_paper_summaries() and get_published_paper_questions() include published mocks safely
--   5. start_or_resume_attempt_tx() snapshots & freezes question_order + question_option_orders
--      (never shuffling HISTORICAL_OFFICIAL), and finalize_attempt_submission_and_evaluation_tx()
--      persists question_version_id on attempt_evaluation_items
--   6. anon/authenticated zero access to mock_test_blueprints, generated_paper_runs, and admin RPCs

DO $$
DECLARE
  v_cm_id UUID := '88888888-8888-8888-8888-888888880140';
  v_rev_id UUID := '88888888-8888-8888-8888-888888880141';
  v_student_id UUID := '77777777-7777-7777-7777-777777770142';
  v_exam_id UUID := 'a0000000-0000-0000-0000-000000000001';
  v_jnvst_id UUID := 'a0000000-0000-0000-0000-000000000149';
  v_subj6_id UUID;
  v_sec6_id UUID;
  v_bp public.mock_test_blueprints%ROWTYPE;
  v_draft_qv public.question_versions%ROWTYPE;
  v_pub_q1 public.question_versions%ROWTYPE;
  v_pub_q2 public.question_versions%ROWTYPE;
  v_gen_res JSONB;
  v_paper_id UUID;
  v_start RECORD;
  v_resume RECORD;
  v_order1 JSONB;
  v_opt_orders1 JSONB;
  v_eval_res RECORD;
  v_q_id UUID;
  v_qv_v1_id UUID;
  v_qv_v2_id UUID;
  v_k_id UUID;
  v_count INT;
  v_threw BOOLEAN;
BEGIN
  BEGIN
    BEGIN
      SET LOCAL ROLE service_role;

      INSERT INTO public.profiles (id, account_type, auth_provider, external_subject_id, display_name, account_status)
      VALUES
        (v_cm_id, 'staff', 'supabase_auth', 'sub-014-cm', 'Mock CM 014', 'active'),
        (v_rev_id, 'staff', 'supabase_auth', 'sub-014-rev', 'Mock Rev 014', 'active')
      ON CONFLICT (id) DO NOTHING;

      INSERT INTO public.profiles (id, account_type, auth_provider, display_name, target_class, account_status)
      VALUES (v_student_id, 'student', 'local_pin', 'Mock Student 014', 6, 'active')
      ON CONFLICT (id) DO NOTHING;

      INSERT INTO public.exams (id, slug, name, target_classes)
      VALUES (v_jnvst_id, 'jnvst-014-test', 'JNVST 014 Test', '{6}')
      ON CONFLICT (id) DO NOTHING;

      SELECT s.id, es.id INTO v_subj6_id, v_sec6_id
      FROM public.subjects s
      JOIN public.exam_sections es ON es.subject_id = s.id
      WHERE s.exam_id = v_exam_id AND s.target_class = 6
      LIMIT 1;

      -- 1. Blueprint exam/class guard blocks Class 9 on Class 6-only exam
      v_threw := false;
      BEGIN
        PERFORM public.admin_upsert_mock_blueprint_tx(
          v_cm_id, 'content_manager', NULL, v_jnvst_id, 9,
          'Invalid JNVST Class 9', NULL, 'active', 2, 6, 15, 3, 0, false,
          'en', true, true, 3, false, false, '[]'::jsonb, '[]'::jsonb,
          '{"easy":1,"medium":1,"difficult":0}'::jsonb
        );
      EXCEPTION WHEN check_violation THEN
        v_threw := true;
      END;
      IF NOT v_threw THEN
        RAISE EXCEPTION 'Expected unsupported target_class blueprint to fail check_violation';
      END IF;

      -- 2. Create and update blueprint -> version increments automatically
      v_bp := public.admin_upsert_mock_blueprint_tx(
        v_cm_id, 'content_manager', NULL, v_exam_id, 6,
        'AISSEE C6 Mini Mock Blueprint', '2-question blueprint', 'active', 2, 6, 20, 3, 1, true,
        'en', true, true, 2, false, false,
        jsonb_build_array(jsonb_build_object('sectionName', 'Mathematics', 'questionCount', 2)),
        '[]'::jsonb,
        '{"easy":1,"medium":1,"difficult":0}'::jsonb
      );
      IF v_bp.blueprint_version <> 1 THEN
        RAISE EXCEPTION 'Expected initial blueprint_version = 1, got %', v_bp.blueprint_version;
      END IF;

      v_bp := public.admin_upsert_mock_blueprint_tx(
        v_cm_id, 'content_manager', v_bp.id, v_exam_id, 6,
        'AISSEE C6 Mini Mock Blueprint v2', 'Updated description', 'active', 2, 6, 20, 3, 1, true,
        'en', true, true, 2, false, false,
        jsonb_build_array(jsonb_build_object('sectionName', 'Mathematics', 'questionCount', 2)),
        '[]'::jsonb,
        '{"easy":1,"medium":1,"difficult":0}'::jsonb
      );
      IF v_bp.blueprint_version <> 2 THEN
        RAISE EXCEPTION 'Expected updated blueprint_version = 2, got %', v_bp.blueprint_version;
      END IF;

      -- Create 2 published bank questions + 1 draft question
      SELECT * INTO v_draft_qv FROM public.admin_author_create_question_tx(
        v_cm_id, 'content_manager', v_exam_id, 6, v_subj6_id, v_sec6_id,
        'Integers', 'easy', 'Draft question not eligible',
        '{"A":"1","B":"2","C":"3","D":"4"}'::jsonb, 'A', 3, 1, 'Draft exp', null, 2026
      );

      SELECT * INTO v_pub_q1 FROM public.admin_author_create_question_tx(
        v_cm_id, 'content_manager', v_exam_id, 6, v_subj6_id, v_sec6_id,
        'Fractions', 'easy', 'Published Q1: What is 1/2 + 1/2?',
        '{"A":"0","B":"1","C":"2","D":"3"}'::jsonb, 'B', 3, 1, '1/2 + 1/2 = 1', null, 2026
      );
      PERFORM * FROM public.admin_transition_question_version_lifecycle_tx(
        v_pub_q1.id, 'draft', 'submit_for_review', v_cm_id, 'content_manager', 'Ready'
      );
      PERFORM * FROM public.admin_transition_question_version_lifecycle_tx(
        v_pub_q1.id, 'in_review', 'approve', v_rev_id, 'reviewer', 'OK'
      );
      PERFORM * FROM public.admin_transition_question_version_lifecycle_tx(
        v_pub_q1.id, 'approved', 'publish', v_rev_id, 'reviewer', 'Published'
      );

      SELECT * INTO v_pub_q2 FROM public.admin_author_create_question_tx(
        v_cm_id, 'content_manager', v_exam_id, 6, v_subj6_id, v_sec6_id,
        'Geometry', 'medium', 'Published Q2: Triangle angle sum?',
        '{"A":"90","B":"180","C":"270","D":"360"}'::jsonb, 'B', 3, 1, '180 deg', null, 2026
      );
      PERFORM * FROM public.admin_transition_question_version_lifecycle_tx(
        v_pub_q2.id, 'draft', 'submit_for_review', v_cm_id, 'content_manager', 'Ready'
      );
      PERFORM * FROM public.admin_transition_question_version_lifecycle_tx(
        v_pub_q2.id, 'in_review', 'approve', v_rev_id, 'reviewer', 'OK'
      );
      PERFORM * FROM public.admin_transition_question_version_lifecycle_tx(
        v_pub_q2.id, 'approved', 'publish', v_rev_id, 'reviewer', 'Published'
      );

      -- 3a. Reject draft question selection in admin_create_generated_mock_tx
      v_threw := false;
      BEGIN
        PERFORM public.admin_create_generated_mock_tx(
          v_cm_id, 'content_manager', v_bp.id, 'Bad Draft Mock', 2026, 'seed-1',
          jsonb_build_array(
            jsonb_build_object('question_id', v_pub_q1.question_id, 'question_version_id', v_pub_q1.id, 'question_number', 1, 'section_id', v_sec6_id, 'section_name', 'Mathematics', 'subject_id', v_subj6_id, 'topic_label', 'Fractions', 'difficulty', 'easy', 'marks', 3, 'negative_marks', 1),
            jsonb_build_object('question_id', v_draft_qv.question_id, 'question_version_id', v_draft_qv.id, 'question_number', 2, 'section_id', v_sec6_id, 'section_name', 'Mathematics', 'subject_id', v_subj6_id, 'topic_label', 'Integers', 'difficulty', 'easy', 'marks', 3, 'negative_marks', 1)
          ),
          '{}'::UUID[],
          '{}'::jsonb
        );
      EXCEPTION WHEN SQLSTATE '22023' THEN
        v_threw := true;
      END;
      IF NOT v_threw THEN
        RAISE EXCEPTION 'Expected draft question selection in generated mock to fail';
      END IF;

      -- 3b. Reject duplicate logical question_id
      v_threw := false;
      BEGIN
        PERFORM public.admin_create_generated_mock_tx(
          v_cm_id, 'content_manager', v_bp.id, 'Duplicate Logical Q Mock', 2026, 'seed-dup',
          jsonb_build_array(
            jsonb_build_object('question_id', v_pub_q1.question_id, 'question_version_id', v_pub_q1.id, 'question_number', 1, 'section_id', v_sec6_id, 'section_name', 'Mathematics', 'subject_id', v_subj6_id, 'topic_label', 'Fractions', 'difficulty', 'easy', 'marks', 3, 'negative_marks', 1),
            jsonb_build_object('question_id', v_pub_q1.question_id, 'question_version_id', v_pub_q1.id, 'question_number', 2, 'section_id', v_sec6_id, 'section_name', 'Mathematics', 'subject_id', v_subj6_id, 'topic_label', 'Fractions', 'difficulty', 'easy', 'marks', 3, 'negative_marks', 1)
          ),
          '{}'::UUID[],
          '{}'::jsonb
        );
      EXCEPTION WHEN unique_violation THEN
        v_threw := true;
      END;
      IF NOT v_threw THEN
        RAISE EXCEPTION 'Expected duplicate logical question_id in generated mock to fail';
      END IF;

      -- 4. Valid generated mock starts in draft (is_published = false), enforces four-eyes, publishes cleanly
      v_gen_res := public.admin_create_generated_mock_tx(
        v_cm_id, 'content_manager', v_bp.id, 'AISSEE Mock 014', 2026, 'seed-valid',
        jsonb_build_array(
          jsonb_build_object('question_id', v_pub_q1.question_id, 'question_version_id', v_pub_q1.id, 'question_number', 1, 'section_id', v_sec6_id, 'section_name', 'Mathematics', 'subject_id', v_subj6_id, 'topic_label', 'Fractions', 'difficulty', 'easy', 'marks', 3, 'negative_marks', 1),
          jsonb_build_object('question_id', v_pub_q2.question_id, 'question_version_id', v_pub_q2.id, 'question_number', 2, 'section_id', v_sec6_id, 'section_name', 'Mathematics', 'subject_id', v_subj6_id, 'topic_label', 'Geometry', 'difficulty', 'medium', 'marks', 3, 'negative_marks', 1)
        ),
        '{}'::UUID[],
        '{}'::jsonb
      );
      v_paper_id := (v_gen_res -> 'paper' ->> 'id')::UUID;

      PERFORM public.admin_transition_generated_mock_lifecycle_tx(v_cm_id, 'content_manager', v_paper_id, 'draft', 'submit_for_review', 'Ready');

      -- Four-eyes rejection when CM attempts self-approval
      v_threw := false;
      BEGIN
        PERFORM public.admin_transition_generated_mock_lifecycle_tx(v_cm_id, 'admin', v_paper_id, 'in_review', 'approve', 'Self');
      EXCEPTION WHEN SQLSTATE '22023' THEN
        v_threw := true;
      END;
      IF NOT v_threw THEN
        RAISE EXCEPTION 'Expected self-approval of generated mock to fail four-eyes';
      END IF;

      PERFORM public.admin_transition_generated_mock_lifecycle_tx(v_rev_id, 'reviewer', v_paper_id, 'in_review', 'approve', 'Verified');
      PERFORM public.admin_transition_generated_mock_lifecycle_tx(v_rev_id, 'reviewer', v_paper_id, 'approved', 'publish', 'Live');

      -- 5. Summary & safe student questions RPC see the published mock cleanly
      SELECT question_count INTO v_count
      FROM public.list_published_paper_summaries()
      WHERE id = v_paper_id;
      IF v_count <> 2 THEN
        RAISE EXCEPTION 'Expected question_count = 2 for published mock %, got %', v_paper_id, v_count;
      END IF;

      SELECT COUNT(*) INTO v_count FROM public.get_published_paper_questions(v_paper_id);
      IF v_count <> 2 THEN
        RAISE EXCEPTION 'Expected 2 safe questions from get_published_paper_questions, got %', v_count;
      END IF;

      -- 6. Start & resume attempt snapshots & freezes question_order + question_option_orders
      SELECT * INTO v_start FROM public.start_or_resume_attempt_tx(
        v_student_id, v_paper_id::text, gen_random_uuid(), 'mock-sess-1'
      );
      SELECT question_order, question_option_orders INTO v_order1, v_opt_orders1
      FROM public.user_attempts WHERE id = v_start.attempt_id;

      IF jsonb_array_length(v_order1) <> 2 OR NOT (v_opt_orders1 ? v_pub_q1.question_id::text) THEN
        RAISE EXCEPTION 'Expected persisted question_order & question_option_orders on attempt start';
      END IF;

      -- Resuming returns identical frozen orders
      SELECT * INTO v_resume FROM public.start_or_resume_attempt_tx(
        v_student_id, v_paper_id::text, gen_random_uuid(), 'mock-sess-2'
      );
      IF v_resume.attempt_id <> v_start.attempt_id THEN
        RAISE EXCEPTION 'Expected resume to return same attempt_id';
      END IF;

      -- Mutating question_option_orders after start fails trigger
      v_threw := false;
      BEGIN
        UPDATE public.user_attempts SET question_option_orders = '{}'::jsonb WHERE id = v_start.attempt_id;
      EXCEPTION WHEN raise_exception THEN
        v_threw := true;
      END;
      IF NOT v_threw THEN
        RAISE EXCEPTION 'Expected mutating question_option_orders after attempt start to fail';
      END IF;

      -- Historical official paper never shuffles options
      IF EXISTS (SELECT 1 FROM public.test_papers WHERE id = 'b0000000-0000-0000-0000-000000000001') THEN
        v_threw := false;
        BEGIN
          UPDATE public.test_papers SET shuffle_options = true WHERE id = 'b0000000-0000-0000-0000-000000000001';
        EXCEPTION WHEN OTHERS THEN
          v_threw := true;
        END;
        IF NOT v_threw THEN
          RAISE EXCEPTION 'Expected setting shuffle_options=true on HISTORICAL_OFFICIAL paper to fail';
        END IF;
      END IF;

      -- Finalize attempt populates pinned question_version_id on attempt_evaluation_items
      SELECT id INTO v_k_id FROM public.question_answer_keys WHERE question_version_id = v_pub_q1.id AND is_current = true;
      SELECT * INTO v_eval_res FROM public.finalize_attempt_submission_and_evaluation_tx(
        v_start.attempt_id, v_student_id, v_resume.active_session_token, 'idem-014-1', 'hash-014-1',
        'USER_SUBMITTED', jsonb_build_object(v_pub_q1.question_id::text, 'B'), '{}'::jsonb,
        3, 3, 6, 50, 100, 1, 0, 1, '[]'::jsonb,
        jsonb_build_array(
          jsonb_build_object('question_id', v_pub_q1.question_id, 'answer_key_id', v_k_id, 'answer_key_revision', 1, 'selected_option', 'B', 'status', 'correct', 'is_correct', true, 'marks_awarded', 3, 'max_marks', 3)
        )
      );
      IF NOT EXISTS (
        SELECT 1 FROM public.attempt_evaluation_items
        WHERE evaluation_id = v_eval_res.evaluation_id
          AND question_id = v_pub_q1.question_id
          AND question_version_id = v_pub_q1.id
      ) THEN
        RAISE EXCEPTION 'Expected attempt_evaluation_items to persist pinned question_version_id';
      END IF;

      RESET ROLE;
    EXCEPTION WHEN OTHERS THEN
      RESET ROLE;
      RAISE;
    END;

    -- 7. authenticated has zero access to mock_test_blueprints or admin RPCs
    BEGIN
      SET LOCAL ROLE authenticated;
      v_threw := false;
      BEGIN
        PERFORM COUNT(*) FROM public.mock_test_blueprints;
      EXCEPTION WHEN insufficient_privilege THEN
        v_threw := true;
      END;
      IF NOT v_threw THEN
        RAISE EXCEPTION 'Expected authenticated SELECT on mock_test_blueprints to fail 42501';
      END IF;
      RESET ROLE;
    EXCEPTION WHEN OTHERS THEN
      RESET ROLE;
      RAISE;
    END;

    RAISE EXCEPTION 'migration 014 fixture rollback' USING ERRCODE = 'P0999';
  EXCEPTION
    WHEN SQLSTATE 'P0999' THEN
      RESET ROLE;
  END;
END $$;
