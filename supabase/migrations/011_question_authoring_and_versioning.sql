-- Migration: 011_question_authoring_and_versioning.sql
-- Description: Phase 2.8 Question Authoring & Versioning —
--   1. Support standalone Question-Bank root rows on public.questions (nullable paper_id, question_number, correct_option)
--      while preserving strict paper-linked guarantees and column-level Stage B privileges.
--   2. Bind public.question_answer_keys 1-to-1 to public.question_versions (id, question_id) via composite FK,
--      track supersession via superseded_at, and require every committed question_version to own an answer key.
--   3. Provide atomic transactional RPCs for creating v1 questions and vN+1 immutable revisions with optimistic
--      locking (FOR UPDATE + expected version check) and single-transaction admin_audit_logs persistence.
--   4. Synchronize versioned answer-key approval and publication inside admin_transition_question_version_lifecycle_tx.

BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

-- ============================================================================
-- 1. Allow Standalone Question-Bank Roots on public.questions
-- ============================================================================
ALTER TABLE public.questions
  ALTER COLUMN paper_id DROP NOT NULL,
  ALTER COLUMN question_number DROP NOT NULL,
  ALTER COLUMN correct_option DROP NOT NULL;

ALTER TABLE public.questions
  DROP CONSTRAINT IF EXISTS chk_questions_paper_number_pair,
  ADD CONSTRAINT chk_questions_paper_number_pair CHECK (
    (paper_id IS NULL AND question_number IS NULL)
    OR (paper_id IS NOT NULL AND question_number IS NOT NULL)
  );

-- Preserve paper-linked question key requirement (including test_commit_question_without_key_fails.sql)
-- while allowing standalone bank questions (paper_id IS NULL) to manage versioned keys via question_versions.
CREATE OR REPLACE FUNCTION public.ensure_question_has_current_answer_key()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_current_count INT;
BEGIN
  IF EXISTS (
    SELECT 1 FROM public.questions WHERE id = NEW.id AND paper_id IS NOT NULL
  ) THEN
    SELECT COUNT(*) INTO v_current_count
    FROM public.question_answer_keys
    WHERE question_id = NEW.id AND is_current = true;

    IF v_current_count <> 1 THEN
      RAISE EXCEPTION 'Question % must have a current question_answer_keys revision (found %)',
        NEW.id, v_current_count;
    END IF;
  END IF;

  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION public.ensure_question_has_current_answer_key() FROM PUBLIC;

CREATE OR REPLACE FUNCTION public.assert_all_questions_have_current_answer_key()
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_missing_question_id UUID;
BEGIN
  SELECT q.id INTO v_missing_question_id
  FROM public.questions q
  WHERE q.paper_id IS NOT NULL
    AND NOT EXISTS (
      SELECT 1
      FROM public.question_answer_keys k
      WHERE k.question_id = q.id
        AND k.is_current = true
    )
  LIMIT 1;

  IF v_missing_question_id IS NOT NULL THEN
    RAISE EXCEPTION 'Question % is missing a current question_answer_keys revision',
      v_missing_question_id;
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.assert_all_questions_have_current_answer_key() FROM PUBLIC;

-- ============================================================================
-- 2. Extend Protected public.question_answer_keys for Immutable Versioning
-- ============================================================================
ALTER TABLE public.question_answer_keys
  ADD COLUMN IF NOT EXISTS question_version_id UUID NULL,
  ADD COLUMN IF NOT EXISTS superseded_at TIMESTAMPTZ NULL;

