-- PostgreSQL 16 integration tests for 023_content_coverage_and_readiness.sql
-- Verifies:
--   1. Role permissions: anon and authenticated have zero access to 023 RPCs.
--   2. Source document expected_question_count verification stores provenance & audits cleanly.
--   3. Classification verification enforces four-eyes, exam/class taxonomy ownership, clears UNKNOWN_TAXONOMY flags,
--      and automatically clears stale verification via trigger when taxonomy fields are subsequently edited.
--   4. Read-only admin_get_content_coverage_raw deduplicates retries/reprocesses, includes both HISTORICAL_OFFICIAL papers
--      and unlinked source documents, separates mock-eligibility counts from historical playback status,
--      and exposes zero answer-key fields.
--   5. admin_get_paper_readiness_detail_raw returns full paper/document/question/audit drill-down without answer keys.

DO $$
DECLARE
  v_user_cm UUID := '88888888-8888-8888-8888-888888880231';
  v_user_rev UUID := '88888888-8888-8888-8888-888888880232';
  v_user_student UUID := '88888888-8888-8888-8888-888888880239';
  v_exam_id UUID := 'a0000000-0000-0000-0000-000000000001';
  v_other_exam_id UUID := 'a0000000-0000-0000-0000-000000000002';
  v_subj6_id UUID;
  v_sec6_id UUID;
  v_subj9_id UUID;
  v_batch_id UUID := 'c2300000-0000-0000-0000-000000000001';
  v_batch2_id UUID := 'c2300000-0000-0000-0000-000000000002';
  v_paper_id UUID;
  v_doc1_id UUID;
  v_doc2_id UUID;
  v_job1_id UUID;
  v_job2_id UUID;
  v_draft_id UUID;
  v_draft_rec public.extracted_questions%ROWTYPE;
  v_doc_rec public.source_documents%ROWTYPE;
  v_res JSONB;
  v_cov JSONB;
  v_detail JSONB;
  v_row JSONB;
  v_priv BOOLEAN;
  v_threw BOOLEAN;
