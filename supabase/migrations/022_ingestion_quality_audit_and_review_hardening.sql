-- Migration: 022_ingestion_quality_audit_and_review_hardening.sql
-- Description: Phase 4.1.2 — Ingestion Quality Metrics, Audit Reporting & Human Review Hardening
--   1. Adds answer-key verification provenance, submission actor tracking, and server validation
--      reconciliation timestamp to extracted_questions without weakening immutable provenance.
--   2. Hardens admin_review_extracted_question_tx:
--      - Preserves prepared_by on submit_for_review while recording submitted_by/submitted_at.
--      - Atomically persists server-derived validation_errors & extraction_flags during edits while
--        rejecting client-supplied validation overrides and setting validation_reconciled_at.
--      - Clears prior answer_key_verified_by/at whenever question content, options, answer, or
--        review status invalidates prior approval.
--      - Enforces optimistic concurrency when p_expected_updated_at is provided (SQLSTATE 40001).
--      - Blocks approve whenever any severity='error' entry exists in validation_errors.
--      - Records sanitized field/validation diffs in content_review_history without answer leakage.
--   3. Hardens admin_promote_extracted_question_tx to verify zero blocking validation errors and
--      independent answer-key verification under FOR UPDATE lock, keeping promoted versions draft
--      and answer keys non-current.
--   4. Adds read-only STABLE SECURITY INVOKER reporting & cursor-paginated audit RPCs restricted
--      exclusively to service_role, deduplicating retries and same-checksum reprocess revisions.

BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

-- ============================================================================
-- 1. Additive Schema Columns & Indexes on public.extracted_questions & Audit Tables
-- ============================================================================
ALTER TABLE public.extracted_questions
  ADD COLUMN IF NOT EXISTS submitted_by UUID NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  ADD COLUMN IF NOT EXISTS submitted_at TIMESTAMPTZ NULL,
  ADD COLUMN IF NOT EXISTS answer_key_verified_by UUID NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  ADD COLUMN IF NOT EXISTS answer_key_verified_at TIMESTAMPTZ NULL,
  ADD COLUMN IF NOT EXISTS validation_reconciled_at TIMESTAMPTZ NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'chk_extracted_questions_submitted_consistency'
      AND conrelid = 'public.extracted_questions'::regclass
  ) THEN
    ALTER TABLE public.extracted_questions
      ADD CONSTRAINT chk_extracted_questions_submitted_consistency CHECK (
        (submitted_by IS NULL) = (submitted_at IS NULL)
      );
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'chk_extracted_questions_answer_key_verified_consistency'
      AND conrelid = 'public.extracted_questions'::regclass
  ) THEN
    ALTER TABLE public.extracted_questions
      ADD CONSTRAINT chk_extracted_questions_answer_key_verified_consistency CHECK (
        (answer_key_verified_by IS NULL) = (answer_key_verified_at IS NULL)
        AND (
          answer_key_verified_by IS NULL
          OR (prepared_by IS NOT NULL AND prepared_by IS DISTINCT FROM answer_key_verified_by)
        )
      );
  END IF;
END $$;

-- Backfill answer-key verification on already-APPROVED / PROMOTED historical rows conservatively
-- (only where Migration 013 four-eyes approval columns are already populated).
UPDATE public.extracted_questions
SET
  answer_key_verified_by = approved_by,
  answer_key_verified_at = approved_at
WHERE review_status IN ('APPROVED', 'PROMOTED')
  AND approved_by IS NOT NULL
  AND approved_at IS NOT NULL
  AND prepared_by IS DISTINCT FROM approved_by
  AND answer_key_verified_by IS NULL;

CREATE INDEX IF NOT EXISTS idx_extracted_questions_batch_status
  ON public.extracted_questions (batch_id, review_status, confidence_score ASC NULLS FIRST, question_number ASC);

CREATE INDEX IF NOT EXISTS idx_extracted_questions_doc_status
  ON public.extracted_questions (source_document_id, review_status, question_number ASC);

CREATE INDEX IF NOT EXISTS idx_content_review_history_timeline
  ON public.content_review_history (created_at DESC, id ASC);

CREATE INDEX IF NOT EXISTS idx_admin_audit_logs_target_timeline
  ON public.admin_audit_logs (target_type, created_at DESC, id ASC);

-- ============================================================================
-- 2. Hardened Transactional Review & Promotion RPCs
-- ============================================================================
DROP FUNCTION IF EXISTS public.admin_review_extracted_question_tx(
  UUID, TEXT, UUID, TEXT, JSONB, TEXT
);

CREATE OR REPLACE FUNCTION public.admin_review_extracted_question_tx(
  p_actor_user_id UUID,
  p_actor_role TEXT,
  p_draft_id UUID,
  p_action TEXT,
  p_edits JSONB DEFAULT NULL,
  p_review_notes TEXT DEFAULT NULL,
  p_extraction_flags TEXT[] DEFAULT NULL,
  p_validation_errors JSONB DEFAULT NULL,
  p_expected_updated_at TIMESTAMPTZ DEFAULT NULL
)
RETURNS SETOF public.extracted_questions
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
  v_now TIMESTAMPTZ;
  v_curr public.extracted_questions%ROWTYPE;
  v_updated public.extracted_questions%ROWTYPE;
  v_trimmed_notes TEXT := NULLIF(btrim(COALESCE(p_review_notes, '')), '');
  v_opt_val TEXT;
  v_blocking_err_count INT := 0;
  v_prev_blocking_count INT := 0;
  v_next_blocking_count INT := 0;
  v_prev_warning_count INT := 0;
  v_next_warning_count INT := 0;
  v_next_question_text TEXT;
  v_next_options JSONB;
  v_next_correct_option VARCHAR(10);
  v_next_marks NUMERIC;
  v_next_negative_marks NUMERIC;
  v_next_explanation TEXT;
  v_next_passage_text TEXT;
  v_next_subject_id UUID;
  v_next_section_id UUID;
  v_next_topic_label TEXT;
  v_next_difficulty TEXT;
  v_next_flags TEXT[];
  v_next_errors JSONB;
  v_content_or_answer_changed BOOLEAN := false;
  v_answer_changed BOOLEAN := false;
  v_changed_fields TEXT[] := '{}'::TEXT[];
