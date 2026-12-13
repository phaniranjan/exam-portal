-- Migration: 012_historical_paper_management.sql
-- Description: Phase 2.9 Historical Paper Management —
--   1. Extend public.test_papers with historical provenance metadata (session, set, language,
--      official source, source URL, archival notes, Phase 3.0 SHA-256 checksum hook) and structured
--      lifecycle state machine (draft -> in_review -> approved -> published -> archived / rejected).
--   2. Synchronize is_published with lifecycle_status = 'published' so existing Stage B RLS & student
--      catalog RPCs (008_published_paper_summaries) stay safe without duplicating tables.
--   3. Prevent duplicate historical official papers & duplicate checksums; enforce exam/class taxonomy,
--      four-eyes approval, published metadata immutability, and question-paper provenance consistency.
--   4. Provide atomic transactional RPCs for paper creation, metadata editing, lifecycle transitions,
--      and historical question-number linking with single-transaction admin_audit_logs writes.

BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

-- ============================================================================
-- 1. Expand public.test_papers with Provenance & Lifecycle Fields
-- ============================================================================
ALTER TABLE public.test_papers
  ADD COLUMN IF NOT EXISTS paper_origin TEXT NULL,
  ADD COLUMN IF NOT EXISTS session_label TEXT NULL,
  ADD COLUMN IF NOT EXISTS paper_set_code TEXT NULL,
  ADD COLUMN IF NOT EXISTS language_code TEXT NOT NULL DEFAULT 'en',
  ADD COLUMN IF NOT EXISTS official_source TEXT NULL,
  ADD COLUMN IF NOT EXISTS official_source_url TEXT NULL,
  ADD COLUMN IF NOT EXISTS provenance_notes TEXT NULL,
  ADD COLUMN IF NOT EXISTS source_checksum_sha256 TEXT NULL,
  ADD COLUMN IF NOT EXISTS origin_provenance_type TEXT NOT NULL DEFAULT 'ADMIN_CURATED',
  ADD COLUMN IF NOT EXISTS lifecycle_status TEXT NULL,
  ADD COLUMN IF NOT EXISTS prepared_by UUID NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  ADD COLUMN IF NOT EXISTS reviewed_by UUID NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  ADD COLUMN IF NOT EXISTS approved_by UUID NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  ADD COLUMN IF NOT EXISTS published_by UUID NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  ADD COLUMN IF NOT EXISTS archived_by UUID NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  ADD COLUMN IF NOT EXISTS review_notes TEXT NULL,
  ADD COLUMN IF NOT EXISTS submitted_for_review_at TIMESTAMPTZ NULL,
  ADD COLUMN IF NOT EXISTS approved_at TIMESTAMPTZ NULL,
  ADD COLUMN IF NOT EXISTS published_at TIMESTAMPTZ NULL,
  ADD COLUMN IF NOT EXISTS archived_at TIMESTAMPTZ NULL,
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT now();

-- Non-destructive backfill for existing seeded / legacy papers before NOT NULL & CHECK constraints
UPDATE public.test_papers
SET
  paper_origin = COALESCE(paper_origin, 'HISTORICAL_OFFICIAL'),
  origin_provenance_type = 'SEED_IMPORT',
  official_source = COALESCE(NULLIF(btrim(official_source), ''), 'System Seed Archive'),
  lifecycle_status = CASE WHEN is_published THEN 'published' ELSE 'draft' END,
  published_at = CASE WHEN is_published THEN COALESCE(published_at, created_at) ELSE NULL END,
  updated_at = COALESCE(updated_at, created_at, now())
WHERE lifecycle_status IS NULL OR paper_origin IS NULL;

-- Require explicit paper_origin on every future creation path (never silently default to HISTORICAL_OFFICIAL)
ALTER TABLE public.test_papers
  ALTER COLUMN paper_origin DROP DEFAULT,
  ALTER COLUMN paper_origin SET NOT NULL,
  ALTER COLUMN lifecycle_status SET DEFAULT 'draft',
  ALTER COLUMN lifecycle_status SET NOT NULL;

ALTER TABLE public.test_papers
  DROP CONSTRAINT IF EXISTS chk_test_papers_paper_origin,
  ADD CONSTRAINT chk_test_papers_paper_origin CHECK (
    paper_origin IN ('HISTORICAL_OFFICIAL', 'GENERATED_MOCK', 'CURATED_CUSTOM', 'ADMIN_PREVIEW')
  );

ALTER TABLE public.test_papers
  DROP CONSTRAINT IF EXISTS chk_test_papers_language_code,
  ADD CONSTRAINT chk_test_papers_language_code CHECK (
    language_code IN ('en', 'hi', 'bilingual_en_hi')
  );

ALTER TABLE public.test_papers
  DROP CONSTRAINT IF EXISTS chk_test_papers_origin_provenance_type,
  ADD CONSTRAINT chk_test_papers_origin_provenance_type CHECK (
    origin_provenance_type IN ('OFFICIAL_ARCHIVE', 'SEED_IMPORT', 'ADMIN_CURATED')
  );

ALTER TABLE public.test_papers
  DROP CONSTRAINT IF EXISTS chk_test_papers_source_checksum,
  ADD CONSTRAINT chk_test_papers_source_checksum CHECK (
    source_checksum_sha256 IS NULL OR source_checksum_sha256 ~ '^[0-9a-f]{64}$'
  );

ALTER TABLE public.test_papers
  DROP CONSTRAINT IF EXISTS chk_test_papers_year_range,
  ADD CONSTRAINT chk_test_papers_year_range CHECK (year >= 1990 AND year <= 2100);

ALTER TABLE public.test_papers
  DROP CONSTRAINT IF EXISTS chk_test_papers_duration_positive,
  ADD CONSTRAINT chk_test_papers_duration_positive CHECK (duration_minutes >= 1 AND duration_minutes <= 360);

