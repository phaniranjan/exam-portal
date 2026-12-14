-- Migration: 024_phase4_2_verification_boundary_hardening.sql
-- Description: Follow-up PR #45 — Forward-only Phase 4.2 verification-boundary hardening
--   1. DB-side role & active-staff enforcement against public.profiles AND public.user_roles
--      in both Phase 4.2 write RPCs via shared helper public.assert_active_staff_role().
--   2. Explicit source-PDF comparison attestation on public.source_documents:
--      - expected_question_count_pdf_compared BOOLEAN NOT NULL DEFAULT false
--      - expected_question_count_attested_by UUID NULL (staff FK)
--      - expected_question_count_attested_at TIMESTAMPTZ NULL
--      - Consistency constraint + audit trail metadata ('sourcePdfCompared', 'attestedBy', 'attestedAt')
--      - Stale invalidation triggers clear BOTH verification & attestation on PDF/lineage/job changes.
--   3. Preserves service_role-only execution boundary on all RPCs & helpers.
--   Note: Forward-fix migration — does NOT alter Migration 023.

BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

-- ============================================================================
-- 1. Additive Source-PDF Comparison Attestation Columns & Invariant
-- ============================================================================
ALTER TABLE public.source_documents
  ADD COLUMN IF NOT EXISTS expected_question_count_pdf_compared BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS expected_question_count_attested_by UUID NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  ADD COLUMN IF NOT EXISTS expected_question_count_attested_at TIMESTAMPTZ NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'chk_source_documents_expected_count_attestation'
      AND conrelid = 'public.source_documents'::regclass
  ) THEN
    ALTER TABLE public.source_documents
      ADD CONSTRAINT chk_source_documents_expected_count_attestation CHECK (
        (expected_question_count_attested_by IS NULL) = (expected_question_count_attested_at IS NULL)
        AND expected_question_count_pdf_compared = (expected_question_count_attested_by IS NOT NULL)
        AND (NOT expected_question_count_pdf_compared OR expected_question_count IS NOT NULL)
      );
  END IF;
END $$;

-- ============================================================================
-- 2. Shared DB-Side Active Staff + user_roles Verification Helper
-- ============================================================================
CREATE OR REPLACE FUNCTION public.assert_active_staff_role(
  p_actor_user_id UUID,
  p_actor_role TEXT,
  p_allowed_roles TEXT[]
)
RETURNS VOID
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
  v_normalized_role TEXT := NULLIF(lower(btrim(COALESCE(p_actor_role, ''))), '');
BEGIN
  IF v_normalized_role IS NULL OR NOT (v_normalized_role = ANY(p_allowed_roles)) THEN
    RAISE EXCEPTION 'Insufficient or unsupported role % for this operation', p_actor_role
      USING ERRCODE = '22023';
  END IF;

  IF p_actor_user_id IS NULL OR NOT EXISTS (
    SELECT 1
    FROM public.profiles p
    WHERE p.id = p_actor_user_id
      AND p.account_type = 'staff'
      AND p.account_status = 'active'
  ) THEN
    RAISE EXCEPTION 'Authenticated active staff actor profile is required'
      USING ERRCODE = '42501';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM public.user_roles ur
    WHERE ur.user_id = p_actor_user_id
      AND ur.role = v_normalized_role
  ) THEN
    RAISE EXCEPTION 'Actor % does not hold active role % in public.user_roles',
      p_actor_user_id, v_normalized_role
      USING ERRCODE = '42501';
  END IF;
END;
$$;

-- ============================================================================
-- 3. Update Stale Invalidation Triggers to Clear Attestation Too
-- ============================================================================
CREATE OR REPLACE FUNCTION public.clear_stale_expected_question_count_verification()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  IF OLD.expected_question_count_verified_by IS NOT NULL
     OR OLD.expected_question_count IS NOT NULL
     OR OLD.expected_question_count_pdf_compared IS TRUE
     OR OLD.expected_question_count_attested_by IS NOT NULL THEN
    IF NEW.sha256_checksum IS DISTINCT FROM OLD.sha256_checksum
       OR NEW.storage_object_path IS DISTINCT FROM OLD.storage_object_path
       OR NEW.storage_bucket IS DISTINCT FROM OLD.storage_bucket
       OR NEW.file_size_bytes IS DISTINCT FROM OLD.file_size_bytes
       OR NEW.reprocess_revision IS DISTINCT FROM OLD.reprocess_revision
       OR NEW.exam_id IS DISTINCT FROM OLD.exam_id
       OR NEW.target_class IS DISTINCT FROM OLD.target_class
       OR NEW.year IS DISTINCT FROM OLD.year
       OR (OLD.page_count IS NOT NULL AND NEW.page_count IS DISTINCT FROM OLD.page_count)
       OR (OLD.pdf_kind <> 'UNKNOWN' AND NEW.pdf_kind IS DISTINCT FROM OLD.pdf_kind) THEN
      NEW.expected_question_count := NULL;
      NEW.expected_question_count_verified_by := NULL;
      NEW.expected_question_count_verified_at := NULL;
      NEW.expected_question_count_pdf_compared := false;
      NEW.expected_question_count_attested_by := NULL;
      NEW.expected_question_count_attested_at := NULL;
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.clear_stale_expected_count_on_job_reprocess()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
  v_should_clear BOOLEAN := false;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF OLD.status IN ('FAILED', 'DEAD_LETTER', 'CANCELLED') AND NEW.status = 'QUEUED' THEN
      v_should_clear := true;
    END IF;
  ELSIF TG_OP = 'INSERT' THEN
    IF EXISTS (
      SELECT 1
      FROM public.ingestion_jobs ij
      WHERE ij.source_document_id = NEW.source_document_id
        AND ij.id <> NEW.id
    ) THEN
      v_should_clear := true;
    END IF;
  END IF;

  IF v_should_clear THEN
    UPDATE public.source_documents
    SET
      expected_question_count = NULL,
      expected_question_count_verified_by = NULL,
      expected_question_count_verified_at = NULL,
      expected_question_count_pdf_compared = false,
      expected_question_count_attested_by = NULL,
      expected_question_count_attested_at = NULL,
      updated_at = clock_timestamp()
    WHERE id = NEW.source_document_id
      AND (
        expected_question_count IS NOT NULL
        OR expected_question_count_verified_by IS NOT NULL
        OR expected_question_count_pdf_compared IS TRUE
        OR expected_question_count_attested_by IS NOT NULL
      );
  END IF;

  RETURN NEW;
END;
$$;

-- ============================================================================
-- 4. Hardened Audited Write RPCs (service_role only, DB-verified user_roles)
-- ============================================================================
DROP FUNCTION IF EXISTS public.admin_set_source_document_expected_questions_tx(
  UUID, TEXT, UUID, INT
);