BEGIN
  IF p_actor_role NOT IN ('admin', 'content_manager', 'reviewer') THEN
    RAISE EXCEPTION 'Invalid admin actor_role: %', p_actor_role USING ERRCODE = '22023';
  END IF;

  IF p_action NOT IN ('edit', 'submit_for_review', 'approve', 'reject') THEN
    RAISE EXCEPTION 'Invalid draft review action: %', p_action USING ERRCODE = '22023';
  END IF;

  IF p_edits IS NOT NULL AND jsonb_typeof(p_edits) <> 'object' THEN
    RAISE EXCEPTION 'p_edits must be a JSON object when provided' USING ERRCODE = '23514';
  END IF;

  IF p_edits IS NOT NULL AND (
    p_edits ?| ARRAY[
      'validationErrors',
      'validation_errors',
      'extractionFlags',
      'extraction_flags',
      'answerKeyVerifiedBy',
      'answer_key_verified_by',
      'answerKeyVerifiedAt',
      'answer_key_verified_at',
      'validationReconciledAt',
      'validation_reconciled_at'
    ]
  ) THEN
    RAISE EXCEPTION 'Client-supplied validation or answer-key verification metadata is forbidden in p_edits'
      USING ERRCODE = '23514';
  END IF;

  IF p_validation_errors IS NOT NULL AND jsonb_typeof(p_validation_errors) <> 'array' THEN
    RAISE EXCEPTION 'p_validation_errors must be a JSON array when provided' USING ERRCODE = '23514';
  END IF;

  SELECT * INTO v_curr
  FROM public.extracted_questions
  WHERE id = p_draft_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Extracted question draft % not found', p_draft_id USING ERRCODE = 'P0002';
  END IF;

  -- Post-lock database clock sampling
  v_now := clock_timestamp();

  IF p_expected_updated_at IS NOT NULL AND v_curr.updated_at IS DISTINCT FROM p_expected_updated_at THEN
    RAISE EXCEPTION 'Stale draft revision: draft % was modified concurrently (expected %, actual %)',
      p_draft_id, p_expected_updated_at, v_curr.updated_at
      USING ERRCODE = '40001';
  END IF;

  IF v_curr.review_status = 'PROMOTED' THEN
    RAISE EXCEPTION 'Promoted draft % cannot be modified', p_draft_id USING ERRCODE = '22023';
  END IF;

  CASE p_action
    WHEN 'edit' THEN
      IF p_actor_role NOT IN ('admin', 'content_manager') THEN
        RAISE EXCEPTION 'Role % is not authorized to edit extracted drafts', p_actor_role
          USING ERRCODE = '22023';
      END IF;

      v_next_question_text := COALESCE(NULLIF(btrim(COALESCE(p_edits ->> 'questionText', '')), ''), v_curr.question_text);
      v_next_options := COALESCE(p_edits -> 'options', v_curr.options);
      v_next_correct_option := CASE
        WHEN p_edits IS NOT NULL AND p_edits ? 'suggestedCorrectOption'
          THEN NULLIF(upper(btrim(COALESCE(p_edits ->> 'suggestedCorrectOption', ''))), '')
        ELSE v_curr.suggested_correct_option
      END;
      v_next_marks := COALESCE((p_edits ->> 'suggestedMarks')::NUMERIC, v_curr.suggested_marks);
      v_next_negative_marks := COALESCE((p_edits ->> 'suggestedNegativeMarks')::NUMERIC, v_curr.suggested_negative_marks);
      v_next_explanation := CASE
        WHEN p_edits IS NOT NULL AND p_edits ? 'suggestedExplanation'
          THEN NULLIF(btrim(COALESCE(p_edits ->> 'suggestedExplanation', '')), '')
        ELSE v_curr.suggested_explanation
      END;
      v_next_passage_text := CASE
        WHEN p_edits IS NOT NULL AND p_edits ? 'passageText'
          THEN NULLIF(btrim(COALESCE(p_edits ->> 'passageText', '')), '')
        ELSE v_curr.passage_text
      END;
      v_next_subject_id := COALESCE((p_edits ->> 'suggestedSubjectId')::UUID, v_curr.suggested_subject_id);
      v_next_section_id := COALESCE((p_edits ->> 'suggestedSectionId')::UUID, v_curr.suggested_section_id);
      v_next_topic_label := CASE
        WHEN p_edits IS NOT NULL AND p_edits ? 'suggestedTopicLabel'
          THEN NULLIF(btrim(COALESCE(p_edits ->> 'suggestedTopicLabel', '')), '')
        ELSE v_curr.suggested_topic_label
      END;
      v_next_difficulty := CASE
        WHEN p_edits IS NOT NULL AND p_edits ? 'suggestedDifficulty'
          THEN NULLIF(btrim(COALESCE(p_edits ->> 'suggestedDifficulty', '')), '')
        ELSE v_curr.suggested_difficulty
      END;

      IF v_next_question_text IS DISTINCT FROM v_curr.question_text THEN
        v_changed_fields := array_append(v_changed_fields, 'questionText');
      END IF;
      IF v_next_options IS DISTINCT FROM v_curr.options THEN
        v_changed_fields := array_append(v_changed_fields, 'options');
      END IF;
      IF v_next_correct_option IS DISTINCT FROM v_curr.suggested_correct_option THEN
        v_changed_fields := array_append(v_changed_fields, 'suggestedCorrectOption');
        v_answer_changed := true;
      END IF;
      IF v_next_marks IS DISTINCT FROM v_curr.suggested_marks THEN
        v_changed_fields := array_append(v_changed_fields, 'suggestedMarks');
      END IF;
      IF v_next_negative_marks IS DISTINCT FROM v_curr.suggested_negative_marks THEN
        v_changed_fields := array_append(v_changed_fields, 'suggestedNegativeMarks');
      END IF;
      IF v_next_explanation IS DISTINCT FROM v_curr.suggested_explanation THEN
        v_changed_fields := array_append(v_changed_fields, 'suggestedExplanation');
      END IF;
      IF v_next_passage_text IS DISTINCT FROM v_curr.passage_text THEN
        v_changed_fields := array_append(v_changed_fields, 'passageText');
      END IF;
      IF v_next_subject_id IS DISTINCT FROM v_curr.suggested_subject_id THEN
        v_changed_fields := array_append(v_changed_fields, 'suggestedSubjectId');
      END IF;
      IF v_next_section_id IS DISTINCT FROM v_curr.suggested_section_id THEN
        v_changed_fields := array_append(v_changed_fields, 'suggestedSectionId');
      END IF;
      IF v_next_topic_label IS DISTINCT FROM v_curr.suggested_topic_label THEN
        v_changed_fields := array_append(v_changed_fields, 'suggestedTopicLabel');
      END IF;
      IF v_next_difficulty IS DISTINCT FROM v_curr.suggested_difficulty THEN
        v_changed_fields := array_append(v_changed_fields, 'suggestedDifficulty');
      END IF;

      v_content_or_answer_changed := (
        v_next_question_text IS DISTINCT FROM v_curr.question_text
        OR v_next_options IS DISTINCT FROM v_curr.options
        OR v_next_correct_option IS DISTINCT FROM v_curr.suggested_correct_option
      );

      v_next_flags := COALESCE(p_extraction_flags, v_curr.extraction_flags);
      v_next_errors := COALESCE(p_validation_errors, v_curr.validation_errors);

      SELECT
        COUNT(*) FILTER (WHERE COALESCE(elem ->> 'severity', '') = 'error')::INT,
        COUNT(*) FILTER (WHERE COALESCE(elem ->> 'severity', '') <> 'error')::INT
      INTO v_prev_blocking_count, v_prev_warning_count
      FROM jsonb_array_elements(COALESCE(v_curr.validation_errors, '[]'::jsonb)) AS elem;

      SELECT
        COUNT(*) FILTER (WHERE COALESCE(elem ->> 'severity', '') = 'error')::INT,
        COUNT(*) FILTER (WHERE COALESCE(elem ->> 'severity', '') <> 'error')::INT
      INTO v_next_blocking_count, v_next_warning_count
      FROM jsonb_array_elements(COALESCE(v_next_errors, '[]'::jsonb)) AS elem;

      -- Clear prior answer_key_verified_* if stem/options/answer changed, draft was previously APPROVED,
      -- or the actor now becoming prepared_by previously verified the key (preserving four-eyes invariant).
      UPDATE public.extracted_questions
      SET
        question_text = v_next_question_text,
        options = v_next_options,
        suggested_correct_option = v_next_correct_option,
        suggested_marks = v_next_marks,
        suggested_negative_marks = v_next_negative_marks,
        suggested_explanation = v_next_explanation,
        passage_text = v_next_passage_text,
        suggested_subject_id = v_next_subject_id,
        suggested_section_id = v_next_section_id,
        suggested_topic_label = v_next_topic_label,
        suggested_difficulty = v_next_difficulty,
        extraction_flags = v_next_flags,
        validation_errors = v_next_errors,
        validation_reconciled_at = CASE
          WHEN p_validation_errors IS NOT NULL OR p_extraction_flags IS NOT NULL THEN v_now
          ELSE validation_reconciled_at
        END,
        review_status = 'EDITED',
        prepared_by = p_actor_user_id,
        approved_by = NULL,
        approved_at = NULL,
        answer_key_verified_by = CASE
          WHEN v_content_or_answer_changed
            OR v_curr.review_status = 'APPROVED'
            OR answer_key_verified_by = p_actor_user_id
            THEN NULL
          ELSE answer_key_verified_by
        END,
        answer_key_verified_at = CASE
          WHEN v_content_or_answer_changed
            OR v_curr.review_status = 'APPROVED'
            OR answer_key_verified_by = p_actor_user_id
            THEN NULL
          ELSE answer_key_verified_at
        END,
        review_notes = COALESCE(v_trimmed_notes, review_notes),
        updated_at = v_now
      WHERE id = p_draft_id
      RETURNING * INTO v_updated;

      INSERT INTO public.content_review_history (
        extracted_question_id, actor_user_id, actor_role, action, diff_json, notes, created_at
      ) VALUES (
        p_draft_id,
        p_actor_user_id,
        p_actor_role,
        'EDITED',
        jsonb_build_object(
          'previousStatus', v_curr.review_status,
          'nextStatus', 'EDITED',
          'changedFields', to_jsonb(v_changed_fields),
          'answerKeyChanged', v_answer_changed,
          'clearedAnswerKeyVerification', (v_curr.answer_key_verified_at IS NOT NULL AND v_updated.answer_key_verified_at IS NULL),
          'previousBlockingErrorCount', v_prev_blocking_count,
          'nextBlockingErrorCount', v_next_blocking_count,
          'previousWarningCount', v_prev_warning_count,
          'nextWarningCount', v_next_warning_count,
          'validationStateChanged', (v_curr.validation_errors IS DISTINCT FROM v_updated.validation_errors OR v_curr.extraction_flags IS DISTINCT FROM v_updated.extraction_flags)
        ),
        v_trimmed_notes,
        v_now
      );

    WHEN 'submit_for_review' THEN
      IF p_actor_role NOT IN ('admin', 'content_manager') THEN
        RAISE EXCEPTION 'Role % is not authorized to submit extracted drafts', p_actor_role
          USING ERRCODE = '22023';
      END IF;
      IF v_curr.review_status NOT IN ('PENDING', 'EDITED', 'REJECTED') THEN
        RAISE EXCEPTION 'Only PENDING, EDITED, or REJECTED drafts can be submitted for review (found %)', v_curr.review_status
          USING ERRCODE = '22023';
      END IF;

      -- Safeguard #1: Preserve prepared_by (actual content preparer) and track submitted_by separately
      UPDATE public.extracted_questions
      SET
        review_status = 'IN_REVIEW',
        submitted_by = p_actor_user_id,
        submitted_at = v_now,
        approved_by = NULL,
        approved_at = NULL,
        answer_key_verified_by = NULL,
        answer_key_verified_at = NULL,
        review_notes = COALESCE(v_trimmed_notes, review_notes),
        updated_at = v_now
      WHERE id = p_draft_id
      RETURNING * INTO v_updated;

      INSERT INTO public.content_review_history (
        extracted_question_id, actor_user_id, actor_role, action, diff_json, notes, created_at
      ) VALUES (
        p_draft_id,
        p_actor_user_id,
        p_actor_role,
        'SUBMITTED_FOR_REVIEW',
        jsonb_build_object(
          'previousStatus', v_curr.review_status,
          'nextStatus', 'IN_REVIEW',
          'submittedBy', p_actor_user_id,
          'preservedPreparedBy', v_curr.prepared_by
        ),
        v_trimmed_notes,
        v_now
      );

    WHEN 'approve' THEN
      IF p_actor_role NOT IN ('admin', 'reviewer') THEN
        RAISE EXCEPTION 'Role % is not authorized to approve extracted drafts', p_actor_role
          USING ERRCODE = '22023';
      END IF;
      IF v_curr.review_status NOT IN ('PENDING', 'EDITED', 'IN_REVIEW') THEN
        RAISE EXCEPTION 'Draft in % status cannot be approved', v_curr.review_status
          USING ERRCODE = '22023';
      END IF;
      IF v_curr.prepared_by = p_actor_user_id THEN
        RAISE EXCEPTION 'four_eyes violation: preparer cannot self-approve extracted question draft'
          USING ERRCODE = '23514';
      END IF;

      -- Enforce blocking validation-error check inside PostgreSQL transaction under row lock
      SELECT COUNT(*)::INT INTO v_blocking_err_count
      FROM jsonb_array_elements(COALESCE(v_curr.validation_errors, '[]'::jsonb)) AS elem
      WHERE COALESCE(elem ->> 'severity', '') = 'error';

      IF v_blocking_err_count > 0 THEN
        RAISE EXCEPTION 'Draft has blocking validation error(s) (%) and cannot be approved until resolved', v_blocking_err_count
          USING ERRCODE = '23514';
      END IF;

      IF v_curr.suggested_correct_option IS NULL OR v_curr.suggested_correct_option NOT IN ('A', 'B', 'C', 'D') THEN
        RAISE EXCEPTION 'A verified suggested_correct_option (A/B/C/D) is required before approving draft'
          USING ERRCODE = '23514';
      END IF;
      v_opt_val := btrim(COALESCE(v_curr.options ->> v_curr.suggested_correct_option, ''));
      IF v_opt_val = '' THEN
        RAISE EXCEPTION 'Option text for verified answer option "%" cannot be empty', v_curr.suggested_correct_option
          USING ERRCODE = '23514';
      END IF;

      -- Safeguard #5: Set answer_key_verified_* solely upon independent reviewer approval
      UPDATE public.extracted_questions
      SET
        review_status = 'APPROVED',
        reviewed_by = p_actor_user_id,
        approved_by = p_actor_user_id,
        answer_key_verified_by = p_actor_user_id,
        reviewed_at = v_now,
        approved_at = v_now,
        answer_key_verified_at = v_now,
        review_notes = COALESCE(v_trimmed_notes, review_notes),
        updated_at = v_now
      WHERE id = p_draft_id
      RETURNING * INTO v_updated;

      INSERT INTO public.content_review_history (
        extracted_question_id, actor_user_id, actor_role, action, diff_json, notes, created_at
      ) VALUES (
        p_draft_id,
        p_actor_user_id,
        p_actor_role,
        'APPROVED',
        jsonb_build_object(
          'previousStatus', v_curr.review_status,
          'nextStatus', 'APPROVED',
          'preparedBy', v_curr.prepared_by,
          'submittedBy', v_curr.submitted_by,
          'answerKeyVerified', true
        ),
        v_trimmed_notes,
        v_now
      );

      INSERT INTO public.admin_audit_logs (
        actor_user_id, actor_role, action, target_type, target_id, metadata_json
      ) VALUES (
        p_actor_user_id,
        p_actor_role,
        'INGESTION_DRAFT_APPROVED',
        'extracted_question',
        p_draft_id::text,
        jsonb_build_object('sourceDocumentId', v_curr.source_document_id, 'questionNumber', v_curr.question_number)
      );

    WHEN 'reject' THEN
      IF p_actor_role NOT IN ('admin', 'reviewer') THEN
        RAISE EXCEPTION 'Role % is not authorized to reject extracted drafts', p_actor_role
          USING ERRCODE = '22023';
      END IF;
      IF v_trimmed_notes IS NULL THEN
        RAISE EXCEPTION 'Review notes are required when rejecting an extracted draft'
          USING ERRCODE = '22023';
      END IF;
      UPDATE public.extracted_questions
      SET
        review_status = 'REJECTED',
        reviewed_by = p_actor_user_id,
        approved_by = NULL,
        approved_at = NULL,
        answer_key_verified_by = NULL,
        answer_key_verified_at = NULL,
        reviewed_at = v_now,
        review_notes = v_trimmed_notes,
        updated_at = v_now
      WHERE id = p_draft_id
      RETURNING * INTO v_updated;

      INSERT INTO public.content_review_history (
        extracted_question_id, actor_user_id, actor_role, action, diff_json, notes, created_at
      ) VALUES (
        p_draft_id,
        p_actor_user_id,
        p_actor_role,
        'REJECTED',
        jsonb_build_object(
          'previousStatus', v_curr.review_status,
          'nextStatus', 'REJECTED',
          'clearedAnswerKeyVerification', (v_curr.answer_key_verified_at IS NOT NULL)
        ),
        v_trimmed_notes,
        v_now
      );

      INSERT INTO public.admin_audit_logs (
        actor_user_id, actor_role, action, target_type, target_id, metadata_json
      ) VALUES (
        p_actor_user_id,
        p_actor_role,
        'INGESTION_DRAFT_REJECTED',
        'extracted_question',
        p_draft_id::text,
        jsonb_build_object('sourceDocumentId', v_curr.source_document_id, 'questionNumber', v_curr.question_number)
      );
  END CASE;

  RETURN NEXT v_updated;
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_promote_extracted_question_tx(
  p_actor_user_id UUID,
  p_actor_role TEXT,
  p_draft_id UUID,
  p_subject_id UUID,
  p_section_id UUID,
  p_topic_label TEXT DEFAULT NULL,
  p_difficulty TEXT DEFAULT NULL
)
RETURNS SETOF public.question_versions
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
  v_now TIMESTAMPTZ;
  v_curr public.extracted_questions%ROWTYPE;
  v_doc public.source_documents%ROWTYPE;
  v_section_name TEXT;
  v_question_id UUID;
  v_version public.question_versions%ROWTYPE;
  v_origin_source TEXT;
  v_difficulty TEXT;
  v_blocking_err_count INT := 0;