ALTER TABLE public.test_papers
  DROP CONSTRAINT IF EXISTS chk_test_papers_total_marks_positive,
  ADD CONSTRAINT chk_test_papers_total_marks_positive CHECK (total_marks > 0);

ALTER TABLE public.test_papers
  DROP CONSTRAINT IF EXISTS chk_test_papers_lifecycle_status,
  ADD CONSTRAINT chk_test_papers_lifecycle_status CHECK (
    lifecycle_status IN ('draft', 'in_review', 'approved', 'published', 'rejected', 'archived')
  );

ALTER TABLE public.test_papers
  DROP CONSTRAINT IF EXISTS chk_test_papers_published_sync,
  ADD CONSTRAINT chk_test_papers_published_sync CHECK (
    paper_origin <> 'HISTORICAL_OFFICIAL'
    OR (lifecycle_status = 'published') = is_published
  );

ALTER TABLE public.test_papers
  DROP CONSTRAINT IF EXISTS chk_test_papers_four_eyes,
  ADD CONSTRAINT chk_test_papers_four_eyes CHECK (
    paper_origin <> 'HISTORICAL_OFFICIAL'
    OR approved_by IS NULL
    OR (prepared_by IS NOT NULL AND prepared_by IS DISTINCT FROM approved_by)
  );

ALTER TABLE public.test_papers
  DROP CONSTRAINT IF EXISTS chk_test_papers_publication_metadata,
  ADD CONSTRAINT chk_test_papers_publication_metadata CHECK (
    paper_origin <> 'HISTORICAL_OFFICIAL'
    OR lifecycle_status NOT IN ('approved', 'published')
    OR (
      official_source IS NOT NULL
      AND btrim(official_source) <> ''
      AND (
        (origin_provenance_type = 'SEED_IMPORT' AND prepared_by IS NULL)
        OR (approved_by IS NOT NULL AND approved_at IS NOT NULL)
      )
    )
  );

-- Duplicate detection across non-archived official papers + Phase 3.0 checksum uniqueness hook
CREATE UNIQUE INDEX IF NOT EXISTS uq_test_papers_historical_identity
  ON public.test_papers (
    exam_id,
    target_class,
    year,
    COALESCE(lower(btrim(session_label)), ''),
    COALESCE(lower(btrim(paper_set_code)), ''),
    language_code
  )
  WHERE paper_origin = 'HISTORICAL_OFFICIAL' AND lifecycle_status <> 'archived';

CREATE UNIQUE INDEX IF NOT EXISTS uq_test_papers_source_checksum
  ON public.test_papers (source_checksum_sha256)
  WHERE source_checksum_sha256 IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_test_papers_admin_filters
  ON public.test_papers (exam_id, target_class, year DESC, language_code, lifecycle_status);

-- ============================================================================
-- 2. Exam/Class Membership & Lifecycle Immutability Triggers on test_papers
-- ============================================================================
DROP TRIGGER IF EXISTS trg_test_papers_exam_class_guard ON public.test_papers;
CREATE TRIGGER trg_test_papers_exam_class_guard
  BEFORE INSERT OR UPDATE OF exam_id, target_class ON public.test_papers
  FOR EACH ROW
  EXECUTE FUNCTION public.guard_taxonomy_exam_class_membership();

CREATE OR REPLACE FUNCTION public.guard_test_papers_lifecycle()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.paper_origin = 'HISTORICAL_OFFICIAL' THEN
      RAISE EXCEPTION 'Historical test_papers cannot be deleted directly'
        USING ERRCODE = '22023';
    END IF;
    RETURN OLD;
  END IF;

  IF NEW.id IS DISTINCT FROM OLD.id OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'Cannot mutate test_papers identity or creation timestamp'
      USING ERRCODE = '22023';
  END IF;

  IF NEW.paper_origin IS DISTINCT FROM OLD.paper_origin THEN
    RAISE EXCEPTION 'Cannot mutate test_papers paper_origin once created'
      USING ERRCODE = '22023';
  END IF;

  -- Restrict historical lifecycle & published-record immutability protections to HISTORICAL_OFFICIAL papers
  IF OLD.paper_origin = 'HISTORICAL_OFFICIAL' THEN
    IF OLD.lifecycle_status = 'archived' AND NEW.lifecycle_status IS DISTINCT FROM OLD.lifecycle_status THEN
      RAISE EXCEPTION 'Archived historical papers are terminal and cannot transition'
        USING ERRCODE = '22023';
    END IF;

    IF OLD.lifecycle_status IN ('approved', 'published', 'archived') THEN
      IF NEW.exam_id IS DISTINCT FROM OLD.exam_id
         OR NEW.target_class IS DISTINCT FROM OLD.target_class
         OR NEW.title IS DISTINCT FROM OLD.title
         OR NEW.year IS DISTINCT FROM OLD.year
         OR NEW.duration_minutes IS DISTINCT FROM OLD.duration_minutes
         OR NEW.total_marks IS DISTINCT FROM OLD.total_marks
         OR NEW.sections IS DISTINCT FROM OLD.sections
         OR NEW.session_label IS DISTINCT FROM OLD.session_label
         OR NEW.paper_set_code IS DISTINCT FROM OLD.paper_set_code
         OR NEW.language_code IS DISTINCT FROM OLD.language_code
         OR NEW.official_source IS DISTINCT FROM OLD.official_source
         OR NEW.official_source_url IS DISTINCT FROM OLD.official_source_url
         OR NEW.provenance_notes IS DISTINCT FROM OLD.provenance_notes
         OR NEW.origin_provenance_type IS DISTINCT FROM OLD.origin_provenance_type
         OR NEW.prepared_by IS DISTINCT FROM OLD.prepared_by
         OR NEW.approved_by IS DISTINCT FROM OLD.approved_by
         OR (OLD.source_checksum_sha256 IS NOT NULL AND NEW.source_checksum_sha256 IS DISTINCT FROM OLD.source_checksum_sha256) THEN
        RAISE EXCEPTION 'Cannot mutate metadata once historical paper is %', OLD.lifecycle_status
          USING ERRCODE = '22023';
      END IF;
    END IF;

    IF NEW.lifecycle_status IS DISTINCT FROM OLD.lifecycle_status THEN
      IF NOT (
        (OLD.lifecycle_status = 'draft' AND NEW.lifecycle_status = 'in_review')
        OR (OLD.lifecycle_status = 'in_review' AND NEW.lifecycle_status IN ('approved', 'rejected'))
        OR (OLD.lifecycle_status = 'rejected' AND NEW.lifecycle_status = 'draft')
        OR (OLD.lifecycle_status = 'approved' AND NEW.lifecycle_status = 'published')
        OR (OLD.lifecycle_status = 'published' AND NEW.lifecycle_status = 'archived')
      ) THEN
        RAISE EXCEPTION 'Disallowed paper lifecycle transition from % to %', OLD.lifecycle_status, NEW.lifecycle_status
          USING ERRCODE = '22023';
      END IF;
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.guard_test_papers_lifecycle() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_test_papers_lifecycle_guard ON public.test_papers;
CREATE TRIGGER trg_test_papers_lifecycle_guard
  BEFORE UPDATE OR DELETE ON public.test_papers
  FOR EACH ROW
  EXECUTE FUNCTION public.guard_test_papers_lifecycle();

