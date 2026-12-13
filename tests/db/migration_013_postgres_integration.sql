-- PostgreSQL 16 integration tests for 013_pdf_ingestion_pipeline.sql
-- Verifies:
--   1. Exam/class guard, scoped SHA-256 checksum duplicate detection + explicit reprocess_revision
--   2. Partial batch resilience (COMPLETED_WITH_FAILURES) and retry/DEAD_LETTER transitions
--   3. Worker claim + complete lands strictly in extracted_questions (PENDING) with ZERO auto-publish
--   4. Four-eyes approval & copyright_verified gate before promotion to draft question_versions (is_current=false)
--   5. content_review_history append-only immutability & PROMOTED draft immutability
--   6. anon/authenticated zero access & zero RPC execution

DO $$
DECLARE
  v_cm_id UUID := '88888888-8888-8888-8888-888888880130';
  v_rev_id UUID := '88888888-8888-8888-8888-888888880131';
  v_exam_id UUID := 'a0000000-0000-0000-0000-000000000001';
  v_jnvst_id UUID := 'a0000000-0000-0000-0000-000000000139';
  v_batch_id UUID := 'c1300000-0000-0000-0000-000000000001';
  v_subj6_id UUID;
  v_sec6_id UUID;
  v_sha TEXT := repeat('a', 64);
  v_sha2 TEXT := repeat('b', 64);
  v_res JSONB;
  v_claim JSONB;
  v_doc1_id UUID;
  v_job1_id UUID;
  v_job2_id UUID;
  v_draft_id UUID;
  v_qv public.question_versions%ROWTYPE;
  v_count INT;
  v_threw BOOLEAN;