BEGIN
  IF p_actor_role NOT IN ('admin', 'reviewer') THEN
    RAISE EXCEPTION 'Role % is not authorized to promote approved drafts', p_actor_role
      USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_curr
  FROM public.extracted_questions
  WHERE id = p_draft_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Extracted question draft % not found', p_draft_id USING ERRCODE = 'P0002';
  END IF;

  v_now := clock_timestamp();

  SELECT * INTO v_doc
  FROM public.source_documents
  WHERE id = v_curr.source_document_id
  FOR SHARE;

  IF v_curr.review_status <> 'APPROVED' THEN
    RAISE EXCEPTION 'Draft % must be APPROVED before promotion (found %)', p_draft_id, v_curr.review_status
      USING ERRCODE = '22023';
  END IF;

  IF v_curr.approved_by IS NULL OR v_curr.approved_at IS NULL
     OR v_curr.answer_key_verified_by IS NULL OR v_curr.answer_key_verified_at IS NULL
     OR v_curr.prepared_by = v_curr.approved_by
     OR v_curr.prepared_by = v_curr.answer_key_verified_by
     OR v_curr.prepared_by = p_actor_user_id THEN
    RAISE EXCEPTION 'four_eyes violation: independent approval is required before promotion'
      USING ERRCODE = '23514';
  END IF;

  SELECT COUNT(*)::INT INTO v_blocking_err_count
  FROM jsonb_array_elements(COALESCE(v_curr.validation_errors, '[]'::jsonb)) AS elem
  WHERE COALESCE(elem ->> 'severity', '') = 'error';

  IF v_blocking_err_count > 0 THEN
    RAISE EXCEPTION 'Draft has blocking validation error(s) (%) and cannot be promoted', v_blocking_err_count
      USING ERRCODE = '23514';
  END IF;

  IF NOT v_doc.copyright_verified THEN
    RAISE EXCEPTION 'Source document copyright/rights verification is required before promoting extracted questions'
      USING ERRCODE = '22023';
  END IF;

  SELECT name INTO v_section_name
  FROM public.exam_sections
  WHERE id = p_section_id
    AND exam_id = v_doc.exam_id
    AND target_class = v_doc.target_class
    AND (subject_id IS NULL OR subject_id = p_subject_id);

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Section % does not match exam %, class %, and subject %',
      p_section_id, v_doc.exam_id, v_doc.target_class, p_subject_id
      USING ERRCODE = '23503';
  END IF;

  v_origin_source := CASE
    WHEN v_curr.extraction_origin = 'AUTO_EXTRACTED' THEN 'AI_EXTRACTED'
    ELSE 'MANUAL_AUTHORED'
  END;
  v_difficulty := COALESCE(NULLIF(btrim(COALESCE(p_difficulty, '')), ''), v_curr.suggested_difficulty, 'medium');

  INSERT INTO public.questions (
    paper_id,
    passage_id,
    section,
    question_number,
    question_text,
    diagram_url,
    options,
    correct_option,
    marks,
    negative_marks,
    explanation
  ) VALUES (
    NULL,
    NULL,
    v_section_name,
    NULL,
    v_curr.question_text,
    v_curr.cropped_diagram_path,
    v_curr.options,
    NULL,
    v_curr.suggested_marks,
    v_curr.suggested_negative_marks,
    NULL
  )
  RETURNING id INTO v_question_id;

  -- Promoted versions ALWAYS enter Question Bank as non-published 'draft' with non-current answer key revision 1
  INSERT INTO public.question_versions (
    question_id,
    version_number,
    exam_id,
    target_class,
    subject_id,
    section_id,
    section_name,
    topic_label,
    difficulty,
    question_type,
    origin_source,
    ai_confidence_score,
    lifecycle_status,
    question_text,
    options,
    diagram_url,
    origin_year,
    prepared_by
  ) VALUES (
    v_question_id,
    1,
    v_doc.exam_id,
    v_doc.target_class,
    p_subject_id,
    p_section_id,
    v_section_name,
    COALESCE(NULLIF(btrim(COALESCE(p_topic_label, '')), ''), v_curr.suggested_topic_label),
    v_difficulty,
    'single_choice',
    v_origin_source,
    v_curr.confidence_score,
    'draft',
    v_curr.question_text,
    v_curr.options,
    v_curr.cropped_diagram_path,
    v_doc.year,
    v_curr.prepared_by
  )
  RETURNING * INTO v_version;

  INSERT INTO public.question_answer_keys (
    question_id,
    question_version_id,
    revision_number,
    is_current,
    correct_option,
    marks,
    negative_marks,
    explanation,
    prepared_by,
    approved_by,
    approved_at
  ) VALUES (
    v_question_id,
    v_version.id,
    1,
    false,
    v_curr.suggested_correct_option,
    v_curr.suggested_marks,
    v_curr.suggested_negative_marks,
    v_curr.suggested_explanation,
    v_curr.prepared_by,
    NULL,
    NULL
  );

  UPDATE public.extracted_questions
  SET
    review_status = 'PROMOTED',
    suggested_subject_id = p_subject_id,
    suggested_section_id = p_section_id,
    suggested_difficulty = v_difficulty,
    promoted_question_id = v_question_id,
    promoted_question_version_id = v_version.id,
    updated_at = v_now
  WHERE id = p_draft_id;

  INSERT INTO public.content_review_history (
    extracted_question_id, actor_user_id, actor_role, action, diff_json, notes, created_at
  ) VALUES (
    p_draft_id,
    p_actor_user_id,
    p_actor_role,
    'PROMOTED',
    jsonb_build_object(
      'questionId', v_question_id,
      'questionVersionId', v_version.id,
      'targetLifecycleStatus', 'draft',
      'answerKeyIsCurrent', false
    ),
    'Promoted to Question Bank as unapproved draft version 1.',
    v_now
  );

  INSERT INTO public.admin_audit_logs (
    actor_user_id, actor_role, action, target_type, target_id, metadata_json
  ) VALUES (
    p_actor_user_id,
    p_actor_role,
    'INGESTION_DRAFT_PROMOTED',
    'extracted_question',
    p_draft_id::text,
    jsonb_build_object(
      'questionId', v_question_id,
      'questionVersionId', v_version.id,
      'originSource', v_origin_source
    )
  );

  RETURN NEXT v_version;