-- ============================================================================
-- 3. Question-to-Paper Provenance Integrity & Answer-Key Check Refinement
-- ============================================================================
CREATE OR REPLACE FUNCTION public.guard_question_paper_link()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
  v_paper public.test_papers%ROWTYPE;
BEGIN
  IF NEW.paper_id IS NOT NULL THEN
    SELECT * INTO v_paper
    FROM public.test_papers
    WHERE id = NEW.paper_id;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Referenced paper_id % does not exist', NEW.paper_id
        USING ERRCODE = '23503';
    END IF;

    IF EXISTS (
      SELECT 1
      FROM public.question_versions qv
      WHERE qv.question_id = NEW.id
        AND (qv.exam_id IS DISTINCT FROM v_paper.exam_id OR qv.target_class IS DISTINCT FROM v_paper.target_class)
    ) THEN
      RAISE EXCEPTION 'Question % exam/class conflicts with historical paper %', NEW.id, NEW.paper_id
        USING ERRCODE = '23514';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.guard_question_paper_link() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_questions_paper_link_guard ON public.questions;
CREATE TRIGGER trg_questions_paper_link_guard
  BEFORE INSERT OR UPDATE OF paper_id, question_number ON public.questions
  FOR EACH ROW
  EXECUTE FUNCTION public.guard_question_paper_link();

-- Allow linking draft questions to unpublished historical papers while preserving strict
-- is_current = true requirement on all published papers (including test_commit_question_without_key_fails.sql)
CREATE OR REPLACE FUNCTION public.ensure_question_has_current_answer_key()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_current_count INT;
  v_is_published_paper BOOLEAN;
BEGIN
  SELECT tp.is_published INTO v_is_published_paper
  FROM public.questions q
  JOIN public.test_papers tp ON tp.id = q.paper_id
  WHERE q.id = NEW.id AND q.paper_id IS NOT NULL;

  IF FOUND AND v_is_published_paper THEN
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

-- ============================================================================
-- 4. Atomic Historical Paper RPCs & Audit Integration
-- ============================================================================
CREATE OR REPLACE FUNCTION public.admin_create_historical_paper_tx(
  p_actor_user_id UUID,
  p_actor_role TEXT,
  p_exam_id UUID,
  p_target_class INT,
  p_title TEXT,
  p_year INT,
  p_session_label TEXT,
  p_paper_set_code TEXT,
  p_language_code TEXT,
  p_official_source TEXT,
  p_official_source_url TEXT,
  p_provenance_notes TEXT,
  p_source_checksum_sha256 TEXT,
  p_duration_minutes INT,
  p_total_marks NUMERIC,
  p_sections TEXT[]
)
RETURNS SETOF public.test_papers
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
  v_now TIMESTAMPTZ := clock_timestamp();
  v_paper public.test_papers%ROWTYPE;
