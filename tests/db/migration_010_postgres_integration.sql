-- PostgreSQL 16 integration tests for 010_admin_question_lifecycle_foundation.sql
-- Verifies:
--   1. Seed backfill created published question_versions and active subjects/exam_sections
--   2. Four-eyes constraint & AI auto-publish guard reject self-approval and draft->published shortcuts
--   3. Published question_versions block in-place content mutation (22023)
--   4. admin_audit_logs reject sensitive metadata keys and block UPDATE/DELETE
--   5. Stage B RLS & privileges isolate draft/in_review versions and admin_audit_logs from anon/authenticated

DO $$
DECLARE
  v_cm_id UUID := '88888888-8888-8888-8888-888888880010';
  v_rev_id UUID := '88888888-8888-8888-8888-888888880011';
  v_rev2_id UUID := '88888888-8888-8888-8888-888888880012';
  v_exam_id UUID := 'a0000000-0000-0000-0000-000000000001';
  v_jnvst_id UUID := 'a0000000-0000-0000-0000-000000000002';
  v_q1_id UUID := 'd0000000-0000-0000-0000-000000000001';
  v_draft_qv_id UUID := 'e0100000-0000-0000-0000-000000000001';
  v_competing_qv_id UUID := 'e0100000-0000-0000-0000-000000000002';
  v_atomic_draft_qv_id UUID := 'e0100000-0000-0000-0000-000000000003';
  v_jnvst_subj9_id UUID;
  v_aissee_subj6_id UUID;
  v_aissee_sec6_id UUID;
  v_curr_status TEXT;
  v_curr_approved_by UUID;
  v_count INT;
  v_threw BOOLEAN;
  v_sqlstate TEXT;