END;
$$;

-- ============================================================================
-- 3. Read-Only Ingestion Quality Report RPC (STABLE SECURITY INVOKER)
--    Deduplicates retries per document & same-checksum reprocess revisions via
--    (sha256_checksum, exam_id, target_class, year) unless scoped to a specific document.
-- ============================================================================
CREATE OR REPLACE FUNCTION public.admin_get_ingestion_quality_report(
  p_batch_id UUID DEFAULT NULL,
  p_source_document_id UUID DEFAULT NULL,
  p_exam_id UUID DEFAULT NULL,
  p_target_class INT DEFAULT NULL,
  p_from TIMESTAMPTZ DEFAULT NULL,
  p_to TIMESTAMPTZ DEFAULT NULL,
  p_breakdown_scope TEXT DEFAULT 'batch',
  p_breakdown_limit INT DEFAULT 50
)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_scope TEXT := lower(COALESCE(NULLIF(btrim(p_breakdown_scope), ''), 'batch'));
  v_limit INT := LEAST(GREATEST(COALESCE(p_breakdown_limit, 50), 1), 100);
  v_summary JSONB;
  v_breakdowns JSONB;
BEGIN
  IF p_target_class IS NOT NULL AND p_target_class NOT IN (6, 9) THEN
    RAISE EXCEPTION 'target_class filter must be 6 or 9' USING ERRCODE = '22023';
  END IF;

  IF p_from IS NOT NULL AND p_to IS NOT NULL AND p_from > p_to THEN
    RAISE EXCEPTION 'from timestamp cannot exceed to timestamp' USING ERRCODE = '22023';
  END IF;

  IF v_scope NOT IN ('batch', 'document', 'exam') THEN
    RAISE EXCEPTION 'Invalid breakdown scope: %', v_scope USING ERRCODE = '22023';
  END IF;

  WITH filtered_docs AS (
    SELECT
      sd.*,
      ex.slug AS exam_slug,
      ex.name AS exam_name
    FROM public.source_documents sd
    JOIN public.exams ex ON ex.id = sd.exam_id
    WHERE (p_batch_id IS NULL OR sd.batch_id = p_batch_id)
      AND (p_source_document_id IS NULL OR sd.id = p_source_document_id)
      AND (p_exam_id IS NULL OR sd.exam_id = p_exam_id)
      AND (p_target_class IS NULL OR sd.target_class = p_target_class)
      AND (p_from IS NULL OR sd.created_at >= p_from)
      AND (p_to IS NULL OR sd.created_at <= p_to)
  ),
  latest_extracted_job AS (
    SELECT DISTINCT ON (ij.source_document_id)
      ij.*
    FROM public.ingestion_jobs ij
    JOIN filtered_docs fd ON fd.id = ij.source_document_id
    WHERE ij.status = 'EXTRACTED'
    ORDER BY ij.source_document_id, ij.attempt_count DESC, ij.completed_at DESC NULLS LAST, ij.created_at DESC
  ),
  active_docs AS (
    -- Unless inspecting a single document ID directly, deduplicate same binary+paper reprocess revisions
    -- via uq_source_documents_checksum_paper_rev lineage (sha256_checksum, exam_id, target_class, year).
    SELECT DISTINCT ON (
      CASE
        WHEN p_source_document_id IS NOT NULL THEN fd.id::text
        ELSE fd.sha256_checksum || '|' || fd.exam_id::text || '|' || fd.target_class::text || '|' || fd.year::text
      END
    )
      fd.*,
      lej.id AS effective_job_id,
      lej.extraction_summary_json AS effective_summary
    FROM filtered_docs fd
    LEFT JOIN latest_extracted_job lej ON lej.source_document_id = fd.id
    ORDER BY
      CASE
        WHEN p_source_document_id IS NOT NULL THEN fd.id::text
        ELSE fd.sha256_checksum || '|' || fd.exam_id::text || '|' || fd.target_class::text || '|' || fd.year::text
      END,
      (lej.id IS NOT NULL) DESC,
      fd.reprocess_revision DESC,
      fd.created_at DESC
  ),
  active_drafts AS (
    SELECT
      eq.*,
      ad.exam_id,
      ad.exam_slug,
      ad.exam_name,
      ad.target_class,
      ad.year,
      NULLIF(upper(btrim(COALESCE(
        eq.raw_extraction_json ->> 'suggested_correct_option',
        eq.raw_extraction_json ->> 'suggestedCorrectOption',
        ''
      ))), '') AS raw_ai_suggested_option,
      (
        SELECT COUNT(*)::INT
        FROM jsonb_array_elements(COALESCE(eq.validation_errors, '[]'::jsonb)) AS elem
        WHERE COALESCE(elem ->> 'severity', '') = 'error'
      ) AS blocking_err_cnt,
      (
        SELECT COUNT(*)::INT
        FROM jsonb_array_elements(COALESCE(eq.validation_errors, '[]'::jsonb)) AS elem
        WHERE COALESCE(elem ->> 'severity', '') <> 'error'
      ) AS warning_cnt,
      CASE
        WHEN eq.review_status IN ('APPROVED', 'REJECTED', 'PROMOTED')
             AND COALESCE(eq.approved_at, eq.reviewed_at) IS NOT NULL
          THEN GREATEST(EXTRACT(EPOCH FROM (COALESCE(eq.approved_at, eq.reviewed_at) - eq.created_at)), 0)
        ELSE NULL
      END AS turnaround_seconds
    FROM public.extracted_questions eq
    JOIN active_docs ad ON ad.id = eq.source_document_id
    WHERE (
      eq.ingestion_job_id IS NULL
      OR ad.effective_job_id IS NULL
      OR eq.ingestion_job_id = ad.effective_job_id
    )
  ),
  flag_counts AS (
    SELECT COALESCE(jsonb_object_agg(flag, cnt), '{}'::jsonb) AS counts
    FROM (
      SELECT f AS flag, COUNT(*)::INT AS cnt
      FROM active_drafts ad, LATERAL unnest(ad.extraction_flags) AS f
      GROUP BY f
      ORDER BY f
    ) s
  ),
  code_counts AS (
    SELECT COALESCE(jsonb_object_agg(code, cnt), '{}'::jsonb) AS counts
    FROM (
      SELECT COALESCE(NULLIF(elem ->> 'code', ''), 'UNKNOWN') AS code, COUNT(*)::INT AS cnt
      FROM active_drafts ad,
           LATERAL jsonb_array_elements(COALESCE(ad.validation_errors, '[]'::jsonb)) AS elem
      GROUP BY 1
      ORDER BY 1
    ) s
  ),
  doc_agg AS (
    SELECT
      (SELECT COUNT(*)::INT FROM filtered_docs) AS total_source_docs,
      COUNT(*)::INT AS dedup_doc_count,
      GREATEST((SELECT COUNT(*)::INT FROM filtered_docs) - COUNT(*)::INT, 0)::INT AS superseded_reprocess_count,
      COALESCE(SUM(COALESCE((effective_summary ->> 'pageCount')::INT, page_count, 0)), 0)::INT AS total_pages_processed,
      COALESCE(SUM(COALESCE(jsonb_array_length(effective_summary -> 'pagesWithZeroQuestions'), 0)), 0)::INT AS pages_zero_questions,
      COALESCE(SUM(COALESCE(jsonb_array_length(effective_summary -> 'lowLegibilityPages'), 0)), 0)::INT AS low_legibility_pages,
      COUNT(*) FILTER (WHERE pdf_kind = 'DIGITAL')::INT AS digital_docs,
      COUNT(*) FILTER (WHERE pdf_kind = 'SCANNED')::INT AS scanned_docs,
      COUNT(*) FILTER (WHERE pdf_kind = 'MIXED')::INT AS mixed_docs,
      COUNT(*) FILTER (WHERE pdf_kind = 'UNKNOWN')::INT AS unknown_docs
    FROM active_docs
  ),
  draft_agg AS (
    SELECT
      COUNT(*)::INT AS total_drafts,
      COUNT(*) FILTER (WHERE blocking_err_cnt > 0)::INT AS drafts_with_blocking_errors,
      COALESCE(SUM(blocking_err_cnt), 0)::INT AS blocking_error_count,
      COALESCE(SUM(warning_cnt), 0)::INT AS advisory_warning_count,
      COUNT(*) FILTER (
        WHERE extraction_flags && ARRAY['LOW_SCAN_RESOLUTION', 'LOW_SCAN_CONTRAST', 'BLURRY_SCAN_PAGE', 'INSUFFICIENT_OCR_CONTENT']
      )::INT AS low_legibility_question_count,
      COUNT(*) FILTER (
        WHERE 'NEEDS_DIAGRAM_REVIEW' = ANY(extraction_flags)
           OR EXISTS (
             SELECT 1 FROM jsonb_array_elements(COALESCE(validation_errors, '[]'::jsonb)) e
             WHERE e ->> 'code' IN ('NEEDS_DIAGRAM_REVIEW', 'DIAGRAM_REFERENCE_MISMATCH')
           )
      )::INT AS diagram_review_required_count,
      COUNT(*) FILTER (
        WHERE suggested_subject_id IS NULL
           OR suggested_section_id IS NULL
           OR extraction_flags && ARRAY['UNKNOWN_TAXONOMY', 'AMBIGUOUS_TAXONOMY', 'UNMAPPED_TAXONOMY']
      )::INT AS unknown_taxonomy_count,
      COUNT(*) FILTER (WHERE suggested_correct_option IN ('A', 'B', 'C', 'D'))::INT AS with_suggested_answer_count,
      COUNT(*) FILTER (
        WHERE suggested_correct_option IS NULL OR 'MISSING_ANSWER_KEY' = ANY(extraction_flags)
      )::INT AS missing_answer_key_count,
      COUNT(*) FILTER (
        WHERE answer_key_verified_by IS NOT NULL AND answer_key_verified_at IS NOT NULL
      )::INT AS human_verified_answer_key_count,
      COUNT(*) FILTER (
        WHERE extraction_origin = 'AUTO_EXTRACTED'
          AND raw_ai_suggested_option IN ('A', 'B', 'C', 'D')
      )::INT AS ai_suggested_answer_eligible_count,
      COUNT(*) FILTER (
        WHERE extraction_origin = 'AUTO_EXTRACTED'
          AND raw_ai_suggested_option IN ('A', 'B', 'C', 'D')
          AND suggested_correct_option IN ('A', 'B', 'C', 'D')
          AND suggested_correct_option IS DISTINCT FROM raw_ai_suggested_option
      )::INT AS answer_key_mismatch_count,
      COUNT(*) FILTER (
        WHERE review_status <> 'REJECTED'
          AND (answer_key_verified_by IS NULL OR answer_key_verified_at IS NULL)
      )::INT AS unresolved_answer_key_review_count,
      COUNT(*) FILTER (WHERE jsonb_array_length(near_duplicate_candidate_ids) > 0)::INT AS near_duplicate_candidate_count,
      COUNT(*) FILTER (WHERE review_status = 'PENDING')::INT AS pending_count,
      COUNT(*) FILTER (WHERE review_status = 'EDITED')::INT AS edited_count,
      COUNT(*) FILTER (WHERE review_status = 'IN_REVIEW')::INT AS in_review_count,
      COUNT(*) FILTER (WHERE review_status = 'APPROVED')::INT AS approved_count,
      COUNT(*) FILTER (WHERE review_status = 'REJECTED')::INT AS rejected_count,
      COUNT(*) FILTER (WHERE review_status = 'PROMOTED')::INT AS promoted_count,
      COUNT(*) FILTER (
        WHERE review_status IN ('APPROVED', 'PROMOTED')
          AND approved_by IS NOT NULL
          AND prepared_by IS DISTINCT FROM approved_by
      )::INT AS four_eyes_approved_count,
      COUNT(*) FILTER (
        WHERE review_status IN ('PENDING', 'EDITED', 'IN_REVIEW')
          AND blocking_err_cnt > 0
      )::INT AS blocked_by_validation_count,
      COUNT(*) FILTER (
        WHERE review_status IN ('PENDING', 'EDITED', 'IN_REVIEW')
          AND blocking_err_cnt = 0
          AND suggested_correct_option IN ('A', 'B', 'C', 'D')
          AND approved_by IS NULL
      )::INT AS awaiting_second_reviewer_count,
      ROUND(AVG(turnaround_seconds)::NUMERIC, 2) AS avg_turnaround_seconds,
      ROUND(percentile_cont(0.5) WITHIN GROUP (ORDER BY turnaround_seconds)::NUMERIC, 2) AS median_turnaround_seconds
    FROM active_drafts
  )
  SELECT jsonb_build_object(
    'lineageStrategy', 'CHECKSUM_EXAM_CLASS_YEAR',
    'totalSourceDocuments', doc_agg.total_source_docs,
    'deduplicatedDocumentCount', doc_agg.dedup_doc_count,
    'supersededReprocessCount', doc_agg.superseded_reprocess_count,
    'totalPagesProcessed', doc_agg.total_pages_processed,
    'totalExtractedQuestions', draft_agg.total_drafts,
    'questionsPerPage', CASE
      WHEN doc_agg.total_pages_processed > 0
        THEN ROUND(draft_agg.total_drafts::NUMERIC / doc_agg.total_pages_processed, 2)
      ELSE NULL
    END,
    'pagesWithZeroQuestionsCount', doc_agg.pages_zero_questions,
    'blockingErrorCount', draft_agg.blocking_error_count,
    'draftsWithBlockingErrorsCount', draft_agg.drafts_with_blocking_errors,
    'advisoryWarningCount', draft_agg.advisory_warning_count,
    'flagCounts', fc.counts,
    'validationCodeCounts', cc.counts,
    'pdfKindDistribution', jsonb_build_object(
      'DIGITAL', doc_agg.digital_docs,
      'SCANNED', doc_agg.scanned_docs,
      'MIXED', doc_agg.mixed_docs,
      'UNKNOWN', doc_agg.unknown_docs
    ),
    'lowLegibilityPageCount', doc_agg.low_legibility_pages,
    'lowLegibilityQuestionCount', draft_agg.low_legibility_question_count,
    'diagramReviewRequiredCount', draft_agg.diagram_review_required_count,
    'unknownTaxonomyCount', draft_agg.unknown_taxonomy_count,
    'withSuggestedAnswerCount', draft_agg.with_suggested_answer_count,
    'missingAnswerKeyCount', draft_agg.missing_answer_key_count,
    'humanVerifiedAnswerKeyCount', draft_agg.human_verified_answer_key_count,
    'aiSuggestedAnswerEligibleCount', draft_agg.ai_suggested_answer_eligible_count,
    'answerKeyMismatchCount', draft_agg.answer_key_mismatch_count,
    'unresolvedAnswerKeyReviewCount', draft_agg.unresolved_answer_key_review_count,
    'duplicateMetricsStatus', 'CANDIDATES_ONLY',
    'nearDuplicateCandidateCount', draft_agg.near_duplicate_candidate_count,
    'confirmedDuplicateCount', NULL,
    'falsePositiveDuplicateCount', NULL,
    'duplicateRate', NULL,
    'pendingCount', draft_agg.pending_count,
    'editedCount', draft_agg.edited_count,
    'inReviewCount', draft_agg.in_review_count,
    'approvedCount', draft_agg.approved_count,
    'rejectedCount', draft_agg.rejected_count,
    'promotedCount', draft_agg.promoted_count,
    'fourEyesApprovedCount', draft_agg.four_eyes_approved_count,
    'fourEyesCompletionRate', CASE
      WHEN draft_agg.total_drafts > 0
        THEN ROUND(draft_agg.four_eyes_approved_count::NUMERIC / draft_agg.total_drafts, 4)
      ELSE NULL
    END,
    'draftsBlockedByValidationCount', draft_agg.blocked_by_validation_count,
    'awaitingSecondReviewerCount', draft_agg.awaiting_second_reviewer_count,
    'averageReviewTurnaroundSeconds', draft_agg.avg_turnaround_seconds,
    'medianReviewTurnaroundSeconds', draft_agg.median_turnaround_seconds
  )
  INTO v_summary
  FROM doc_agg, draft_agg, flag_counts fc, code_counts cc;

  WITH filtered_docs AS (
    SELECT
      sd.*,
      ex.slug AS exam_slug,
      ex.name AS exam_name,
      ib.name AS batch_name
    FROM public.source_documents sd
    JOIN public.exams ex ON ex.id = sd.exam_id
    JOIN public.ingestion_batches ib ON ib.id = sd.batch_id
    WHERE (p_batch_id IS NULL OR sd.batch_id = p_batch_id)
      AND (p_source_document_id IS NULL OR sd.id = p_source_document_id)
      AND (p_exam_id IS NULL OR sd.exam_id = p_exam_id)
      AND (p_target_class IS NULL OR sd.target_class = p_target_class)
      AND (p_from IS NULL OR sd.created_at >= p_from)
      AND (p_to IS NULL OR sd.created_at <= p_to)
  ),
  latest_extracted_job AS (
    SELECT DISTINCT ON (ij.source_document_id)
      ij.*
    FROM public.ingestion_jobs ij
    JOIN filtered_docs fd ON fd.id = ij.source_document_id
    WHERE ij.status = 'EXTRACTED'
    ORDER BY ij.source_document_id, ij.attempt_count DESC, ij.completed_at DESC NULLS LAST, ij.created_at DESC
  ),
  active_docs AS (
    SELECT DISTINCT ON (
      CASE
        WHEN p_source_document_id IS NOT NULL THEN fd.id::text
        ELSE fd.sha256_checksum || '|' || fd.exam_id::text || '|' || fd.target_class::text || '|' || fd.year::text
      END
    )
      fd.*,
      lej.id AS effective_job_id,
      lej.extraction_summary_json AS effective_summary
    FROM filtered_docs fd
    LEFT JOIN latest_extracted_job lej ON lej.source_document_id = fd.id
    ORDER BY
      CASE
        WHEN p_source_document_id IS NOT NULL THEN fd.id::text
        ELSE fd.sha256_checksum || '|' || fd.exam_id::text || '|' || fd.target_class::text || '|' || fd.year::text
      END,
      (lej.id IS NOT NULL) DESC,
      fd.reprocess_revision DESC,
      fd.created_at DESC
  ),
  active_drafts AS (
    SELECT
      eq.*,
      (
        SELECT COUNT(*)::INT
        FROM jsonb_array_elements(COALESCE(eq.validation_errors, '[]'::jsonb)) AS elem
        WHERE COALESCE(elem ->> 'severity', '') = 'error'
      ) AS blocking_err_cnt
    FROM public.extracted_questions eq
    JOIN active_docs ad ON ad.id = eq.source_document_id
    WHERE (
      eq.ingestion_job_id IS NULL
      OR ad.effective_job_id IS NULL
      OR eq.ingestion_job_id = ad.effective_job_id
    )
  ),
  grouped AS (
    SELECT
      CASE v_scope
        WHEN 'batch' THEN ad.batch_id::text
        WHEN 'document' THEN ad.id::text
        ELSE ad.exam_id::text || ':' || ad.target_class::text
      END AS group_key,
      CASE v_scope
        WHEN 'batch' THEN MAX(ad.batch_name)
        WHEN 'document' THEN MAX(ad.original_filename) || ' (rev ' || MAX(ad.reprocess_revision)::text || ')'
        ELSE MAX(ad.exam_name) || ' Class ' || ad.target_class::text
      END AS group_label,
      CASE WHEN v_scope = 'batch' THEN ad.batch_id::text ELSE NULL END AS batch_id,
      CASE WHEN v_scope = 'document' THEN ad.id::text ELSE NULL END AS source_document_id,
      ad.exam_id::text AS exam_id,
      ad.exam_name AS exam_name,
      ad.target_class AS target_class,
      CASE WHEN v_scope = 'document' THEN MAX(ad.reprocess_revision) ELSE NULL END AS reprocess_revision,
      1::INT AS document_count,
      COALESCE((ad.effective_summary ->> 'pageCount')::INT, ad.page_count, 0)::INT AS doc_pages,
      COUNT(eq.id)::INT AS total_questions,
      COUNT(eq.id) FILTER (WHERE eq.blocking_err_cnt > 0)::INT AS drafts_with_blocking_errors,
      COUNT(eq.id) FILTER (WHERE eq.answer_key_verified_at IS NOT NULL)::INT AS human_verified_answer_keys,
      COUNT(eq.id) FILTER (WHERE eq.review_status IN ('APPROVED', 'PROMOTED'))::INT AS approved_or_promoted_count,
      COUNT(eq.id) FILTER (WHERE eq.review_status = 'REJECTED')::INT AS rejected_count,
      ad.created_at AS sort_ts
    FROM active_docs ad
    LEFT JOIN active_drafts eq ON eq.source_document_id = ad.id
    GROUP BY
      ad.id,
      ad.batch_id,
      ad.batch_name,
      ad.original_filename,
      ad.reprocess_revision,
      ad.exam_id,
      ad.exam_name,
      ad.target_class,
      ad.effective_summary,
      ad.page_count,
      ad.created_at
  ),
  grouped_rollup AS (
    SELECT
      group_key,
      MAX(group_label) AS group_label,
      MAX(batch_id) AS batch_id,
      MAX(source_document_id) AS source_document_id,
      CASE WHEN COUNT(DISTINCT exam_id) = 1 THEN MAX(exam_id) ELSE NULL END AS exam_id,
      CASE WHEN COUNT(DISTINCT exam_name) = 1 THEN MAX(exam_name) ELSE NULL END AS exam_name,
      CASE WHEN COUNT(DISTINCT target_class) = 1 THEN MAX(target_class) ELSE NULL END AS target_class,
      MAX(reprocess_revision) AS reprocess_revision,
      SUM(document_count)::INT AS document_count,
      SUM(doc_pages)::INT AS total_pages,
      SUM(total_questions)::INT AS total_questions,
      SUM(drafts_with_blocking_errors)::INT AS drafts_with_blocking_errors,
      SUM(human_verified_answer_keys)::INT AS human_verified_answer_keys,
      SUM(approved_or_promoted_count)::INT AS approved_or_promoted_count,
      SUM(rejected_count)::INT AS rejected_count,
      MAX(sort_ts) AS sort_ts
    FROM grouped
    GROUP BY group_key
    ORDER BY sort_ts DESC, group_key ASC
    LIMIT v_limit
  )
  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'scopeKey', gr.group_key,
        'label', gr.group_label,
        'batchId', gr.batch_id,
        'sourceDocumentId', gr.source_document_id,
        'examId', gr.exam_id,
        'examName', gr.exam_name,
        'targetClass', gr.target_class,
        'reprocessRevision', gr.reprocess_revision,
        'documentCount', gr.document_count,
        'totalPagesProcessed', gr.total_pages,
        'totalExtractedQuestions', gr.total_questions,
        'draftsWithBlockingErrorsCount', gr.drafts_with_blocking_errors,
        'humanVerifiedAnswerKeyCount', gr.human_verified_answer_keys,
        'approvedOrPromotedCount', gr.approved_or_promoted_count,
        'rejectedCount', gr.rejected_count
      )
      ORDER BY gr.sort_ts DESC, gr.group_key ASC
    ),
    '[]'::jsonb
  )
  INTO v_breakdowns
  FROM grouped_rollup gr;

  RETURN jsonb_build_object(
    'summary', v_summary,
    'breakdowns', v_breakdowns
  );
