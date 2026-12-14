-- Rollback: 022_ingestion_quality_audit_and_review_hardening_rollback.sql
-- Refuses destructive rollback if Phase 4.1.2 verification, submission tracking,
-- validation reconciliation, or hardened audit history data has been persisted.
-- Restores exact Migration 013 RPC signatures, original bodies, and grants.

BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM public.extracted_questions
    WHERE submitted_by IS NOT NULL
       OR submitted_at IS NOT NULL
       OR answer_key_verified_by IS NOT NULL
       OR answer_key_verified_at IS NOT NULL
       OR validation_reconciled_at IS NOT NULL
    LIMIT 1
  ) THEN
    RAISE EXCEPTION 'Refusing destructive rollback: Phase 4.1.2 submission/verification/validation metadata exists on extracted_questions.';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.admin_audit_logs
    WHERE action = 'INGESTION_DRAFT_REJECTED'
    LIMIT 1
  ) THEN
    RAISE EXCEPTION 'Refusing destructive rollback: Phase 4.1.2 INGESTION_DRAFT_REJECTED audit records exist in admin_audit_logs.';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.content_review_history
    WHERE diff_json ? 'changedFields'
       OR diff_json ? 'submittedBy'
    LIMIT 1
  ) THEN
    RAISE EXCEPTION 'Refusing destructive rollback: Phase 4.1.2 hardened content_review_history entries exist.';
  END IF;
END $$;

DROP FUNCTION IF EXISTS public.admin_get_ingestion_quality_report(
  UUID, UUID, UUID, INT, TIMESTAMPTZ, TIMESTAMPTZ, TEXT, INT
);
DROP FUNCTION IF EXISTS public.admin_list_ingestion_audit_events(
  UUID, UUID, UUID, INT, TEXT, UUID, TIMESTAMPTZ, TIMESTAMPTZ, TIMESTAMPTZ, TEXT, INT
);
DROP FUNCTION IF EXISTS public.admin_review_extracted_question_tx(
  UUID, TEXT, UUID, TEXT, JSONB, TEXT, TEXT[], JSONB, TIMESTAMPTZ
);

-- Restore exact Migration 013 6-argument signature & body
CREATE OR REPLACE FUNCTION public.admin_review_extracted_question_tx(
  p_actor_user_id UUID,
  p_actor_role TEXT,
  p_draft_id UUID,
  p_action TEXT,
  p_edits JSONB DEFAULT NULL,
  p_review_notes TEXT DEFAULT NULL
)
RETURNS SETOF public.extracted_questions
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
  v_now TIMESTAMPTZ := clock_timestamp();
  v_curr public.extracted_questions%ROWTYPE;
  v_updated public.extracted_questions%ROWTYPE;
  v_trimmed_notes TEXT := NULLIF(btrim(COALESCE(p_review_notes, '')), '');
  v_opt_val TEXT;