-- Update immutability guard BEFORE backfilling question_version_id on seed rows
CREATE OR REPLACE FUNCTION public.prevent_answer_key_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'question_answer_keys revisions are immutable and cannot be deleted directly';
  END IF;

  IF NEW.id IS DISTINCT FROM OLD.id
    OR NEW.question_id IS DISTINCT FROM OLD.question_id
    OR NEW.revision_number IS DISTINCT FROM OLD.revision_number
    OR NEW.correct_option IS DISTINCT FROM OLD.correct_option
    OR NEW.marks IS DISTINCT FROM OLD.marks
    OR NEW.negative_marks IS DISTINCT FROM OLD.negative_marks
    OR NEW.explanation IS DISTINCT FROM OLD.explanation
    OR NEW.prepared_by IS DISTINCT FROM OLD.prepared_by
    OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'question_answer_keys revision content is immutable; insert a new revision instead';
  END IF;

  IF OLD.question_version_id IS NOT NULL AND NEW.question_version_id IS DISTINCT FROM OLD.question_version_id THEN
    RAISE EXCEPTION 'question_version_id is immutable once linked on question_answer_keys';
  END IF;

  IF OLD.approved_by IS NOT NULL AND (
    NEW.approved_by IS DISTINCT FROM OLD.approved_by
    OR NEW.approved_at IS DISTINCT FROM OLD.approved_at
  ) THEN
    RAISE EXCEPTION 'approved_by and approved_at are immutable once set on question_answer_keys';
  END IF;

  IF OLD.superseded_at IS NOT NULL AND NEW.superseded_at IS DISTINCT FROM OLD.superseded_at THEN
    RAISE EXCEPTION 'superseded_at is immutable once set on question_answer_keys';
  END IF;

  IF OLD.is_current = true AND NEW.is_current = false THEN
    NEW.superseded_at := COALESCE(NEW.superseded_at, clock_timestamp());
  END IF;

  IF OLD.is_current = false AND NEW.is_current = true AND (
    OLD.superseded_at IS NOT NULL
    OR (OLD.approved_by IS NOT NULL AND OLD.question_version_id IS NULL)
  ) THEN
    RAISE EXCEPTION 'Superseded answer-key revision cannot be reactivated; create a new revision';
  END IF;

  RETURN NEW;
END;
$$;

ALTER TABLE public.question_answer_keys
  DROP CONSTRAINT IF EXISTS fk_question_answer_keys_version_question,
  ADD CONSTRAINT fk_question_answer_keys_version_question
    FOREIGN KEY (question_version_id, question_id)
    REFERENCES public.question_versions (id, question_id)
    ON DELETE RESTRICT;

ALTER TABLE public.question_answer_keys
  DROP CONSTRAINT IF EXISTS uq_question_answer_keys_version,
  ADD CONSTRAINT uq_question_answer_keys_version UNIQUE (question_version_id);

CREATE INDEX IF NOT EXISTS idx_question_answer_keys_qv_current
  ON public.question_answer_keys (question_version_id, is_current);

-- Backfill question_version_id for existing SEED_IMPORT version-1 rows AFTER DDL constraints
-- (avoids PostgreSQL "cannot ALTER TABLE because it has pending trigger events" from deferred triggers)
UPDATE public.question_answer_keys k
SET question_version_id = qv.id
FROM public.question_versions qv
WHERE qv.question_id = k.question_id
  AND qv.version_number = 1
  AND k.question_version_id IS NULL
  AND k.is_current = true;

-- Allow pre-publication bank questions (paper_id IS NULL & no published version) to remain is_current = false
-- while enforcing <= 1 current key globally and exactly 1 current key for any paper-linked or published question.
CREATE OR REPLACE FUNCTION public.ensure_one_current_answer_key()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
  v_question_id UUID;
  v_current_count INT;
  v_requires_current BOOLEAN;
BEGIN
  v_question_id := COALESCE(NEW.question_id, OLD.question_id);

  IF EXISTS (
    SELECT 1 FROM public.question_answer_keys WHERE question_id = v_question_id
  ) THEN
    SELECT COUNT(*) INTO v_current_count
    FROM public.question_answer_keys
    WHERE question_id = v_question_id AND is_current = true;

    IF v_current_count > 1 THEN
      RAISE EXCEPTION 'Question % must maintain at most one current answer key revision (found %)',
        v_question_id, v_current_count;
    END IF;

    SELECT (
      EXISTS (SELECT 1 FROM public.questions q WHERE q.id = v_question_id AND q.paper_id IS NOT NULL)
      OR EXISTS (SELECT 1 FROM public.question_versions qv WHERE qv.question_id = v_question_id AND qv.lifecycle_status = 'published')
    ) INTO v_requires_current;

    IF v_requires_current AND v_current_count <> 1 THEN
      RAISE EXCEPTION 'Question % must maintain exactly one current answer key revision (found %)',
        v_question_id, v_current_count;
    END IF;
  END IF;

  RETURN NULL;