END;
$$;

-- ============================================================================
-- 4. Read-Only Cursor-Paginated Audit History RPC (STABLE SECURITY INVOKER)
--    Uses content_review_history as canonical lifecycle source and admin_audit_logs
--    strictly for non-draft operational events (source_document, ingestion_job, batch),
--    preventing duplicate APPROVED/REJECTED/PROMOTED entries.
-- ============================================================================
CREATE OR REPLACE FUNCTION public.admin_list_ingestion_audit_events(
  p_batch_id UUID DEFAULT NULL,
  p_source_document_id UUID DEFAULT NULL,
  p_exam_id UUID DEFAULT NULL,
  p_target_class INT DEFAULT NULL,
  p_action TEXT DEFAULT NULL,
  p_actor_user_id UUID DEFAULT NULL,
  p_from TIMESTAMPTZ DEFAULT NULL,
  p_to TIMESTAMPTZ DEFAULT NULL,
  p_cursor_created_at TIMESTAMPTZ DEFAULT NULL,
  p_cursor_id TEXT DEFAULT NULL,
  p_limit INT DEFAULT 50
)
RETURNS TABLE (
  event_id TEXT,
  event_source TEXT,
  action TEXT,
  actor_user_id UUID,
  actor_role TEXT,
  actor_display_name TEXT,
  target_type TEXT,
  target_id TEXT,
  batch_id UUID,
  batch_name TEXT,
  source_document_id UUID,
  document_filename TEXT,
  exam_id UUID,
  exam_name TEXT,
  target_class INT,
  question_number INT,
  source_page INT,
  notes TEXT,
  metadata_json JSONB,
  created_at TIMESTAMPTZ
)
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_limit INT := LEAST(GREATEST(COALESCE(p_limit, 50), 1), 100);
  v_action TEXT := NULLIF(upper(btrim(COALESCE(p_action, ''))), '');