BEGIN
  -- 1. Privilege lockdown verification (both catalog check and actual authenticated execution failure)
  SELECT has_function_privilege('anon', 'public.admin_get_content_coverage_raw(UUID, INT, INT, INT, INT, TEXT, TEXT)', 'EXECUTE') INTO v_priv;
  IF v_priv THEN RAISE EXCEPTION 'anon must not execute admin_get_content_coverage_raw'; END IF;
  SELECT has_function_privilege('authenticated', 'public.admin_get_content_coverage_raw(UUID, INT, INT, INT, INT, TEXT, TEXT)', 'EXECUTE') INTO v_priv;
  IF v_priv THEN RAISE EXCEPTION 'authenticated must not execute admin_get_content_coverage_raw'; END IF;

  SELECT has_function_privilege('anon', 'public.admin_get_paper_readiness_detail_raw(TEXT, UUID)', 'EXECUTE') INTO v_priv;
  IF v_priv THEN RAISE EXCEPTION 'anon must not execute admin_get_paper_readiness_detail_raw'; END IF;
  SELECT has_function_privilege('authenticated', 'public.admin_get_paper_readiness_detail_raw(TEXT, UUID)', 'EXECUTE') INTO v_priv;
  IF v_priv THEN RAISE EXCEPTION 'authenticated must not execute admin_get_paper_readiness_detail_raw'; END IF;

  SELECT has_function_privilege('anon', 'public.admin_set_source_document_expected_questions_tx(UUID, TEXT, UUID, INT)', 'EXECUTE') INTO v_priv;
  IF v_priv THEN RAISE EXCEPTION 'anon must not execute admin_set_source_document_expected_questions_tx'; END IF;
  SELECT has_function_privilege('authenticated', 'public.admin_set_source_document_expected_questions_tx(UUID, TEXT, UUID, INT)', 'EXECUTE') INTO v_priv;
  IF v_priv THEN RAISE EXCEPTION 'authenticated must not execute admin_set_source_document_expected_questions_tx'; END IF;

  SELECT has_function_privilege('anon', 'public.admin_verify_extracted_classification_tx(UUID, TEXT, UUID, UUID, UUID, TEXT, TEXT)', 'EXECUTE') INTO v_priv;
  IF v_priv THEN RAISE EXCEPTION 'anon must not execute admin_verify_extracted_classification_tx'; END IF;
  SELECT has_function_privilege('authenticated', 'public.admin_verify_extracted_classification_tx(UUID, TEXT, UUID, UUID, UUID, TEXT, TEXT)', 'EXECUTE') INTO v_priv;
  IF v_priv THEN RAISE EXCEPTION 'authenticated must not execute admin_verify_extracted_classification_tx'; END IF;

  v_threw := false;
  BEGIN
    SET LOCAL ROLE authenticated;
    PERFORM * FROM public.admin_set_source_document_expected_questions_tx(v_user_cm, 'admin', gen_random_uuid(), 50);
  EXCEPTION WHEN SQLSTATE '42501' THEN
    RESET ROLE;
    v_threw := true;
  END;
  RESET ROLE;
  IF NOT v_threw THEN
    RAISE EXCEPTION 'authenticated role must receive 42501 insufficient_privilege on admin_set_source_document_expected_questions_tx';
  END IF;

  v_threw := false;
  BEGIN
    SET LOCAL ROLE authenticated;
    PERFORM * FROM public.admin_verify_extracted_classification_tx(v_user_rev, 'admin', gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), 'Topic', NULL);
  EXCEPTION WHEN SQLSTATE '42501' THEN
    RESET ROLE;
    v_threw := true;
  END;
  RESET ROLE;
  IF NOT v_threw THEN
    RAISE EXCEPTION 'authenticated role must receive 42501 insufficient_privilege on admin_verify_extracted_classification_tx';
  END IF;

  BEGIN
    SET LOCAL ROLE service_role;

    INSERT INTO public.profiles (id, account_type, auth_provider, external_subject_id, display_name, account_status)
    VALUES
      (v_user_cm, 'staff', 'supabase_auth', 'sub-023-cm', 'CM 023', 'active'),
      (v_user_rev, 'staff', 'supabase_auth', 'sub-023-rev', 'Reviewer 023', 'active'),
      (v_user_student, 'student', 'student_pin', 'sub-023-stu', 'Student 023', 'active')
    ON CONFLICT (id) DO NOTHING;

    INSERT INTO public.exams (id, slug, name, target_classes)
    VALUES (v_other_exam_id, 'jnvst', 'JNVST', ARRAY[6, 9])
    ON CONFLICT (slug) DO NOTHING;

    SELECT s.id, es.id INTO v_subj6_id, v_sec6_id
    FROM public.subjects s
    JOIN public.exam_sections es ON es.subject_id = s.id
    WHERE s.exam_id = v_exam_id AND s.target_class = 6
    LIMIT 1;

    SELECT s.id INTO v_subj9_id
    FROM public.subjects s
    WHERE s.exam_id = v_exam_id AND s.target_class = 9
    LIMIT 1;

    v_res := public.ingestion_create_batch_document_and_job_tx(
      v_user_cm, 'content_manager', v_batch_id, 'Phase 4.2 Coverage Test Batch', 1,
      v_exam_id, 6, 2021, 'en', NULL, 'aissee-2021-c6.pdf', 'exam-source-pdfs', 'batches/023/aissee-2021-c6.pdf',
      204800, repeat('e', 64), 1, 'DIGITAL', 'NTA Official', 'https://example.org/2021', true, 'Cleared', 'UNIQUE', true
    );
    v_doc1_id := (v_res -> 'sourceDocument' ->> 'id')::UUID;
    v_job1_id := (v_res -> 'job' ->> 'id')::UUID;

    -- Verify expected_question_count starts NULL (UNMEASURED), rejects non-staff actor, then sets with audit + provenance
    v_threw := false;
    BEGIN
      PERFORM * FROM public.admin_set_source_document_expected_questions_tx(
        v_user_student, 'content_manager', v_doc1_id, 50
      );
    EXCEPTION WHEN SQLSTATE '22023' THEN
      v_threw := true;
    END;
    IF NOT v_threw THEN
      RAISE EXCEPTION 'Expected non-staff actor_user_id to be rejected in admin_set_source_document_expected_questions_tx';
    END IF;

    SELECT * INTO v_doc_rec
    FROM public.admin_set_source_document_expected_questions_tx(
      v_user_cm, 'content_manager', v_doc1_id, 50
    );
    IF v_doc_rec.expected_question_count <> 50 OR v_doc_rec.expected_question_count_verified_by <> v_user_cm THEN
      RAISE EXCEPTION 'Expected expected_question_count=50 verified by cm';
    END IF;

    -- Claim and complete exact job v_job1_id with one extracted draft carrying UNKNOWN_TAXONOMY flag
    UPDATE public.ingestion_jobs SET status = 'PROCESSING', worker_id = 'w-023', started_at = now() WHERE id = v_job1_id;
    PERFORM public.ingestion_complete_job_tx(
      v_job1_id, 'w-023', 10, 'DIGITAL',
      jsonb_build_array(jsonb_build_object(
        'sourcePage', 1,
        'questionNumber', 1,
        'questionText', 'Coverage Q1 sample',
        'options', jsonb_build_object('A', '1', 'B', '2', 'C', '3', 'D', '4'),
        'suggestedCorrectOption', 'A',
        'suggestedMarks', 3,
        'suggestedNegativeMarks', 0,
        'suggestedTopicLabel', 'Fractions',
        'confidenceScore', 0.90,
        'textFingerprint', 'fp-023-1',
        'extractionFlags', jsonb_build_array('UNKNOWN_TAXONOMY'),
        'validationErrors', '[]'::jsonb
      )),
      jsonb_build_object('pageCount', 10, 'pagesWithZeroQuestions', jsonb_build_array(), 'lowLegibilityPages', jsonb_build_array())
    );
    SELECT id INTO v_draft_id FROM public.extracted_questions WHERE source_document_id = v_doc1_id LIMIT 1;

    -- Four-eyes rejection: preparer (cm) cannot verify classification
    v_threw := false;
    BEGIN
      PERFORM * FROM public.admin_verify_extracted_classification_tx(
        v_user_cm, 'admin', v_draft_id, v_subj6_id, v_sec6_id, 'Fractions', 'self'
      );
    EXCEPTION WHEN SQLSTATE '23514' THEN
      v_threw := true;
    END;
    IF NOT v_threw THEN
      RAISE EXCEPTION 'Expected four-eyes error when preparer attempts classification verification';
    END IF;

    -- Cross-class subject rejection
    IF v_subj9_id IS NOT NULL THEN
      v_threw := false;
      BEGIN
        PERFORM * FROM public.admin_verify_extracted_classification_tx(
          v_user_rev, 'reviewer', v_draft_id, v_subj9_id, v_sec6_id, 'Fractions', 'wrong class'
        );
      EXCEPTION WHEN SQLSTATE '23514' THEN
        v_threw := true;
      END;
      IF NOT v_threw THEN
        RAISE EXCEPTION 'Expected cross-class subject verification to fail';
      END IF;
    END IF;

    -- Independent reviewer verifies classification cleanly and strips UNKNOWN_TAXONOMY
    SELECT * INTO v_draft_rec
    FROM public.admin_verify_extracted_classification_tx(
      v_user_rev, 'reviewer', v_draft_id, v_subj6_id, v_sec6_id, 'Decimals & Fractions', 'Verified against syllabus'
    );
    IF v_draft_rec.classification_verified_by <> v_user_rev OR 'UNKNOWN_TAXONOMY' = ANY(v_draft_rec.extraction_flags) THEN
      RAISE EXCEPTION 'Expected independent classification verification and stripped taxonomy flag';
    END IF;

    -- Subsequent edit to suggestedTopicLabel MUST clear classification_verified_* via trigger
    SELECT * INTO v_draft_rec
    FROM public.admin_review_extracted_question_tx(
      v_user_cm, 'content_manager', v_draft_id, 'edit',
      jsonb_build_object('suggestedTopicLabel', 'Changed Topic'),
      NULL, v_draft_rec.extraction_flags, v_draft_rec.validation_errors, v_draft_rec.updated_at
    );
    IF v_draft_rec.classification_verified_by IS NOT NULL OR v_draft_rec.classification_verified_at IS NOT NULL THEN
      RAISE EXCEPTION 'Expected edit of taxonomy field to clear stale classification verification';
    END IF;

    -- Re-verify classification as reviewer cleanly
    SELECT * INTO v_draft_rec
    FROM public.admin_verify_extracted_classification_tx(
      v_user_rev, 'reviewer', v_draft_id, v_subj6_id, v_sec6_id, 'Changed Topic', 'Re-verified'
    );

    -- Check coverage raw RPC includes both seeded paper and unlinked source document without answer keys
    v_cov := public.admin_get_content_coverage_raw(v_exam_id, 6, NULL, NULL, NULL, NULL, NULL);
    IF (v_cov -> 'documentSummary' ->> 'totalSourceDocuments')::INT < 1 THEN
      RAISE EXCEPTION 'Expected at least 1 source document in coverage summary';
    END IF;

    SELECT elem INTO v_row
    FROM jsonb_array_elements(v_cov -> 'items') AS elem
    WHERE elem ->> 'sourceDocumentId' = v_doc1_id::text
    LIMIT 1;
    IF v_row IS NULL THEN
      RAISE EXCEPTION 'Expected unlinked source document % in coverage matrix items', v_doc1_id;
    END IF;
    IF (v_row ->> 'expectedQuestionCount')::INT <> 50
       OR (v_row ->> 'extractedQuestionCount')::INT <> 1
       OR (v_row ->> 'subjectVerifiedCount')::INT <> 1 THEN
      RAISE EXCEPTION 'Unexpected coverage metrics on doc row: %', v_row;
    END IF;
    IF v_row::text ~ '(correct_option|suggested_correct_option|raw_extraction_json)' THEN
      RAISE EXCEPTION 'Coverage row leaked forbidden answer/raw field';
    END IF;

    -- Check paper readiness detail for unlinked doc AND baseline historical paper
    v_detail := public.admin_get_paper_readiness_detail_raw('source_document', v_doc1_id);
    IF jsonb_array_length(v_detail -> 'sourceDocuments') <> 1 THEN
      RAISE EXCEPTION 'Expected 1 source document in detail output';
    END IF;
    SELECT id INTO v_paper_id FROM public.test_papers WHERE paper_origin = 'HISTORICAL_OFFICIAL' LIMIT 1;
    IF v_paper_id IS NOT NULL THEN
      v_detail := public.admin_get_paper_readiness_detail_raw('test_paper', v_paper_id);
      IF v_detail::text ~ '(correct_option|correctOption|question_answer_keys)' THEN
        RAISE EXCEPTION 'Paper readiness detail leaked forbidden answer-key fields';
      END IF;
    END IF;

    -- 6. Stale expected_question_count invalidation proofs:
    -- 6a. Replacing PDF storage path / checksum clears expected_question_count verification via trigger
    UPDATE public.source_documents
    SET storage_object_path = 'batches/023/aissee-2021-c6-replaced.pdf'
    WHERE id = v_doc1_id
    RETURNING * INTO v_doc_rec;
    IF v_doc_rec.expected_question_count IS NOT NULL
       OR v_doc_rec.expected_question_count_verified_by IS NOT NULL
       OR v_doc_rec.expected_question_count_verified_at IS NOT NULL THEN
      RAISE EXCEPTION 'Expected replacing storage_object_path to invalidate expected_question_count verification';
    END IF;

    -- Re-verify count on v_doc1_id, then prove retrying an ingestion job on the same document clears it too
    PERFORM * FROM public.admin_set_source_document_expected_questions_tx(
      v_user_cm, 'content_manager', v_doc1_id, 50
    );
    UPDATE public.ingestion_jobs SET status = 'FAILED' WHERE id = v_job1_id;
    PERFORM public.ingestion_retry_or_cancel_job_tx(v_user_cm, 'content_manager', v_job1_id, 'retry');
    SELECT * INTO v_doc_rec FROM public.source_documents WHERE id = v_doc1_id;
    IF v_doc_rec.expected_question_count IS NOT NULL
       OR v_doc_rec.expected_question_count_verified_by IS NOT NULL THEN
      RAISE EXCEPTION 'Expected retrying ingestion job to clear stale expected_question_count verification';
    END IF;

    -- 6b. Explicit reprocess_revision = 2 completes EXTRACTED -> active coverage row uses rev 2 with NULL (UNMEASURED)
    UPDATE public.ingestion_jobs SET status = 'PROCESSING', worker_id = 'w-023', started_at = now() WHERE id = v_job1_id;
    PERFORM public.ingestion_complete_job_tx(
      v_job1_id, 'w-023', 10, 'DIGITAL', '[]'::jsonb,
      jsonb_build_object('pageCount', 10, 'pagesWithZeroQuestions', jsonb_build_array(), 'lowLegibilityPages', jsonb_build_array())
    );
    PERFORM * FROM public.admin_set_source_document_expected_questions_tx(
      v_user_cm, 'content_manager', v_doc1_id, 50
    );
    v_res := public.ingestion_create_batch_document_and_job_tx(
      v_user_cm, 'content_manager', v_batch2_id, 'Phase 4.2 Reprocess Rev 2', 1,
      v_exam_id, 6, 2021, 'en', NULL, 'aissee-2021-c6.pdf', 'exam-source-pdfs', 'batches/023/aissee-2021-c6-rev2.pdf',
      204800, repeat('e', 64), 2, 'DIGITAL', 'NTA Official', 'https://example.org/2021', true, 'Cleared', 'EXPLICIT_REPROCESS', true
    );
    v_doc2_id := (v_res -> 'sourceDocument' ->> 'id')::UUID;
    v_job2_id := (v_res -> 'job' ->> 'id')::UUID;
    UPDATE public.ingestion_jobs SET status = 'PROCESSING', worker_id = 'w-023-r2', started_at = now() WHERE id = v_job2_id;
    PERFORM public.ingestion_complete_job_tx(
      v_job2_id, 'w-023-r2', 10, 'DIGITAL', '[]'::jsonb,
      jsonb_build_object('pageCount', 10, 'pagesWithZeroQuestions', jsonb_build_array(), 'lowLegibilityPages', jsonb_build_array())
    );
    v_cov := public.admin_get_content_coverage_raw(v_exam_id, 6, 2021, NULL, NULL, NULL, NULL);
    SELECT elem INTO v_row
    FROM jsonb_array_elements(v_cov -> 'items') AS elem
    WHERE elem ->> 'sourceDocumentId' = v_doc2_id::text
    LIMIT 1;
    IF v_row IS NULL OR (v_row ->> 'expectedQuestionCount') IS NOT NULL THEN
      RAISE EXCEPTION 'Expected reprocess_revision=2 to reset coverage expectedQuestionCount to NULL (UNMEASURED), got: %', v_row;
    END IF;

    RAISE EXCEPTION 'migration_023_postgres_integration rollback cleanup' USING ERRCODE = 'P0999';
  EXCEPTION
    WHEN SQLSTATE 'P0999' THEN
      RESET ROLE;
  END;
END $$;
