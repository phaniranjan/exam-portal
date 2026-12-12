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
  CONSTRAINT uq_subjects_exam_class_slug UNIQUE (exam_id, target_class, slug)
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
  subject_id UUID NULL REFERENCES public.subjects(id) ON DELETE RESTRICT,
  slug TEXT NOT NULL CHECK (btrim(slug) <> '' AND slug = lower(btrim(slug))),
  name TEXT NOT NULL CHECK (btrim(name) <> ''),
  display_order INT NOT NULL DEFAULT 1 CHECK (display_order >= 1),
  default_question_count INT NOT NULL DEFAULT 25 CHECK (default_question_count >= 0),
  default_marks_per_question NUMERIC NOT NULL DEFAULT 2 CHECK (default_marks_per_question >= 0),
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT uq_exam_sections_exam_class_slug UNIQUE (exam_id, target_class, slug)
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
  subject_id UUID NULL REFERENCES public.subjects(id) ON DELETE RESTRICT,
  section_id UUID NULL REFERENCES public.exam_sections(id) ON DELETE RESTRICT,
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
  )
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
