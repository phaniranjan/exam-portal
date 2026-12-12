-- Migration: 010_admin_question_lifecycle_foundation.sql
-- Description: Phase 2.7 Admin Foundation — taxonomy (subjects, exam_sections),
--   question_versions lifecycle state machine with four-eyes approval & AI auto-publish
--   prevention, and append-only admin_audit_logs.
-- Security: Least-privilege grants (anon/authenticated writes revoked, admin_audit_logs and
--   non-published question_versions isolated to RBAC-verified server service_role access).

BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

-- ============================================================================
-- 1. public.subjects (Exam & Class Taxonomy)
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.subjects (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  exam_id UUID NOT NULL REFERENCES public.exams(id) ON DELETE RESTRICT,
  target_class INT NOT NULL CHECK (target_class IN (6, 9)),
  slug TEXT NOT NULL CHECK (btrim(slug) <> '' AND slug = lower(btrim(slug))),
  name TEXT NOT NULL CHECK (btrim(name) <> ''),
  display_order INT NOT NULL DEFAULT 1 CHECK (display_order >= 1),
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT uq_subjects_exam_class_slug UNIQUE (exam_id, target_class, slug),
  CONSTRAINT uq_subjects_id_exam_class UNIQUE (id, exam_id, target_class)
);

CREATE INDEX IF NOT EXISTS idx_subjects_exam_class_order
  ON public.subjects (exam_id, target_class, display_order);

-- ============================================================================
-- 2. public.exam_sections (Configurable Sections per Exam & Target Class)
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.exam_sections (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  exam_id UUID NOT NULL REFERENCES public.exams(id) ON DELETE RESTRICT,
  target_class INT NOT NULL CHECK (target_class IN (6, 9)),
  subject_id UUID NULL,
  slug TEXT NOT NULL CHECK (btrim(slug) <> '' AND slug = lower(btrim(slug))),
  name TEXT NOT NULL CHECK (btrim(name) <> ''),
  display_order INT NOT NULL DEFAULT 1 CHECK (display_order >= 1),
  default_question_count INT NOT NULL DEFAULT 25 CHECK (default_question_count >= 0),
  default_marks_per_question NUMERIC NOT NULL DEFAULT 2 CHECK (default_marks_per_question >= 0),
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT uq_exam_sections_exam_class_slug UNIQUE (exam_id, target_class, slug),
  CONSTRAINT uq_exam_sections_id_exam_class UNIQUE (id, exam_id, target_class),
  CONSTRAINT fk_exam_sections_subject_exam_class
    FOREIGN KEY (subject_id, exam_id, target_class)
    REFERENCES public.subjects (id, exam_id, target_class)
    ON DELETE RESTRICT
);

CREATE INDEX IF NOT EXISTS idx_exam_sections_exam_class_order
  ON public.exam_sections (exam_id, target_class, display_order);