BEGIN
  IF p_actor_role NOT IN ('admin', 'content_manager') THEN
    RAISE EXCEPTION 'Role % is not authorized to create historical papers', p_actor_role
      USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.test_papers (
    exam_id,
    title,
    year,
    target_class,
    duration_minutes,
    total_marks,
    sections,
    is_published,
    paper_origin,
    session_label,
    paper_set_code,
    language_code,
    official_source,
    official_source_url,
    provenance_notes,
    source_checksum_sha256,
    origin_provenance_type,
    lifecycle_status,
    prepared_by,
    updated_at
  ) VALUES (
    p_exam_id,
    btrim(p_title),
    p_year,
    p_target_class,
    p_duration_minutes,
    p_total_marks,
    p_sections,
    false,
    'HISTORICAL_OFFICIAL',
    NULLIF(btrim(COALESCE(p_session_label, '')), ''),
    NULLIF(btrim(COALESCE(p_paper_set_code, '')), ''),
    p_language_code,
    NULLIF(btrim(COALESCE(p_official_source, '')), ''),
    NULLIF(btrim(COALESCE(p_official_source_url, '')), ''),
    NULLIF(btrim(COALESCE(p_provenance_notes, '')), ''),
    NULLIF(lower(btrim(COALESCE(p_source_checksum_sha256, ''))), ''),
    'OFFICIAL_ARCHIVE',
    'draft',
    p_actor_user_id,
    v_now
  )
  RETURNING * INTO v_paper;

  INSERT INTO public.admin_audit_logs (
    actor_user_id, actor_role, action, target_type, target_id, metadata_json
  ) VALUES (
    p_actor_user_id,
    p_actor_role,
    'HISTORICAL_PAPER_CREATED',
    'test_paper',
    v_paper.id::text,
    jsonb_build_object(
      'examId', v_paper.exam_id,
      'targetClass', v_paper.target_class,
      'year', v_paper.year,
      'languageCode', v_paper.language_code
    )
  );

  RETURN NEXT v_paper;
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_update_historical_paper_tx(
  p_actor_user_id UUID,
  p_actor_role TEXT,
  p_paper_id UUID,
  p_expected_updated_at TIMESTAMPTZ,
  p_exam_id UUID,
  p_target_class INT,
  p_title TEXT,
  p_year INT,
  p_session_label TEXT,
  p_paper_set_code TEXT,
  p_language_code TEXT,
  p_official_source TEXT,
  p_official_source_url TEXT,
  p_provenance_notes TEXT,
  p_source_checksum_sha256 TEXT,
  p_duration_minutes INT,
  p_total_marks NUMERIC,
  p_sections TEXT[]
)
RETURNS SETOF public.test_papers
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
  v_curr public.test_papers%ROWTYPE;
  v_updated public.test_papers%ROWTYPE;
  v_now TIMESTAMPTZ := clock_timestamp();
BEGIN
  IF p_actor_role NOT IN ('admin', 'content_manager') THEN
    RAISE EXCEPTION 'Role % is not authorized to update historical papers', p_actor_role
      USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_curr
  FROM public.test_papers
  WHERE id = p_paper_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Historical paper % not found', p_paper_id USING ERRCODE = 'P0002';
  END IF;

  IF v_curr.paper_origin <> 'HISTORICAL_OFFICIAL' THEN
    RAISE EXCEPTION 'Paper % is % and cannot be edited through historical paper workflows', p_paper_id, v_curr.paper_origin
      USING ERRCODE = '22023';
  END IF;

  IF v_curr.lifecycle_status NOT IN ('draft', 'rejected') THEN
    RAISE EXCEPTION 'Historical paper in % status cannot be edited directly', v_curr.lifecycle_status
      USING ERRCODE = '22023';
  END IF;

  IF p_expected_updated_at IS NULL
     OR date_trunc('milliseconds', v_curr.updated_at) IS DISTINCT FROM date_trunc('milliseconds', p_expected_updated_at) THEN
    RAISE EXCEPTION 'Concurrent paper update conflict on %', p_paper_id
      USING ERRCODE = '40001';
  END IF;

  UPDATE public.test_papers
  SET
    exam_id = p_exam_id,
    target_class = p_target_class,
    title = btrim(p_title),
    year = p_year,
    session_label = NULLIF(btrim(COALESCE(p_session_label, '')), ''),
    paper_set_code = NULLIF(btrim(COALESCE(p_paper_set_code, '')), ''),
    language_code = p_language_code,
    official_source = NULLIF(btrim(COALESCE(p_official_source, '')), ''),
    official_source_url = NULLIF(btrim(COALESCE(p_official_source_url, '')), ''),
    provenance_notes = NULLIF(btrim(COALESCE(p_provenance_notes, '')), ''),
    source_checksum_sha256 = NULLIF(lower(btrim(COALESCE(p_source_checksum_sha256, ''))), ''),
    duration_minutes = p_duration_minutes,
    total_marks = p_total_marks,
    sections = p_sections,
    updated_at = v_now
  WHERE id = p_paper_id
  RETURNING * INTO v_updated;

  INSERT INTO public.admin_audit_logs (
    actor_user_id, actor_role, action, target_type, target_id, metadata_json
  ) VALUES (
    p_actor_user_id,
    p_actor_role,
    'HISTORICAL_PAPER_UPDATED',
    'test_paper',
    v_updated.id::text,
    jsonb_build_object(
      'year', v_updated.year,
      'targetClass', v_updated.target_class,
      'languageCode', v_updated.language_code
    )
  );

  RETURN NEXT v_updated;
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_transition_historical_paper_lifecycle_tx(
  p_paper_id UUID,
  p_expected_status TEXT,
  p_action TEXT,
  p_actor_user_id UUID,
  p_actor_role TEXT,
  p_review_notes TEXT DEFAULT NULL
)
RETURNS SETOF public.test_papers
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
  v_curr public.test_papers%ROWTYPE;
  v_updated public.test_papers%ROWTYPE;
  v_trimmed_notes TEXT := NULLIF(btrim(COALESCE(p_review_notes, '')), '');
  v_now TIMESTAMPTZ;
  v_next_status TEXT;
  v_is_published BOOLEAN;
  v_reviewed_by UUID;
  v_approved_by UUID;
  v_published_by UUID;
  v_archived_by UUID;
  v_review_notes TEXT;
  v_submitted_at TIMESTAMPTZ;
  v_approved_at TIMESTAMPTZ;
  v_published_at TIMESTAMPTZ;
  v_archived_at TIMESTAMPTZ;
  v_linked_q RECORD;
  v_expected_qv_id UUID;
  v_valid_key_count INT;