END;
$$;

-- Every committed question_versions row must have an associated answer-key row in question_answer_keys
CREATE OR REPLACE FUNCTION public.ensure_question_version_has_answer_key()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_key_count INT;
BEGIN
  IF EXISTS (SELECT 1 FROM public.question_versions WHERE id = NEW.id) THEN
    SELECT COUNT(*) INTO v_key_count
    FROM public.question_answer_keys
    WHERE question_version_id = NEW.id AND question_id = NEW.question_id;

    IF v_key_count <> 1 THEN
      RAISE EXCEPTION 'Question version % must have an associated question_answer_keys row (found %)',
        NEW.id, v_key_count;
    END IF;
  END IF;

  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION public.ensure_question_version_has_answer_key() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_question_versions_require_answer_key ON public.question_versions;
CREATE CONSTRAINT TRIGGER trg_question_versions_require_answer_key
  AFTER INSERT OR UPDATE OF id, question_id ON public.question_versions
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW
  EXECUTE FUNCTION public.ensure_question_version_has_answer_key();

-- ============================================================================
-- 3. Synchronize Answer-Key Approval & Publication in Lifecycle Transition RPC
-- ============================================================================
CREATE OR REPLACE FUNCTION public.admin_transition_question_version_lifecycle_tx(
  p_version_id UUID,
  p_expected_status TEXT,
  p_action TEXT,
  p_actor_user_id UUID,
  p_actor_role TEXT,
  p_review_notes TEXT DEFAULT NULL
)
RETURNS SETOF public.question_versions
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
  v_curr public.question_versions%ROWTYPE;
  v_updated public.question_versions%ROWTYPE;
  v_trimmed_notes TEXT := NULLIF(btrim(COALESCE(p_review_notes, '')), '');
  v_now TIMESTAMPTZ;
  v_next_status TEXT;
  v_reviewed_by UUID;
  v_approved_by UUID;
  v_published_by UUID;
  v_review_notes TEXT;
  v_submitted_at TIMESTAMPTZ;
  v_approved_at TIMESTAMPTZ;
  v_published_at TIMESTAMPTZ;
  v_retired_at TIMESTAMPTZ;