-- ============================================================================
-- 3. public.question_versions (Question Bank Versioning & Lifecycle Model)
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.question_versions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  question_id UUID NOT NULL REFERENCES public.questions(id) ON DELETE RESTRICT,
  version_number INT NOT NULL DEFAULT 1 CHECK (version_number >= 1),
  exam_id UUID NOT NULL REFERENCES public.exams(id) ON DELETE RESTRICT,
  target_class INT NOT NULL CHECK (target_class IN (6, 9)),
  subject_id UUID NULL,
  section_id UUID NULL,
  section_name TEXT NOT NULL CHECK (btrim(section_name) <> ''),
  topic_label TEXT NULL,
  difficulty TEXT NOT NULL DEFAULT 'medium' CHECK (difficulty IN ('easy', 'medium', 'difficult')),
  question_type TEXT NOT NULL DEFAULT 'single_choice' CHECK (question_type IN ('single_choice')),
  origin_source TEXT NOT NULL DEFAULT 'MANUAL_AUTHORED' CHECK (
    origin_source IN ('MANUAL_AUTHORED', 'AI_EXTRACTED', 'SEED_IMPORT')
  ),
  ai_confidence_score NUMERIC NULL CHECK (
    ai_confidence_score IS NULL OR (ai_confidence_score >= 0 AND ai_confidence_score <= 1)
  ),
  lifecycle_status TEXT NOT NULL DEFAULT 'draft' CHECK (
    lifecycle_status IN ('draft', 'in_review', 'approved', 'published', 'rejected', 'retired')
  ),
  passage_id UUID NULL REFERENCES public.passages(id) ON DELETE RESTRICT,
  question_text TEXT NOT NULL CHECK (btrim(question_text) <> ''),
  options JSONB NOT NULL CHECK (jsonb_typeof(options) = 'object'),
  diagram_url TEXT NULL,
  origin_year INT NULL CHECK (origin_year IS NULL OR (origin_year >= 1990 AND origin_year <= 2100)),
  prepared_by UUID NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  reviewed_by UUID NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  approved_by UUID NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  published_by UUID NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  review_notes TEXT NULL,
  submitted_for_review_at TIMESTAMPTZ NULL,
  approved_at TIMESTAMPTZ NULL,
  published_at TIMESTAMPTZ NULL,
  retired_at TIMESTAMPTZ NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT uq_question_versions_id_question UNIQUE (id, question_id),
  CONSTRAINT uq_question_versions_question_ver UNIQUE (question_id, version_number),
  CONSTRAINT chk_question_versions_four_eyes CHECK (
    approved_by IS NULL
    OR (prepared_by IS NOT NULL AND prepared_by IS DISTINCT FROM approved_by)
  ),
  CONSTRAINT chk_question_versions_ai_never_auto_published CHECK (
    origin_source <> 'AI_EXTRACTED'
    OR lifecycle_status <> 'published'
    OR (approved_by IS NOT NULL AND prepared_by IS DISTINCT FROM approved_by)
  ),
  CONSTRAINT chk_question_versions_status_metadata CHECK (
    (lifecycle_status NOT IN ('approved', 'published'))
    OR (origin_source = 'SEED_IMPORT' AND prepared_by IS NULL)
    OR (approved_by IS NOT NULL AND approved_at IS NOT NULL)
  ),
  CONSTRAINT fk_question_versions_subject_exam_class
    FOREIGN KEY (subject_id, exam_id, target_class)
    REFERENCES public.subjects (id, exam_id, target_class)
    ON DELETE RESTRICT,
  CONSTRAINT fk_question_versions_section_exam_class
    FOREIGN KEY (section_id, exam_id, target_class)
    REFERENCES public.exam_sections (id, exam_id, target_class)
    ON DELETE RESTRICT
);

CREATE INDEX IF NOT EXISTS idx_question_versions_bank_filters
  ON public.question_versions (exam_id, target_class, lifecycle_status, subject_id, section_id);

CREATE INDEX IF NOT EXISTS idx_question_versions_status_created
  ON public.question_versions (lifecycle_status, created_at DESC);

