-- PostgreSQL 16 integration tests for 024_phase4_2_verification_boundary_hardening.sql
-- Verifies:
--   1. Privilege boundary: anon/authenticated have zero EXECUTE on 024 helper & RPCs (SQLSTATE 42501).
--   2. DB-side role verification against public.profiles + public.user_roles:
--      - Rejects missing role assignment, revoked role, inactive staff, non-staff, and mismatched role.
--   3. Source-PDF comparison attestation:
--      - Rejects numeric expected_question_count without p_source_pdf_compared=true (SQLSTATE 22023).
--      - Records attested_by, attested_at, pdf_compared=true, and audit metadata cleanly.
--      - Unattested legacy/direct expected_question_count remains NULL / UNATTESTED in reporting RPC.
--      - Stale invalidation triggers clear BOTH expected_question_count AND PDF attestation on PDF
--        replacement, job retry, and explicit reprocess revision 2.

DO $$
DECLARE
  v_user_cm UUID := '88888888-8888-8888-8888-888888880241';
  v_user_rev UUID := '88888888-8888-8888-8888-888888880242';
  v_user_no_role UUID := '88888888-8888-8888-8888-888888880243';
  v_user_inactive UUID := '88888888-8888-8888-8888-888888880244';
  v_user_student UUID := '88888888-8888-8888-8888-888888880245';
  v_exam_id UUID := 'a0000000-0000-0000-0000-000000000001';
  v_subj6_id UUID;
  v_sec6_id UUID;
  v_batch_id UUID := 'c2400000-0000-0000-0000-000000000001';
  v_batch2_id UUID := 'c2400000-0000-0000-0000-000000000002';
  v_doc1_id UUID;
  v_doc2_id UUID;
  v_job1_id UUID;
  v_job2_id UUID;
  v_draft_id UUID;
  v_doc_rec public.source_documents%ROWTYPE;
  v_draft_rec public.extracted_questions%ROWTYPE;
  v_audit_rec public.admin_audit_logs%ROWTYPE;
  v_res JSONB;
  v_cov JSONB;
  v_detail JSONB;
  v_row JSONB;
  v_priv BOOLEAN;
  v_threw BOOLEAN;