BEGIN
  IF p_actor_role NOT IN ('admin', 'content_manager', 'reviewer') THEN
    RAISE EXCEPTION 'Invalid admin actor_role: %', p_actor_role USING ERRCODE = '22023';
  END IF;

  IF p_action NOT IN ('submit_for_review', 'approve', 'reject', 'return_to_draft', 'publish', 'retire') THEN
    RAISE EXCEPTION 'Invalid lifecycle action: %', p_action USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_curr
  FROM public.question_versions
  WHERE id = p_version_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Question version % not found', p_version_id USING ERRCODE = 'P0002';
  END IF;

  IF v_curr.lifecycle_status IS DISTINCT FROM p_expected_status THEN
    RAISE EXCEPTION 'Concurrent lifecycle conflict: expected status %, found %', p_expected_status, v_curr.lifecycle_status
      USING ERRCODE = '40001';
  END IF;

  v_now := clock_timestamp();

  IF v_curr.lifecycle_status = 'retired' THEN
    RAISE EXCEPTION 'Retired question versions are terminal and cannot transition'
      USING ERRCODE = '22023';
  END IF;

  CASE p_action
    WHEN 'submit_for_review' THEN
      IF p_actor_role NOT IN ('admin', 'content_manager') THEN
        RAISE EXCEPTION 'Insufficient role % for submit_for_review', p_actor_role USING ERRCODE = '22023';
      END IF;
      IF v_curr.lifecycle_status <> 'draft' THEN
        RAISE EXCEPTION 'Only draft versions can be submitted for review (found %)', v_curr.lifecycle_status USING ERRCODE = '22023';
      END IF;
      v_next_status := 'in_review';
      v_reviewed_by := v_curr.reviewed_by;
      v_approved_by := NULL;
      v_published_by := NULL;
      v_review_notes := COALESCE(v_trimmed_notes, v_curr.review_notes);
      v_submitted_at := v_now;
      v_approved_at := NULL;
      v_published_at := NULL;
      v_retired_at := NULL;

    WHEN 'approve' THEN
      IF p_actor_role NOT IN ('admin', 'reviewer') THEN
        RAISE EXCEPTION 'Insufficient role % for approve', p_actor_role USING ERRCODE = '22023';
      END IF;
      IF v_curr.lifecycle_status <> 'in_review' THEN
        RAISE EXCEPTION 'Only in_review versions can be approved (found %)', v_curr.lifecycle_status USING ERRCODE = '22023';
      END IF;
      IF v_curr.prepared_by IS NULL OR v_curr.prepared_by = p_actor_user_id THEN
        RAISE EXCEPTION 'four_eyes violation: preparer cannot self-approve question version'
          USING ERRCODE = '23514';
      END IF;
      v_next_status := 'approved';
      v_reviewed_by := p_actor_user_id;
      v_approved_by := p_actor_user_id;
      v_published_by := NULL;
      v_review_notes := COALESCE(v_trimmed_notes, v_curr.review_notes);
      v_submitted_at := v_curr.submitted_for_review_at;
      v_approved_at := v_now;
      v_published_at := NULL;
      v_retired_at := NULL;

      UPDATE public.question_answer_keys
      SET approved_by = p_actor_user_id,
          approved_at = v_now
      WHERE question_version_id = p_version_id
        AND approved_by IS NULL
        AND prepared_by IS NOT NULL;

    WHEN 'reject' THEN
      IF p_actor_role NOT IN ('admin', 'reviewer') THEN
        RAISE EXCEPTION 'Insufficient role % for reject', p_actor_role USING ERRCODE = '22023';
      END IF;
      IF v_curr.lifecycle_status <> 'in_review' THEN
        RAISE EXCEPTION 'Only in_review versions can be rejected (found %)', v_curr.lifecycle_status USING ERRCODE = '22023';
      END IF;
      IF v_trimmed_notes IS NULL THEN
        RAISE EXCEPTION 'Review notes are required when rejecting a question version' USING ERRCODE = '22023';
      END IF;
      v_next_status := 'rejected';
      v_reviewed_by := p_actor_user_id;
      v_approved_by := NULL;
      v_published_by := NULL;
      v_review_notes := v_trimmed_notes;
      v_submitted_at := v_curr.submitted_for_review_at;
      v_approved_at := NULL;
      v_published_at := NULL;
      v_retired_at := NULL;

    WHEN 'return_to_draft' THEN
      IF p_actor_role NOT IN ('admin', 'content_manager') THEN
        RAISE EXCEPTION 'Insufficient role % for return_to_draft', p_actor_role USING ERRCODE = '22023';
      END IF;
      IF v_curr.lifecycle_status <> 'rejected' THEN
        RAISE EXCEPTION 'Only rejected versions can return to draft (found %)', v_curr.lifecycle_status USING ERRCODE = '22023';
      END IF;
      v_next_status := 'draft';
      v_reviewed_by := v_curr.reviewed_by;
      v_approved_by := NULL;
      v_published_by := NULL;
      v_review_notes := COALESCE(v_trimmed_notes, v_curr.review_notes);
      v_submitted_at := NULL;
      v_approved_at := NULL;
      v_published_at := NULL;
      v_retired_at := NULL;

    WHEN 'publish' THEN
      IF p_actor_role NOT IN ('admin', 'reviewer') THEN
        RAISE EXCEPTION 'Insufficient role % for publish', p_actor_role USING ERRCODE = '22023';
      END IF;
      IF v_curr.lifecycle_status <> 'approved' THEN
        RAISE EXCEPTION 'Only approved versions can be published (found %)', v_curr.lifecycle_status USING ERRCODE = '22023';
      END IF;
      IF v_curr.origin_source <> 'SEED_IMPORT' THEN
        IF v_curr.approved_by IS NULL OR v_curr.approved_at IS NULL THEN
          RAISE EXCEPTION 'four_eyes violation: independent approval record is required before publishing'
            USING ERRCODE = '23514';
        END IF;
        IF v_curr.prepared_by = p_actor_user_id THEN
          RAISE EXCEPTION 'four_eyes violation: preparer cannot self-publish question version'
            USING ERRCODE = '23514';
        END IF;
      END IF;
      v_next_status := 'published';
      v_reviewed_by := v_curr.reviewed_by;
      v_approved_by := v_curr.approved_by;
      v_published_by := p_actor_user_id;
      v_review_notes := COALESCE(v_trimmed_notes, v_curr.review_notes);
      v_submitted_at := v_curr.submitted_for_review_at;
      v_approved_at := v_curr.approved_at;
      v_published_at := v_now;
      v_retired_at := NULL;

      UPDATE public.question_answer_keys
      SET is_current = false,
          superseded_at = v_now
      WHERE question_id = v_curr.question_id
        AND is_current = true
        AND question_version_id IS DISTINCT FROM p_version_id;

      UPDATE public.question_answer_keys
      SET is_current = true
      WHERE question_version_id = p_version_id
        AND is_current = false;

    WHEN 'retire' THEN
      IF p_actor_role <> 'admin' THEN
        RAISE EXCEPTION 'Only admin role can retire question versions' USING ERRCODE = '22023';
      END IF;
      IF v_curr.lifecycle_status <> 'published' THEN
        RAISE EXCEPTION 'Only published versions can be retired (found %)', v_curr.lifecycle_status USING ERRCODE = '22023';
      END IF;
      v_next_status := 'retired';
      v_reviewed_by := v_curr.reviewed_by;
      v_approved_by := v_curr.approved_by;
      v_published_by := v_curr.published_by;
      v_review_notes := COALESCE(v_trimmed_notes, v_curr.review_notes);
      v_submitted_at := v_curr.submitted_for_review_at;
      v_approved_at := v_curr.approved_at;
      v_published_at := v_curr.published_at;
      v_retired_at := v_now;

      -- Deactivate only if this version's answer key is currently active; leave previously superseded keys untouched
      UPDATE public.question_answer_keys
      SET is_current = false,
          superseded_at = v_now
      WHERE question_version_id = p_version_id
        AND is_current = true;
  END CASE;

  UPDATE public.question_versions
  SET
    lifecycle_status = v_next_status,
    reviewed_by = v_reviewed_by,
    approved_by = v_approved_by,
    published_by = v_published_by,
    review_notes = v_review_notes,
    submitted_for_review_at = v_submitted_at,
    approved_at = v_approved_at,
    published_at = v_published_at,
    retired_at = v_retired_at,
    updated_at = v_now
  WHERE id = p_version_id
    AND lifecycle_status = p_expected_status
  RETURNING * INTO v_updated;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Concurrent lifecycle conflict on question version %', p_version_id
      USING ERRCODE = '40001';
  END IF;

  INSERT INTO public.admin_audit_logs (
    actor_user_id, actor_role, action, target_type, target_id, metadata_json
  ) VALUES (
    p_actor_user_id,
    p_actor_role,
    'QUESTION_LIFECYCLE_' || upper(p_action),
    'question_version',
    v_updated.id::text,
    jsonb_build_object(
      'previousStatus', v_curr.lifecycle_status,
      'nextStatus', v_updated.lifecycle_status,
      'versionNumber', v_updated.version_number
    )
  );

  RETURN NEXT v_updated;