CREATE OR REPLACE FUNCTION public.guard_question_versions_lifecycle()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'question_versions are versioned historical records and cannot be deleted directly'
      USING ERRCODE = '22023';
  END IF;

  IF OLD.question_id IS DISTINCT FROM NEW.question_id
     OR OLD.version_number IS DISTINCT FROM NEW.version_number
     OR OLD.origin_source IS DISTINCT FROM NEW.origin_source THEN
    RAISE EXCEPTION 'Cannot mutate question_id, version_number, or origin_source on question_versions'
      USING ERRCODE = '22023';
  END IF;

  IF OLD.lifecycle_status = 'retired' AND NEW.lifecycle_status IS DISTINCT FROM OLD.lifecycle_status THEN
    RAISE EXCEPTION 'Retired question versions are terminal and cannot transition'
      USING ERRCODE = '22023';
  END IF;

  IF OLD.lifecycle_status IN ('approved', 'published', 'retired') THEN
    IF NEW.exam_id IS DISTINCT FROM OLD.exam_id
       OR NEW.target_class IS DISTINCT FROM OLD.target_class
       OR NEW.subject_id IS DISTINCT FROM OLD.subject_id
       OR NEW.section_id IS DISTINCT FROM OLD.section_id
       OR NEW.section_name IS DISTINCT FROM OLD.section_name
       OR NEW.question_text IS DISTINCT FROM OLD.question_text
       OR NEW.options IS DISTINCT FROM OLD.options
       OR NEW.diagram_url IS DISTINCT FROM OLD.diagram_url
       OR NEW.prepared_by IS DISTINCT FROM OLD.prepared_by
       OR NEW.approved_by IS DISTINCT FROM OLD.approved_by THEN
      RAISE EXCEPTION 'Cannot mutate content or approval provenance once question version is %', OLD.lifecycle_status
        USING ERRCODE = '22023';
    END IF;
  END IF;

  IF NEW.lifecycle_status IS DISTINCT FROM OLD.lifecycle_status THEN
    IF NOT (
      (OLD.lifecycle_status = 'draft' AND NEW.lifecycle_status = 'in_review')
      OR (OLD.lifecycle_status = 'in_review' AND NEW.lifecycle_status IN ('approved', 'rejected'))
      OR (OLD.lifecycle_status = 'rejected' AND NEW.lifecycle_status = 'draft')
      OR (OLD.lifecycle_status = 'approved' AND NEW.lifecycle_status = 'published')
      OR (OLD.lifecycle_status = 'published' AND NEW.lifecycle_status = 'retired')
    ) THEN
      RAISE EXCEPTION 'Disallowed lifecycle transition from % to %', OLD.lifecycle_status, NEW.lifecycle_status
        USING ERRCODE = '22023';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.guard_question_versions_lifecycle() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_question_versions_lifecycle_guard ON public.question_versions;
CREATE TRIGGER trg_question_versions_lifecycle_guard
  BEFORE UPDATE OR DELETE ON public.question_versions
  FOR EACH ROW
  EXECUTE FUNCTION public.guard_question_versions_lifecycle();

-- ============================================================================
-- 4. public.admin_audit_logs (Append-only operational audit trail)
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.admin_audit_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  actor_user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  actor_role TEXT NOT NULL CHECK (actor_role IN ('admin', 'content_manager', 'reviewer')),
  action TEXT NOT NULL CHECK (btrim(action) <> ''),
  target_type TEXT NOT NULL CHECK (btrim(target_type) <> ''),
  target_id TEXT NOT NULL CHECK (btrim(target_id) <> ''),
  metadata_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT chk_admin_audit_logs_safe_metadata CHECK (
    jsonb_typeof(metadata_json) = 'object'
    AND NOT public.jsonb_contains_sensitive_metadata_key(metadata_json)
  )
);

CREATE INDEX IF NOT EXISTS idx_admin_audit_logs_created_at
  ON public.admin_audit_logs (created_at DESC);

CREATE OR REPLACE FUNCTION public.prevent_admin_audit_log_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  RAISE EXCEPTION 'admin_audit_logs are append-only and cannot be updated or deleted'
    USING ERRCODE = '22023';
END;
$$;

REVOKE ALL ON FUNCTION public.prevent_admin_audit_log_mutation() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_admin_audit_logs_immutable ON public.admin_audit_logs;
CREATE TRIGGER trg_admin_audit_logs_immutable
  BEFORE UPDATE OR DELETE ON public.admin_audit_logs
  FOR EACH ROW
  EXECUTE FUNCTION public.prevent_admin_audit_log_mutation();

-- ============================================================================
-- 4b. Taxonomy Exam/Class Membership Guard & Atomic Transactional Admin RPCs
-- ============================================================================
CREATE OR REPLACE FUNCTION public.guard_taxonomy_exam_class_membership()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
  v_allowed_classes INT[];