BEGIN
  IF p_actor_role NOT IN ('admin', 'content_manager', 'reviewer') THEN
    RAISE EXCEPTION 'Invalid admin actor_role: %', p_actor_role USING ERRCODE = '22023';
  END IF;

  IF p_action NOT IN ('edit', 'submit_for_review', 'approve', 'reject') THEN
    RAISE EXCEPTION 'Invalid draft review action: %', p_action USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_curr
  FROM public.extracted_questions
  WHERE id = p_draft_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Extracted question draft % not found', p_draft_id USING ERRCODE = 'P0002';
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
      UPDATE public.extracted_questions
      SET
        question_text = COALESCE(NULLIF(btrim(COALESCE(p_edits ->> 'questionText', '')), ''), question_text),
        options = COALESCE(p_edits -> 'options', options),
        suggested_correct_option = CASE
          WHEN p_edits ? 'suggestedCorrectOption'
            THEN NULLIF(upper(btrim(COALESCE(p_edits ->> 'suggestedCorrectOption', ''))), '')
          ELSE suggested_correct_option
        END,
        suggested_marks = COALESCE((p_edits ->> 'suggestedMarks')::NUMERIC, suggested_marks),
        suggested_negative_marks = COALESCE((p_edits ->> 'suggestedNegativeMarks')::NUMERIC, suggested_negative_marks),
        suggested_explanation = CASE
          WHEN p_edits ? 'suggestedExplanation'
            THEN NULLIF(btrim(COALESCE(p_edits ->> 'suggestedExplanation', '')), '')
          ELSE suggested_explanation
        END,
        passage_text = CASE
          WHEN p_edits ? 'passageText'
            THEN NULLIF(btrim(COALESCE(p_edits ->> 'passageText', '')), '')
          ELSE passage_text
        END,
        suggested_subject_id = COALESCE((p_edits ->> 'suggestedSubjectId')::UUID, suggested_subject_id),
        suggested_section_id = COALESCE((p_edits ->> 'suggestedSectionId')::UUID, suggested_section_id),
        suggested_topic_label = CASE
          WHEN p_edits ? 'suggestedTopicLabel'
            THEN NULLIF(btrim(COALESCE(p_edits ->> 'suggestedTopicLabel', '')), '')
          ELSE suggested_topic_label
        END,
        suggested_difficulty = CASE
          WHEN p_edits ? 'suggestedDifficulty'
            THEN NULLIF(btrim(COALESCE(p_edits ->> 'suggestedDifficulty', '')), '')
          ELSE suggested_difficulty
        END,
        review_status = 'EDITED',
        prepared_by = p_actor_user_id,
        approved_by = NULL,
        approved_at = NULL,
        review_notes = COALESCE(v_trimmed_notes, review_notes),
        updated_at = v_now
      WHERE id = p_draft_id
      RETURNING * INTO v_updated;

      INSERT INTO public.content_review_history (
        extracted_question_id, actor_user_id, actor_role, action, diff_json, notes, created_at
      ) VALUES (
        p_draft_id, p_actor_user_id, p_actor_role, 'EDITED',
        jsonb_build_object('previousStatus', v_curr.review_status, 'nextStatus', 'EDITED'),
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
      UPDATE public.extracted_questions
      SET
        review_status = 'IN_REVIEW',
        prepared_by = p_actor_user_id,
        approved_by = NULL,
        approved_at = NULL,
        review_notes = COALESCE(v_trimmed_notes, review_notes),
        updated_at = v_now
      WHERE id = p_draft_id
      RETURNING * INTO v_updated;

      INSERT INTO public.content_review_history (
        extracted_question_id, actor_user_id, actor_role, action, diff_json, notes, created_at
      ) VALUES (
        p_draft_id, p_actor_user_id, p_actor_role, 'SUBMITTED_FOR_REVIEW',
        jsonb_build_object('previousStatus', v_curr.review_status, 'nextStatus', 'IN_REVIEW'),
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
      IF v_curr.suggested_correct_option NOT IN ('A', 'B', 'C', 'D') THEN
        RAISE EXCEPTION 'A verified suggested_correct_option (A/B/C/D) is required before approving draft'
          USING ERRCODE = '23514';
      END IF;
      v_opt_val := btrim(COALESCE(v_curr.options ->> v_curr.suggested_correct_option, ''));
      IF v_opt_val = '' THEN
        RAISE EXCEPTION 'Option text for verified answer option "%" cannot be empty', v_curr.suggested_correct_option
          USING ERRCODE = '23514';
      END IF;

      UPDATE public.extracted_questions
      SET
        review_status = 'APPROVED',
        reviewed_by = p_actor_user_id,
        approved_by = p_actor_user_id,
        reviewed_at = v_now,
        approved_at = v_now,
        review_notes = COALESCE(v_trimmed_notes, review_notes),
        updated_at = v_now
      WHERE id = p_draft_id
      RETURNING * INTO v_updated;

      INSERT INTO public.content_review_history (
        extracted_question_id, actor_user_id, actor_role, action, diff_json, notes, created_at
      ) VALUES (
        p_draft_id, p_actor_user_id, p_actor_role, 'APPROVED',
        jsonb_build_object('previousStatus', v_curr.review_status, 'nextStatus', 'APPROVED'),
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
        reviewed_at = v_now,
        review_notes = v_trimmed_notes,
        updated_at = v_now
      WHERE id = p_draft_id
      RETURNING * INTO v_updated;

      INSERT INTO public.content_review_history (
        extracted_question_id, actor_user_id, actor_role, action, diff_json, notes, created_at
      ) VALUES (
        p_draft_id, p_actor_user_id, p_actor_role, 'REJECTED',
        jsonb_build_object('previousStatus', v_curr.review_status, 'nextStatus', 'REJECTED'),
        v_trimmed_notes,
        v_now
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
  v_now TIMESTAMPTZ := clock_timestamp();
  v_curr public.extracted_questions%ROWTYPE;
  v_doc public.source_documents%ROWTYPE;
  v_section_name TEXT;
  v_question_id UUID;
  v_version public.question_versions%ROWTYPE;
  v_origin_source TEXT;
  v_difficulty TEXT;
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

  SELECT * INTO v_doc
  FROM public.source_documents
  WHERE id = v_curr.source_document_id
  FOR SHARE;

  IF v_curr.review_status <> 'APPROVED' THEN
    RAISE EXCEPTION 'Draft % must be APPROVED before promotion (found %)', p_draft_id, v_curr.review_status
      USING ERRCODE = '22023';
  END IF;

  IF v_curr.approved_by IS NULL OR v_curr.approved_at IS NULL OR v_curr.prepared_by = v_curr.approved_by OR v_curr.prepared_by = p_actor_user_id THEN
    RAISE EXCEPTION 'four_eyes violation: independent approval is required before promotion'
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
    p_draft_id, p_actor_user_id, p_actor_role, 'PROMOTED',
    jsonb_build_object('questionId', v_question_id, 'questionVersionId', v_version.id),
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

REVOKE ALL ON FUNCTION public.admin_review_extracted_question_tx(UUID, TEXT, UUID, TEXT, JSONB, TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.admin_promote_extracted_question_tx(UUID, TEXT, UUID, UUID, UUID, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_review_extracted_question_tx(UUID, TEXT, UUID, TEXT, JSONB, TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.admin_promote_extracted_question_tx(UUID, TEXT, UUID, UUID, UUID, TEXT, TEXT) TO service_role;

DROP INDEX IF EXISTS public.idx_admin_audit_logs_target_timeline;
DROP INDEX IF EXISTS public.idx_content_review_history_timeline;
DROP INDEX IF EXISTS public.idx_extracted_questions_doc_status;
DROP INDEX IF EXISTS public.idx_extracted_questions_batch_status;

ALTER TABLE public.extracted_questions
  DROP CONSTRAINT IF EXISTS chk_extracted_questions_answer_key_verified_consistency,
  DROP CONSTRAINT IF EXISTS chk_extracted_questions_submitted_consistency,
  DROP COLUMN IF EXISTS validation_reconciled_at,
  DROP COLUMN IF EXISTS answer_key_verified_at,
  DROP COLUMN IF EXISTS answer_key_verified_by,
  DROP COLUMN IF EXISTS submitted_at,
  DROP COLUMN IF EXISTS submitted_by;

COMMIT;