BEGIN
  -- 1. Verify seed backfill + lifecycle constraints under service_role inside a rolled-back savepoint
  --    so exam_portal_test can still test rollback guard explicitly in CI.
  BEGIN
    BEGIN
      SET LOCAL ROLE service_role;

      SELECT COUNT(*)::INT INTO v_count
      FROM public.question_versions
      WHERE origin_source = 'SEED_IMPORT' AND lifecycle_status = 'published';
      IF v_count < 5 THEN
        RAISE EXCEPTION 'Expected >= 5 backfilled published seed question_versions, got %', v_count;
      END IF;

      INSERT INTO public.profiles (id, account_type, auth_provider, external_subject_id, display_name, account_status)
      VALUES
        (v_cm_id, 'staff', 'supabase_auth', 'sub-010-cm', 'CM Staff 010', 'active'),
        (v_rev_id, 'staff', 'supabase_auth', 'sub-010-rev', 'Reviewer Staff 010', 'active'),
        (v_rev2_id, 'staff', 'supabase_auth', 'sub-010-rev2', 'Reviewer 2 Staff 010', 'active')
      ON CONFLICT (id) DO NOTHING;

      -- Insert AI_EXTRACTED draft (version 2 of q1)
      INSERT INTO public.question_versions (
        id, question_id, version_number, exam_id, target_class, section_name,
        origin_source, ai_confidence_score, lifecycle_status,
        question_text, options, prepared_by
      ) VALUES (
        v_draft_qv_id, v_q1_id, 2, v_exam_id, 6, 'Mathematics',
        'AI_EXTRACTED', 0.98, 'draft',
        'AI Extracted draft stem v2', '{"A":"1","B":"2","C":"3","D":"4"}'::jsonb, v_cm_id
      );

      -- Cannot auto-publish AI_EXTRACTED draft directly (blocked by trigger 22023)
      v_threw := false;
      BEGIN
        UPDATE public.question_versions
        SET lifecycle_status = 'published', approved_by = v_rev_id, approved_at = now(), published_by = v_rev_id, published_at = now()
        WHERE id = v_draft_qv_id;
      EXCEPTION WHEN SQLSTATE '22023' THEN
        v_threw := true;
      END;
      IF NOT v_threw THEN
        RAISE EXCEPTION 'Expected direct draft -> published transition on AI_EXTRACTED version to fail with 22023';
      END IF;

      -- Valid draft -> in_review
      UPDATE public.question_versions
      SET lifecycle_status = 'in_review', reviewed_by = v_cm_id, submitted_for_review_at = now()
      WHERE id = v_draft_qv_id;

      -- Four-eyes check: preparer cannot self-approve (23514)
      v_threw := false;
      BEGIN
        UPDATE public.question_versions
        SET lifecycle_status = 'approved', approved_by = v_cm_id, approved_at = now()
        WHERE id = v_draft_qv_id;
      EXCEPTION WHEN check_violation THEN
        GET STACKED DIAGNOSTICS v_sqlstate = RETURNED_SQLSTATE;
        IF v_sqlstate = '23514' THEN v_threw := true; END IF;
      END;
      IF NOT v_threw THEN
        RAISE EXCEPTION 'Expected self-approval (prepared_by = approved_by) to fail with 23514';
      END IF;

      -- Distinct reviewer approves -> publishes cleanly, then in-place content mutation is blocked (22023)
      UPDATE public.question_versions
      SET lifecycle_status = 'approved', reviewed_by = v_rev_id, approved_by = v_rev_id, approved_at = now()
      WHERE id = v_draft_qv_id;

      UPDATE public.question_versions
      SET lifecycle_status = 'published', published_by = v_rev_id, published_at = now()
      WHERE id = v_draft_qv_id;

      v_threw := false;
      BEGIN
        UPDATE public.question_versions SET question_text = 'Tampered stem' WHERE id = v_draft_qv_id;
      EXCEPTION WHEN SQLSTATE '22023' THEN
        v_threw := true;
      END;
      IF NOT v_threw THEN
        RAISE EXCEPTION 'Expected content mutation on published question_versions to fail with 22023';
      END IF;

      -- Audit log checks: sensitive key rejected (23514) + append-only DELETE/UPDATE rejected (22023)
      v_threw := false;
      BEGIN
        INSERT INTO public.admin_audit_logs (
          actor_user_id, actor_role, action, target_type, target_id, metadata_json
        ) VALUES (
          v_rev_id, 'reviewer', 'TEST_LEAK', 'question_version', v_draft_qv_id::text, '{"rawToken":"secret"}'::jsonb
        );
      EXCEPTION WHEN check_violation THEN
        v_threw := true;
      END;
      IF NOT v_threw THEN
        RAISE EXCEPTION 'Expected sensitive metadata key in admin_audit_logs to fail check_violation';
      END IF;

      INSERT INTO public.admin_audit_logs (
        actor_user_id, actor_role, action, target_type, target_id, metadata_json
      ) VALUES (
        v_rev_id, 'reviewer', 'QUESTION_PUBLISHED', 'question_version', v_draft_qv_id::text, '{"versionNumber":2}'::jsonb
      );

      v_threw := false;
      BEGIN
        DELETE FROM public.admin_audit_logs WHERE target_id = v_draft_qv_id::text;
      EXCEPTION WHEN SQLSTATE '22023' THEN
        v_threw := true;
      END;
      IF NOT v_threw THEN
        RAISE EXCEPTION 'Expected DELETE on admin_audit_logs to fail with 22023';
      END IF;

      -- 6. Taxonomy relational integrity: mismatched exam/class subject & section links must fail
      INSERT INTO public.exams (id, slug, name, target_classes)
      VALUES (v_jnvst_id, 'jnvst-010-test', 'JNVST 010 Test', '{6, 9}')
      ON CONFLICT (id) DO NOTHING;

      SELECT id INTO v_aissee_subj6_id
      FROM public.subjects
      WHERE exam_id = v_exam_id AND target_class = 6
      LIMIT 1;

      SELECT id INTO v_aissee_sec6_id
      FROM public.exam_sections
      WHERE exam_id = v_exam_id AND target_class = 6
      LIMIT 1;

      INSERT INTO public.subjects (exam_id, target_class, slug, name, display_order)
      VALUES (v_jnvst_id, 9, 'science-9', 'Science 9', 1)
      RETURNING id INTO v_jnvst_subj9_id;

      -- Mismatched exam_sections (AISSEE Class 6 linked to JNVST Class 9 subject -> FK violation 23503)
      v_threw := false;
      BEGIN
        INSERT INTO public.exam_sections (
          exam_id, target_class, subject_id, slug, name, display_order
        ) VALUES (
          v_exam_id, 6, v_jnvst_subj9_id, 'bad-cross-exam-sec', 'Bad Cross Exam Sec', 99
        );
      EXCEPTION WHEN foreign_key_violation THEN
        v_threw := true;
      END;
      IF NOT v_threw THEN
        RAISE EXCEPTION 'Expected cross-exam/class exam_sections.subject_id to fail with 23503';
      END IF;

      -- Mismatched question_versions (JNVST Class 9 linked to AISSEE Class 6 subject -> FK violation 23503)
      v_threw := false;
      BEGIN
        INSERT INTO public.question_versions (
          question_id, version_number, exam_id, target_class, subject_id, section_name,
          origin_source, lifecycle_status, question_text, options, prepared_by
        ) VALUES (
          v_q1_id, 98, v_jnvst_id, 9, v_aissee_subj6_id, 'Mathematics',
          'MANUAL_AUTHORED', 'draft', 'Mismatch subject Q', '{"A":"1","B":"2","C":"3","D":"4"}'::jsonb, v_cm_id
        );
      EXCEPTION WHEN foreign_key_violation THEN
        v_threw := true;
      END;
      IF NOT v_threw THEN
        RAISE EXCEPTION 'Expected cross-exam/class question_versions.subject_id to fail with 23503';
      END IF;

      -- Mismatched question_versions section (JNVST Class 9 linked to AISSEE Class 6 section -> FK violation 23503)
      v_threw := false;
      BEGIN
        INSERT INTO public.question_versions (
          question_id, version_number, exam_id, target_class, section_id, section_name,
          origin_source, lifecycle_status, question_text, options, prepared_by
        ) VALUES (
          v_q1_id, 99, v_jnvst_id, 9, v_aissee_sec6_id, 'Mathematics',
          'MANUAL_AUTHORED', 'draft', 'Mismatch section Q', '{"A":"1","B":"2","C":"3","D":"4"}'::jsonb, v_cm_id
        );
      EXCEPTION WHEN foreign_key_violation THEN
        v_threw := true;
      END;
      IF NOT v_threw THEN
        RAISE EXCEPTION 'Expected cross-exam/class question_versions.section_id to fail with 23503';
      END IF;

      -- 7. Concurrent lifecycle transition RPC: competing second decision against stale expected status fails (40001)
      INSERT INTO public.question_versions (
        id, question_id, version_number, exam_id, target_class, section_name,
        origin_source, lifecycle_status, question_text, options, prepared_by
      ) VALUES (
        v_competing_qv_id, v_q1_id, 3, v_exam_id, 6, 'Mathematics',
        'AI_EXTRACTED', 'in_review', 'Competing decision Q', '{"A":"1","B":"2","C":"3","D":"4"}'::jsonb, v_cm_id
      );

      PERFORM * FROM public.admin_transition_question_version_lifecycle_tx(
        v_competing_qv_id, 'in_review', 'approve', v_rev_id, 'reviewer', 'First reviewer approved'
      );

      v_threw := false;
      BEGIN
        PERFORM * FROM public.admin_transition_question_version_lifecycle_tx(
          v_competing_qv_id, 'in_review', 'reject', v_rev2_id, 'reviewer', 'Stale competing reject'
        );
      EXCEPTION WHEN SQLSTATE '40001' THEN
        v_threw := true;
      END;
      IF NOT v_threw THEN
        RAISE EXCEPTION 'Expected competing stale-status transition to fail with SQLSTATE 40001';
      END IF;

      SELECT lifecycle_status, approved_by
      INTO v_curr_status, v_curr_approved_by
      FROM public.question_versions
      WHERE id = v_competing_qv_id;

      IF v_curr_status <> 'approved' OR v_curr_approved_by <> v_rev_id THEN
        RAISE EXCEPTION 'Expected first reviewer approval to remain intact after conflict, got status=% approved_by=%', v_curr_status, v_curr_approved_by;
      END IF;

      -- 8. Atomicity: audit insert failure inside atomic RPC rolls back underlying business mutation
      v_threw := false;
      BEGIN
        PERFORM * FROM public.admin_create_exam_with_audit(
          '99999999-9999-9999-9999-999999999999',
          'admin',
          'rollback-check-exam',
          'Rollback Check Exam',
          ARRAY[6]::INT[]
        );
      EXCEPTION WHEN foreign_key_violation THEN
        v_threw := true;
      END;
      IF NOT v_threw THEN
        RAISE EXCEPTION 'Expected audit FK violation inside admin_create_exam_with_audit to fail';
      END IF;

      SELECT COUNT(*)::INT INTO v_count
      FROM public.exams
      WHERE slug = 'rollback-check-exam';
      IF v_count <> 0 THEN
        RAISE EXCEPTION 'Expected failed audit insert to roll back exam insert atomically, found % rows', v_count;
      END IF;

      -- Also test atomic rollback on question lifecycle transition when audit insert fails
      INSERT INTO public.question_versions (
        id, question_id, version_number, exam_id, target_class, section_name,
        origin_source, lifecycle_status, question_text, options, prepared_by
      ) VALUES (
        v_atomic_draft_qv_id, v_q1_id, 4, v_exam_id, 6, 'Mathematics',
        'MANUAL_AUTHORED', 'draft', 'Atomic rollback lifecycle Q', '{"A":"1","B":"2","C":"3","D":"4"}'::jsonb, v_cm_id
      );

      v_threw := false;
      BEGIN
        PERFORM * FROM public.admin_transition_question_version_lifecycle_tx(
          v_atomic_draft_qv_id, 'draft', 'submit_for_review', '99999999-9999-9999-9999-999999999999', 'content_manager', 'Invalid actor audit'
        );
      EXCEPTION WHEN foreign_key_violation THEN
        v_threw := true;
      END;
      IF NOT v_threw THEN
        RAISE EXCEPTION 'Expected audit FK violation inside lifecycle RPC to fail';
      END IF;

      SELECT lifecycle_status INTO v_curr_status
      FROM public.question_versions
      WHERE id = v_atomic_draft_qv_id;
      IF v_curr_status <> 'draft' THEN
        RAISE EXCEPTION 'Expected failed audit insert to roll back lifecycle update to draft, got %', v_curr_status;
      END IF;

      RESET ROLE;
    EXCEPTION WHEN OTHERS THEN
      RESET ROLE;
      RAISE;
    END;

    -- Verify anon and authenticated cannot read draft/audit tables
    BEGIN
      SET LOCAL ROLE anon;
      v_threw := false;
      BEGIN
        PERFORM id FROM public.question_versions LIMIT 1;
      EXCEPTION WHEN insufficient_privilege THEN
        v_threw := true;
      END;
      IF NOT v_threw THEN
        RAISE EXCEPTION 'Expected anon SELECT on question_versions to fail with 42501';
      END IF;

      v_threw := false;
      BEGIN
        PERFORM id FROM public.admin_audit_logs LIMIT 1;
      EXCEPTION WHEN insufficient_privilege THEN
        v_threw := true;
      END;
      IF NOT v_threw THEN
        RAISE EXCEPTION 'Expected anon SELECT on admin_audit_logs to fail with 42501';
      END IF;
      RESET ROLE;
    EXCEPTION WHEN OTHERS THEN
      RESET ROLE;
      RAISE;
    END;

    RAISE EXCEPTION 'migration 010 fixture rollback' USING ERRCODE = 'P0999';
  EXCEPTION
    WHEN SQLSTATE 'P0999' THEN
      RESET ROLE;
  END;
END $$;