BEGIN
  SELECT target_classes INTO v_allowed_classes
  FROM public.exams
  WHERE id = NEW.exam_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Referenced exam_id % does not exist', NEW.exam_id
      USING ERRCODE = '23503';
  END IF;

  IF NOT (NEW.target_class = ANY(v_allowed_classes)) THEN
    RAISE EXCEPTION 'target_class % is not configured on exam %', NEW.target_class, NEW.exam_id
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.guard_taxonomy_exam_class_membership() FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.guard_question_versions_section_subject_match()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
  v_section_subject_id UUID;
BEGIN
  IF NEW.section_id IS NOT NULL AND NEW.subject_id IS NOT NULL THEN
    SELECT subject_id INTO v_section_subject_id
    FROM public.exam_sections
    WHERE id = NEW.section_id;

    IF v_section_subject_id IS NOT NULL AND v_section_subject_id IS DISTINCT FROM NEW.subject_id THEN
      RAISE EXCEPTION 'question_versions.subject_id % conflicts with exam_sections.subject_id %', NEW.subject_id, v_section_subject_id
        USING ERRCODE = '23514';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.guard_question_versions_section_subject_match() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_subjects_exam_class_guard ON public.subjects;
CREATE TRIGGER trg_subjects_exam_class_guard
  BEFORE INSERT OR UPDATE OF exam_id, target_class ON public.subjects
  FOR EACH ROW
  EXECUTE FUNCTION public.guard_taxonomy_exam_class_membership();

DROP TRIGGER IF EXISTS trg_exam_sections_exam_class_guard ON public.exam_sections;
CREATE TRIGGER trg_exam_sections_exam_class_guard
  BEFORE INSERT OR UPDATE OF exam_id, target_class ON public.exam_sections
  FOR EACH ROW
  EXECUTE FUNCTION public.guard_taxonomy_exam_class_membership();

DROP TRIGGER IF EXISTS trg_question_versions_exam_class_guard ON public.question_versions;
CREATE TRIGGER trg_question_versions_exam_class_guard
  BEFORE INSERT OR UPDATE OF exam_id, target_class ON public.question_versions
  FOR EACH ROW
  EXECUTE FUNCTION public.guard_taxonomy_exam_class_membership();

DROP TRIGGER IF EXISTS trg_question_versions_section_subject_guard ON public.question_versions;
CREATE TRIGGER trg_question_versions_section_subject_guard
  BEFORE INSERT OR UPDATE OF subject_id, section_id ON public.question_versions
  FOR EACH ROW
  EXECUTE FUNCTION public.guard_question_versions_section_subject_match();

CREATE OR REPLACE FUNCTION public.admin_create_exam_with_audit(
  p_actor_user_id UUID,
  p_actor_role TEXT,
  p_slug TEXT,
  p_name TEXT,
  p_target_classes INT[]
)
RETURNS SETOF public.exams
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
  v_exam public.exams%ROWTYPE;
BEGIN
  INSERT INTO public.exams (slug, name, target_classes)
  VALUES (p_slug, p_name, p_target_classes)
  RETURNING * INTO v_exam;

  INSERT INTO public.admin_audit_logs (
    actor_user_id, actor_role, action, target_type, target_id, metadata_json
  ) VALUES (
    p_actor_user_id,
    p_actor_role,
    'EXAM_CREATED',
    'exam',
    v_exam.id::text,
    jsonb_build_object('slug', v_exam.slug, 'targetClasses', to_jsonb(v_exam.target_classes))
  );

  RETURN NEXT v_exam;
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_update_exam_classes_with_audit(
  p_actor_user_id UUID,
  p_actor_role TEXT,
  p_exam_id UUID,
  p_target_classes INT[]
)
RETURNS SETOF public.exams
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
  v_exam public.exams%ROWTYPE;