CREATE OR REPLACE FUNCTION public.admin_set_source_document_expected_questions_tx(
  p_actor_user_id UUID,
  p_actor_role TEXT,
  p_source_document_id UUID,
  p_expected_question_count INT DEFAULT NULL,
  p_source_pdf_compared BOOLEAN DEFAULT false
)
RETURNS SETOF public.source_documents
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
  v_now TIMESTAMPTZ;
  v_curr public.source_documents%ROWTYPE;
  v_updated public.source_documents%ROWTYPE;
BEGIN
  PERFORM public.assert_active_staff_role(
    p_actor_user_id,
    p_actor_role,
    ARRAY['admin', 'content_manager']
  );

  IF p_expected_question_count IS NOT NULL AND (p_expected_question_count < 1 OR p_expected_question_count > 500) THEN
    RAISE EXCEPTION 'expected_question_count must be between 1 and 500 (or NULL)'
      USING ERRCODE = '23514';
  END IF;

  IF p_expected_question_count IS NOT NULL AND p_source_pdf_compared IS NOT TRUE THEN
    RAISE EXCEPTION 'Explicit source-PDF comparison attestation (p_source_pdf_compared=true) is required before recording expected question count'
      USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_curr
  FROM public.source_documents
  WHERE id = p_source_document_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Source document % not found', p_source_document_id USING ERRCODE = 'P0002';
  END IF;

  v_now := clock_timestamp();

  UPDATE public.source_documents
  SET
    expected_question_count = p_expected_question_count,
    expected_question_count_verified_by = CASE WHEN p_expected_question_count IS NULL THEN NULL ELSE p_actor_user_id END,
    expected_question_count_verified_at = CASE WHEN p_expected_question_count IS NULL THEN NULL ELSE v_now END,
    expected_question_count_pdf_compared = CASE WHEN p_expected_question_count IS NULL THEN false ELSE true END,
    expected_question_count_attested_by = CASE WHEN p_expected_question_count IS NULL THEN NULL ELSE p_actor_user_id END,
    expected_question_count_attested_at = CASE WHEN p_expected_question_count IS NULL THEN NULL ELSE v_now END,
    updated_at = v_now
  WHERE id = p_source_document_id
  RETURNING * INTO v_updated;

  INSERT INTO public.admin_audit_logs (
    actor_user_id,
    actor_role,
    action,
    target_type,
    target_id,
    metadata_json
  ) VALUES (
    p_actor_user_id,
    lower(btrim(p_actor_role)),
    'INGESTION_DOCUMENT_EXPECTED_COUNT_UPDATED',
    'source_document',
    p_source_document_id::text,
    jsonb_build_object(
      'previousExpectedQuestionCount', v_curr.expected_question_count,
      'previousSourcePdfCompared', v_curr.expected_question_count_pdf_compared,
      'expectedQuestionCount', v_updated.expected_question_count,
      'sourcePdfCompared', v_updated.expected_question_count_pdf_compared,
      'attestedBy', v_updated.expected_question_count_attested_by,
      'attestedAt', v_updated.expected_question_count_attested_at
    )
  );

  RETURN NEXT v_updated;
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_verify_extracted_classification_tx(
  p_actor_user_id UUID,
  p_actor_role TEXT,
  p_draft_id UUID,
  p_subject_id UUID DEFAULT NULL,
  p_section_id UUID DEFAULT NULL,
  p_topic_label TEXT DEFAULT NULL,
  p_notes TEXT DEFAULT NULL
)
RETURNS SETOF public.extracted_questions
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
  v_now TIMESTAMPTZ;
  v_curr public.extracted_questions%ROWTYPE;
  v_doc public.source_documents%ROWTYPE;
  v_updated public.extracted_questions%ROWTYPE;
  v_subject_id UUID;
  v_section_id UUID;
  v_topic_label TEXT;
  v_sec_subject_id UUID;
  v_next_flags TEXT[];
  v_next_errors JSONB;
  v_trimmed_notes TEXT := NULLIF(btrim(COALESCE(p_notes, '')), '');
  v_actor_role TEXT := lower(btrim(COALESCE(p_actor_role, '')));
BEGIN
  PERFORM public.assert_active_staff_role(
    p_actor_user_id,
    p_actor_role,
    ARRAY['admin', 'reviewer']
  );

  SELECT * INTO v_curr
  FROM public.extracted_questions
  WHERE id = p_draft_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Extracted question draft % not found', p_draft_id USING ERRCODE = 'P0002';
  END IF;

  IF v_curr.review_status IN ('PROMOTED', 'REJECTED') THEN
    RAISE EXCEPTION 'Cannot verify classification on % draft %', v_curr.review_status, p_draft_id
      USING ERRCODE = '22023';
  END IF;

  IF v_curr.prepared_by IS NULL OR v_curr.prepared_by = p_actor_user_id THEN
    RAISE EXCEPTION 'four_eyes violation: preparer cannot independently verify classification'
      USING ERRCODE = '23514';
  END IF;

  SELECT * INTO v_doc
  FROM public.source_documents
  WHERE id = v_curr.source_document_id;

  v_subject_id := COALESCE(p_subject_id, v_curr.suggested_subject_id);
  v_section_id := COALESCE(p_section_id, v_curr.suggested_section_id);
  v_topic_label := NULLIF(btrim(COALESCE(p_topic_label, v_curr.suggested_topic_label, '')), '');

  IF v_subject_id IS NULL OR v_section_id IS NULL OR v_topic_label IS NULL THEN
    RAISE EXCEPTION 'Subject, section, and topic label are all required to verify classification'
      USING ERRCODE = '23514';
  END IF;

  PERFORM 1
  FROM public.subjects s
  WHERE s.id = v_subject_id
    AND s.exam_id = v_doc.exam_id
    AND s.target_class = v_doc.target_class;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Subject % does not belong to exam % class %', v_subject_id, v_doc.exam_id, v_doc.target_class
      USING ERRCODE = '23514';
  END IF;

  SELECT es.subject_id INTO v_sec_subject_id
  FROM public.exam_sections es
  WHERE es.id = v_section_id
    AND es.exam_id = v_doc.exam_id
    AND es.target_class = v_doc.target_class;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Section % does not belong to exam % class %', v_section_id, v_doc.exam_id, v_doc.target_class
      USING ERRCODE = '23514';
  END IF;

  IF v_sec_subject_id IS NOT NULL AND v_sec_subject_id IS DISTINCT FROM v_subject_id THEN
    RAISE EXCEPTION 'Section % is bound to another subject and does not match %', v_section_id, v_subject_id
      USING ERRCODE = '23514';
  END IF;

  v_now := clock_timestamp();
  v_next_flags := ARRAY(
    SELECT f
    FROM unnest(COALESCE(v_curr.extraction_flags, '{}'::TEXT[])) AS f
    WHERE f NOT IN ('UNKNOWN_TAXONOMY', 'AMBIGUOUS_TAXONOMY', 'UNMAPPED_TAXONOMY')
  );
  v_next_errors := COALESCE((
    SELECT jsonb_agg(e)
    FROM jsonb_array_elements(COALESCE(v_curr.validation_errors, '[]'::jsonb)) AS e
    WHERE COALESCE(e ->> 'code', '') NOT IN ('UNKNOWN_TAXONOMY', 'AMBIGUOUS_TAXONOMY', 'UNMAPPED_TAXONOMY')
  ), '[]'::jsonb);

  UPDATE public.extracted_questions
  SET
    suggested_subject_id = v_subject_id,
    suggested_section_id = v_section_id,
    suggested_topic_label = v_topic_label,
    extraction_flags = v_next_flags,
    validation_errors = v_next_errors,
    classification_verified_by = p_actor_user_id,
    classification_verified_at = v_now,
    validation_reconciled_at = v_now,
    updated_at = v_now
  WHERE id = p_draft_id
  RETURNING * INTO v_updated;

  INSERT INTO public.content_review_history (
    extracted_question_id,
    actor_user_id,
    actor_role,
    action,
    diff_json,
    notes,
    created_at
  ) VALUES (
    p_draft_id,
    p_actor_user_id,
    v_actor_role,
    'EDITED',
    jsonb_build_object(
      'classificationVerified', true,
      'subjectId', v_subject_id,
      'sectionId', v_section_id,
      'topicLabel', v_topic_label
    ),
    COALESCE(v_trimmed_notes, 'Subject and topic classification independently verified.'),
    v_now
  );

  INSERT INTO public.admin_audit_logs (
    actor_user_id,
    actor_role,
    action,
    target_type,
    target_id,
    metadata_json
  ) VALUES (
    p_actor_user_id,
    v_actor_role,
    'INGESTION_CLASSIFICATION_VERIFIED',
    'extracted_question',
    p_draft_id::text,
    jsonb_build_object(
      'subjectId', v_subject_id,
      'sectionId', v_section_id,
      'topicLabel', v_topic_label
    )
  );

  RETURN NEXT v_updated;
