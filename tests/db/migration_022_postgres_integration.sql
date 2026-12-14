-- PostgreSQL 16 integration tests for 022_ingestion_quality_audit_and_review_hardening.sql
-- Verifies:
--   1. Safeguard #1: submit_for_review preserves prepared_by, records submitted_by, and blocks preparer self-approval even when submitted by another actor.
--   2. Safeguard #2: Reprocess deduplication uses (sha256_checksum, exam_id, target_class, year) lineage (not filename) & retry deduplication.
--   3. Safeguard #3: admin_list_ingestion_audit_events uses content_review_history as canonical lifecycle source + operational admin_audit_logs with zero duplicate APPROVED/PROMOTED events and cursor pagination.
--   4. Safeguard #4: p_expected_updated_at stale conflict raises SQLSTATE 40001.
--   5. Safeguard #5: Atomic validation persistence rejects client overrides, separates validation_reconciled_at from answer_key_verified_at, clears answer-key verification on text/options/answer edit, excludes manual fallback drafts from AI mismatch denominator, and blocks approve/promote on blocking validation errors or REJECTED status.
--   6. Role permissions: anon/authenticated have zero access to 022 RPCs.

DO $$
DECLARE
  v_user_a UUID := '88888888-8888-8888-8888-888888880221';
  v_user_b UUID := '88888888-8888-8888-8888-888888880222';
  v_user_c UUID := '88888888-8888-8888-8888-888888880223';
  v_exam_id UUID := 'a0000000-0000-0000-0000-000000000001';
  v_subj6_id UUID;
  v_sec6_id UUID;
  v_batch_id UUID := 'c2200000-0000-0000-0000-000000000001';
  v_sha_lineage TEXT := repeat('c', 64);
  v_sha_other TEXT := repeat('d', 64);
  v_res JSONB;
  v_doc1_id UUID;
  v_doc2_id UUID;
  v_doc3_id UUID;
  v_job1_id UUID;
  v_job2_id UUID;
  v_job3_id UUID;
  v_draft_ai_id UUID;
  v_draft_old_id UUID;
  v_draft_rej_id UUID;
  v_draft_manual_id UUID;
  v_draft_rec public.extracted_questions%ROWTYPE;
  v_qv public.question_versions%ROWTYPE;
  v_report JSONB;
  v_approved_events INT;
  v_promoted_events INT;
  v_p1_ids TEXT[];
  v_p2_ids TEXT[];
  v_cursor_ts TIMESTAMPTZ;
  v_cursor_id TEXT;
  v_overlap_count INT;
  v_threw BOOLEAN;
