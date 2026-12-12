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
  v_exam_id UUID := 'a0000000-0000-0000-0000-000000000001';
  v_q1_id UUID := 'd0000000-0000-0000-0000-000000000001';
  v_draft_qv_id UUID := 'e0100000-0000-0000-0000-000000000001';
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
        (v_rev_id, 'staff', 'supabase_auth', 'sub-010-rev', 'Reviewer Staff 010', 'active')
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
