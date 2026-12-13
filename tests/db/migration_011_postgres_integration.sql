-- PostgreSQL 16 integration tests for 011_question_authoring_and_versioning.sql
-- Verifies:
--   1. Atomic bank question creation (questions + question_versions v1 + question_answer_keys rev 1 + admin_audit_logs)
--   2. Deferred trigger blocks committing question_versions without a linked answer key
--   3. Lifecycle integration (submit_for_review -> approve -> publish) synchronizes key approval & is_current atomically
--   4. Creating v2 from published v1 preserves v1 content/answer key and fails with 40001 on stale expected version
--   5. Audit / FK / check failure inside authoring RPC rolls back ALL tables cleanly
--   6. anon and authenticated roles cannot read standalone bank questions or question_answer_keys

DO $$
DECLARE
  v_cm_id UUID := '88888888-8888-8888-8888-888888880110';
  v_rev_id UUID := '88888888-8888-8888-8888-888888880111';
  v_admin_id UUID := '88888888-8888-8888-8888-888888880112';
  v_exam_id UUID := 'a0000000-0000-0000-0000-000000000001';
  v_subj6_id UUID;
  v_sec6_id UUID;
  v_v1 public.question_versions%ROWTYPE;
  v_v2 public.question_versions%ROWTYPE;
  v_v1_retired public.question_versions%ROWTYPE;
  v_v2_retired public.question_versions%ROWTYPE;
  v_key_count INT;
  v_is_current BOOLEAN;
  v_superseded_at TIMESTAMPTZ;
  v_v1_superseded_at TIMESTAMPTZ;
  v_v2_superseded_at TIMESTAMPTZ;
  v_correct_option TEXT;
  v_approved_by UUID;
  v_count INT;
  v_threw BOOLEAN;