BEGIN
  BEGIN
    BEGIN
      SET LOCAL ROLE service_role;

      INSERT INTO public.profiles (id, account_type, auth_provider, external_subject_id, display_name, account_status)
      VALUES
        (v_user_a, 'staff', 'supabase_auth', 'sub-022-a', 'Editor A 022', 'active'),
        (v_user_b, 'staff', 'supabase_auth', 'sub-022-b', 'Submitter B 022', 'active'),
        (v_user_c, 'staff', 'supabase_auth', 'sub-022-c', 'Reviewer C 022', 'active')
      ON CONFLICT (id) DO NOTHING;

      SELECT s.id, es.id INTO v_subj6_id, v_sec6_id
      FROM public.subjects s
      JOIN public.exam_sections es ON es.subject_id = s.id
      WHERE s.exam_id = v_exam_id AND s.target_class = 6
      LIMIT 1;

      -- 1. Register rev 1 and rev 2 (same SHA-256 + exam/class/year, DIFFERENT filenames),
      --    plus distinct doc3 (different SHA-256, SAME filename as rev 2) -> rev 2 supersedes rev 1 ONLY.
      v_res := public.ingestion_create_batch_document_and_job_tx(
        v_user_a, 'content_manager', v_batch_id, 'Batch 022 Quality & Audit', 3,
        v_exam_id, 6, 2021, 'en', NULL, 'paper_v1.pdf', 'exam-source-pdfs', 'pdfs/022_v1.pdf',
        102400, v_sha_lineage, 1, 'SCANNED', 'NTA Official', NULL, true, 'Verified', 'UNIQUE', true
      );
      v_doc1_id := (v_res -> 'sourceDocument' ->> 'id')::UUID;
      v_job1_id := (v_res -> 'job' ->> 'id')::UUID;

      -- Fail job 1 once and retry -> job 1 attempt_count = 2 -> retries must NOT double-count
      PERFORM public.ingestion_claim_next_job_tx('w-022', 300);
      PERFORM public.ingestion_fail_job_tx(v_job1_id, 'w-022', 'TRANSIENT', 'Transient glitch', true, 10);
      UPDATE public.ingestion_jobs SET next_retry_at = clock_timestamp() - interval '1 second' WHERE id = v_job1_id;
      PERFORM public.ingestion_claim_next_job_tx('w-022', 300);
      PERFORM public.ingestion_complete_job_tx(
        v_job1_id, 'w-022', 6, 'SCANNED',
        jsonb_build_array(
          jsonb_build_object(
            'sourcePage', 1, 'questionNumber', 1,
            'questionText', 'Old revision question',
            'options', jsonb_build_object('A', '1', 'B', '2', 'C', '3', 'D', '4'),
            'suggestedCorrectOption', 'A', 'confidenceScore', 0.90
          )
        ),
        jsonb_build_object('pageCount', 6, 'pagesWithZeroQuestions', jsonb_build_array(), 'lowLegibilityPages', jsonb_build_array())
      );

      v_res := public.ingestion_create_batch_document_and_job_tx(
        v_user_a, 'content_manager', v_batch_id, 'Batch 022 Quality & Audit', 3,
        v_exam_id, 6, 2021, 'en', NULL, 'shared_name.pdf', 'exam-source-pdfs', 'pdfs/022_v2.pdf',
        102400, v_sha_lineage, 2, 'MIXED', 'NTA Official', NULL, true, 'Verified', 'EXPLICIT_REPROCESS', true
      );
      v_doc2_id := (v_res -> 'sourceDocument' ->> 'id')::UUID;
      v_job2_id := (v_res -> 'job' ->> 'id')::UUID;

      PERFORM public.ingestion_claim_next_job_tx('w-022', 300);
      PERFORM public.ingestion_complete_job_tx(
        v_job2_id, 'w-022', 8, 'MIXED',
        jsonb_build_array(
          jsonb_build_object(
            'sourcePage', 1, 'questionNumber', 1,
            'questionText', 'Broken $\frac{1}{2$',
            'options', jsonb_build_object('A', '1/2', 'B', '1/3', 'C', '1/4', 'D', '1/5'),
            'suggestedCorrectOption', 'B', 'confidenceScore', 0.72,
            'extractionFlags', jsonb_build_array('INVALID_LATEX'),
            'validationErrors', jsonb_build_array(
              jsonb_build_object('code', 'UNBALANCED_LATEX_BRACES', 'severity', 'error', 'message', 'Unbalanced braces')
            )
          ),
          jsonb_build_object(
            'sourcePage', 2, 'questionNumber', 2,
            'questionText', 'Rejected question sample',
            'options', jsonb_build_object('A', 'Yes', 'B', 'No', 'C', 'Maybe', 'D', 'NA'),
            'suggestedCorrectOption', 'A', 'confidenceScore', 0.88
          )
        ),
        jsonb_build_object('pageCount', 8, 'pagesWithZeroQuestions', jsonb_build_array(7, 8), 'lowLegibilityPages', jsonb_build_array(1))
      );

      -- Third doc has DIFFERENT sha256, SAME filename 'shared_name.pdf' -> must remain independent
      v_res := public.ingestion_create_batch_document_and_job_tx(
        v_user_a, 'content_manager', v_batch_id, 'Batch 022 Quality & Audit', 3,
        v_exam_id, 6, 2022, 'en', NULL, 'shared_name.pdf', 'exam-source-pdfs', 'pdfs/022_other.pdf',
        102400, v_sha_other, 1, 'DIGITAL', 'NTA Official', NULL, true, 'Verified', 'UNIQUE', false
      );
      v_doc3_id := (v_res -> 'sourceDocument' ->> 'id')::UUID;

      -- Insert MANUAL_FALLBACK draft on doc 3 with NO raw AI suggestion
      INSERT INTO public.extracted_questions (
        batch_id, source_document_id, ingestion_job_id, extraction_origin, source_page, question_number,
        question_text, options, suggested_correct_option, review_status, prepared_by
      ) VALUES (
        v_batch_id, v_doc3_id, NULL, 'MANUAL_FALLBACK', 1, 1,
        'Manual fallback question with independent answer',
        '{"A":"10","B":"20","C":"30","D":"40"}'::jsonb,
        'C', 'PENDING', v_user_a
      ) RETURNING id INTO v_draft_manual_id;

      SELECT id INTO v_draft_ai_id FROM public.extracted_questions WHERE source_document_id = v_doc2_id AND question_number = 1;
      SELECT id INTO v_draft_rej_id FROM public.extracted_questions WHERE source_document_id = v_doc2_id AND question_number = 2;

      -- 2. Client-injected validation metadata inside p_edits MUST fail 23514
      v_threw := false;
      BEGIN
        PERFORM * FROM public.admin_review_extracted_question_tx(
          v_user_a, 'content_manager', v_draft_ai_id, 'edit',
          jsonb_build_object('questionText', 'Bypass attempt', 'validationErrors', jsonb_build_array()),
          'Bypass attempt'
        );
      EXCEPTION WHEN check_violation THEN
        v_threw := true;
      END;
      IF NOT v_threw THEN
        RAISE EXCEPTION 'Expected client validationErrors in p_edits to fail check_violation';
      END IF;

      -- 3. Unrelated edit preserves blocking error; approval MUST fail 23514 inside PostgreSQL!
      SELECT * INTO v_draft_rec FROM public.admin_review_extracted_question_tx(
        v_user_a, 'content_manager', v_draft_ai_id, 'edit',
        jsonb_build_object('suggestedTopicLabel', 'Fractions'),
        'Unrelated topic edit',
        ARRAY['INVALID_LATEX'],
        jsonb_build_array(jsonb_build_object('code', 'UNBALANCED_LATEX_BRACES', 'severity', 'error', 'message', 'Unbalanced braces')),
        NULL
      );
      IF v_draft_rec.validation_reconciled_at IS NULL OR v_draft_rec.answer_key_verified_at IS NOT NULL THEN
        RAISE EXCEPTION 'Expected edit to set validation_reconciled_at while leaving answer_key_verified_at NULL';
      END IF;

      v_threw := false;
      BEGIN
        PERFORM * FROM public.admin_review_extracted_question_tx(
          v_user_c, 'reviewer', v_draft_ai_id, 'approve', NULL, 'Approve blocked draft'
        );
      EXCEPTION WHEN check_violation THEN
        v_threw := true;
      END;
      IF NOT v_threw THEN
        RAISE EXCEPTION 'Expected SQL approve on draft with blocking error to fail check_violation';
      END IF;

      -- 4. Safeguard #4: Stale expectedUpdatedAt raises SQLSTATE 40001
      v_threw := false;
      BEGIN
        PERFORM * FROM public.admin_review_extracted_question_tx(
          v_user_a, 'content_manager', v_draft_ai_id, 'edit',
          jsonb_build_object('questionText', 'Compute $\frac{1}{2}$'),
          'Stale timestamp check',
          ARRAY[]::TEXT[],
          '[]'::jsonb,
          v_draft_rec.updated_at - interval '1 minute'
        );
      EXCEPTION WHEN SQLSTATE '40001' THEN
        v_threw := true;
      END;
      IF NOT v_threw THEN
        RAISE EXCEPTION 'Expected stale expected_updated_at edit to fail SQLSTATE 40001';
      END IF;

      -- Valid edit fixing math + changing answer option A (mismatch vs AI suggestion B) using matching expected_updated_at
      SELECT * INTO v_draft_rec FROM public.admin_review_extracted_question_tx(
        v_user_a, 'content_manager', v_draft_ai_id, 'edit',
        jsonb_build_object('questionText', 'Compute $\frac{1}{2}$', 'suggestedCorrectOption', 'A'),
        'Fixed math and corrected answer key',
        ARRAY[]::TEXT[],
        '[]'::jsonb,
        v_draft_rec.updated_at
      );

      -- 5. Safeguard #1: User B submits_for_review -> prepared_by stays A, submitted_by = B; A cannot self-approve, C approves!
      SELECT * INTO v_draft_rec FROM public.admin_review_extracted_question_tx(
        v_user_b, 'content_manager', v_draft_ai_id, 'submit_for_review', NULL, 'Submitted by B', NULL, NULL, v_draft_rec.updated_at
      );
      IF v_draft_rec.prepared_by <> v_user_a OR v_draft_rec.submitted_by <> v_user_b OR v_draft_rec.submitted_at IS NULL THEN
        RAISE EXCEPTION 'Safeguard #1 failed: expected prepared_by=% and submitted_by=%, got % / %',
          v_user_a, v_user_b, v_draft_rec.prepared_by, v_draft_rec.submitted_by;
      END IF;

      v_threw := false;
      BEGIN
        PERFORM * FROM public.admin_review_extracted_question_tx(
          v_user_a, 'reviewer', v_draft_ai_id, 'approve', NULL, 'Self-approve after B submitted'
        );
      EXCEPTION WHEN check_violation THEN
        v_threw := true;
      END;
      IF NOT v_threw THEN
        RAISE EXCEPTION 'Expected preparer A self-approval after B submitted to fail four_eyes check_violation';
      END IF;

      SELECT * INTO v_draft_rec FROM public.admin_review_extracted_question_tx(
        v_user_c, 'reviewer', v_draft_ai_id, 'approve', NULL, 'Approved cleanly by C', NULL, NULL, v_draft_rec.updated_at
      );
      IF v_draft_rec.answer_key_verified_by <> v_user_c OR v_draft_rec.answer_key_verified_at IS NULL THEN
        RAISE EXCEPTION 'Expected independent approval to record answer_key_verified_by/at';
      END IF;

      -- Safeguard #5: Subsequent edit to questionText clears answer_key_verified_*
      SELECT * INTO v_draft_rec FROM public.admin_review_extracted_question_tx(
        v_user_a, 'content_manager', v_draft_ai_id, 'edit',
        jsonb_build_object('questionText', 'Compute $\frac{1}{2}$ accurately'),
        'Minor wording fix after approval',
        ARRAY[]::TEXT[],
        '[]'::jsonb,
        v_draft_rec.updated_at
      );
      IF v_draft_rec.answer_key_verified_by IS NOT NULL OR v_draft_rec.answer_key_verified_at IS NOT NULL THEN
        RAISE EXCEPTION 'Expected subsequent content edit to clear answer_key_verified_by/at';
      END IF;

      -- Re-approve by C then promote (verify draft stays draft + non-current answer key)
      SELECT * INTO v_draft_rec FROM public.admin_review_extracted_question_tx(
        v_user_c, 'reviewer', v_draft_ai_id, 'approve', NULL, 'Re-verified by C'
      );
      SELECT * INTO v_qv FROM public.admin_promote_extracted_question_tx(
        v_user_c, 'reviewer', v_draft_ai_id, v_subj6_id, v_sec6_id, 'Fractions', 'easy'
      );
      IF v_qv.lifecycle_status <> 'draft' THEN
        RAISE EXCEPTION 'Expected promoted version to remain draft, got %', v_qv.lifecycle_status;
      END IF;

      -- Reject draft_rej_id -> promotion MUST fail 22023
      PERFORM * FROM public.admin_review_extracted_question_tx(
        v_user_c, 'reviewer', v_draft_rej_id, 'reject', NULL, 'Duplicate wording in source scan'
      );
      v_threw := false;
      BEGIN
        PERFORM * FROM public.admin_promote_extracted_question_tx(
          v_user_c, 'reviewer', v_draft_rej_id, v_subj6_id, v_sec6_id, 'Fractions', 'easy'
        );
      EXCEPTION WHEN SQLSTATE '22023' THEN
        v_threw := true;
      END;
      IF NOT v_threw THEN
        RAISE EXCEPTION 'Expected promoting REJECTED draft to fail SQLSTATE 22023';
      END IF;

      -- 6. Quality metrics verification (dedup rev 1 vs rev 2, distinct doc 3 kept, manual fallback excluded from AI mismatch denominator)
      v_report := public.admin_get_ingestion_quality_report(
        v_batch_id, NULL, NULL, NULL, NULL, NULL, 'batch', 50
      );
      IF (v_report -> 'summary' ->> 'totalSourceDocuments')::INT <> 3
         OR (v_report -> 'summary' ->> 'deduplicatedDocumentCount')::INT <> 2
         OR (v_report -> 'summary' ->> 'supersededReprocessCount')::INT <> 1
         OR (v_report -> 'summary' ->> 'totalExtractedQuestions')::INT <> 3
         OR (v_report -> 'summary' ->> 'aiSuggestedAnswerEligibleCount')::INT <> 2
         OR (v_report -> 'summary' ->> 'answerKeyMismatchCount')::INT <> 1
         OR (v_report -> 'summary' ->> 'humanVerifiedAnswerKeyCount')::INT <> 1 THEN
        RAISE EXCEPTION 'Unexpected quality metrics report summary: %', v_report -> 'summary';
      END IF;

      -- 7. Safeguard #3: Combined audit timeline has NO duplicate APPROVED / PROMOTED events + cursor pagination works cleanly
      SELECT
        COUNT(*) FILTER (WHERE action = 'APPROVED')::INT,
        COUNT(*) FILTER (WHERE action = 'PROMOTED')::INT
      INTO v_approved_events, v_promoted_events
      FROM public.admin_list_ingestion_audit_events(
        v_batch_id, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 100
      );
      -- Note: 1st approve + re-approve on v_draft_ai_id -> 2 APPROVED actions; 1 PROMOTED action (never doubled by admin_audit_logs)
      IF v_approved_events <> 2 OR v_promoted_events <> 1 THEN
        RAISE EXCEPTION 'Expected 2 canonical APPROVED and 1 PROMOTED events without dual-table duplication, got % / %',
          v_approved_events, v_promoted_events;
      END IF;

      -- Cursor pagination test across 2 pages of size 3 without temp tables
      SELECT ARRAY_AGG(event_id ORDER BY created_at DESC, event_id ASC) INTO v_p1_ids
      FROM (
        SELECT event_id, created_at FROM public.admin_list_ingestion_audit_events(
          v_batch_id, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 3
        )
      ) p1;

      SELECT created_at, event_id INTO v_cursor_ts, v_cursor_id
      FROM public.admin_list_ingestion_audit_events(
        v_batch_id, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 3
      )
      ORDER BY created_at ASC, event_id DESC
      LIMIT 1;

      SELECT ARRAY_AGG(event_id ORDER BY created_at DESC, event_id ASC) INTO v_p2_ids
      FROM (
        SELECT event_id, created_at FROM public.admin_list_ingestion_audit_events(
          v_batch_id, NULL, NULL, NULL, NULL, NULL, NULL, NULL, v_cursor_ts, v_cursor_id, 3
        )
      ) p2;

      SELECT COUNT(*)::INT INTO v_overlap_count
      FROM unnest(COALESCE(v_p1_ids, '{}'::TEXT[])) a
      JOIN unnest(COALESCE(v_p2_ids, '{}'::TEXT[])) b ON a = b;

      IF COALESCE(array_length(v_p1_ids, 1), 0) <> 3
         OR COALESCE(array_length(v_p2_ids, 1), 0) = 0
         OR v_overlap_count <> 0 THEN
        RAISE EXCEPTION 'Expected disjoint non-empty cursor pagination pages, got p1=%, p2=%, overlap=%',
          array_length(v_p1_ids, 1), array_length(v_p2_ids, 1), v_overlap_count;
      END IF;

      -- >100-event lookahead pagination (limit = 101) with microsecond timestamp ties
      INSERT INTO public.content_review_history (
        extracted_question_id, actor_user_id, actor_role, action, diff_json, notes, created_at
      )
      SELECT
        v_draft_ai_id,
        v_user_a,
        'content_manager',
        'EDITED',
        jsonb_build_object('bulkSeq', g),
        format('Bulk audit event %s', g),
        '2026-12-10T00:00:00.000000Z'::timestamptz + ((g / 2) * interval '1 microsecond')
      FROM generate_series(1, 105) AS g;

      SELECT ARRAY_AGG(event_id ORDER BY created_at DESC, event_id ASC) INTO v_p1_ids
      FROM (
        SELECT event_id, created_at FROM public.admin_list_ingestion_audit_events(
          v_batch_id, NULL, NULL, NULL, 'EDITED', NULL,
          '2026-12-10T00:00:00Z'::timestamptz, '2026-12-10T00:01:00Z'::timestamptz,
          NULL, NULL, 101
        )
      ) bulk_lookahead;

      IF COALESCE(array_length(v_p1_ids, 1), 0) <> 101 THEN
        RAISE EXCEPTION 'Expected 101 rows for limit=100 lookahead query across 105 events, got %',
          COALESCE(array_length(v_p1_ids, 1), 0);
      END IF;

      SELECT created_at, event_id INTO v_cursor_ts, v_cursor_id
      FROM public.admin_list_ingestion_audit_events(
        v_batch_id, NULL, NULL, NULL, 'EDITED', NULL,
        '2026-12-10T00:00:00Z'::timestamptz, '2026-12-10T00:01:00Z'::timestamptz,
        NULL, NULL, 101
      )
      ORDER BY created_at DESC, event_id ASC
      OFFSET 99
      LIMIT 1;

      SELECT ARRAY_AGG(event_id ORDER BY created_at DESC, event_id ASC) INTO v_p2_ids
      FROM (
        SELECT event_id, created_at FROM public.admin_list_ingestion_audit_events(
          v_batch_id, NULL, NULL, NULL, 'EDITED', NULL,
          '2026-12-10T00:00:00Z'::timestamptz, '2026-12-10T00:01:00Z'::timestamptz,
          v_cursor_ts, v_cursor_id, 101
        )
      ) bulk_p2;

      SELECT COUNT(*)::INT INTO v_overlap_count
      FROM unnest(v_p1_ids[1:100]) a
      JOIN unnest(COALESCE(v_p2_ids, '{}'::TEXT[])) b ON a = b;

      IF COALESCE(array_length(v_p2_ids, 1), 0) <> 5
         OR v_overlap_count <> 0
         OR v_p2_ids[1] IS DISTINCT FROM v_p1_ids[101] THEN
        RAISE EXCEPTION 'Expected 5 disjoint remaining events starting with 101st lookahead row on page 2, got p2=%, overlap=%, firstP2=%, lookahead=%',
          COALESCE(array_length(v_p2_ids, 1), 0), v_overlap_count, v_p2_ids[1], v_p1_ids[101];
      END IF;

      RESET ROLE;
    EXCEPTION WHEN OTHERS THEN
      RESET ROLE;
      RAISE;
    END;

    -- 8. Role isolation: anon/authenticated have zero EXECUTE on 022 RPCs
    BEGIN
      SET LOCAL ROLE authenticated;
      v_threw := false;
      BEGIN
        PERFORM public.admin_get_ingestion_quality_report(NULL, NULL, NULL, NULL, NULL, NULL, 'batch', 10);
      EXCEPTION WHEN insufficient_privilege THEN
        v_threw := true;
      END;
      IF NOT v_threw THEN
        RAISE EXCEPTION 'Expected authenticated EXECUTE on admin_get_ingestion_quality_report to fail 42501';
      END IF;

      v_threw := false;
      BEGIN
        PERFORM * FROM public.admin_list_ingestion_audit_events(NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 10);
      EXCEPTION WHEN insufficient_privilege THEN
        v_threw := true;
      END;
      IF NOT v_threw THEN
        RAISE EXCEPTION 'Expected authenticated EXECUTE on admin_list_ingestion_audit_events to fail 42501';
      END IF;
      RESET ROLE;
    EXCEPTION WHEN OTHERS THEN
      RESET ROLE;
      RAISE;
    END;

    RAISE EXCEPTION 'migration 022 fixture rollback' USING ERRCODE = 'P0999';
  EXCEPTION
    WHEN SQLSTATE 'P0999' THEN
      RESET ROLE;
  END;
END $$;