BEGIN
  IF p_actor_role NOT IN ('admin', 'content_manager', 'reviewer') THEN
    RAISE EXCEPTION 'Invalid admin actor_role: %', p_actor_role USING ERRCODE = '22023';
  END IF;

  IF p_action NOT IN ('submit_for_review', 'approve', 'reject', 'return_to_draft', 'publish', 'archive') THEN
    RAISE EXCEPTION 'Invalid paper lifecycle action: %', p_action USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_curr
  FROM public.test_papers
  WHERE id = p_paper_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Historical paper % not found', p_paper_id USING ERRCODE = 'P0002';
  END IF;

  IF v_curr.paper_origin <> 'HISTORICAL_OFFICIAL' THEN
    RAISE EXCEPTION 'Paper % is % and cannot transition through historical paper lifecycle', p_paper_id, v_curr.paper_origin
      USING ERRCODE = '22023';
  END IF;

  IF v_curr.lifecycle_status IS DISTINCT FROM p_expected_status THEN
    RAISE EXCEPTION 'Concurrent lifecycle conflict: expected status %, found %', p_expected_status, v_curr.lifecycle_status
      USING ERRCODE = '40001';
  END IF;

  v_now := clock_timestamp();

  IF v_curr.lifecycle_status = 'archived' THEN
    RAISE EXCEPTION 'Archived historical papers are terminal and cannot transition'
      USING ERRCODE = '22023';
  END IF;

  IF p_action IN ('submit_for_review', 'approve', 'publish') THEN
    IF NULLIF(btrim(COALESCE(v_curr.official_source, '')), '') IS NULL THEN
      RAISE EXCEPTION 'official_source is required before submitting or approving a historical paper'
        USING ERRCODE = '23514';
    END IF;
    IF COALESCE(array_length(v_curr.sections, 1), 0) < 1 THEN
      RAISE EXCEPTION 'At least one paper section is required before submitting or approving'
        USING ERRCODE = '23514';
    END IF;
  END IF;

  CASE p_action
    WHEN 'submit_for_review' THEN
      IF p_actor_role NOT IN ('admin', 'content_manager') THEN
        RAISE EXCEPTION 'Insufficient role % for submit_for_review', p_actor_role USING ERRCODE = '22023';
      END IF;
      IF v_curr.lifecycle_status <> 'draft' THEN
        RAISE EXCEPTION 'Only draft papers can be submitted for review (found %)', v_curr.lifecycle_status USING ERRCODE = '22023';
      END IF;
      v_next_status := 'in_review';
      v_is_published := false;
      v_reviewed_by := v_curr.reviewed_by;
      v_approved_by := NULL;
      v_published_by := NULL;
      v_archived_by := NULL;
      v_review_notes := COALESCE(v_trimmed_notes, v_curr.review_notes);
      v_submitted_at := v_now;
      v_approved_at := NULL;
      v_published_at := NULL;
      v_archived_at := NULL;

    WHEN 'approve' THEN
      IF p_actor_role NOT IN ('admin', 'reviewer') THEN
        RAISE EXCEPTION 'Insufficient role % for approve', p_actor_role USING ERRCODE = '22023';
      END IF;
      IF v_curr.lifecycle_status <> 'in_review' THEN
        RAISE EXCEPTION 'Only in_review papers can be approved (found %)', v_curr.lifecycle_status USING ERRCODE = '22023';
      END IF;
      IF v_curr.prepared_by IS NULL OR v_curr.prepared_by = p_actor_user_id THEN
        RAISE EXCEPTION 'four_eyes violation: preparer cannot self-approve historical paper'
          USING ERRCODE = '23514';
      END IF;
      v_next_status := 'approved';
      v_is_published := false;
      v_reviewed_by := p_actor_user_id;
      v_approved_by := p_actor_user_id;
      v_published_by := NULL;
      v_archived_by := NULL;
      v_review_notes := COALESCE(v_trimmed_notes, v_curr.review_notes);
      v_submitted_at := v_curr.submitted_for_review_at;
      v_approved_at := v_now;
      v_published_at := NULL;
      v_archived_at := NULL;

    WHEN 'reject' THEN
      IF p_actor_role NOT IN ('admin', 'reviewer') THEN
        RAISE EXCEPTION 'Insufficient role % for reject', p_actor_role USING ERRCODE = '22023';
      END IF;
      IF v_curr.lifecycle_status <> 'in_review' THEN
        RAISE EXCEPTION 'Only in_review papers can be rejected (found %)', v_curr.lifecycle_status USING ERRCODE = '22023';
      END IF;
      IF v_trimmed_notes IS NULL THEN
        RAISE EXCEPTION 'Review notes are required when rejecting a historical paper' USING ERRCODE = '22023';
      END IF;
      v_next_status := 'rejected';
      v_is_published := false;
      v_reviewed_by := p_actor_user_id;
      v_approved_by := NULL;
      v_published_by := NULL;
      v_archived_by := NULL;
      v_review_notes := v_trimmed_notes;
      v_submitted_at := v_curr.submitted_for_review_at;
      v_approved_at := NULL;
      v_published_at := NULL;
      v_archived_at := NULL;

    WHEN 'return_to_draft' THEN
      IF p_actor_role NOT IN ('admin', 'content_manager') THEN
        RAISE EXCEPTION 'Insufficient role % for return_to_draft', p_actor_role USING ERRCODE = '22023';
      END IF;
      IF v_curr.lifecycle_status <> 'rejected' THEN
        RAISE EXCEPTION 'Only rejected papers can return to draft (found %)', v_curr.lifecycle_status USING ERRCODE = '22023';
      END IF;
      v_next_status := 'draft';
      v_is_published := false;
      v_reviewed_by := v_curr.reviewed_by;
      v_approved_by := NULL;
      v_published_by := NULL;
      v_archived_by := NULL;
      v_review_notes := COALESCE(v_trimmed_notes, v_curr.review_notes);
      v_submitted_at := NULL;
      v_approved_at := NULL;
      v_published_at := NULL;
      v_archived_at := NULL;

    WHEN 'publish' THEN
      IF p_actor_role NOT IN ('admin', 'reviewer') THEN
        RAISE EXCEPTION 'Insufficient role % for publish', p_actor_role USING ERRCODE = '22023';
      END IF;
      IF v_curr.lifecycle_status <> 'approved' THEN
        RAISE EXCEPTION 'Only approved papers can be published (found %)', v_curr.lifecycle_status USING ERRCODE = '22023';
      END IF;
      IF v_curr.origin_provenance_type <> 'SEED_IMPORT' THEN
        IF v_curr.approved_by IS NULL OR v_curr.approved_at IS NULL THEN
          RAISE EXCEPTION 'four_eyes violation: independent approval is required before publishing paper'
            USING ERRCODE = '23514';
        END IF;
        IF v_curr.prepared_by = p_actor_user_id THEN
          RAISE EXCEPTION 'four_eyes violation: preparer cannot self-publish historical paper'
            USING ERRCODE = '23514';
        END IF;
      END IF;

      -- Canonical lock-order invariant across Phase 2.8/2.9:
      --   public.test_papers -> public.questions (ORDER BY id) -> public.question_versions (ORDER BY id) -> public.question_answer_keys (ORDER BY id)
      -- Acquire FOR SHARE on linked question_versions and question_answer_keys rows before validating
      -- so concurrent version retirement or key supersession serializes behind publication.
      FOR v_linked_q IN
        SELECT q.id
        FROM public.questions q
        WHERE q.paper_id = p_paper_id
        ORDER BY q.id
        FOR SHARE OF q
      LOOP
        PERFORM 1
        FROM public.question_versions qv
        WHERE qv.question_id = v_linked_q.id
        ORDER BY qv.id
        FOR SHARE;

        PERFORM 1
        FROM public.question_answer_keys k
        WHERE k.question_id = v_linked_q.id
        ORDER BY k.id
        FOR SHARE;

        IF EXISTS (
          SELECT 1
          FROM public.question_versions qv
          WHERE qv.question_id = v_linked_q.id
        ) THEN
          SELECT qv.id INTO v_expected_qv_id
          FROM public.question_versions qv
          WHERE qv.question_id = v_linked_q.id
            AND qv.lifecycle_status = 'published'
          ORDER BY qv.version_number DESC
          LIMIT 1;

          IF v_expected_qv_id IS NULL THEN
            RAISE EXCEPTION 'Cannot publish historical paper %: linked question % has no published question version',
              p_paper_id, v_linked_q.id
              USING ERRCODE = '22023';
          END IF;

          SELECT COUNT(*)::INT INTO v_valid_key_count
          FROM public.question_answer_keys k
          WHERE k.question_id = v_linked_q.id
            AND k.question_version_id = v_expected_qv_id
            AND k.is_current = true;

          IF v_valid_key_count <> 1 THEN
            RAISE EXCEPTION 'Cannot publish historical paper %: linked question % version % lacks an active current answer key (found %)',
              p_paper_id, v_linked_q.id, v_expected_qv_id, v_valid_key_count
              USING ERRCODE = '22023';
          END IF;
        ELSE
          SELECT COUNT(*)::INT INTO v_valid_key_count
          FROM public.question_answer_keys k
          WHERE k.question_id = v_linked_q.id
            AND k.is_current = true;

          IF v_valid_key_count <> 1 THEN
            RAISE EXCEPTION 'Cannot publish historical paper %: linked question % lacks a current answer key (found %)',
              p_paper_id, v_linked_q.id, v_valid_key_count
              USING ERRCODE = '22023';
          END IF;
        END IF;
      END LOOP;

      v_next_status := 'published';
      v_is_published := true;
      v_reviewed_by := v_curr.reviewed_by;
      v_approved_by := v_curr.approved_by;
      v_published_by := p_actor_user_id;
      v_archived_by := NULL;
      v_review_notes := COALESCE(v_trimmed_notes, v_curr.review_notes);
      v_submitted_at := v_curr.submitted_for_review_at;
      v_approved_at := v_curr.approved_at;
      v_published_at := v_now;
      v_archived_at := NULL;

    WHEN 'archive' THEN
      IF p_actor_role <> 'admin' THEN
        RAISE EXCEPTION 'Only admin role can archive historical papers' USING ERRCODE = '22023';
      END IF;
      IF v_curr.lifecycle_status <> 'published' THEN
        RAISE EXCEPTION 'Only published papers can be archived (found %)', v_curr.lifecycle_status USING ERRCODE = '22023';
      END IF;
      v_next_status := 'archived';
      v_is_published := false;
      v_reviewed_by := v_curr.reviewed_by;
      v_approved_by := v_curr.approved_by;
      v_published_by := v_curr.published_by;
      v_archived_by := p_actor_user_id;
      v_review_notes := COALESCE(v_trimmed_notes, v_curr.review_notes);
      v_submitted_at := v_curr.submitted_for_review_at;
      v_approved_at := v_curr.approved_at;
      v_published_at := v_curr.published_at;
      v_archived_at := v_now;
  END CASE;

  UPDATE public.test_papers
  SET
    lifecycle_status = v_next_status,
    is_published = v_is_published,
    reviewed_by = v_reviewed_by,
    approved_by = v_approved_by,
    published_by = v_published_by,
    archived_by = v_archived_by,
    review_notes = v_review_notes,
    submitted_for_review_at = v_submitted_at,
    approved_at = v_approved_at,
    published_at = v_published_at,
    archived_at = v_archived_at,
    updated_at = v_now
  WHERE id = p_paper_id
    AND lifecycle_status = p_expected_status
  RETURNING * INTO v_updated;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Concurrent lifecycle conflict on historical paper %', p_paper_id
      USING ERRCODE = '40001';
  END IF;

  INSERT INTO public.admin_audit_logs (
    actor_user_id, actor_role, action, target_type, target_id, metadata_json
  ) VALUES (
    p_actor_user_id,
    p_actor_role,
    'HISTORICAL_PAPER_LIFECYCLE_' || upper(p_action),
    'test_paper',
    v_updated.id::text,
    jsonb_build_object(
      'previousStatus', v_curr.lifecycle_status,
      'nextStatus', v_updated.lifecycle_status
    )
  );

  RETURN NEXT v_updated;
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_link_question_to_historical_paper_tx(
  p_actor_user_id UUID,
  p_actor_role TEXT,
  p_paper_id UUID,
  p_question_id UUID,
  p_question_number INT
)
RETURNS VOID
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
  v_paper public.test_papers%ROWTYPE;
  v_curr_paper_id UUID;