END;
$$;

-- ============================================================================
-- 4. Atomic Question Authoring & New-Version Creation RPCs
-- ============================================================================
CREATE OR REPLACE FUNCTION public.admin_author_create_question_tx(
  p_actor_user_id UUID,
  p_actor_role TEXT,
  p_exam_id UUID,
  p_target_class INT,
  p_subject_id UUID,
  p_section_id UUID,
  p_topic_label TEXT,
  p_difficulty TEXT,
  p_question_text TEXT,
  p_options JSONB,
  p_correct_option TEXT,
  p_marks NUMERIC,
  p_negative_marks NUMERIC,
  p_explanation TEXT,
  p_diagram_url TEXT,
  p_origin_year INT
)
RETURNS SETOF public.question_versions
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
  v_section_name TEXT;
  v_question_id UUID;
  v_version public.question_versions%ROWTYPE;
BEGIN
  IF p_actor_role NOT IN ('admin', 'content_manager') THEN
    RAISE EXCEPTION 'Role % is not authorized to author questions', p_actor_role
      USING ERRCODE = '22023';
  END IF;

  SELECT name INTO v_section_name
  FROM public.exam_sections
  WHERE id = p_section_id
    AND exam_id = p_exam_id
    AND target_class = p_target_class;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Section % does not belong to exam % and class %', p_section_id, p_exam_id, p_target_class
      USING ERRCODE = '23503';
  END IF;

  IF p_correct_option NOT IN ('A', 'B', 'C', 'D') OR COALESCE(btrim(p_options ->> p_correct_option), '') = '' THEN
    RAISE EXCEPTION 'Invalid correct_option "%" for options map', p_correct_option
      USING ERRCODE = '23514';
  END IF;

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
    p_question_text,
    p_diagram_url,
    p_options,
    NULL,
    p_marks,
    p_negative_marks,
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
    lifecycle_status,
    question_text,
    options,
    diagram_url,
    origin_year,
    prepared_by
  ) VALUES (
    v_question_id,
    1,
    p_exam_id,
    p_target_class,
    p_subject_id,
    p_section_id,
    v_section_name,
    NULLIF(btrim(COALESCE(p_topic_label, '')), ''),
    p_difficulty,
    'single_choice',
    'MANUAL_AUTHORED',
    'draft',
    p_question_text,
    p_options,
    p_diagram_url,
    p_origin_year,
    p_actor_user_id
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
    p_correct_option,
    p_marks,
    p_negative_marks,
    NULLIF(btrim(COALESCE(p_explanation, '')), ''),
    p_actor_user_id,
    NULL,
    NULL
  );

  INSERT INTO public.admin_audit_logs (
    actor_user_id, actor_role, action, target_type, target_id, metadata_json
  ) VALUES (
    p_actor_user_id,
    p_actor_role,
    'QUESTION_CREATED',
    'question_version',
    v_version.id::text,
    jsonb_build_object(
      'questionId', v_question_id,
      'versionNumber', 1,
      'examId', p_exam_id,
      'targetClass', p_target_class
    )
  );

  RETURN NEXT v_version;
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_author_create_question_version_tx(
  p_actor_user_id UUID,
  p_actor_role TEXT,
  p_question_id UUID,
  p_base_version_id UUID,
  p_expected_latest_version_number INT,
  p_exam_id UUID,
  p_target_class INT,
  p_subject_id UUID,
  p_section_id UUID,
  p_topic_label TEXT,
  p_difficulty TEXT,
  p_question_text TEXT,
  p_options JSONB,
  p_correct_option TEXT,
  p_marks NUMERIC,
  p_negative_marks NUMERIC,
  p_explanation TEXT,
  p_diagram_url TEXT,
  p_origin_year INT
)
RETURNS SETOF public.question_versions
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
  v_base public.question_versions%ROWTYPE;
  v_section_name TEXT;
  v_latest_version_number INT;
  v_next_version_number INT;
  v_next_key_revision INT;
  v_version public.question_versions%ROWTYPE;