BEGIN
  SELECT * INTO v_exam
  FROM public.exams
  WHERE id = p_exam_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN;
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.subjects
    WHERE exam_id = p_exam_id AND NOT (target_class = ANY(p_target_classes))
  ) OR EXISTS (
    SELECT 1 FROM public.exam_sections
    WHERE exam_id = p_exam_id AND NOT (target_class = ANY(p_target_classes))
  ) OR EXISTS (
    SELECT 1 FROM public.question_versions
    WHERE exam_id = p_exam_id AND NOT (target_class = ANY(p_target_classes))
  ) THEN
    RAISE EXCEPTION 'Cannot remove target_class from exam % while subjects, sections, or question_versions reference it', p_exam_id
      USING ERRCODE = '23514';
  END IF;

  UPDATE public.exams
  SET target_classes = p_target_classes
  WHERE id = p_exam_id
  RETURNING * INTO v_exam;

  INSERT INTO public.admin_audit_logs (
    actor_user_id, actor_role, action, target_type, target_id, metadata_json
  ) VALUES (
    p_actor_user_id,
    p_actor_role,
    'EXAM_CLASSES_UPDATED',
    'exam',
    v_exam.id::text,
    jsonb_build_object('targetClasses', to_jsonb(v_exam.target_classes))
  );

  RETURN NEXT v_exam;
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_create_subject_with_audit(
  p_actor_user_id UUID,
  p_actor_role TEXT,
  p_exam_id UUID,
  p_target_class INT,
  p_slug TEXT,
  p_name TEXT,
  p_display_order INT
)
RETURNS SETOF public.subjects
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
  v_subject public.subjects%ROWTYPE;
BEGIN
  INSERT INTO public.subjects (exam_id, target_class, slug, name, display_order)
  VALUES (p_exam_id, p_target_class, p_slug, p_name, p_display_order)
  RETURNING * INTO v_subject;

  INSERT INTO public.admin_audit_logs (
    actor_user_id, actor_role, action, target_type, target_id, metadata_json
  ) VALUES (
    p_actor_user_id,
    p_actor_role,
    'SUBJECT_CREATED',
    'subject',
    v_subject.id::text,
    jsonb_build_object('examId', v_subject.exam_id, 'targetClass', v_subject.target_class, 'slug', v_subject.slug)
  );

  RETURN NEXT v_subject;
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_set_subject_active_with_audit(
  p_actor_user_id UUID,
  p_actor_role TEXT,
  p_subject_id UUID,
  p_is_active BOOLEAN
)
RETURNS SETOF public.subjects
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
  v_subject public.subjects%ROWTYPE;
BEGIN
  SELECT * INTO v_subject
  FROM public.subjects
  WHERE id = p_subject_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN;
  END IF;

  UPDATE public.subjects
  SET is_active = p_is_active, updated_at = clock_timestamp()
  WHERE id = p_subject_id
  RETURNING * INTO v_subject;

  INSERT INTO public.admin_audit_logs (
    actor_user_id, actor_role, action, target_type, target_id, metadata_json
  ) VALUES (
    p_actor_user_id,
    p_actor_role,
    CASE WHEN p_is_active THEN 'SUBJECT_ACTIVATED' ELSE 'SUBJECT_DEACTIVATED' END,
    'subject',
    v_subject.id::text,
    jsonb_build_object('isActive', p_is_active)
  );

  RETURN NEXT v_subject;
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_create_exam_section_with_audit(
  p_actor_user_id UUID,
  p_actor_role TEXT,
  p_exam_id UUID,
  p_target_class INT,
  p_subject_id UUID,
  p_slug TEXT,
  p_name TEXT,
  p_display_order INT,
  p_default_question_count INT,
  p_default_marks_per_question NUMERIC
)
RETURNS SETOF public.exam_sections
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
  v_section public.exam_sections%ROWTYPE;