BEGIN
  IF p_target_class IS NOT NULL AND p_target_class NOT IN (6, 9) THEN
    RAISE EXCEPTION 'target_class filter must be 6 or 9' USING ERRCODE = '22023';
  END IF;

  IF p_from IS NOT NULL AND p_to IS NOT NULL AND p_from > p_to THEN
    RAISE EXCEPTION 'from timestamp cannot exceed to timestamp' USING ERRCODE = '22023';
  END IF;

  RETURN QUERY
  WITH combined AS (
    SELECT
      ('crh:' || crh.id::text) AS event_id,
      'content_review_history'::TEXT AS event_source,
      crh.action::TEXT AS action,
      crh.actor_user_id,
      crh.actor_role::TEXT AS actor_role,
      COALESCE(pr.display_name, crh.actor_user_id::text)::TEXT AS actor_display_name,
      'extracted_question'::TEXT AS target_type,
      crh.extracted_question_id::text AS target_id,
      eq.batch_id,
      ib.name::TEXT AS batch_name,
      eq.source_document_id,
      sd.original_filename::TEXT AS document_filename,
      sd.exam_id,
      ex.name::TEXT AS exam_name,
      sd.target_class,
      eq.question_number,
      eq.source_page,
      crh.notes::TEXT AS notes,
      crh.diff_json AS metadata_json,
      crh.created_at
    FROM public.content_review_history crh
    JOIN public.extracted_questions eq ON eq.id = crh.extracted_question_id
    JOIN public.source_documents sd ON sd.id = eq.source_document_id
    JOIN public.ingestion_batches ib ON ib.id = eq.batch_id
    JOIN public.exams ex ON ex.id = sd.exam_id
    LEFT JOIN public.profiles pr ON pr.id = crh.actor_user_id

    UNION ALL

    SELECT
      ('aal:' || aal.id::text) AS event_id,
      'admin_audit_logs'::TEXT AS event_source,
      aal.action::TEXT AS action,
      aal.actor_user_id,
      aal.actor_role::TEXT AS actor_role,
      COALESCE(pr.display_name, aal.actor_user_id::text)::TEXT AS actor_display_name,
      aal.target_type::TEXT AS target_type,
      aal.target_id::TEXT AS target_id,
      COALESCE(sd.batch_id, ij.batch_id, ib.id) AS batch_id,
      COALESCE(ib_sd.name, ib_ij.name, ib.name)::TEXT AS batch_name,
      COALESCE(sd.id, ij.source_document_id) AS source_document_id,
      COALESCE(sd.original_filename, sd_ij.original_filename)::TEXT AS document_filename,
      COALESCE(sd.exam_id, sd_ij.exam_id) AS exam_id,
      COALESCE(ex_sd.name, ex_ij.name)::TEXT AS exam_name,
      COALESCE(sd.target_class, sd_ij.target_class) AS target_class,
      NULL::INT AS question_number,
      NULL::INT AS source_page,
      NULL::TEXT AS notes,
      aal.metadata_json AS metadata_json,
      aal.created_at
    FROM public.admin_audit_logs aal
    LEFT JOIN public.profiles pr ON pr.id = aal.actor_user_id
    LEFT JOIN public.source_documents sd
      ON aal.target_type = 'source_document' AND aal.target_id = sd.id::text
    LEFT JOIN public.ingestion_batches ib_sd ON ib_sd.id = sd.batch_id
    LEFT JOIN public.exams ex_sd ON ex_sd.id = sd.exam_id
    LEFT JOIN public.ingestion_jobs ij
      ON aal.target_type = 'ingestion_job' AND aal.target_id = ij.id::text
    LEFT JOIN public.source_documents sd_ij ON sd_ij.id = ij.source_document_id
    LEFT JOIN public.ingestion_batches ib_ij ON ib_ij.id = ij.batch_id
    LEFT JOIN public.exams ex_ij ON ex_ij.id = sd_ij.exam_id
    LEFT JOIN public.ingestion_batches ib
      ON aal.target_type = 'ingestion_batch' AND aal.target_id = ib.id::text
    WHERE aal.action LIKE 'INGESTION_%'
      AND aal.target_type IN ('source_document', 'ingestion_job', 'ingestion_batch')
  )
  SELECT
    c.event_id,
    c.event_source,
    c.action,
    c.actor_user_id,
    c.actor_role,
    c.actor_display_name,
    c.target_type,
    c.target_id,
    c.batch_id,
    c.batch_name,
    c.source_document_id,
    c.document_filename,
    c.exam_id,
    c.exam_name,
    c.target_class,
    c.question_number,
    c.source_page,
    c.notes,
    c.metadata_json,
    c.created_at
  FROM combined c
  WHERE (p_batch_id IS NULL OR c.batch_id = p_batch_id)
    AND (p_source_document_id IS NULL OR c.source_document_id = p_source_document_id)
    AND (p_exam_id IS NULL OR c.exam_id = p_exam_id)
    AND (p_target_class IS NULL OR c.target_class = p_target_class)
    AND (v_action IS NULL OR c.action = v_action)
    AND (p_actor_user_id IS NULL OR c.actor_user_id = p_actor_user_id)
    AND (p_from IS NULL OR c.created_at >= p_from)
    AND (p_to IS NULL OR c.created_at <= p_to)
    AND (
      p_cursor_created_at IS NULL
      OR c.created_at < p_cursor_created_at
      OR (
        c.created_at = p_cursor_created_at
        AND p_cursor_id IS NOT NULL
        AND c.event_id > p_cursor_id
      )
    )
  ORDER BY c.created_at DESC, c.event_id ASC
  LIMIT v_limit;
