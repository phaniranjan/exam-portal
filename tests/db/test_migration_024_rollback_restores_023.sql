-- PostgreSQL 16 verification executed immediately after:
--   Migration 023 -> Migration 024 -> Migration 024 Rollback
-- Confirms:
--   1. public.assert_active_staff_role helper and 024 attestation columns are gone.
--   2. service_role-only privileges on restored Migration 023 RPCs remain intact.
--   3. Restored admin_verify_extracted_classification_tx succeeds independently without
--      Migration 024 helpers and preserves four-eyes enforcement.
--   4. Restored expected-question and reporting RPCs execute cleanly post-rollback.

DO $$
DECLARE
  v_user_cm UUID := '88888888-8888-8888-8888-888888880248';
  v_user_rev UUID := '88888888-8888-8888-8888-888888880249';
  v_exam_id UUID := 'a0000000-0000-0000-0000-000000000001';
  v_subj6_id UUID;
  v_sec6_id UUID;
  v_batch_id UUID := 'c2490000-0000-0000-0000-000000000001';
  v_doc_id UUID;
  v_job_id UUID;
  v_draft_id UUID;
  v_doc_rec public.source_documents%ROWTYPE;
  v_draft_rec public.extracted_questions%ROWTYPE;
  v_res JSONB;
  v_cov JSONB;
  v_detail JSONB;
  v_priv BOOLEAN;
  v_threw BOOLEAN;
