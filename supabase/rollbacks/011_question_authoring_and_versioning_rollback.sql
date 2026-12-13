-- Rollback: 011_question_authoring_and_versioning_rollback.sql
-- Refuses rollback when bank-authored standalone questions or post-Phase-2.7 question versions exist.

BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM public.questions WHERE paper_id IS NULL LIMIT 1
  ) THEN
    RAISE EXCEPTION 'Refusing destructive rollback: standalone bank-authored questions exist.';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.question_versions
    WHERE origin_source = 'MANUAL_AUTHORED' OR version_number > 1
    LIMIT 1
  ) THEN
    RAISE EXCEPTION 'Refusing destructive rollback: manually authored or multi-version question_versions exist.';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.admin_audit_logs
    WHERE action IN ('QUESTION_CREATED', 'QUESTION_VERSION_CREATED')
    LIMIT 1
  ) THEN
    RAISE EXCEPTION 'Refusing destructive rollback: authoring audit records exist in admin_audit_logs.';
  END IF;
END $$;

DROP FUNCTION IF EXISTS public.admin_author_create_question_version_tx(
  UUID, TEXT, UUID, UUID, INT, UUID, INT, UUID, UUID, TEXT, TEXT, TEXT, JSONB, TEXT, NUMERIC, NUMERIC, TEXT, TEXT, INT
);
DROP FUNCTION IF EXISTS public.admin_author_create_question_tx(
  UUID, TEXT, UUID, INT, UUID, UUID, TEXT, TEXT, TEXT, JSONB, TEXT, NUMERIC, NUMERIC, TEXT, TEXT, INT
);

DROP TRIGGER IF EXISTS trg_question_versions_require_answer_key ON public.question_versions;
DROP FUNCTION IF EXISTS public.ensure_question_version_has_answer_key();

DROP INDEX IF EXISTS public.idx_question_answer_keys_qv_current;

-- Restore 002 prevent_answer_key_mutation before clearing question_version_id
CREATE OR REPLACE FUNCTION public.prevent_answer_key_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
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

  IF OLD.approved_by IS NOT NULL AND (
    NEW.approved_by IS DISTINCT FROM OLD.approved_by
    OR NEW.approved_at IS DISTINCT FROM OLD.approved_at
  ) THEN
    RAISE EXCEPTION 'approved_by and approved_at are immutable once set on question_answer_keys';
  END IF;

  IF OLD.is_current = false AND NEW.is_current = true AND OLD.approved_by IS NOT NULL THEN
    RAISE EXCEPTION 'Superseded answer-key revision cannot be reactivated; create a new revision';
  END IF;

  RETURN NEW;
END;
$$;

ALTER TABLE public.question_answer_keys
  DROP CONSTRAINT IF EXISTS uq_question_answer_keys_version,
  DROP CONSTRAINT IF EXISTS fk_question_answer_keys_version_question,
  DROP COLUMN IF EXISTS superseded_at,
  DROP COLUMN IF EXISTS question_version_id;

CREATE OR REPLACE FUNCTION public.ensure_one_current_answer_key()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
  v_question_id UUID;
  v_current_count INT;
BEGIN
  v_question_id := COALESCE(NEW.question_id, OLD.question_id);

  IF EXISTS (
    SELECT 1 FROM public.question_answer_keys WHERE question_id = v_question_id
  ) THEN
    SELECT COUNT(*) INTO v_current_count
    FROM public.question_answer_keys
    WHERE question_id = v_question_id AND is_current = true;

    IF v_current_count <> 1 THEN
      RAISE EXCEPTION 'Question % must maintain exactly one current answer key revision (found %)',
        v_question_id, v_current_count;
    END IF;
  END IF;

  RETURN NULL;
END;
$$;

CREATE OR REPLACE FUNCTION public.ensure_question_has_current_answer_key()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_current_count INT;
BEGIN
  IF EXISTS (SELECT 1 FROM public.questions WHERE id = NEW.id) THEN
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
  WHERE NOT EXISTS (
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

ALTER TABLE public.questions
  DROP CONSTRAINT IF EXISTS chk_questions_paper_number_pair;

ALTER TABLE public.questions
  ALTER COLUMN paper_id SET NOT NULL,
  ALTER COLUMN question_number SET NOT NULL,
  ALTER COLUMN correct_option SET NOT NULL;

-- Restore 010 admin_transition_question_version_lifecycle_tx cleanly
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

COMMIT;