BEGIN
  IF p_actor_role NOT IN ('admin', 'content_manager') THEN
    RAISE EXCEPTION 'Role % is not authorized to author new question versions', p_actor_role
      USING ERRCODE = '22023';
  END IF;

  -- Serialize concurrent edits per logical question
  PERFORM 1 FROM public.questions WHERE id = p_question_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Logical question % not found', p_question_id USING ERRCODE = 'P0002';
  END IF;

  SELECT * INTO v_base
  FROM public.question_versions
  WHERE id = p_base_version_id AND question_id = p_question_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Base question version % not found for question %', p_base_version_id, p_question_id
      USING ERRCODE = 'P0002';
  END IF;

  IF v_base.lifecycle_status IN ('in_review', 'retired') THEN
    RAISE EXCEPTION 'Cannot create a new revision directly from % question version', v_base.lifecycle_status
      USING ERRCODE = '22023';
  END IF;

  SELECT COALESCE(MAX(version_number), 0) INTO v_latest_version_number
  FROM public.question_versions
  WHERE question_id = p_question_id;

  IF p_expected_latest_version_number IS NULL OR p_expected_latest_version_number < 1 THEN
    RAISE EXCEPTION 'p_expected_latest_version_number is required and must be positive'
      USING ERRCODE = '22023';
  END IF;

  IF v_latest_version_number IS DISTINCT FROM p_expected_latest_version_number THEN
    RAISE EXCEPTION 'Concurrent version conflict: expected latest version %, found %',
      p_expected_latest_version_number, v_latest_version_number
      USING ERRCODE = '40001';
  END IF;

  SELECT name INTO v_section_name
  FROM public.exam_sections
  WHERE id = p_section_id
    AND exam_id = p_exam_id
    AND target_class = p_target_class;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Section % does not belong to exam % and class %', p_section_id, p_exam_id, p_target_class
      USING ERRCODE = '23503';
  END IF;

  IF p_correct_option NOT IN ('A', 'B', 'C', 'D') OR COALESCE(btrim(p_options ->> p_correct_option), '') = '' THEN
    RAISE EXCEPTION 'Invalid correct_option "%" for options map', p_correct_option
      USING ERRCODE = '23514';
  END IF;

  v_next_version_number := v_latest_version_number + 1;

  SELECT COALESCE(MAX(revision_number), 0) + 1 INTO v_next_key_revision
  FROM public.question_answer_keys
  WHERE question_id = p_question_id;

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
    lifecycle_status,
    passage_id,
    question_text,
    options,
    diagram_url,
    origin_year,
    prepared_by
  ) VALUES (
    p_question_id,
    v_next_version_number,
    p_exam_id,
    p_target_class,
    p_subject_id,
    p_section_id,
    v_section_name,
    NULLIF(btrim(COALESCE(p_topic_label, '')), ''),
    p_difficulty,
    'single_choice',
    'MANUAL_AUTHORED',
    'draft',
    v_base.passage_id,
    p_question_text,
    p_options,
    p_diagram_url,
    p_origin_year,
    p_actor_user_id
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
    p_question_id,
    v_version.id,
    v_next_key_revision,
    false,
    p_correct_option,
    p_marks,
    p_negative_marks,
    NULLIF(btrim(COALESCE(p_explanation, '')), ''),
    p_actor_user_id,
    NULL,
    NULL
  );

  INSERT INTO public.admin_audit_logs (
    actor_user_id, actor_role, action, target_type, target_id, metadata_json
  ) VALUES (
    p_actor_user_id,
    p_actor_role,
    'QUESTION_VERSION_CREATED',
    'question_version',
    v_version.id::text,
    jsonb_build_object(
      'questionId', p_question_id,
      'baseVersionId', p_base_version_id,
      'versionNumber', v_next_version_number,
      'revisionNumber', v_next_key_revision
    )
  );

  RETURN NEXT v_version;
END;
$$;

REVOKE ALL ON FUNCTION public.admin_author_create_question_tx(
  UUID, TEXT, UUID, INT, UUID, UUID, TEXT, TEXT, TEXT, JSONB, TEXT, NUMERIC, NUMERIC, TEXT, TEXT, INT
) FROM PUBLIC, anon, authenticated;

REVOKE ALL ON FUNCTION public.admin_author_create_question_version_tx(
  UUID, TEXT, UUID, UUID, INT, UUID, INT, UUID, UUID, TEXT, TEXT, TEXT, JSONB, TEXT, NUMERIC, NUMERIC, TEXT, TEXT, INT
) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.admin_author_create_question_tx(
  UUID, TEXT, UUID, INT, UUID, UUID, TEXT, TEXT, TEXT, JSONB, TEXT, NUMERIC, NUMERIC, TEXT, TEXT, INT
) TO service_role;

GRANT EXECUTE ON FUNCTION public.admin_author_create_question_version_tx(
  UUID, TEXT, UUID, UUID, INT, UUID, INT, UUID, UUID, TEXT, TEXT, TEXT, JSONB, TEXT, NUMERIC, NUMERIC, TEXT, TEXT, INT
) TO service_role;

COMMIT;