BEGIN
  -- 1. Privilege lockdown checks
  SELECT has_function_privilege('anon', 'public.assert_active_staff_role(UUID, TEXT, TEXT[])', 'EXECUTE') INTO v_priv;
  IF v_priv THEN RAISE EXCEPTION 'anon must not execute assert_active_staff_role'; END IF;
  SELECT has_function_privilege('authenticated', 'public.assert_active_staff_role(UUID, TEXT, TEXT[])', 'EXECUTE') INTO v_priv;
  IF v_priv THEN RAISE EXCEPTION 'authenticated must not execute assert_active_staff_role'; END IF;
  SELECT has_function_privilege('authenticated', 'public.admin_set_source_document_expected_questions_tx(UUID, TEXT, UUID, INT, BOOLEAN)', 'EXECUTE') INTO v_priv;
  IF v_priv THEN RAISE EXCEPTION 'authenticated must not execute 024 admin_set_source_document_expected_questions_tx'; END IF;

  v_threw := false;
  BEGIN
    SET LOCAL ROLE authenticated;
    PERFORM * FROM public.admin_set_source_document_expected_questions_tx(v_user_cm, 'content_manager', gen_random_uuid(), 50, true);
  EXCEPTION WHEN SQLSTATE '42501' THEN
    RESET ROLE;
    v_threw := true;
  END;
  RESET ROLE;
  IF NOT v_threw THEN
    RAISE EXCEPTION 'authenticated role must fail with 42501 on 024 expected-questions RPC';
  END IF;

  BEGIN
    SET LOCAL ROLE service_role;

    INSERT INTO public.profiles (id, account_type, auth_provider, external_subject_id, display_name, account_status)
    VALUES
      (v_user_cm, 'staff', 'supabase_auth', 'sub-024-cm', 'CM 024', 'active'),
      (v_user_rev, 'staff', 'supabase_auth', 'sub-024-rev', 'Reviewer 024', 'active'),
      (v_user_no_role, 'staff', 'supabase_auth', 'sub-024-norole', 'No Role Staff 024', 'active'),
      (v_user_inactive, 'staff', 'supabase_auth', 'sub-024-suspended', 'Suspended Staff 024', 'suspended'),
      (v_user_student, 'student', 'local_pin', 'sub-024-stu', 'Student 024', 'active')
    ON CONFLICT (id) DO NOTHING;

    INSERT INTO public.user_roles (user_id, role, granted_by)
    VALUES
      (v_user_cm, 'content_manager', v_user_cm),
      (v_user_rev, 'reviewer', v_user_rev),
      (v_user_inactive, 'admin', v_user_cm)
    ON CONFLICT ON CONSTRAINT uq_user_roles_user_role DO NOTHING;

    SELECT s.id, es.id INTO v_subj6_id, v_sec6_id
    FROM public.subjects s
    JOIN public.exam_sections es ON es.subject_id = s.id
    WHERE s.exam_id = v_exam_id AND s.target_class = 6
    LIMIT 1;

    v_res := public.ingestion_create_batch_document_and_job_tx(
      v_user_cm, 'content_manager', v_batch_id, 'Phase 4.2 Hardening 024 Batch', 1,
      v_exam_id, 6, 2020, 'en', NULL, 'aissee-2020-c6.pdf', 'exam-source-pdfs', 'batches/024/aissee-2020-c6.pdf',
      204800, repeat('f', 64), 1, 'DIGITAL', 'NTA Official', 'https://example.org/2020', true, 'Cleared', 'UNIQUE', true
    );
    v_doc1_id := (v_res -> 'sourceDocument' ->> 'id')::UUID;
    v_job1_id := (v_res -> 'job' ->> 'id')::UUID;

    UPDATE public.ingestion_jobs SET status = 'PROCESSING', worker_id = 'w-024', started_at = now() WHERE id = v_job1_id;
    PERFORM public.ingestion_complete_job_tx(
      v_job1_id, 'w-024', 12, 'DIGITAL',
      jsonb_build_array(jsonb_build_object(
        'sourcePage', 1,
        'questionNumber', 1,
        'questionText', '024 hardening sample question',
        'options', jsonb_build_object('A', '1', 'B', '2', 'C', '3', 'D', '4'),
        'suggestedCorrectOption', 'A',
        'suggestedMarks', 3,
        'suggestedNegativeMarks', 0,
        'suggestedTopicLabel', 'Geometry',
        'confidenceScore', 0.90,
        'textFingerprint', 'fp-024-1',
        'extractionFlags', jsonb_build_array('UNKNOWN_TAXONOMY'),
        'validationErrors', '[]'::jsonb
      )),
      jsonb_build_object('pageCount', 12, 'pagesWithZeroQuestions', jsonb_build_array(), 'lowLegibilityPages', jsonb_build_array())
    );
    SELECT id INTO v_draft_id FROM public.extracted_questions WHERE source_document_id = v_doc1_id LIMIT 1;

    -- 2. Negative DB-side role verification tests
    -- 2a. Staff user with missing role in user_roles
    v_threw := false;
    BEGIN
      PERFORM * FROM public.admin_set_source_document_expected_questions_tx(
        v_user_no_role, 'content_manager', v_doc1_id, 50, true
      );
    EXCEPTION WHEN SQLSTATE '42501' THEN v_threw := true; END;
    IF NOT v_threw THEN RAISE EXCEPTION 'Expected missing user_roles row to fail with 42501'; END IF;

    -- 2b. Inactive/suspended staff profile even with admin user_roles entry
    v_threw := false;
    BEGIN
      PERFORM * FROM public.admin_set_source_document_expected_questions_tx(
        v_user_inactive, 'admin', v_doc1_id, 50, true
      );
    EXCEPTION WHEN SQLSTATE '42501' THEN v_threw := true; END;
    IF NOT v_threw THEN RAISE EXCEPTION 'Expected inactive staff to fail with 42501'; END IF;

    -- 2c. Non-staff profile
    v_threw := false;
    BEGIN
      PERFORM * FROM public.admin_verify_extracted_classification_tx(
        v_user_student, 'reviewer', v_draft_id, v_subj6_id, v_sec6_id, 'Geometry', NULL
      );
    EXCEPTION WHEN SQLSTATE '42501' THEN v_threw := true; END;
    IF NOT v_threw THEN RAISE EXCEPTION 'Expected student actor to fail with 42501'; END IF;

    -- 2d. Mismatched role: reviewer trying to impersonate admin/content_manager in expected-questions RPC
    v_threw := false;
    BEGIN
      PERFORM * FROM public.admin_set_source_document_expected_questions_tx(
        v_user_rev, 'admin', v_doc1_id, 50, true
      );
    EXCEPTION WHEN SQLSTATE '42501' THEN v_threw := true; END;
    IF NOT v_threw THEN RAISE EXCEPTION 'Expected reviewer impersonating admin to fail user_roles check'; END IF;

    -- 2e. Mismatched role: content_manager trying to impersonate reviewer/admin in verify-classification RPC
    v_threw := false;
    BEGIN
      PERFORM * FROM public.admin_verify_extracted_classification_tx(
        v_user_cm, 'reviewer', v_draft_id, v_subj6_id, v_sec6_id, 'Geometry', NULL
      );
    EXCEPTION WHEN SQLSTATE '42501' THEN v_threw := true; END;
    IF NOT v_threw THEN RAISE EXCEPTION 'Expected content_manager impersonating reviewer to fail user_roles check'; END IF;

    -- 2f. Revoked role failure: grant content_manager to v_user_no_role, revoke it, then fail
    INSERT INTO public.user_roles (user_id, role, granted_by) VALUES (v_user_no_role, 'content_manager', v_user_cm);
    DELETE FROM public.user_roles WHERE user_id = v_user_no_role AND role = 'content_manager';
    v_threw := false;
    BEGIN
      PERFORM * FROM public.admin_set_source_document_expected_questions_tx(
        v_user_no_role, 'content_manager', v_doc1_id, 50, true
      );
    EXCEPTION WHEN SQLSTATE '42501' THEN v_threw := true; END;
    IF NOT v_threw THEN RAISE EXCEPTION 'Expected revoked role to fail with 42501'; END IF;

    -- 3. Explicit source-PDF comparison attestation checks
    -- 3a. Missing p_source_pdf_compared=true rejects numeric count
    v_threw := false;
    BEGIN
      PERFORM * FROM public.admin_set_source_document_expected_questions_tx(
        v_user_cm, 'content_manager', v_doc1_id, 50, false
      );
    EXCEPTION WHEN SQLSTATE '22023' THEN v_threw := true; END;
    IF NOT v_threw THEN RAISE EXCEPTION 'Expected missing p_source_pdf_compared attestation to fail'; END IF;

    -- 3b. Valid attested expected count records attestation provenance & audit entry
    SELECT * INTO v_doc_rec
    FROM public.admin_set_source_document_expected_questions_tx(
      v_user_cm, 'content_manager', v_doc1_id, 50, true
    );
    IF NOT v_doc_rec.expected_question_count_pdf_compared
       OR v_doc_rec.expected_question_count_attested_by <> v_user_cm
       OR v_doc_rec.expected_question_count_attested_at IS NULL THEN
      RAISE EXCEPTION 'Expected source-PDF comparison attestation metadata to be persisted';
    END IF;

    SELECT * INTO v_audit_rec
    FROM public.admin_audit_logs
    WHERE action = 'INGESTION_DOCUMENT_EXPECTED_COUNT_UPDATED'
      AND target_id = v_doc1_id::text
    ORDER BY created_at DESC
    LIMIT 1;
    IF COALESCE((v_audit_rec.metadata_json ->> 'sourcePdfCompared')::BOOLEAN, false) IS NOT TRUE
       OR (v_audit_rec.metadata_json ->> 'attestedBy')::UUID <> v_user_cm THEN
      RAISE EXCEPTION 'Expected audit log to capture sourcePdfCompared attestation metadata: %', v_audit_rec.metadata_json;
    END IF;

    -- Verify reporting detail exposes attestation without answer keys
    v_detail := public.admin_get_paper_readiness_detail_raw('source_document', v_doc1_id);
    IF COALESCE(((v_detail -> 'sourceDocuments' -> 0) ->> 'expectedQuestionCountPdfCompared')::BOOLEAN, false) IS NOT TRUE THEN
      RAISE EXCEPTION 'Expected detail sourceDocuments[0].expectedQuestionCountPdfCompared=true';
    END IF;

    -- 3c. Unattested pre-024/direct expected_question_count row stays UNMEASURED / UNATTESTED in coverage RPC
    UPDATE public.source_documents
    SET
      expected_question_count_pdf_compared = false,
      expected_question_count_attested_by = NULL,
      expected_question_count_attested_at = NULL
    WHERE id = v_doc1_id;
    v_cov := public.admin_get_content_coverage_raw(v_exam_id, 6, 2020, NULL, NULL, NULL, NULL);
    SELECT elem INTO v_row FROM jsonb_array_elements(v_cov -> 'items') AS elem WHERE elem ->> 'sourceDocumentId' = v_doc1_id::text LIMIT 1;
    IF (v_row ->> 'expectedQuestionCount') IS NOT NULL
       OR COALESCE((v_row ->> 'expectedQuestionCountUnattested')::BOOLEAN, false) IS NOT TRUE
       OR COALESCE((v_row ->> 'expectedQuestionCountPdfCompared')::BOOLEAN, true) IS TRUE THEN
      RAISE EXCEPTION 'Expected unattested expected_question_count to be treated as unmeasured/unattested, got: %', v_row;
    END IF;

    -- 3d. Re-attest cleanly, then verify PDF replacement invalidates attestation
    PERFORM * FROM public.admin_set_source_document_expected_questions_tx(
      v_user_cm, 'content_manager', v_doc1_id, 50, true
    );
    UPDATE public.source_documents
    SET sha256_checksum = repeat('9', 64)
    WHERE id = v_doc1_id
    RETURNING * INTO v_doc_rec;
    IF v_doc_rec.expected_question_count IS NOT NULL
       OR v_doc_rec.expected_question_count_pdf_compared IS TRUE
       OR v_doc_rec.expected_question_count_attested_by IS NOT NULL THEN
      RAISE EXCEPTION 'Expected PDF checksum replacement to clear attestation & expected count';
    END IF;

    -- 3e. Job retry clears attestation
    PERFORM * FROM public.admin_set_source_document_expected_questions_tx(
      v_user_cm, 'content_manager', v_doc1_id, 50, true
    );
    UPDATE public.ingestion_jobs SET status = 'FAILED' WHERE id = v_job1_id;
    PERFORM public.ingestion_retry_or_cancel_job_tx(v_user_cm, 'content_manager', v_job1_id, 'retry');
    SELECT * INTO v_doc_rec FROM public.source_documents WHERE id = v_doc1_id;
    IF v_doc_rec.expected_question_count IS NOT NULL OR v_doc_rec.expected_question_count_pdf_compared IS TRUE THEN
      RAISE EXCEPTION 'Expected job retry to invalidate attestation & expected count';
    END IF;

    -- 3f. Reprocess revision 2 resets attestation
    UPDATE public.ingestion_jobs SET status = 'PROCESSING', worker_id = 'w-024-r1', started_at = now() WHERE id = v_job1_id;
    PERFORM public.ingestion_complete_job_tx(
      v_job1_id, 'w-024-r1', 12, 'DIGITAL', '[]'::jsonb,
      jsonb_build_object('pageCount', 12, 'pagesWithZeroQuestions', jsonb_build_array(), 'lowLegibilityPages', jsonb_build_array())
    );
    PERFORM * FROM public.admin_set_source_document_expected_questions_tx(
      v_user_cm, 'content_manager', v_doc1_id, 50, true
    );
    v_res := public.ingestion_create_batch_document_and_job_tx(
      v_user_cm, 'content_manager', v_batch2_id, 'Phase 4.2 Reprocess 024', 1,
      v_exam_id, 6, 2020, 'en', NULL, 'aissee-2020-c6.pdf', 'exam-source-pdfs', 'batches/024/aissee-2020-c6-rev2.pdf',
      204800, repeat('9', 64), 2, 'DIGITAL', 'NTA Official', 'https://example.org/2020', true, 'Cleared', 'EXPLICIT_REPROCESS', true
    );
    v_doc2_id := (v_res -> 'sourceDocument' ->> 'id')::UUID;
    v_job2_id := (v_res -> 'job' ->> 'id')::UUID;
    UPDATE public.ingestion_jobs SET status = 'PROCESSING', worker_id = 'w-024-r2', started_at = now() WHERE id = v_job2_id;
    PERFORM public.ingestion_complete_job_tx(
      v_job2_id, 'w-024-r2', 12, 'DIGITAL', '[]'::jsonb,
      jsonb_build_object('pageCount', 12, 'pagesWithZeroQuestions', jsonb_build_array(), 'lowLegibilityPages', jsonb_build_array())
    );
    v_cov := public.admin_get_content_coverage_raw(v_exam_id, 6, 2020, NULL, NULL, NULL, NULL);
    SELECT elem INTO v_row FROM jsonb_array_elements(v_cov -> 'items') AS elem WHERE elem ->> 'sourceDocumentId' = v_doc2_id::text LIMIT 1;
    IF v_row IS NULL
       OR (v_row ->> 'expectedQuestionCount') IS NOT NULL
       OR COALESCE((v_row ->> 'expectedQuestionCountPdfCompared')::BOOLEAN, true) IS TRUE THEN
      RAISE EXCEPTION 'Expected reprocess rev 2 to reset expectedQuestionCount & attestation, got: %', v_row;
    END IF;

    -- 4. Positive classification verification with verified reviewer role in user_roles
    SELECT * INTO v_draft_rec
    FROM public.admin_verify_extracted_classification_tx(
      v_user_rev, 'reviewer', v_draft_id, v_subj6_id, v_sec6_id, 'Geometry', 'Verified with user_roles check'
    );
    IF v_draft_rec.classification_verified_by <> v_user_rev THEN
      RAISE EXCEPTION 'Expected independent reviewer verification to succeed with user_roles';
    END IF;

    RAISE EXCEPTION 'migration_024_postgres_integration rollback cleanup' USING ERRCODE = 'P0999';
  EXCEPTION
    WHEN SQLSTATE 'P0999' THEN
      RESET ROLE;
  END;
END $$;