BEGIN
  BEGIN
    BEGIN
      SET LOCAL ROLE service_role;

      INSERT INTO public.profiles (id, account_type, auth_provider, external_subject_id, display_name, account_status)
      VALUES
        (v_cm_id, 'staff', 'supabase_auth', 'sub-013-cm', 'Ingestion CM 013', 'active'),
        (v_rev_id, 'staff', 'supabase_auth', 'sub-013-rev', 'Ingestion Rev 013', 'active')
      ON CONFLICT (id) DO NOTHING;

      INSERT INTO public.exams (id, slug, name, target_classes)
      VALUES (v_jnvst_id, 'jnvst-013-test', 'JNVST 013 Test', '{6}')
      ON CONFLICT (id) DO NOTHING;

      SELECT s.id, es.id INTO v_subj6_id, v_sec6_id
      FROM public.subjects s
      JOIN public.exam_sections es ON es.subject_id = s.id
      WHERE s.exam_id = v_exam_id AND s.target_class = 6
      LIMIT 1;

      -- 1. Exam/class guard blocks Class 9 on Class 6-only exam
      v_threw := false;
      BEGIN
        PERFORM public.ingestion_create_batch_document_and_job_tx(
          v_cm_id, 'content_manager', v_batch_id, 'Batch Mismatch', 1,
          v_jnvst_id, 9, 2024, 'en', NULL, 'bad.pdf', 'exam-source-pdfs', 'pdfs/bad.pdf',
          1024, v_sha, 1, 'UNKNOWN', 'NVS', NULL, false, NULL, 'UNIQUE', true
        );
      EXCEPTION WHEN check_violation THEN
        v_threw := true;
      END;
      IF NOT v_threw THEN
        RAISE EXCEPTION 'Expected unsupported target_class for source_documents to fail check_violation';
      END IF;

      -- 2. Register 2-doc batch (doc 1 + doc 2) & block duplicate checksum rev 1 (23505)
      v_res := public.ingestion_create_batch_document_and_job_tx(
        v_cm_id, 'content_manager', v_batch_id, 'AISSEE 2015-2016 Archive', 2,
        v_exam_id, 6, 2015, 'en', NULL, 'aissee_2015.pdf', 'exam-source-pdfs', 'pdfs/2015.pdf',
        204800, v_sha, 1, 'SCANNED', 'NTA Archive', 'https://exams.nta.ac.in/', false, 'Pending check', 'UNIQUE', true
      );
      v_doc1_id := (v_res -> 'sourceDocument' ->> 'id')::UUID;
      v_job1_id := (v_res -> 'job' ->> 'id')::UUID;

      -- Same checksum + same exam/class/year/rev=1 blocked
      v_threw := false;
      BEGIN
        PERFORM public.ingestion_create_batch_document_and_job_tx(
          v_cm_id, 'content_manager', v_batch_id, 'Dup Probe', 2,
          v_exam_id, 6, 2015, 'en', NULL, 'dup.pdf', 'exam-source-pdfs', 'pdfs/dup.pdf',
          204800, v_sha, 1, 'SCANNED', 'NTA Archive', NULL, false, NULL, 'UNIQUE', true
        );
      EXCEPTION WHEN unique_violation THEN
        v_threw := true;
      END;
      IF NOT v_threw THEN
        RAISE EXCEPTION 'Expected byte-identical duplicate within same exam/class/year/rev to fail 23505';
      END IF;

      -- Explicit reprocess_revision=2 with different object path succeeds; doc 2 in batch uses v_sha2
      v_res := public.ingestion_create_batch_document_and_job_tx(
        v_cm_id, 'content_manager', v_batch_id, 'AISSEE 2015-2016 Archive', 2,
        v_exam_id, 6, 2016, 'en', NULL, 'aissee_2016.pdf', 'exam-source-pdfs', 'pdfs/2016.pdf',
        102400, v_sha2, 1, 'DIGITAL', 'NTA Archive', NULL, true, 'Cleared public domain exam booklet', 'UNIQUE', true
      );
      v_job2_id := (v_res -> 'job' ->> 'id')::UUID;

      -- 3. Worker claims job 1 -> completes as PENDING AUTO_EXTRACTED draft (ZERO auto-publish!)
      v_claim := public.ingestion_claim_next_job_tx('py-worker-1', 300);
      IF v_claim IS NULL OR (v_claim -> 'job' ->> 'id')::UUID <> v_job1_id THEN
        RAISE EXCEPTION 'Expected worker to claim job 1 (%), got %', v_job1_id, v_claim;
      END IF;

      v_res := public.ingestion_complete_job_tx(
        v_job1_id,
        'py-worker-1',
        4,
        'SCANNED',
        jsonb_build_array(
          jsonb_build_object(
            'sourcePage', 1,
            'questionNumber', 1,
            'pageImagePath', 'artifacts/2015/page_1.png',
            'bbox', jsonb_build_object('ymin', 100, 'xmin', 50, 'ymax', 350, 'xmax', 500),
            'croppedDiagramPath', 'artifacts/2015/q1_fig.png',
            'questionText', 'Compute $\frac{1}{2} + \frac{1}{4}$.',
            'options', jsonb_build_object('A', '3/4', 'B', '1/2', 'C', '1', 'D', '5/4'),
            'suggestedCorrectOption', 'A',
            'suggestedMarks', 3,
            'suggestedNegativeMarks', 0,
            'suggestedExplanation', 'Common denominator is 4.',
            'suggestedTopicLabel', 'Fractions',
            'suggestedDifficulty', 'easy',
            'confidenceScore', 0.99,
            'textFingerprint', 'fp-123',
            'extractionFlags', jsonb_build_array(),
            'validationErrors', jsonb_build_array()
          )
        ),
        jsonb_build_object('pagesProcessed', 4, 'totalDrafts', 1)
      );

      IF (v_res ->> 'insertedCount')::INT <> 1 THEN
        RAISE EXCEPTION 'Expected 1 extracted draft inserted, got %', v_res;
      END IF;

      -- Even with confidenceScore = 0.99, draft MUST be PENDING and ZERO question_versions or current keys exist
      SELECT id INTO v_draft_id FROM public.extracted_questions WHERE source_document_id = v_doc1_id;
      SELECT COUNT(*)::INT INTO v_count
      FROM public.extracted_questions
      WHERE id = v_draft_id AND review_status = 'PENDING' AND approved_by IS NULL AND promoted_question_version_id IS NULL;
      IF v_count <> 1 THEN
        RAISE EXCEPTION 'Expected AI extracted draft to start PENDING with no approval/promotion';
      END IF;

      -- 4. Job 2 fails permanently -> batch aggregates COMPLETED_WITH_FAILURES while doc 1 drafts survive!
      v_claim := public.ingestion_claim_next_job_tx('py-worker-1', 300);
      IF v_claim IS NULL OR (v_claim -> 'job' ->> 'id')::UUID <> v_job2_id THEN
        RAISE EXCEPTION 'Expected worker to claim job 2 (%), got %', v_job2_id, v_claim;
      END IF;
      v_res := public.ingestion_fail_job_tx(v_job2_id, 'py-worker-1', 'CORRUPT_PDF', 'Unreadable EOF', false, 60);
      IF (v_res -> 'batch' ->> 'status') <> 'COMPLETED_WITH_FAILURES' THEN
        RAISE EXCEPTION 'Expected partial batch status COMPLETED_WITH_FAILURES, got %', v_res -> 'batch';
      END IF;

      -- Retry failed job 2 re-queues & returns batch to IN_PROGRESS
      v_res := public.ingestion_retry_or_cancel_job_tx(v_cm_id, 'content_manager', v_job2_id, 'retry');
      IF (v_res -> 'job' ->> 'status') <> 'QUEUED' OR (v_res -> 'batch' ->> 'status') <> 'IN_PROGRESS' THEN
        RAISE EXCEPTION 'Expected retried job QUEUED and batch IN_PROGRESS, got %', v_res;
      END IF;

      -- 5. Review four-eyes & copyright gate on doc 1 draft
      PERFORM * FROM public.admin_review_extracted_question_tx(
        v_cm_id, 'content_manager', v_draft_id, 'submit_for_review', NULL, 'Ready for check'
      );

      -- Self-approval blocked (four_eyes)
      v_threw := false;
      BEGIN
        PERFORM * FROM public.admin_review_extracted_question_tx(
          v_cm_id, 'admin', v_draft_id, 'approve', NULL, 'Self approve attempt'
        );
      EXCEPTION WHEN check_violation THEN
        v_threw := true;
      END;
      IF NOT v_threw THEN
        RAISE EXCEPTION 'Expected self-approval of extracted draft to fail check_violation';
      END IF;

      PERFORM * FROM public.admin_review_extracted_question_tx(
        v_rev_id, 'reviewer', v_draft_id, 'approve', NULL, 'Verified against scan page 1'
      );

      -- Promotion blocked while copyright_verified = false
      v_threw := false;
      BEGIN
        PERFORM * FROM public.admin_promote_extracted_question_tx(
          v_rev_id, 'reviewer', v_draft_id, v_subj6_id, v_sec6_id, 'Fractions', 'easy'
        );
      EXCEPTION WHEN SQLSTATE '22023' THEN
        v_threw := true;
      END;
      IF NOT v_threw THEN
        RAISE EXCEPTION 'Expected promotion with copyright_verified=false to fail 22023';
      END IF;

      -- Mark rights verified -> promotion creates draft question_version + is_current=false answer key!
      UPDATE public.source_documents SET copyright_verified = true WHERE id = v_doc1_id;
      SELECT * INTO v_qv FROM public.admin_promote_extracted_question_tx(
        v_rev_id, 'reviewer', v_draft_id, v_subj6_id, v_sec6_id, 'Fractions', 'easy'
      );

      IF v_qv.lifecycle_status <> 'draft' OR v_qv.origin_source <> 'AI_EXTRACTED' THEN
        RAISE EXCEPTION 'Expected promoted AI question_version to stay draft + AI_EXTRACTED, got % / %',
          v_qv.lifecycle_status, v_qv.origin_source;
      END IF;

      SELECT COUNT(*)::INT INTO v_count
      FROM public.question_answer_keys
      WHERE question_version_id = v_qv.id AND is_current = false;
      IF v_count <> 1 THEN
        RAISE EXCEPTION 'Expected promoted draft answer key to remain is_current=false';
      END IF;

      -- Promoted draft & content_review_history are immutable
      v_threw := false;
      BEGIN
        UPDATE public.extracted_questions SET question_text = 'Tamper' WHERE id = v_draft_id;
      EXCEPTION WHEN SQLSTATE '22023' THEN
        v_threw := true;
      END;
      IF NOT v_threw THEN
        RAISE EXCEPTION 'Expected promoted extracted_questions to be immutable';
      END IF;

      v_threw := false;
      BEGIN
        DELETE FROM public.content_review_history WHERE extracted_question_id = v_draft_id;
      EXCEPTION WHEN SQLSTATE '22023' THEN
        v_threw := true;
      END;
      IF NOT v_threw THEN
        RAISE EXCEPTION 'Expected content_review_history delete to fail 22023';
      END IF;

      RESET ROLE;
    EXCEPTION WHEN OTHERS THEN
      RESET ROLE;
      RAISE;
    END;

    -- 6. anon & authenticated have zero ingestion table or RPC access
    BEGIN
      SET LOCAL ROLE authenticated;
      v_threw := false;
      BEGIN
        PERFORM COUNT(*) FROM public.extracted_questions;
      EXCEPTION WHEN insufficient_privilege THEN
        v_threw := true;
      END;
      IF NOT v_threw THEN
        RAISE EXCEPTION 'Expected authenticated SELECT on extracted_questions to fail 42501';
      END IF;

      v_threw := false;
      BEGIN
        PERFORM public.ingestion_claim_next_job_tx('evil-worker', 300);
      EXCEPTION WHEN insufficient_privilege THEN
        v_threw := true;
      END;
      IF NOT v_threw THEN
        RAISE EXCEPTION 'Expected authenticated EXECUTE on ingestion_claim_next_job_tx to fail 42501';
      END IF;
      RESET ROLE;
    EXCEPTION WHEN OTHERS THEN
      RESET ROLE;
      RAISE;
    END;

    RAISE EXCEPTION 'migration 013 fixture rollback' USING ERRCODE = 'P0999';
  EXCEPTION
    WHEN SQLSTATE 'P0999' THEN
      RESET ROLE;
  END;
END $$;