BEGIN
  IF to_regprocedure('public.assert_active_staff_role(uuid, text, text[])') IS NOT NULL THEN
    RAISE EXCEPTION 'Expected assert_active_staff_role helper to be dropped after Migration 024 rollback';
  END IF;

  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'source_documents'
      AND column_name IN (
        'expected_question_count_pdf_compared',
        'expected_question_count_attested_by',
        'expected_question_count_attested_at'
      )
  ) THEN
    RAISE EXCEPTION 'Expected Migration 024 attestation columns to be dropped after rollback';
  END IF;

  SELECT has_function_privilege('anon', 'public.admin_verify_extracted_classification_tx(UUID, TEXT, UUID, UUID, UUID, TEXT, TEXT)', 'EXECUTE') INTO v_priv;
  IF v_priv THEN RAISE EXCEPTION 'anon must not execute restored admin_verify_extracted_classification_tx'; END IF;
  SELECT has_function_privilege('authenticated', 'public.admin_verify_extracted_classification_tx(UUID, TEXT, UUID, UUID, UUID, TEXT, TEXT)', 'EXECUTE') INTO v_priv;
  IF v_priv THEN RAISE EXCEPTION 'authenticated must not execute restored admin_verify_extracted_classification_tx'; END IF;
  SELECT has_function_privilege('service_role', 'public.admin_verify_extracted_classification_tx(UUID, TEXT, UUID, UUID, UUID, TEXT, TEXT)', 'EXECUTE') INTO v_priv;
  IF NOT v_priv THEN RAISE EXCEPTION 'service_role must retain EXECUTE on restored admin_verify_extracted_classification_tx'; END IF;

  BEGIN
    SET LOCAL ROLE service_role;

    INSERT INTO public.profiles (id, account_type, auth_provider, external_subject_id, display_name, account_status)
    VALUES
      (v_user_cm, 'staff', 'supabase_auth', 'sub-rb024-cm', 'CM Rollback 024', 'active'),
      (v_user_rev, 'staff', 'supabase_auth', 'sub-rb024-rev', 'Reviewer Rollback 024', 'active')
    ON CONFLICT (id) DO NOTHING;

    SELECT s.id, es.id INTO v_subj6_id, v_sec6_id
    FROM public.subjects s
    JOIN public.exam_sections es ON es.subject_id = s.id
    WHERE s.exam_id = v_exam_id AND s.target_class = 6
    LIMIT 1;

    v_res := public.ingestion_create_batch_document_and_job_tx(
      v_user_cm, 'content_manager', v_batch_id, 'Rollback 024 Test Batch', 1,
      v_exam_id, 6, 2019, 'en', NULL, 'aissee-2019-c6.pdf', 'exam-source-pdfs', 'batches/rb024/aissee-2019-c6.pdf',
      102400, repeat('b', 64), 1, 'DIGITAL', 'NTA Official', 'https://example.org/2019', true, 'Cleared', 'UNIQUE', true
    );
    v_doc_id := (v_res -> 'sourceDocument' ->> 'id')::UUID;
    v_job_id := (v_res -> 'job' ->> 'id')::UUID;

    -- Restored 4-arg expected-questions RPC works cleanly
    SELECT * INTO v_doc_rec
    FROM public.admin_set_source_document_expected_questions_tx(
      v_user_cm, 'content_manager', v_doc_id, 50
    );
    IF v_doc_rec.expected_question_count <> 50 THEN
      RAISE EXCEPTION 'Expected restored 4-arg admin_set_source_document_expected_questions_tx to persist count';
    END IF;

    UPDATE public.ingestion_jobs SET status = 'PROCESSING', worker_id = 'w-rb024', started_at = now() WHERE id = v_job_id;
    PERFORM public.ingestion_complete_job_tx(
      v_job_id, 'w-rb024', 10, 'DIGITAL',
      jsonb_build_array(jsonb_build_object(
        'sourcePage', 1,
        'questionNumber', 1,
        'questionText', 'Rollback 024 verification sample question',
        'options', jsonb_build_object('A', '1', 'B', '2', 'C', '3', 'D', '4'),
        'suggestedCorrectOption', 'A',
        'suggestedMarks', 3,
        'suggestedNegativeMarks', 0,
        'suggestedTopicLabel', 'Mensuration',
        'confidenceScore', 0.90,
        'textFingerprint', 'fp-rb024-1',
        'extractionFlags', jsonb_build_array('UNKNOWN_TAXONOMY'),
        'validationErrors', '[]'::jsonb
      )),
      jsonb_build_object('pageCount', 10, 'pagesWithZeroQuestions', jsonb_build_array(), 'lowLegibilityPages', jsonb_build_array())
    );
    SELECT id INTO v_draft_id FROM public.extracted_questions WHERE source_document_id = v_doc_id LIMIT 1;

    -- Verify four-eyes enforcement still rejects self-verification post-rollback
    v_threw := false;
    BEGIN
      PERFORM * FROM public.admin_verify_extracted_classification_tx(
        v_user_cm, 'admin', v_draft_id, v_subj6_id, v_sec6_id, 'Mensuration', 'self check'
      );
    EXCEPTION WHEN SQLSTATE '23514' THEN
      v_threw := true;
    END;
    IF NOT v_threw THEN
      RAISE EXCEPTION 'Expected four-eyes check to remain enforced after Migration 024 rollback';
    END IF;

    -- Restored classification-verification RPC succeeds cleanly (no assert_active_staff_role dependency)
    SELECT * INTO v_draft_rec
    FROM public.admin_verify_extracted_classification_tx(
      v_user_rev, 'reviewer', v_draft_id, v_subj6_id, v_sec6_id, 'Mensuration', 'Verified post-rollback'
    );
    IF v_draft_rec.classification_verified_by <> v_user_rev OR 'UNKNOWN_TAXONOMY' = ANY(v_draft_rec.extraction_flags) THEN
      RAISE EXCEPTION 'Expected restored admin_verify_extracted_classification_tx to succeed post-rollback';
    END IF;

    -- Restored reporting RPCs execute cleanly without dropped 024 columns
    v_cov := public.admin_get_content_coverage_raw(v_exam_id, 6, 2019, NULL, NULL, NULL, NULL);
    IF (v_cov -> 'documentSummary' ->> 'totalSourceDocuments')::INT < 1 THEN
      RAISE EXCEPTION 'Expected restored admin_get_content_coverage_raw to return rows post-rollback';
    END IF;
    v_detail := public.admin_get_paper_readiness_detail_raw('source_document', v_doc_id);
    IF jsonb_array_length(v_detail -> 'sourceDocuments') <> 1 THEN
      RAISE EXCEPTION 'Expected restored admin_get_paper_readiness_detail_raw to return source document post-rollback';
    END IF;

    RAISE EXCEPTION 'test_migration_024_rollback_restores_023 cleanup' USING ERRCODE = 'P0999';
  EXCEPTION
    WHEN SQLSTATE 'P0999' THEN
      RESET ROLE;
  END;
END $$;