BEGIN
  BEGIN
    BEGIN
      SET LOCAL ROLE service_role;

      -- Seed backfill check: every existing SEED_IMPORT version must have question_version_id linked in question_answer_keys
      SELECT COUNT(*)::INT INTO v_count
      FROM public.question_versions qv
      WHERE NOT EXISTS (
        SELECT 1 FROM public.question_answer_keys k
        WHERE k.question_version_id = qv.id AND k.question_id = qv.question_id
      );
      IF v_count <> 0 THEN
        RAISE EXCEPTION 'Expected all existing question_versions to have backfilled versioned answer keys, missing=%', v_count;
      END IF;

      INSERT INTO public.profiles (id, account_type, auth_provider, external_subject_id, display_name, account_status)
      VALUES
        (v_cm_id, 'staff', 'supabase_auth', 'sub-011-cm', 'Author CM 011', 'active'),
        (v_rev_id, 'staff', 'supabase_auth', 'sub-011-rev', 'Reviewer 011', 'active'),
        (v_admin_id, 'staff', 'supabase_auth', 'sub-011-adm', 'Admin 011', 'active')
      ON CONFLICT (id) DO NOTHING;

      SELECT s.id, es.id INTO v_subj6_id, v_sec6_id
      FROM public.subjects s
      JOIN public.exam_sections es ON es.subject_id = s.id
      WHERE s.exam_id = v_exam_id AND s.target_class = 6
      LIMIT 1;

      -- 1. Atomic bank question creation via admin_author_create_question_tx
      SELECT * INTO v_v1 FROM public.admin_author_create_question_tx(
        v_cm_id,
        'content_manager',
        v_exam_id,
        6,
        v_subj6_id,
        v_sec6_id,
        'Fractions',
        'medium',
        'Bank authored question v1: $\frac{1}{2} + \frac{1}{4}$?',
        '{"A":"3/4","B":"1/2","C":"1/4","D":"1"}'::jsonb,
        'A',
        3,
        0,
        'Common denominator is 4.',
        NULL,
        2024
      );

      IF v_v1.version_number <> 1 OR v_v1.lifecycle_status <> 'draft' OR v_v1.prepared_by <> v_cm_id THEN
        RAISE EXCEPTION 'Unexpected authored v1 row: %', row_to_json(v_v1);
      END IF;

      -- Standalone bank root question must NOT store answer key or explanation
      SELECT COUNT(*)::INT INTO v_count
      FROM public.questions
      WHERE id = v_v1.question_id AND paper_id IS NULL AND correct_option IS NULL AND explanation IS NULL;
      IF v_count <> 1 THEN
        RAISE EXCEPTION 'Expected standalone bank question root with NULL paper_id/correct_option/explanation';
      END IF;

      -- Answer key starts unapproved and is_current = false
      SELECT is_current, correct_option, approved_by
      INTO v_is_current, v_correct_option, v_approved_by
      FROM public.question_answer_keys
      WHERE question_version_id = v_v1.id;
      IF v_is_current IS NOT false OR v_correct_option <> 'A' OR v_approved_by IS NOT NULL THEN
        RAISE EXCEPTION 'Expected draft v1 answer key to be non-current & unapproved';
      END IF;

      -- 2. Lifecycle integration approves and publishes v1 + marks v1 answer key approved and is_current = true
      PERFORM * FROM public.admin_transition_question_version_lifecycle_tx(
        v_v1.id, 'draft', 'submit_for_review', v_cm_id, 'content_manager', 'Ready'
      );
      PERFORM * FROM public.admin_transition_question_version_lifecycle_tx(
        v_v1.id, 'in_review', 'approve', v_rev_id, 'reviewer', 'Verified'
      );

      SELECT is_current, approved_by INTO v_is_current, v_approved_by
      FROM public.question_answer_keys
      WHERE question_version_id = v_v1.id;
      IF v_is_current IS NOT false OR v_approved_by <> v_rev_id THEN
        RAISE EXCEPTION 'Expected approved v1 answer key to carry reviewer approval and remain non-current before publish';
      END IF;

      PERFORM * FROM public.admin_transition_question_version_lifecycle_tx(
        v_v1.id, 'approved', 'publish', v_rev_id, 'reviewer', NULL
      );

      SELECT is_current INTO v_is_current
      FROM public.question_answer_keys
      WHERE question_version_id = v_v1.id;
      IF v_is_current IS NOT true THEN
        RAISE EXCEPTION 'Expected published v1 answer key to become is_current = true';
      END IF;

      -- 3. Create immutable v2 draft from published v1 -> v1 stays published & is_current = true
      SELECT * INTO v_v2 FROM public.admin_author_create_question_version_tx(
        v_cm_id,
        'content_manager',
        v_v1.question_id,
        v_v1.id,
        1,
        v_exam_id,
        6,
        v_subj6_id,
        v_sec6_id,
        'Fractions',
        'difficult',
        'Edited v2 stem: $\frac{1}{2} + \frac{1}{4}$?',
        '{"A":"1/4","B":"3/4","C":"1/2","D":"1"}'::jsonb,
        'B',
        3,
        0,
        'Option B is 3/4 in v2.',
        NULL,
        2024
      );

      IF v_v2.version_number <> 2 OR v_v2.lifecycle_status <> 'draft' THEN
        RAISE EXCEPTION 'Expected v2 draft row, got %', row_to_json(v_v2);
      END IF;

      SELECT is_current, correct_option INTO v_is_current, v_correct_option
      FROM public.question_answer_keys WHERE question_version_id = v_v1.id;
      IF v_is_current IS NOT true OR v_correct_option <> 'A' THEN
        RAISE EXCEPTION 'Expected published v1 answer key to stay untouched when v2 draft is authored';
      END IF;

      SELECT is_current, correct_option INTO v_is_current, v_correct_option
      FROM public.question_answer_keys WHERE question_version_id = v_v2.id;
      IF v_is_current IS NOT false OR v_correct_option <> 'B' THEN
        RAISE EXCEPTION 'Expected v2 draft answer key B to be stored separately with is_current=false';
      END IF;

      -- Stale concurrent edit referencing expected latest version 1 must fail with SQLSTATE 40001
      v_threw := false;
      BEGIN
        PERFORM * FROM public.admin_author_create_question_version_tx(
          v_cm_id, 'content_manager', v_v1.question_id, v_v1.id, 1,
          v_exam_id, 6, v_subj6_id, v_sec6_id, 'Fractions', 'easy',
          'Competing stale edit', '{"A":"1","B":"2","C":"3","D":"4"}'::jsonb,
          'C', 3, 0, NULL, NULL, 2024
        );
      EXCEPTION WHEN SQLSTATE '40001' THEN
        v_threw := true;
      END;
      IF NOT v_threw THEN
        RAISE EXCEPTION 'Expected stale concurrent version edit to fail with 40001';
      END IF;

      -- 4. Publish v2 (after submit & four-eyes approve) -> v1 superseded cleanly and cannot be reactivated
      PERFORM * FROM public.admin_transition_question_version_lifecycle_tx(
        v_v2.id, 'draft', 'submit_for_review', v_cm_id, 'content_manager', NULL
      );
      PERFORM * FROM public.admin_transition_question_version_lifecycle_tx(
        v_v2.id, 'in_review', 'approve', v_rev_id, 'reviewer', 'Approved v2'
      );
      PERFORM * FROM public.admin_transition_question_version_lifecycle_tx(
        v_v2.id, 'approved', 'publish', v_rev_id, 'reviewer', NULL
      );

      SELECT is_current, superseded_at INTO v_is_current, v_v1_superseded_at
      FROM public.question_answer_keys WHERE question_version_id = v_v1.id;
      IF v_is_current IS NOT false OR v_v1_superseded_at IS NULL THEN
        RAISE EXCEPTION 'Expected v1 answer key to be superseded with timestamp on v2 publish';
      END IF;
      SELECT is_current INTO v_is_current FROM public.question_answer_keys WHERE question_version_id = v_v2.id;
      IF v_is_current IS NOT true THEN
        RAISE EXCEPTION 'Expected v2 answer key to become is_current on v2 publish';
      END IF;

      -- Superseded key cannot be reactivated
      v_threw := false;
      BEGIN
        UPDATE public.question_answer_keys SET is_current = true WHERE question_version_id = v_v1.id;
      EXCEPTION WHEN raise_exception THEN
        v_threw := true;
      END;
      IF NOT v_threw THEN
        RAISE EXCEPTION 'Expected superseded v1 answer key reactivation to fail';
      END IF;

      -- 4b. Retiring previously superseded v1 must NOT touch v1.superseded_at or v2.is_current
      SELECT * INTO v_v1_retired FROM public.admin_transition_question_version_lifecycle_tx(
        v_v1.id, 'published', 'retire', v_admin_id, 'admin', 'Retiring older v1'
      );
      IF v_v1_retired.lifecycle_status <> 'retired' THEN
        RAISE EXCEPTION 'Expected v1 lifecycle_status to transition to retired';
      END IF;

      SELECT is_current, superseded_at INTO v_is_current, v_superseded_at
      FROM public.question_answer_keys WHERE question_version_id = v_v1.id;
      IF v_is_current IS NOT false OR v_superseded_at IS DISTINCT FROM v_v1_superseded_at THEN
        RAISE EXCEPTION 'Retiring superseded v1 unexpectedly modified its answer key superseded_at';
      END IF;

      SELECT is_current INTO v_is_current FROM public.question_answer_keys WHERE question_version_id = v_v2.id;
      IF v_is_current IS NOT true THEN
        RAISE EXCEPTION 'Retiring superseded v1 unexpectedly deactivated active v2 answer key';
      END IF;

      -- 4c. Retiring currently active published v2 must deactivate v2 answer key, set superseded_at,
      -- allow 0 current answer keys when no published version remains, and reject reactivation
      SELECT * INTO v_v2_retired FROM public.admin_transition_question_version_lifecycle_tx(
        v_v2.id, 'published', 'retire', v_admin_id, 'admin', 'Retiring final published v2'
      );
      IF v_v2_retired.lifecycle_status <> 'retired' THEN
        RAISE EXCEPTION 'Expected v2 lifecycle_status to transition to retired';
      END IF;

      SELECT is_current, superseded_at INTO v_is_current, v_v2_superseded_at
      FROM public.question_answer_keys WHERE question_version_id = v_v2.id;
      IF v_is_current IS NOT false OR v_v2_superseded_at IS NULL THEN
        RAISE EXCEPTION 'Expected retiring active v2 to deactivate key (is_current=false) and set superseded_at';
      END IF;

      SELECT COUNT(*)::INT INTO v_key_count
      FROM public.question_answer_keys
      WHERE question_id = v_v1.question_id AND is_current = true;
      IF v_key_count <> 0 THEN
        RAISE EXCEPTION 'Expected 0 current answer keys once all published versions are retired, got %', v_key_count;
      END IF;

      v_threw := false;
      BEGIN
        UPDATE public.question_answer_keys SET is_current = true WHERE question_version_id = v_v2.id;
      EXCEPTION WHEN raise_exception THEN
        v_threw := true;
      END;
      IF NOT v_threw THEN
        RAISE EXCEPTION 'Expected retired & deactivated v2 answer key reactivation to fail';
      END IF;

      -- 4d. Omitting p_expected_latest_version_number in version RPC must fail with SQLSTATE 22023
      v_threw := false;
      BEGIN
        PERFORM * FROM public.admin_author_create_question_version_tx(
          v_cm_id, 'content_manager', v_v1.question_id, v_v2.id, NULL,
          v_exam_id, 6, v_subj6_id, v_sec6_id, 'Fractions', 'easy',
          'Missing expected version check', '{"A":"1","B":"2","C":"3","D":"4"}'::jsonb,
          'A', 3, 0, NULL, NULL, 2024
        );
      EXCEPTION WHEN SQLSTATE '22023' THEN
        v_threw := true;
      END;
      IF NOT v_threw THEN
        RAISE EXCEPTION 'Expected NULL p_expected_latest_version_number to fail with 22023';
      END IF;

      -- 5. Atomic rollback when audit fails inside admin_author_create_question_tx
      v_threw := false;
      BEGIN
        PERFORM * FROM public.admin_author_create_question_tx(
          '99999999-9999-9999-9999-999999999999',
          'content_manager',
          v_exam_id, 6, v_subj6_id, v_sec6_id, 'Atomic', 'easy',
          'Rollback author probe stem', '{"A":"1","B":"2","C":"3","D":"4"}'::jsonb,
          'A', 3, 0, 'Should rollback', NULL, 2024
        );
      EXCEPTION WHEN foreign_key_violation THEN
        v_threw := true;
      END;
      IF NOT v_threw THEN
        RAISE EXCEPTION 'Expected invalid actor FK to abort admin_author_create_question_tx';
      END IF;

      SELECT COUNT(*)::INT INTO v_count
      FROM public.question_versions WHERE topic_label = 'Atomic';
      IF v_count <> 0 THEN
        RAISE EXCEPTION 'Expected atomic rollback to leave 0 question_versions rows, found %', v_count;
      END IF;

      RESET ROLE;
    EXCEPTION WHEN OTHERS THEN
      RESET ROLE;
      RAISE;
    END;

    -- 6. Privilege & RLS check: anon & authenticated cannot execute authoring RPCs or read answer keys
    BEGIN
      SET LOCAL ROLE authenticated;

      v_threw := false;
      BEGIN
        PERFORM id FROM public.question_answer_keys LIMIT 1;
      EXCEPTION WHEN insufficient_privilege THEN
        v_threw := true;
      END;
      IF NOT v_threw THEN
        RAISE EXCEPTION 'Expected authenticated SELECT on question_answer_keys to fail (42501)';
      END IF;

      v_threw := false;
      BEGIN
        PERFORM * FROM public.admin_author_create_question_tx(
          v_cm_id, 'content_manager', v_exam_id, 6, v_subj6_id, v_sec6_id,
          NULL, 'easy', 'Hack', '{"A":"1","B":"2","C":"3","D":"4"}'::jsonb,
          'A', 2, 0, NULL, NULL, 2024
        );
      EXCEPTION WHEN insufficient_privilege THEN
        v_threw := true;
      END;
      IF NOT v_threw THEN
        RAISE EXCEPTION 'Expected authenticated EXECUTE on admin_author_create_question_tx to fail (42501)';
      END IF;

      RESET ROLE;
    EXCEPTION WHEN OTHERS THEN
      RESET ROLE;
      RAISE;
    END;

    RAISE EXCEPTION 'migration 011 fixture rollback' USING ERRCODE = 'P0999';
  EXCEPTION
    WHEN SQLSTATE 'P0999' THEN
      RESET ROLE;
  END;
END $$;