BEGIN
  IF p_actor_role NOT IN ('admin', 'content_manager') THEN
    RAISE EXCEPTION 'Role % is not authorized to link historical paper questions', p_actor_role
      USING ERRCODE = '22023';
  END IF;

  IF p_question_number IS NULL OR p_question_number < 1 THEN
    RAISE EXCEPTION 'question_number must be a positive integer'
      USING ERRCODE = '23514';
  END IF;

  SELECT * INTO v_paper
  FROM public.test_papers
  WHERE id = p_paper_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Historical paper % not found', p_paper_id USING ERRCODE = 'P0002';
  END IF;

  IF v_paper.paper_origin <> 'HISTORICAL_OFFICIAL' THEN
    RAISE EXCEPTION 'Paper % is % and cannot be linked through historical paper workflows', p_paper_id, v_paper.paper_origin
      USING ERRCODE = '22023';
  END IF;

  IF v_paper.lifecycle_status NOT IN ('draft', 'rejected') THEN
    RAISE EXCEPTION 'Cannot link questions to historical paper in % status', v_paper.lifecycle_status
      USING ERRCODE = '22023';
  END IF;

  SELECT paper_id INTO v_curr_paper_id
  FROM public.questions
  WHERE id = p_question_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Logical question % not found', p_question_id USING ERRCODE = 'P0002';
  END IF;

  IF v_curr_paper_id IS NOT NULL THEN
    RAISE EXCEPTION 'Question % is already assigned to historical paper %', p_question_id, v_curr_paper_id
      USING ERRCODE = '22023';
  END IF;

  UPDATE public.questions
  SET
    paper_id = p_paper_id,
    question_number = p_question_number
  WHERE id = p_question_id;

  -- Preserve approved/published versions; only enrich unapproved draft version origin_year if missing
  UPDATE public.question_versions
  SET origin_year = COALESCE(origin_year, v_paper.year),
      updated_at = clock_timestamp()
  WHERE question_id = p_question_id
    AND lifecycle_status IN ('draft', 'rejected')
    AND origin_year IS NULL;

  INSERT INTO public.admin_audit_logs (
    actor_user_id, actor_role, action, target_type, target_id, metadata_json
  ) VALUES (
    p_actor_user_id,
    p_actor_role,
    'HISTORICAL_PAPER_QUESTION_LINKED',
    'test_paper',
    p_paper_id::text,
    jsonb_build_object(
      'questionId', p_question_id,
      'questionNumber', p_question_number
    )
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_list_historical_papers_tx(
  p_exam_id UUID DEFAULT NULL,
  p_target_class INT DEFAULT NULL,
  p_year INT DEFAULT NULL,
  p_language_code TEXT DEFAULT NULL,
  p_lifecycle_status TEXT DEFAULT NULL,
  p_search_query TEXT DEFAULT NULL,
  p_page INT DEFAULT 1,
  p_page_size INT DEFAULT 20
)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SET search_path = public, pg_temp
AS $$
DECLARE
  v_trimmed_q TEXT := NULLIF(btrim(COALESCE(p_search_query, '')), '');
  v_search_pattern TEXT := NULL;
  v_total_items INT := 0;
  v_offset INT := 0;
  v_items JSONB := '[]'::jsonb;
BEGIN
  IF p_page IS NULL OR p_page < 1 THEN
    RAISE EXCEPTION 'page must be a positive integer' USING ERRCODE = '23514';
  END IF;
  IF p_page_size IS NULL OR p_page_size < 1 OR p_page_size > 100 THEN
    RAISE EXCEPTION 'pageSize must be an integer between 1 and 100' USING ERRCODE = '23514';
  END IF;
  IF p_target_class IS NOT NULL AND p_target_class NOT IN (6, 9) THEN
    RAISE EXCEPTION 'targetClass filter must be 6 or 9' USING ERRCODE = '23514';
  END IF;
  IF p_year IS NOT NULL AND (p_year < 1990 OR p_year > 2100) THEN
    RAISE EXCEPTION 'year filter must be between 1990 and 2100' USING ERRCODE = '23514';
  END IF;
  IF p_language_code IS NOT NULL AND p_language_code NOT IN ('en', 'hi', 'bilingual_en_hi') THEN
    RAISE EXCEPTION 'Invalid languageCode filter: %', p_language_code USING ERRCODE = '23514';
  END IF;
  IF p_lifecycle_status IS NOT NULL AND p_lifecycle_status NOT IN ('draft', 'in_review', 'approved', 'published', 'rejected', 'archived') THEN
    RAISE EXCEPTION 'Invalid lifecycleStatus filter: %', p_lifecycle_status USING ERRCODE = '23514';
  END IF;

  IF v_trimmed_q IS NOT NULL THEN
    v_search_pattern := '%' || replace(replace(replace(v_trimmed_q, '\', '\\'), '%', '\%'), '_', '\_') || '%';
  END IF;

  v_offset := (p_page - 1) * p_page_size;

  SELECT COUNT(*)::INT INTO v_total_items
  FROM public.test_papers tp
  JOIN public.exams e ON e.id = tp.exam_id
  WHERE tp.paper_origin = 'HISTORICAL_OFFICIAL'
    AND (p_exam_id IS NULL OR tp.exam_id = p_exam_id)
    AND (p_target_class IS NULL OR tp.target_class = p_target_class)
    AND (p_year IS NULL OR tp.year = p_year)
    AND (p_language_code IS NULL OR tp.language_code = p_language_code)
    AND (p_lifecycle_status IS NULL OR tp.lifecycle_status = p_lifecycle_status)
    AND (
      v_search_pattern IS NULL
      OR tp.title ILIKE v_search_pattern ESCAPE '\'
      OR COALESCE(tp.official_source, '') ILIKE v_search_pattern ESCAPE '\'
      OR COALESCE(tp.session_label, '') ILIKE v_search_pattern ESCAPE '\'
      OR COALESCE(tp.paper_set_code, '') ILIKE v_search_pattern ESCAPE '\'
      OR e.name ILIKE v_search_pattern ESCAPE '\'
    );

  SELECT COALESCE(jsonb_agg(to_jsonb(paged)), '[]'::jsonb) INTO v_items
  FROM (
    SELECT
      tp.id,
      tp.exam_id,
      e.slug AS exam_slug,
      e.name AS exam_name,
      tp.target_class,
      tp.title,
      tp.year,
      tp.session_label,
      tp.paper_set_code,
      tp.language_code,
      tp.official_source,
      tp.official_source_url,
      tp.provenance_notes,
      tp.source_checksum_sha256,
      tp.origin_provenance_type,
      tp.paper_origin,
      tp.duration_minutes,
      tp.total_marks,
      tp.sections,
      tp.lifecycle_status,
      tp.is_published,
      tp.prepared_by,
      tp.reviewed_by,
      tp.approved_by,
      tp.published_by,
      tp.archived_by,
      tp.review_notes,
      tp.submitted_for_review_at,
      tp.approved_at,
      tp.published_at,
      tp.archived_at,
      tp.created_at,
      tp.updated_at,
      (
        SELECT COUNT(*)::INT
        FROM public.questions q
        WHERE q.paper_id = tp.id
      ) AS question_count
    FROM public.test_papers tp
    JOIN public.exams e ON e.id = tp.exam_id
    WHERE tp.paper_origin = 'HISTORICAL_OFFICIAL'
      AND (p_exam_id IS NULL OR tp.exam_id = p_exam_id)
      AND (p_target_class IS NULL OR tp.target_class = p_target_class)
      AND (p_year IS NULL OR tp.year = p_year)
      AND (p_language_code IS NULL OR tp.language_code = p_language_code)
      AND (p_lifecycle_status IS NULL OR tp.lifecycle_status = p_lifecycle_status)
      AND (
        v_search_pattern IS NULL
        OR tp.title ILIKE v_search_pattern ESCAPE '\'
        OR COALESCE(tp.official_source, '') ILIKE v_search_pattern ESCAPE '\'
        OR COALESCE(tp.session_label, '') ILIKE v_search_pattern ESCAPE '\'
        OR COALESCE(tp.paper_set_code, '') ILIKE v_search_pattern ESCAPE '\'
        OR e.name ILIKE v_search_pattern ESCAPE '\'
      )
    ORDER BY tp.year DESC, tp.updated_at DESC, tp.id ASC
    LIMIT p_page_size
    OFFSET v_offset
  ) paged;

  RETURN jsonb_build_object(
    'totalItems', v_total_items,
    'items', v_items
  );
END;
$$;

REVOKE ALL ON FUNCTION public.admin_create_historical_paper_tx(
  UUID, TEXT, UUID, INT, TEXT, INT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, INT, NUMERIC, TEXT[]
) FROM PUBLIC, anon, authenticated;

REVOKE ALL ON FUNCTION public.admin_update_historical_paper_tx(
  UUID, TEXT, UUID, TIMESTAMPTZ, UUID, INT, TEXT, INT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, INT, NUMERIC, TEXT[]
) FROM PUBLIC, anon, authenticated;

REVOKE ALL ON FUNCTION public.admin_transition_historical_paper_lifecycle_tx(
  UUID, TEXT, TEXT, UUID, TEXT, TEXT
) FROM PUBLIC, anon, authenticated;

REVOKE ALL ON FUNCTION public.admin_link_question_to_historical_paper_tx(
  UUID, TEXT, UUID, UUID, INT
) FROM PUBLIC, anon, authenticated;

REVOKE ALL ON FUNCTION public.admin_list_historical_papers_tx(
  UUID, INT, INT, TEXT, TEXT, TEXT, INT, INT
) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.admin_create_historical_paper_tx(
  UUID, TEXT, UUID, INT, TEXT, INT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, INT, NUMERIC, TEXT[]
) TO service_role;

GRANT EXECUTE ON FUNCTION public.admin_update_historical_paper_tx(
  UUID, TEXT, UUID, TIMESTAMPTZ, UUID, INT, TEXT, INT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, INT, NUMERIC, TEXT[]
) TO service_role;

GRANT EXECUTE ON FUNCTION public.admin_transition_historical_paper_lifecycle_tx(
  UUID, TEXT, TEXT, UUID, TEXT, TEXT
) TO service_role;

GRANT EXECUTE ON FUNCTION public.admin_link_question_to_historical_paper_tx(
  UUID, TEXT, UUID, UUID, INT
) TO service_role;

GRANT EXECUTE ON FUNCTION public.admin_list_historical_papers_tx(
  UUID, INT, INT, TEXT, TEXT, TEXT, INT, INT
) TO service_role;

COMMIT;