END;
$$;

-- ============================================================================
-- 5. Update Read-Only Reporting RPCs to Require & Surface PDF Comparison Attestation
-- ============================================================================
CREATE OR REPLACE FUNCTION public.admin_get_content_coverage_raw(
  p_exam_id UUID DEFAULT NULL,
  p_target_class INT DEFAULT NULL,
  p_year INT DEFAULT NULL,
  p_year_from INT DEFAULT NULL,
  p_year_to INT DEFAULT NULL,
  p_pdf_kind TEXT DEFAULT NULL,
  p_ingestion_status TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_pdf_kind TEXT := NULLIF(upper(btrim(COALESCE(p_pdf_kind, ''))), '');
  v_ing_status TEXT := NULLIF(upper(btrim(COALESCE(p_ingestion_status, ''))), '');
  v_doc_summary JSONB;
  v_items JSONB;
BEGIN
  IF p_target_class IS NOT NULL AND p_target_class NOT IN (6, 9) THEN
    RAISE EXCEPTION 'target_class filter must be 6 or 9' USING ERRCODE = '22023';
  END IF;

  IF p_year_from IS NOT NULL AND p_year_to IS NOT NULL AND p_year_from > p_year_to THEN
    RAISE EXCEPTION 'year_from cannot exceed year_to' USING ERRCODE = '22023';
  END IF;

  IF v_pdf_kind IS NOT NULL AND v_pdf_kind NOT IN ('DIGITAL', 'SCANNED', 'MIXED', 'UNKNOWN') THEN
    RAISE EXCEPTION 'Invalid pdf_kind filter: %', v_pdf_kind USING ERRCODE = '22023';
  END IF;

  IF v_ing_status IS NOT NULL AND v_ing_status NOT IN (
    'NOT_INGESTED', 'QUEUED', 'PROCESSING', 'EXTRACTED', 'FAILED', 'CANCELLED', 'DEAD_LETTER'
  ) THEN
    RAISE EXCEPTION 'Invalid ingestion_status filter: %', v_ing_status USING ERRCODE = '22023';
  END IF;

  WITH filtered_docs AS (
    SELECT
      sd.*,
      ex.slug AS exam_slug,
      ex.name AS exam_name
    FROM public.source_documents sd
    JOIN public.exams ex ON ex.id = sd.exam_id
    WHERE (p_exam_id IS NULL OR sd.exam_id = p_exam_id)
      AND (p_target_class IS NULL OR sd.target_class = p_target_class)
      AND (p_year IS NULL OR sd.year = p_year)
      AND (p_year_from IS NULL OR sd.year >= p_year_from)
      AND (p_year_to IS NULL OR sd.year <= p_year_to)
      AND (v_pdf_kind IS NULL OR sd.pdf_kind = v_pdf_kind)
  ),
  latest_extracted_job AS (
    SELECT DISTINCT ON (ij.source_document_id)
      ij.*
    FROM public.ingestion_jobs ij
    JOIN filtered_docs fd ON fd.id = ij.source_document_id
    WHERE ij.status = 'EXTRACTED'
    ORDER BY ij.source_document_id, ij.attempt_count DESC, ij.completed_at DESC NULLS LAST, ij.created_at DESC
  ),
  latest_any_job AS (
    SELECT DISTINCT ON (ij.source_document_id)
      ij.*
    FROM public.ingestion_jobs ij
    JOIN filtered_docs fd ON fd.id = ij.source_document_id
    ORDER BY ij.source_document_id, ij.attempt_count DESC, ij.updated_at DESC, ij.created_at DESC
  ),
  active_docs AS (
    SELECT DISTINCT ON (
      fd.sha256_checksum || '|' || fd.exam_id::text || '|' || fd.target_class::text || '|' || fd.year::text
    )
      fd.*,
      lej.id AS effective_job_id,
      COALESCE(laj.status, 'NOT_INGESTED') AS effective_job_status
    FROM filtered_docs fd
    LEFT JOIN latest_extracted_job lej ON lej.source_document_id = fd.id
    LEFT JOIN latest_any_job laj ON laj.source_document_id = fd.id
    ORDER BY
      fd.sha256_checksum || '|' || fd.exam_id::text || '|' || fd.target_class::text || '|' || fd.year::text,
      (lej.id IS NOT NULL) DESC,
      fd.reprocess_revision DESC,
      fd.created_at DESC
  ),
  filtered_active_docs AS (
    SELECT *
    FROM active_docs ad
    WHERE (v_ing_status IS NULL OR ad.effective_job_status = v_ing_status)
  ),
  doc_draft_stats AS (
    SELECT
      fad.id AS source_document_id,
      COUNT(eq.id)::INT AS extracted_cnt,
      COUNT(eq.id) FILTER (WHERE eq.review_status = 'PENDING')::INT AS pending_cnt,
      COUNT(eq.id) FILTER (WHERE eq.review_status IN ('EDITED', 'IN_REVIEW'))::INT AS in_review_cnt,
      COUNT(eq.id) FILTER (WHERE eq.review_status = 'APPROVED')::INT AS approved_cnt,
      COUNT(eq.id) FILTER (WHERE eq.review_status = 'REJECTED')::INT AS rejected_cnt,
      COUNT(eq.id) FILTER (WHERE eq.review_status = 'PROMOTED')::INT AS promoted_cnt,
      COUNT(eq.id) FILTER (
        WHERE eq.review_status <> 'REJECTED'
          AND EXISTS (
            SELECT 1 FROM jsonb_array_elements(COALESCE(eq.validation_errors, '[]'::jsonb)) elem
            WHERE COALESCE(elem ->> 'severity', '') = 'error'
          )
      )::INT AS blocking_err_draft_cnt,
      COUNT(eq.id) FILTER (
        WHERE eq.review_status <> 'REJECTED'
          AND (
            EXISTS (
              SELECT 1 FROM jsonb_array_elements(COALESCE(eq.validation_errors, '[]'::jsonb)) elem
              WHERE COALESCE(elem ->> 'severity', '') = 'error'
            )
            OR eq.extraction_flags && ARRAY['NEEDS_DIAGRAM_REVIEW', 'INVALID_LATEX', 'MISSING_OPTIONS', 'QUESTION_NUMBER_GAP', 'DUPLICATE_QUESTION_NUMBER']
          )
      )::INT AS unresolved_issue_cnt,
      COUNT(eq.id) FILTER (
        WHERE eq.review_status <> 'REJECTED'
          AND (
            (eq.answer_key_verified_by IS NOT NULL AND eq.answer_key_verified_at IS NOT NULL)
            OR (eq.review_status IN ('APPROVED', 'PROMOTED') AND eq.approved_by IS NOT NULL AND eq.approved_at IS NOT NULL)
          )
      )::INT AS ak_verified_cnt,
      COUNT(eq.id) FILTER (
        WHERE eq.review_status <> 'REJECTED'
          AND eq.answer_key_verified_at IS NULL
          AND NOT (eq.review_status IN ('APPROVED', 'PROMOTED') AND eq.approved_by IS NOT NULL AND eq.approved_at IS NOT NULL)
      )::INT AS ak_awaiting_cnt,
      COUNT(eq.id) FILTER (
        WHERE eq.review_status <> 'REJECTED'
          AND (
            'ANSWER_KEY_DISCREPANCY' = ANY(eq.extraction_flags)
            OR (
              eq.extraction_origin = 'AUTO_EXTRACTED'
              AND NULLIF(upper(btrim(COALESCE(eq.raw_extraction_json ->> 'suggested_correct_option', eq.raw_extraction_json ->> 'suggestedCorrectOption', ''))), '') IN ('A', 'B', 'C', 'D')
              AND eq.suggested_correct_option IN ('A', 'B', 'C', 'D')
              AND eq.suggested_correct_option IS DISTINCT FROM NULLIF(upper(btrim(COALESCE(eq.raw_extraction_json ->> 'suggested_correct_option', eq.raw_extraction_json ->> 'suggestedCorrectOption', ''))), '')
            )
          )
      )::INT AS ak_discrepancy_cnt,
      COUNT(eq.id) FILTER (
        WHERE eq.review_status <> 'REJECTED'
          AND eq.classification_verified_at IS NOT NULL
          AND eq.suggested_subject_id IS NOT NULL
      )::INT AS subj_verified_cnt,
      COUNT(eq.id) FILTER (
        WHERE eq.review_status <> 'REJECTED'
          AND eq.classification_verified_at IS NOT NULL
          AND NULLIF(btrim(COALESCE(eq.suggested_topic_label, '')), '') IS NOT NULL
      )::INT AS topic_verified_cnt,
      COUNT(eq.id) FILTER (
        WHERE eq.review_status <> 'REJECTED'
          AND (
            eq.classification_verified_at IS NULL
            OR eq.suggested_subject_id IS NULL
            OR eq.suggested_section_id IS NULL
            OR NULLIF(btrim(COALESCE(eq.suggested_topic_label, '')), '') IS NULL
            OR eq.extraction_flags && ARRAY['UNKNOWN_TAXONOMY', 'AMBIGUOUS_TAXONOMY', 'UNMAPPED_TAXONOMY']
          )
      )::INT AS unresolved_class_cnt,
      COUNT(eq.id) FILTER (
        WHERE eq.review_status <> 'REJECTED'
          AND jsonb_array_length(eq.near_duplicate_candidate_ids) > 0
      )::INT AS near_dup_cnt
    FROM filtered_active_docs fad
    LEFT JOIN public.extracted_questions eq
      ON eq.source_document_id = fad.id
     AND (eq.ingestion_job_id IS NULL OR fad.effective_job_id IS NULL OR eq.ingestion_job_id = fad.effective_job_id)
    GROUP BY fad.id
  ),
  doc_agg AS (
    SELECT
      COUNT(fad.id)::INT AS total_source_documents,
      COUNT(fad.id) FILTER (WHERE fad.effective_job_status IN ('FAILED', 'DEAD_LETTER'))::INT AS failed_documents,
      COUNT(fad.id) FILTER (WHERE fad.pdf_kind = 'DIGITAL')::INT AS digital_docs,
      COUNT(fad.id) FILTER (WHERE fad.pdf_kind = 'SCANNED')::INT AS scanned_docs,
      COUNT(fad.id) FILTER (WHERE fad.pdf_kind = 'MIXED')::INT AS mixed_docs,
      COUNT(fad.id) FILTER (WHERE fad.pdf_kind = 'UNKNOWN')::INT AS unknown_docs,
      COUNT(fad.id) FILTER (
        WHERE fad.effective_job_status IN ('FAILED', 'DEAD_LETTER')
           OR COALESCE(dds.blocking_err_draft_cnt, 0) > 0
      )::INT AS docs_with_failures
    FROM filtered_active_docs fad
    LEFT JOIN doc_draft_stats dds ON dds.source_document_id = fad.id
  ),
  paper_question_stats AS (
    SELECT
      tp.id AS paper_id,
      COUNT(q.id)::INT AS linked_q_cnt,
      COUNT(q.id) FILTER (WHERE sel_qv.lifecycle_status = 'published')::INT AS linked_pub_cnt,
      COUNT(q.id) FILTER (
        WHERE NOT (
          CASE
            WHEN sel_qv.id IS NOT NULL THEN EXISTS (
              SELECT 1 FROM public.question_answer_keys k
              WHERE k.question_id = q.id AND k.question_version_id = sel_qv.id AND k.is_current = true
            )
            ELSE EXISTS (
              SELECT 1 FROM public.question_answer_keys k
              WHERE k.question_id = q.id AND k.is_current = true
            )
          END
        )
      )::INT AS missing_key_cnt,
      COUNT(q.id) FILTER (
        WHERE sel_qv.id IS NOT NULL
          AND sel_qv.origin_source <> 'SEED_IMPORT'
          AND (sel_qv.approved_by IS NULL OR sel_qv.prepared_by IS NOT DISTINCT FROM sel_qv.approved_by)
      )::INT AS missing_four_eyes_cnt,
      COUNT(q.id) FILTER (
        WHERE sel_qv.id IS NOT NULL
          AND sel_qv.lifecycle_status = 'published'
          AND sel_qv.is_mock_eligible = true
          AND EXISTS (
            SELECT 1 FROM public.question_answer_keys k
            WHERE k.question_id = q.id
              AND k.question_version_id = sel_qv.id
              AND k.is_current = true
              AND (k.approved_by IS NOT NULL OR sel_qv.origin_source = 'SEED_IMPORT')
          )
      )::INT AS mock_eligible_cnt,
      COUNT(q.id) FILTER (
        WHERE sel_qv.id IS NOT NULL AND sel_qv.is_mock_eligible = false
      )::INT AS mock_excluded_flag_cnt
    FROM public.test_papers tp
    LEFT JOIN public.questions q ON q.paper_id = tp.id
    LEFT JOIN LATERAL (
      SELECT qv.*
      FROM public.question_versions qv
      WHERE qv.question_id = q.id
      ORDER BY (qv.lifecycle_status = 'published') DESC, qv.version_number DESC
      LIMIT 1
    ) sel_qv ON q.id IS NOT NULL
    WHERE tp.paper_origin = 'HISTORICAL_OFFICIAL'
    GROUP BY tp.id
  ),
  paper_doc_rollup AS (
    SELECT
      fad.historical_paper_id AS paper_id,
      COUNT(fad.id)::INT AS doc_cnt,
      (ARRAY_AGG(fad.id ORDER BY fad.reprocess_revision DESC, fad.created_at DESC))[1] AS primary_doc_id,
      (ARRAY_AGG(fad.batch_id ORDER BY fad.reprocess_revision DESC, fad.created_at DESC))[1] AS primary_batch_id,
      (ARRAY_AGG(fad.original_filename ORDER BY fad.reprocess_revision DESC, fad.created_at DESC))[1] AS primary_filename,
      (ARRAY_AGG(fad.sha256_checksum ORDER BY fad.reprocess_revision DESC, fad.created_at DESC))[1] AS primary_checksum,
      CASE
        WHEN COUNT(DISTINCT fad.pdf_kind) = 1 THEN MAX(fad.pdf_kind)
        ELSE 'MIXED'
      END AS agg_pdf_kind,
      CASE
        WHEN BOOL_OR(fad.effective_job_status IN ('FAILED', 'DEAD_LETTER')) THEN 'FAILED'
        WHEN BOOL_OR(fad.effective_job_status = 'PROCESSING') THEN 'PROCESSING'
        WHEN BOOL_OR(fad.effective_job_status = 'QUEUED') THEN 'QUEUED'
        WHEN BOOL_OR(fad.effective_job_status = 'CANCELLED') AND NOT BOOL_OR(fad.effective_job_status = 'EXTRACTED') THEN 'CANCELLED'
        ELSE 'EXTRACTED'
      END AS agg_ing_status,
      BOOL_AND(fad.copyright_verified) AS all_copyright_verified,
      CASE
        WHEN COUNT(fad.id) > 0
         AND COUNT(*) FILTER (
           WHERE fad.expected_question_count IS NULL
              OR fad.expected_question_count_pdf_compared IS NOT TRUE
              OR fad.expected_question_count_attested_by IS NULL
              OR fad.expected_question_count_attested_at IS NULL
         ) = 0
          THEN SUM(fad.expected_question_count)::INT
        ELSE NULL
      END AS total_expected_cnt,
      (
        COUNT(fad.id) > 0
        AND COUNT(*) FILTER (
          WHERE fad.expected_question_count IS NOT NULL
            AND fad.expected_question_count_pdf_compared IS TRUE
            AND fad.expected_question_count_attested_by IS NOT NULL
            AND fad.expected_question_count_attested_at IS NOT NULL
        ) = COUNT(fad.id)
      ) AS all_expected_pdf_compared,
      BOOL_OR(
        fad.expected_question_count IS NOT NULL
        AND NOT (
          fad.expected_question_count_pdf_compared IS TRUE
          AND fad.expected_question_count_attested_by IS NOT NULL
          AND fad.expected_question_count_attested_at IS NOT NULL
        )
      ) AS has_unattested_expected_cnt,
      COALESCE(SUM(dds.extracted_cnt), 0)::INT AS extracted_cnt,
      COALESCE(SUM(dds.pending_cnt), 0)::INT AS pending_cnt,
      COALESCE(SUM(dds.in_review_cnt), 0)::INT AS in_review_cnt,
      COALESCE(SUM(dds.approved_cnt), 0)::INT AS approved_cnt,
      COALESCE(SUM(dds.rejected_cnt), 0)::INT AS rejected_cnt,
      COALESCE(SUM(dds.promoted_cnt), 0)::INT AS promoted_cnt,
      COALESCE(SUM(dds.blocking_err_draft_cnt), 0)::INT AS blocking_err_cnt,
      COALESCE(SUM(dds.unresolved_issue_cnt), 0)::INT AS unresolved_issue_cnt,
      COALESCE(SUM(dds.ak_verified_cnt), 0)::INT AS ak_verified_cnt,
      COALESCE(SUM(dds.ak_awaiting_cnt), 0)::INT AS ak_awaiting_cnt,
      COALESCE(SUM(dds.ak_discrepancy_cnt), 0)::INT AS ak_discrepancy_cnt,
      COALESCE(SUM(dds.subj_verified_cnt), 0)::INT AS subj_verified_cnt,
      COALESCE(SUM(dds.topic_verified_cnt), 0)::INT AS topic_verified_cnt,
      COALESCE(SUM(dds.unresolved_class_cnt), 0)::INT AS unresolved_class_cnt,
      COALESCE(SUM(dds.near_dup_cnt), 0)::INT AS near_dup_cnt
    FROM filtered_active_docs fad
    JOIN doc_draft_stats dds ON dds.source_document_id = fad.id
    WHERE fad.historical_paper_id IS NOT NULL
    GROUP BY fad.historical_paper_id
  ),
  paper_rows AS (
    SELECT
      ('paper:' || tp.id::text) AS row_key,
      'test_paper'::text AS target_type,
      tp.id AS paper_id,
      pdr.primary_doc_id AS source_document_id,
      pdr.primary_batch_id AS batch_id,
      tp.exam_id,
      ex.slug AS exam_slug,
      ex.name AS exam_name,
      tp.target_class,
      tp.year,
      tp.session_label,
      tp.paper_set_code,
      tp.title,
      tp.paper_origin,
      tp.origin_provenance_type,
      tp.official_source,
      tp.lifecycle_status AS paper_lifecycle_status,
      tp.is_published,
      tp.is_student_visible,
      tp.prepared_by AS paper_prepared_by,
      tp.reviewed_by AS paper_reviewed_by,
      tp.approved_by AS paper_approved_by,
      tp.published_by AS paper_published_by,
      COALESCE(pdr.doc_cnt, 0) AS linked_source_documents_count,
      pdr.agg_pdf_kind AS pdf_kind,
      pdr.primary_filename AS source_filename,
      pdr.primary_checksum AS sha256_checksum,
      COALESCE(pdr.agg_ing_status, 'NOT_INGESTED') AS ingestion_status,
      pdr.all_copyright_verified AS copyright_verified,
      pdr.total_expected_cnt AS expected_question_count,
      COALESCE(pdr.all_expected_pdf_compared, false) AS expected_question_count_pdf_compared,
      COALESCE(pdr.has_unattested_expected_cnt, false) AS expected_question_count_unattested,
      COALESCE(pdr.extracted_cnt, 0) AS extracted_question_count,
      COALESCE(pdr.pending_cnt, 0) AS draft_pending_count,
      COALESCE(pdr.in_review_cnt, 0) AS draft_in_review_count,
      COALESCE(pdr.approved_cnt, 0) AS draft_approved_count,
      COALESCE(pdr.rejected_cnt, 0) AS draft_rejected_count,
      COALESCE(pdr.promoted_cnt, 0) AS draft_promoted_count,
      COALESCE(pdr.blocking_err_cnt, 0) AS draft_blocking_error_count,
      COALESCE(pdr.unresolved_issue_cnt, 0) AS unresolved_extraction_issue_count,
      COALESCE(pdr.ak_verified_cnt, 0) AS answer_key_verified_count,
      COALESCE(pdr.ak_awaiting_cnt, 0) AS answer_key_awaiting_count,
      COALESCE(pdr.ak_discrepancy_cnt, 0) AS answer_key_discrepancy_count,
      COALESCE(pdr.subj_verified_cnt, 0) AS subject_verified_count,
      COALESCE(pdr.topic_verified_cnt, 0) AS topic_verified_count,
      COALESCE(pdr.unresolved_class_cnt, 0) AS unresolved_classification_count,
      COALESCE(pdr.near_dup_cnt, 0) AS near_duplicate_candidate_count,
      COALESCE(pqs.linked_q_cnt, 0) AS linked_question_count,
      COALESCE(pqs.linked_pub_cnt, 0) AS linked_questions_published_count,
      COALESCE(pqs.missing_key_cnt, 0) AS linked_questions_missing_current_key_count,
      COALESCE(pqs.missing_four_eyes_cnt, 0) AS linked_questions_missing_four_eyes_count,
      COALESCE(pqs.mock_eligible_cnt, 0) AS mock_eligible_question_count,
      COALESCE(pqs.mock_excluded_flag_cnt, 0) AS mock_excluded_flag_count,
      tp.updated_at
    FROM public.test_papers tp
    JOIN public.exams ex ON ex.id = tp.exam_id
    LEFT JOIN paper_question_stats pqs ON pqs.paper_id = tp.id
    LEFT JOIN paper_doc_rollup pdr ON pdr.paper_id = tp.id
    WHERE tp.paper_origin = 'HISTORICAL_OFFICIAL'
      AND (p_exam_id IS NULL OR tp.exam_id = p_exam_id)
      AND (p_target_class IS NULL OR tp.target_class = p_target_class)
      AND (p_year IS NULL OR tp.year = p_year)
      AND (p_year_from IS NULL OR tp.year >= p_year_from)
      AND (p_year_to IS NULL OR tp.year <= p_year_to)
      AND (v_pdf_kind IS NULL OR pdr.agg_pdf_kind = v_pdf_kind)
      AND (v_ing_status IS NULL OR COALESCE(pdr.agg_ing_status, 'NOT_INGESTED') = v_ing_status)
  ),
  unlinked_doc_rows AS (
    SELECT
      ('doc:' || fad.id::text) AS row_key,
      'source_document'::text AS target_type,
      NULL::uuid AS paper_id,
      fad.id AS source_document_id,
      fad.batch_id,
      fad.exam_id,
      fad.exam_slug,
      fad.exam_name,
      fad.target_class,
      fad.year,
      NULL::text AS session_label,
      NULL::text AS paper_set_code,
      fad.original_filename AS title,
      NULL::text AS paper_origin,
      NULL::text AS origin_provenance_type,
      fad.official_source,
      NULL::text AS paper_lifecycle_status,
      false AS is_published,
      false AS is_student_visible,
      NULL::uuid AS paper_prepared_by,
      NULL::uuid AS paper_reviewed_by,
      NULL::uuid AS paper_approved_by,
      NULL::uuid AS paper_published_by,
      1::int AS linked_source_documents_count,
      fad.pdf_kind,
      fad.original_filename AS source_filename,
      fad.sha256_checksum,
      fad.effective_job_status AS ingestion_status,
      fad.copyright_verified,
      CASE
        WHEN fad.expected_question_count IS NOT NULL
         AND fad.expected_question_count_pdf_compared IS TRUE
         AND fad.expected_question_count_attested_by IS NOT NULL
         AND fad.expected_question_count_attested_at IS NOT NULL
          THEN fad.expected_question_count
        ELSE NULL
      END AS expected_question_count,
      (
        fad.expected_question_count IS NOT NULL
        AND fad.expected_question_count_pdf_compared IS TRUE
        AND fad.expected_question_count_attested_by IS NOT NULL
        AND fad.expected_question_count_attested_at IS NOT NULL
      ) AS expected_question_count_pdf_compared,
      (
        fad.expected_question_count IS NOT NULL
        AND NOT (
          fad.expected_question_count_pdf_compared IS TRUE
          AND fad.expected_question_count_attested_by IS NOT NULL
          AND fad.expected_question_count_attested_at IS NOT NULL
        )
      ) AS expected_question_count_unattested,
      COALESCE(dds.extracted_cnt, 0) AS extracted_question_count,
      COALESCE(dds.pending_cnt, 0) AS draft_pending_count,
      COALESCE(dds.in_review_cnt, 0) AS draft_in_review_count,
      COALESCE(dds.approved_cnt, 0) AS draft_approved_count,
      COALESCE(dds.rejected_cnt, 0) AS draft_rejected_count,
      COALESCE(dds.promoted_cnt, 0) AS draft_promoted_count,
      COALESCE(dds.blocking_err_draft_cnt, 0) AS draft_blocking_error_count,
      COALESCE(dds.unresolved_issue_cnt, 0) AS unresolved_extraction_issue_count,
      COALESCE(dds.ak_verified_cnt, 0) AS answer_key_verified_count,
      COALESCE(dds.ak_awaiting_cnt, 0) AS answer_key_awaiting_count,
      COALESCE(dds.ak_discrepancy_cnt, 0) AS answer_key_discrepancy_count,
      COALESCE(dds.subj_verified_cnt, 0) AS subject_verified_count,
      COALESCE(dds.topic_verified_cnt, 0) AS topic_verified_count,
      COALESCE(dds.unresolved_class_cnt, 0) AS unresolved_classification_count,
      COALESCE(dds.near_dup_cnt, 0) AS near_duplicate_candidate_count,
      0::int AS linked_question_count,
      0::int AS linked_questions_published_count,
      0::int AS linked_questions_missing_current_key_count,
      0::int AS linked_questions_missing_four_eyes_count,
      0::int AS mock_eligible_question_count,
      0::int AS mock_excluded_flag_count,
      fad.updated_at
    FROM filtered_active_docs fad
    LEFT JOIN doc_draft_stats dds ON dds.source_document_id = fad.id
    WHERE fad.historical_paper_id IS NULL
  ),
  combined_rows AS (
    SELECT * FROM paper_rows
    UNION ALL
    SELECT * FROM unlinked_doc_rows
  )
  SELECT
    jsonb_build_object(
      'totalSourceDocuments', da.total_source_documents,
      'failedDocuments', da.failed_documents,
      'digitalDocuments', da.digital_docs,
      'scannedDocuments', da.scanned_docs,
      'mixedDocuments', da.mixed_docs,
      'unknownDocuments', da.unknown_docs,
      'documentsWithValidationFailures', da.docs_with_failures
    ),
    COALESCE((
      SELECT jsonb_agg(
        jsonb_build_object(
          'rowKey', cr.row_key,
          'targetType', cr.target_type,
          'paperId', cr.paper_id,
          'sourceDocumentId', cr.source_document_id,
          'batchId', cr.batch_id,
          'examId', cr.exam_id,
          'examSlug', cr.exam_slug,
          'examName', cr.exam_name,
          'targetClass', cr.target_class,
          'year', cr.year,
          'sessionLabel', cr.session_label,
          'paperSetCode', cr.paper_set_code,
          'title', cr.title,
          'paperOrigin', cr.paper_origin,
          'originProvenanceType', cr.origin_provenance_type,
          'officialSource', cr.official_source,
          'paperLifecycleStatus', cr.paper_lifecycle_status,
          'isPublished', cr.is_published,
          'isStudentVisible', cr.is_student_visible,
          'paperPreparedBy', cr.paper_prepared_by,
          'paperReviewedBy', cr.paper_reviewed_by,
          'paperApprovedBy', cr.paper_approved_by,
          'paperPublishedBy', cr.paper_published_by,
          'linkedSourceDocumentsCount', cr.linked_source_documents_count,
          'pdfKind', cr.pdf_kind,
          'sourceFilename', cr.source_filename
        ) || jsonb_build_object(
          'sha256Checksum', cr.sha256_checksum,
          'ingestionStatus', cr.ingestion_status,
          'copyrightVerified', cr.copyright_verified,
          'expectedQuestionCount', cr.expected_question_count,
          'expectedQuestionCountPdfCompared', cr.expected_question_count_pdf_compared,
          'expectedQuestionCountUnattested', cr.expected_question_count_unattested,
          'extractedQuestionCount', cr.extracted_question_count,
          'draftPendingCount', cr.draft_pending_count,
          'draftInReviewCount', cr.draft_in_review_count,
          'draftApprovedCount', cr.draft_approved_count,
          'draftRejectedCount', cr.draft_rejected_count,
          'draftPromotedCount', cr.draft_promoted_count,
          'draftBlockingErrorCount', cr.draft_blocking_error_count,
          'unresolvedExtractionIssueCount', cr.unresolved_extraction_issue_count,
          'answerKeyVerifiedCount', cr.answer_key_verified_count,
          'answerKeyAwaitingCount', cr.answer_key_awaiting_count,
          'answerKeyDiscrepancyCount', cr.answer_key_discrepancy_count,
          'subjectVerifiedCount', cr.subject_verified_count,
          'topicVerifiedCount', cr.topic_verified_count,
          'unresolvedClassificationCount', cr.unresolved_classification_count,
          'nearDuplicateCandidateCount', cr.near_duplicate_candidate_count,
          'linkedQuestionCount', cr.linked_question_count,
          'linkedQuestionsPublishedCount', cr.linked_questions_published_count,
          'linkedQuestionsMissingCurrentKeyCount', cr.linked_questions_missing_current_key_count,
          'linkedQuestionsMissingFourEyesCount', cr.linked_questions_missing_four_eyes_count,
          'mockEligibleQuestionCount', cr.mock_eligible_question_count,
          'mockExcludedFlagCount', cr.mock_excluded_flag_count,
          'updatedAt', cr.updated_at
        )
        ORDER BY cr.year DESC, cr.title ASC, cr.row_key ASC
      )
      FROM combined_rows cr
    ), '[]'::jsonb)
  INTO v_doc_summary, v_items
  FROM doc_agg da;

  RETURN jsonb_build_object(
    'documentSummary', v_doc_summary,
    'items', v_items
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_get_paper_readiness_detail_raw(
  p_target_type TEXT,
  p_target_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_type TEXT := lower(btrim(COALESCE(p_target_type, '')));
  v_row JSONB;
  v_docs JSONB := '[]'::jsonb;
  v_questions JSONB := '[]'::jsonb;
  v_review_history JSONB := '[]'::jsonb;
BEGIN
  IF v_type NOT IN ('test_paper', 'source_document') THEN
    RAISE EXCEPTION 'target_type must be test_paper or source_document' USING ERRCODE = '22023';
  END IF;

  IF v_type = 'test_paper' THEN
    SELECT elem INTO v_row
    FROM jsonb_array_elements((public.admin_get_content_coverage_raw()->'items')) AS elem
    WHERE elem ->> 'targetType' = 'test_paper'
      AND elem ->> 'paperId' = p_target_id::text
    LIMIT 1;

    IF v_row IS NULL THEN
      RAISE EXCEPTION 'Historical paper % not found', p_target_id USING ERRCODE = 'P0002';
    END IF;

    SELECT COALESCE(jsonb_agg(
      jsonb_build_object(
        'id', sd.id,
        'batchId', sd.batch_id,
        'originalFilename', sd.original_filename,
        'pdfKind', sd.pdf_kind,
        'pageCount', sd.page_count,
        'expectedQuestionCount', sd.expected_question_count,
        'expectedQuestionCountVerifiedAt', sd.expected_question_count_verified_at,
        'expectedQuestionCountPdfCompared', sd.expected_question_count_pdf_compared,
        'expectedQuestionCountAttestedBy', sd.expected_question_count_attested_by,
        'expectedQuestionCountAttestedAt', sd.expected_question_count_attested_at,
        'sha256Checksum', sd.sha256_checksum,
        'reprocessRevision', sd.reprocess_revision,
        'copyrightVerified', sd.copyright_verified,
        'officialSource', sd.official_source,
        'ingestionStatus', COALESCE(laj.status, 'NOT_INGESTED'),
        'createdAt', sd.created_at
      )
      ORDER BY sd.reprocess_revision DESC, sd.created_at DESC
    ), '[]'::jsonb)
    INTO v_docs
    FROM public.source_documents sd
    LEFT JOIN LATERAL (
      SELECT ij.status
      FROM public.ingestion_jobs ij
      WHERE ij.source_document_id = sd.id
      ORDER BY ij.attempt_count DESC, ij.updated_at DESC, ij.created_at DESC
      LIMIT 1
    ) laj ON true
    WHERE sd.historical_paper_id = p_target_id;

    SELECT COALESCE(jsonb_agg(
      jsonb_build_object(
        'questionId', q.id,
        'questionNumber', q.question_number,
        'questionVersionId', sel_qv.id,
        'versionNumber', COALESCE(sel_qv.version_number, 1),
        'sectionName', COALESCE(sel_qv.section_name, q.section),
        'subjectId', sel_qv.subject_id,
        'topicLabel', sel_qv.topic_label,
        'lifecycleStatus', COALESCE(sel_qv.lifecycle_status, 'draft'),
        'isMockEligible', COALESCE(sel_qv.is_mock_eligible, false),
        'hasCurrentAnswerKey', CASE
          WHEN sel_qv.id IS NOT NULL THEN EXISTS (
            SELECT 1 FROM public.question_answer_keys k
            WHERE k.question_id = q.id AND k.question_version_id = sel_qv.id AND k.is_current = true
          )
          ELSE EXISTS (
            SELECT 1 FROM public.question_answer_keys k
            WHERE k.question_id = q.id AND k.is_current = true
          )
        END,
        'fourEyesSatisfied', CASE
          WHEN sel_qv.id IS NULL THEN false
          WHEN sel_qv.origin_source = 'SEED_IMPORT' THEN true
          ELSE sel_qv.approved_by IS NOT NULL AND sel_qv.prepared_by IS DISTINCT FROM sel_qv.approved_by
        END
      )
      ORDER BY q.question_number ASC NULLS LAST, q.id ASC
    ), '[]'::jsonb)
    INTO v_questions
    FROM public.questions q
    LEFT JOIN LATERAL (
      SELECT qv.*
      FROM public.question_versions qv
      WHERE qv.question_id = q.id
      ORDER BY (qv.lifecycle_status = 'published') DESC, qv.version_number DESC
      LIMIT 1
    ) sel_qv ON true
    WHERE q.paper_id = p_target_id;

    SELECT COALESCE(jsonb_agg(ev ORDER BY ev_ts DESC), '[]'::jsonb)
    INTO v_review_history
    FROM (
      SELECT
        aal.created_at AS ev_ts,
        jsonb_build_object(
          'id', aal.id,
          'action', aal.action,
          'actorUserId', aal.actor_user_id,
          'actorDisplayName', COALESCE(pr.display_name, aal.actor_user_id::text),
          'actorRole', aal.actor_role,
          'createdAt', aal.created_at
        ) AS ev
      FROM public.admin_audit_logs aal
      LEFT JOIN public.profiles pr ON pr.id = aal.actor_user_id
      WHERE aal.target_type = 'test_paper'
        AND aal.target_id = p_target_id::text
      ORDER BY aal.created_at DESC
      LIMIT 25
    ) s;
  ELSE
    SELECT elem INTO v_row
    FROM jsonb_array_elements((public.admin_get_content_coverage_raw()->'items')) AS elem
    WHERE elem ->> 'sourceDocumentId' = p_target_id::text
    LIMIT 1;

    IF v_row IS NULL THEN
      RAISE EXCEPTION 'Source document % not found in coverage index', p_target_id USING ERRCODE = 'P0002';
    END IF;

    SELECT COALESCE(jsonb_agg(
      jsonb_build_object(
        'id', sd.id,
        'batchId', sd.batch_id,
        'originalFilename', sd.original_filename,
        'pdfKind', sd.pdf_kind,
        'pageCount', sd.page_count,
        'expectedQuestionCount', sd.expected_question_count,
        'expectedQuestionCountVerifiedAt', sd.expected_question_count_verified_at,
        'expectedQuestionCountPdfCompared', sd.expected_question_count_pdf_compared,
        'expectedQuestionCountAttestedBy', sd.expected_question_count_attested_by,
        'expectedQuestionCountAttestedAt', sd.expected_question_count_attested_at,
        'sha256Checksum', sd.sha256_checksum,
        'reprocessRevision', sd.reprocess_revision,
        'copyrightVerified', sd.copyright_verified,
        'officialSource', sd.official_source,
        'ingestionStatus', COALESCE(laj.status, 'NOT_INGESTED'),
        'createdAt', sd.created_at
      )
    ), '[]'::jsonb)
    INTO v_docs
    FROM public.source_documents sd
    LEFT JOIN LATERAL (
      SELECT ij.status
      FROM public.ingestion_jobs ij
      WHERE ij.source_document_id = sd.id
      ORDER BY ij.attempt_count DESC, ij.updated_at DESC, ij.created_at DESC
      LIMIT 1
    ) laj ON true
    WHERE sd.id = p_target_id;

    SELECT COALESCE(jsonb_agg(ev ORDER BY ev_ts DESC), '[]'::jsonb)
    INTO v_review_history
    FROM (
      SELECT
        crh.created_at AS ev_ts,
        jsonb_build_object(
          'id', crh.id,
          'action', crh.action,
          'actorUserId', crh.actor_user_id,
          'actorDisplayName', COALESCE(pr.display_name, crh.actor_user_id::text),
          'actorRole', crh.actor_role,
          'createdAt', crh.created_at
        ) AS ev
      FROM public.content_review_history crh
      JOIN public.extracted_questions eq ON eq.id = crh.extracted_question_id
      LEFT JOIN public.profiles pr ON pr.id = crh.actor_user_id
      WHERE eq.source_document_id = p_target_id
      ORDER BY crh.created_at DESC
      LIMIT 25
    ) s;
  END IF;

  RETURN jsonb_build_object(
    'row', v_row,
    'sourceDocuments', v_docs,
    'questions', v_questions,
    'reviewHistory', v_review_history
  );
END;
$$;

-- ============================================================================
-- 6. Least-Privilege Execution Grants (service_role only)
-- ============================================================================
REVOKE ALL ON FUNCTION public.assert_active_staff_role(UUID, TEXT, TEXT[]) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.clear_stale_expected_question_count_verification() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.clear_stale_expected_count_on_job_reprocess() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.admin_set_source_document_expected_questions_tx(
  UUID, TEXT, UUID, INT, BOOLEAN
) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.admin_verify_extracted_classification_tx(
  UUID, TEXT, UUID, UUID, UUID, TEXT, TEXT
) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.admin_get_content_coverage_raw(
  UUID, INT, INT, INT, INT, TEXT, TEXT
) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.admin_get_paper_readiness_detail_raw(
  TEXT, UUID
) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.assert_active_staff_role(UUID, TEXT, TEXT[]) TO service_role;
GRANT EXECUTE ON FUNCTION public.admin_set_source_document_expected_questions_tx(
  UUID, TEXT, UUID, INT, BOOLEAN
) TO service_role;
GRANT EXECUTE ON FUNCTION public.admin_verify_extracted_classification_tx(
  UUID, TEXT, UUID, UUID, UUID, TEXT, TEXT
) TO service_role;
GRANT EXECUTE ON FUNCTION public.admin_get_content_coverage_raw(
  UUID, INT, INT, INT, INT, TEXT, TEXT
) TO service_role;
GRANT EXECUTE ON FUNCTION public.admin_get_paper_readiness_detail_raw(
  TEXT, UUID
) TO service_role;

COMMIT;