BEGIN
  INSERT INTO public.exam_sections (
    exam_id,
    target_class,
    subject_id,
    slug,
    name,
    display_order,
    default_question_count,
    default_marks_per_question
  ) VALUES (
    p_exam_id,
    p_target_class,
    p_subject_id,
    p_slug,
    p_name,
    p_display_order,
    p_default_question_count,
    p_default_marks_per_question
  )
  RETURNING * INTO v_section;

  INSERT INTO public.admin_audit_logs (
    actor_user_id, actor_role, action, target_type, target_id, metadata_json
  ) VALUES (
    p_actor_user_id,
    p_actor_role,
    'SECTION_CREATED',
    'exam_section',
    v_section.id::text,
    jsonb_build_object('examId', v_section.exam_id, 'targetClass', v_section.target_class, 'slug', v_section.slug)
  );

  RETURN NEXT v_section;
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_set_exam_section_active_with_audit(
  p_actor_user_id UUID,
  p_actor_role TEXT,
  p_section_id UUID,
  p_is_active BOOLEAN
)
RETURNS SETOF public.exam_sections
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
  v_section public.exam_sections%ROWTYPE;
BEGIN
  SELECT * INTO v_section
  FROM public.exam_sections
  WHERE id = p_section_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN;
  END IF;

  UPDATE public.exam_sections
  SET is_active = p_is_active, updated_at = clock_timestamp()
  WHERE id = p_section_id
  RETURNING * INTO v_section;

  INSERT INTO public.admin_audit_logs (
    actor_user_id, actor_role, action, target_type, target_id, metadata_json
  ) VALUES (
    p_actor_user_id,
    p_actor_role,
    CASE WHEN p_is_active THEN 'SECTION_ACTIVATED' ELSE 'SECTION_DEACTIVATED' END,
    'exam_section',
    v_section.id::text,
    jsonb_build_object('isActive', p_is_active)
  );

  RETURN NEXT v_section;
END;
$$;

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