END;
$$;

-- ============================================================================
-- 5. Least-Privilege Execution Grants (service_role only)
-- ============================================================================
REVOKE ALL ON FUNCTION public.admin_review_extracted_question_tx(
  UUID, TEXT, UUID, TEXT, JSONB, TEXT, TEXT[], JSONB, TIMESTAMPTZ
) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.admin_promote_extracted_question_tx(
  UUID, TEXT, UUID, UUID, UUID, TEXT, TEXT
) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.admin_get_ingestion_quality_report(
  UUID, UUID, UUID, INT, TIMESTAMPTZ, TIMESTAMPTZ, TEXT, INT
) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.admin_list_ingestion_audit_events(
  UUID, UUID, UUID, INT, TEXT, UUID, TIMESTAMPTZ, TIMESTAMPTZ, TIMESTAMPTZ, TEXT, INT
) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.admin_review_extracted_question_tx(
  UUID, TEXT, UUID, TEXT, JSONB, TEXT, TEXT[], JSONB, TIMESTAMPTZ
) TO service_role;
GRANT EXECUTE ON FUNCTION public.admin_promote_extracted_question_tx(
  UUID, TEXT, UUID, UUID, UUID, TEXT, TEXT
) TO service_role;
GRANT EXECUTE ON FUNCTION public.admin_get_ingestion_quality_report(
  UUID, UUID, UUID, INT, TIMESTAMPTZ, TIMESTAMPTZ, TEXT, INT
) TO service_role;
GRANT EXECUTE ON FUNCTION public.admin_list_ingestion_audit_events(
  UUID, UUID, UUID, INT, TEXT, UUID, TIMESTAMPTZ, TIMESTAMPTZ, TIMESTAMPTZ, TEXT, INT
) TO service_role;

COMMIT;