REVOKE ALL ON FUNCTION public.admin_create_exam_with_audit(UUID, TEXT, TEXT, TEXT, INT[]) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.admin_update_exam_classes_with_audit(UUID, TEXT, UUID, INT[]) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.admin_create_subject_with_audit(UUID, TEXT, UUID, INT, TEXT, TEXT, INT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.admin_set_subject_active_with_audit(UUID, TEXT, UUID, BOOLEAN) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.admin_create_exam_section_with_audit(UUID, TEXT, UUID, INT, UUID, TEXT, TEXT, INT, INT, NUMERIC) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.admin_set_exam_section_active_with_audit(UUID, TEXT, UUID, BOOLEAN) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.admin_transition_question_version_lifecycle_tx(UUID, TEXT, TEXT, UUID, TEXT, TEXT) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.admin_create_exam_with_audit(UUID, TEXT, TEXT, TEXT, INT[]) TO service_role;
GRANT EXECUTE ON FUNCTION public.admin_update_exam_classes_with_audit(UUID, TEXT, UUID, INT[]) TO service_role;
GRANT EXECUTE ON FUNCTION public.admin_create_subject_with_audit(UUID, TEXT, UUID, INT, TEXT, TEXT, INT) TO service_role;
GRANT EXECUTE ON FUNCTION public.admin_set_subject_active_with_audit(UUID, TEXT, UUID, BOOLEAN) TO service_role;
GRANT EXECUTE ON FUNCTION public.admin_create_exam_section_with_audit(UUID, TEXT, UUID, INT, UUID, TEXT, TEXT, INT, INT, NUMERIC) TO service_role;
GRANT EXECUTE ON FUNCTION public.admin_set_exam_section_active_with_audit(UUID, TEXT, UUID, BOOLEAN) TO service_role;
GRANT EXECUTE ON FUNCTION public.admin_transition_question_version_lifecycle_tx(UUID, TEXT, TEXT, UUID, TEXT, TEXT) TO service_role;

-- ============================================================================
-- 5. Least-Privilege RLS & Grants
-- ============================================================================
ALTER TABLE public.subjects ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.exam_sections ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.question_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.admin_audit_logs ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.subjects, public.exam_sections, public.question_versions, public.admin_audit_logs
  FROM PUBLIC, anon, authenticated;

GRANT SELECT ON public.subjects, public.exam_sections TO anon, authenticated;
GRANT SELECT ON public.question_versions TO authenticated;
GRANT ALL ON public.subjects, public.exam_sections, public.question_versions, public.admin_audit_logs
  TO service_role;

DROP POLICY IF EXISTS "Allow public read access to active subjects" ON public.subjects;
CREATE POLICY "Allow public read access to active subjects"
  ON public.subjects
  FOR SELECT
  TO anon, authenticated
  USING (is_active = true);

DROP POLICY IF EXISTS "Allow public read access to active exam sections" ON public.exam_sections;
CREATE POLICY "Allow public read access to active exam sections"
  ON public.exam_sections
  FOR SELECT
  TO anon, authenticated
  USING (is_active = true);

DROP POLICY IF EXISTS "Allow authenticated read access to published question versions only" ON public.question_versions;
CREATE POLICY "Allow authenticated read access to published question versions only"
  ON public.question_versions
  FOR SELECT
  TO authenticated
  USING (lifecycle_status = 'published');

-- ============================================================================
-- 6. Non-destructive Taxonomy & Seed Question Version Backfill
-- ============================================================================
INSERT INTO public.subjects (exam_id, target_class, slug, name, display_order, is_active)
SELECT DISTINCT
  tp.exam_id,
  tp.target_class,
  lower(regexp_replace(btrim(sec.section_name), '[^a-zA-Z0-9]+', '-', 'g')) AS slug,
  btrim(sec.section_name) AS name,
  sec.ord::INT AS display_order,
  true
FROM public.test_papers tp
CROSS JOIN LATERAL unnest(tp.sections) WITH ORDINALITY AS sec(section_name, ord)
WHERE tp.target_class IN (6, 9)
  AND btrim(sec.section_name) <> ''
ON CONFLICT (exam_id, target_class, slug) DO NOTHING;

INSERT INTO public.exam_sections (
  exam_id, target_class, subject_id, slug, name, display_order, is_active
)
SELECT DISTINCT
  s.exam_id,
  s.target_class,
  s.id,
  s.slug,
  s.name,
  s.display_order,
  true
FROM public.subjects s
ON CONFLICT (exam_id, target_class, slug) DO NOTHING;

INSERT INTO public.question_versions (
  question_id,
  version_number,
  exam_id,
  target_class,
  subject_id,
  section_id,
  section_name,
  difficulty,
  question_type,
  origin_source,
  lifecycle_status,
  passage_id,
  question_text,
  options,
  diagram_url,
  origin_year,
  published_at
)
SELECT
  q.id,
  1,
  tp.exam_id,
  tp.target_class,
  subj.id,
  esec.id,
  q.section,
  'medium',
  'single_choice',
  'SEED_IMPORT',
  CASE WHEN tp.is_published THEN 'published' ELSE 'draft' END,
  q.passage_id,
  q.question_text,
  q.options,
  q.diagram_url,
  tp.year,
  CASE WHEN tp.is_published THEN q.created_at ELSE NULL END
FROM public.questions q
JOIN public.test_papers tp ON tp.id = q.paper_id
LEFT JOIN public.subjects subj
  ON subj.exam_id = tp.exam_id
 AND subj.target_class = tp.target_class
 AND subj.slug = lower(regexp_replace(btrim(q.section), '[^a-zA-Z0-9]+', '-', 'g'))
LEFT JOIN public.exam_sections esec
  ON esec.exam_id = tp.exam_id
 AND esec.target_class = tp.target_class
 AND esec.slug = lower(regexp_replace(btrim(q.section), '[^a-zA-Z0-9]+', '-', 'g'))
WHERE tp.target_class IN (6, 9)
ON CONFLICT (question_id, version_number) DO NOTHING;

COMMIT;
