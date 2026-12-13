-- Migration: 014_mock_test_generation.sql
-- Description: Phase 3.1 Mock Test Generation Engine —
--   1. Add is_mock_eligible flag + published candidate index on public.question_versions.
--   2. Create public.mock_test_blueprints (exam/class-isolated versioned mock configurations)
--      and public.generated_paper_runs (append-only generation audit & shortfall provenance).
--   3. Create public.test_paper_questions pinning immutable (paper_id, question_id, question_version_id)
--      snapshots with UNIQUE(paper_id, question_id) blocking logical duplicates across versions.
--   4. Extend public.test_papers with blueprint, shuffle, negative-marking, and visibility fields,
--      enforcing HISTORICAL_OFFICIAL no-shuffle invariants and GENERATED_MOCK four-eyes + immutability.
--   5. Extend public.user_attempts with immutable question_order & question_option_orders, and
--      public.attempt_evaluation_items with pinned question_version_id traceability.
--   6. Update list_published_paper_summaries(), start_or_resume_attempt_tx(),
--      finalize_attempt_submission_and_evaluation_tx(), and add get_published_paper_questions()
--      plus admin transactional mock blueprint / generation / lifecycle RPCs.

BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

-- ============================================================================
-- 1. Central Bank Mock Eligibility Flag on public.question_versions
-- ============================================================================
ALTER TABLE public.question_versions
  ADD COLUMN IF NOT EXISTS is_mock_eligible BOOLEAN NOT NULL DEFAULT true;

CREATE INDEX IF NOT EXISTS idx_question_versions_mock_candidates
  ON public.question_versions (exam_id, target_class, lifecycle_status, is_mock_eligible, difficulty, section_id)
  WHERE lifecycle_status = 'published' AND is_mock_eligible = true;

-- ============================================================================
-- 2. Mock Test Blueprints (Configurable per Exam & Class)
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.mock_test_blueprints (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  exam_id UUID NOT NULL REFERENCES public.exams(id) ON DELETE RESTRICT,
  target_class INT NOT NULL CHECK (target_class IN (6, 9)),
  blueprint_version INT NOT NULL DEFAULT 1 CHECK (blueprint_version >= 1),
  title TEXT NOT NULL CHECK (btrim(title) <> '' AND char_length(title) <= 180),
  description TEXT NULL CHECK (description IS NULL OR char_length(description) <= 2000),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived')),
  total_questions INT NOT NULL CHECK (total_questions >= 1 AND total_questions <= 300),
  total_marks NUMERIC NOT NULL CHECK (total_marks > 0),
  duration_minutes INT NOT NULL CHECK (duration_minutes >= 1 AND duration_minutes <= 360),
  marks_per_question NUMERIC NOT NULL CHECK (marks_per_question > 0),
  negative_marks_per_question NUMERIC NOT NULL DEFAULT 0 CHECK (negative_marks_per_question >= 0),
  negative_marking_enabled BOOLEAN NOT NULL DEFAULT false,
  language_code TEXT NOT NULL DEFAULT 'en' CHECK (language_code IN ('en', 'hi', 'bilingual_en_hi')),
  shuffle_questions BOOLEAN NOT NULL DEFAULT true,
  shuffle_options BOOLEAN NOT NULL DEFAULT true,
  recent_exclusion_limit INT NOT NULL DEFAULT 3 CHECK (recent_exclusion_limit >= 0 AND recent_exclusion_limit <= 50),
  strict_recency_exclusion BOOLEAN NOT NULL DEFAULT false,
  allow_cross_pool_override BOOLEAN NOT NULL DEFAULT false,
  sections_config_json JSONB NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(sections_config_json) = 'array'),
  topic_distribution_json JSONB NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(topic_distribution_json) = 'array'),
  difficulty_distribution_json JSONB NOT NULL CHECK (jsonb_typeof(difficulty_distribution_json) = 'object'),
  created_by UUID NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  updated_by UUID NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_mock_test_blueprints_exam_class_status
  ON public.mock_test_blueprints (exam_id, target_class, status, updated_at DESC);

DROP TRIGGER IF EXISTS trg_mock_test_blueprints_exam_class_guard ON public.mock_test_blueprints;
CREATE TRIGGER trg_mock_test_blueprints_exam_class_guard
  BEFORE INSERT OR UPDATE OF exam_id, target_class ON public.mock_test_blueprints
  FOR EACH ROW
  EXECUTE FUNCTION public.guard_taxonomy_exam_class_membership();

CREATE OR REPLACE FUNCTION public.guard_mock_test_blueprints_versioning()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'mock_test_blueprints are referenced by generated runs and cannot be deleted directly; archive instead'
      USING ERRCODE = '22023';
  END IF;

  IF NEW.id IS DISTINCT FROM OLD.id
     OR NEW.created_by IS DISTINCT FROM OLD.created_by
     OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'Cannot mutate mock_test_blueprints identity or creator metadata'
      USING ERRCODE = '22023';
  END IF;

  IF NEW.blueprint_version <= OLD.blueprint_version THEN
    NEW.blueprint_version := OLD.blueprint_version + 1;
  END IF;
  NEW.updated_at := clock_timestamp();
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.guard_mock_test_blueprints_versioning() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_mock_test_blueprints_versioning ON public.mock_test_blueprints;
CREATE TRIGGER trg_mock_test_blueprints_versioning
  BEFORE UPDATE OR DELETE ON public.mock_test_blueprints
  FOR EACH ROW
  EXECUTE FUNCTION public.guard_mock_test_blueprints_versioning();

-- ============================================================================
-- 3. Extend public.test_papers & Create public.test_paper_questions
-- ============================================================================
ALTER TABLE public.test_papers
  ADD COLUMN IF NOT EXISTS blueprint_id UUID NULL REFERENCES public.mock_test_blueprints(id) ON DELETE RESTRICT,
  ADD COLUMN IF NOT EXISTS blueprint_version INT NULL CHECK (blueprint_version IS NULL OR blueprint_version >= 1),
  ADD COLUMN IF NOT EXISTS shuffle_questions BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS shuffle_options BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS negative_marking_enabled BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS is_student_visible BOOLEAN NOT NULL DEFAULT true;

ALTER TABLE public.test_papers
  DROP CONSTRAINT IF EXISTS chk_test_papers_historical_no_shuffle,
  ADD CONSTRAINT chk_test_papers_historical_no_shuffle CHECK (
    paper_origin <> 'HISTORICAL_OFFICIAL' OR shuffle_options = false
  );

ALTER TABLE public.test_papers
  DROP CONSTRAINT IF EXISTS chk_test_papers_generated_mock_published_sync,
  ADD CONSTRAINT chk_test_papers_generated_mock_published_sync CHECK (
    paper_origin <> 'GENERATED_MOCK' OR (lifecycle_status = 'published') = is_published
  );

ALTER TABLE public.test_papers
  DROP CONSTRAINT IF EXISTS chk_test_papers_generated_mock_four_eyes,
  ADD CONSTRAINT chk_test_papers_generated_mock_four_eyes CHECK (
    paper_origin <> 'GENERATED_MOCK'
    OR approved_by IS NULL
    OR (prepared_by IS NOT NULL AND prepared_by IS DISTINCT FROM approved_by)
  );

ALTER TABLE public.test_papers
  DROP CONSTRAINT IF EXISTS chk_test_papers_generated_mock_approval_meta,
  ADD CONSTRAINT chk_test_papers_generated_mock_approval_meta CHECK (
    paper_origin <> 'GENERATED_MOCK'
    OR lifecycle_status NOT IN ('approved', 'published')
    OR (approved_by IS NOT NULL AND approved_at IS NOT NULL)
  );

-- Extend test_papers lifecycle trigger to protect BOTH HISTORICAL_OFFICIAL and GENERATED_MOCK
CREATE OR REPLACE FUNCTION public.guard_test_papers_lifecycle()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
  v_has_attempts BOOLEAN := false;
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.paper_origin = 'HISTORICAL_OFFICIAL' THEN
      RAISE EXCEPTION 'Historical test_papers cannot be deleted directly'
        USING ERRCODE = '22023';
    END IF;
    IF OLD.paper_origin = 'GENERATED_MOCK' THEN
      IF OLD.lifecycle_status IN ('approved', 'published', 'archived') THEN
        RAISE EXCEPTION 'Approved, published, or archived generated mock papers cannot be deleted'
          USING ERRCODE = '22023';
      END IF;
      IF EXISTS (SELECT 1 FROM public.user_attempts ua WHERE ua.paper_id = OLD.id) THEN
        RAISE EXCEPTION 'Generated mock paper % has recorded attempts and cannot be deleted', OLD.id
          USING ERRCODE = '22023';
      END IF;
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

  IF OLD.blueprint_id IS DISTINCT FROM NEW.blueprint_id
     OR OLD.blueprint_version IS DISTINCT FROM NEW.blueprint_version THEN
    RAISE EXCEPTION 'Cannot mutate test_papers blueprint provenance once created'
      USING ERRCODE = '22023';
  END IF;

  IF OLD.paper_origin IN ('HISTORICAL_OFFICIAL', 'GENERATED_MOCK') THEN
    IF OLD.lifecycle_status = 'archived' AND NEW.lifecycle_status IS DISTINCT FROM OLD.lifecycle_status THEN
      RAISE EXCEPTION 'Archived papers are terminal and cannot transition'
        USING ERRCODE = '22023';
    END IF;

    SELECT EXISTS (
      SELECT 1 FROM public.user_attempts ua WHERE ua.paper_id = OLD.id
    ) INTO v_has_attempts;

    IF OLD.lifecycle_status IN ('approved', 'published', 'archived') OR v_has_attempts THEN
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
         OR NEW.shuffle_questions IS DISTINCT FROM OLD.shuffle_questions
         OR NEW.shuffle_options IS DISTINCT FROM OLD.shuffle_options
         OR NEW.negative_marking_enabled IS DISTINCT FROM OLD.negative_marking_enabled
         OR NEW.is_student_visible IS DISTINCT FROM OLD.is_student_visible
         OR NEW.official_source IS DISTINCT FROM OLD.official_source
         OR NEW.official_source_url IS DISTINCT FROM OLD.official_source_url
         OR NEW.provenance_notes IS DISTINCT FROM OLD.provenance_notes
         OR NEW.origin_provenance_type IS DISTINCT FROM OLD.origin_provenance_type
         OR NEW.prepared_by IS DISTINCT FROM OLD.prepared_by
         OR NEW.approved_by IS DISTINCT FROM OLD.approved_by
         OR (OLD.source_checksum_sha256 IS NOT NULL AND NEW.source_checksum_sha256 IS DISTINCT FROM OLD.source_checksum_sha256) THEN
        RAISE EXCEPTION 'Cannot mutate metadata once % paper is % or attempt-linked', OLD.paper_origin, OLD.lifecycle_status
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

-- Create join table pinning immutable question_version_id snapshots for generated mocks
CREATE TABLE IF NOT EXISTS public.test_paper_questions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  paper_id UUID NOT NULL REFERENCES public.test_papers(id) ON DELETE RESTRICT,
  question_id UUID NOT NULL REFERENCES public.questions(id) ON DELETE RESTRICT,
  question_version_id UUID NOT NULL,
  question_number INT NOT NULL CHECK (question_number >= 1),
  section_id UUID NULL REFERENCES public.exam_sections(id) ON DELETE RESTRICT,
  section_name TEXT NOT NULL CHECK (btrim(section_name) <> ''),
  subject_id UUID NULL REFERENCES public.subjects(id) ON DELETE RESTRICT,
  topic_label TEXT NULL,
  difficulty TEXT NOT NULL CHECK (difficulty IN ('easy', 'medium', 'difficult')),
  marks NUMERIC NOT NULL CHECK (marks > 0),
  negative_marks NUMERIC NOT NULL DEFAULT 0 CHECK (negative_marks >= 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT fk_test_paper_questions_version_question
    FOREIGN KEY (question_version_id, question_id)
    REFERENCES public.question_versions (id, question_id)
    ON DELETE RESTRICT,
  CONSTRAINT uq_test_paper_questions_number UNIQUE (paper_id, question_number),
  CONSTRAINT uq_test_paper_questions_logical_question UNIQUE (paper_id, question_id),
  CONSTRAINT uq_test_paper_questions_version UNIQUE (paper_id, question_version_id)
);

CREATE INDEX IF NOT EXISTS idx_test_paper_questions_paper_num
  ON public.test_paper_questions (paper_id, question_number ASC);
CREATE INDEX IF NOT EXISTS idx_test_paper_questions_question_id
  ON public.test_paper_questions (question_id);

CREATE OR REPLACE FUNCTION public.guard_test_paper_questions_immutable()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
  v_paper_id UUID;
  v_paper public.test_papers%ROWTYPE;
BEGIN
  v_paper_id := COALESCE(NEW.paper_id, OLD.paper_id);

  SELECT * INTO v_paper
  FROM public.test_papers
  WHERE id = v_paper_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Referenced paper % does not exist', v_paper_id USING ERRCODE = '23503';
  END IF;

  IF v_paper.lifecycle_status IN ('approved', 'published', 'archived') THEN
    RAISE EXCEPTION 'Cannot mutate test_paper_questions when paper % is %', v_paper_id, v_paper.lifecycle_status
      USING ERRCODE = '22023';
  END IF;

  IF EXISTS (SELECT 1 FROM public.user_attempts ua WHERE ua.paper_id = v_paper_id) THEN
    RAISE EXCEPTION 'Cannot mutate test_paper_questions when attempts exist for paper %', v_paper_id
      USING ERRCODE = '22023';
  END IF;

  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.guard_test_paper_questions_immutable() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_test_paper_questions_immutable ON public.test_paper_questions;
CREATE TRIGGER trg_test_paper_questions_immutable
  BEFORE INSERT OR UPDATE OR DELETE ON public.test_paper_questions
  FOR EACH ROW
  EXECUTE FUNCTION public.guard_test_paper_questions_immutable();

-- ============================================================================
-- 4. Generated Paper Runs (Immutable Generation Provenance & Shortfall Audit)
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.generated_paper_runs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  blueprint_id UUID NOT NULL REFERENCES public.mock_test_blueprints(id) ON DELETE RESTRICT,
  blueprint_version INT NOT NULL CHECK (blueprint_version >= 1),
  paper_id UUID NULL REFERENCES public.test_papers(id) ON DELETE RESTRICT,
  exam_id UUID NOT NULL REFERENCES public.exams(id) ON DELETE RESTRICT,
  target_class INT NOT NULL CHECK (target_class IN (6, 9)),
  status TEXT NOT NULL CHECK (status IN ('SUCCEEDED', 'FAILED_SHORTFALL')),
  requested_question_count INT NOT NULL CHECK (requested_question_count >= 1),
  selected_question_count INT NOT NULL CHECK (selected_question_count >= 0),
  random_seed TEXT NOT NULL CHECK (btrim(random_seed) <> ''),
  blueprint_snapshot_json JSONB NOT NULL CHECK (jsonb_typeof(blueprint_snapshot_json) = 'object'),
  shortfall_diagnostics_json JSONB NULL,
  excluded_recent_question_ids UUID[] NOT NULL DEFAULT '{}'::UUID[],
  selection_metadata_json JSONB NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(selection_metadata_json) = 'object'),
  generated_by UUID NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT chk_generated_paper_runs_paper_on_success CHECK (
    (status = 'SUCCEEDED' AND paper_id IS NOT NULL AND selected_question_count = requested_question_count)
    OR (status = 'FAILED_SHORTFALL' AND paper_id IS NULL)
  )
);

CREATE INDEX IF NOT EXISTS idx_generated_paper_runs_blueprint
  ON public.generated_paper_runs (blueprint_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_generated_paper_runs_paper
  ON public.generated_paper_runs (paper_id)
  WHERE paper_id IS NOT NULL;

CREATE OR REPLACE FUNCTION public.prevent_generated_paper_runs_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  RAISE EXCEPTION 'generated_paper_runs are append-only provenance logs and cannot be modified or deleted'
    USING ERRCODE = '22023';
END;
$$;

REVOKE ALL ON FUNCTION public.prevent_generated_paper_runs_mutation() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_generated_paper_runs_immutable ON public.generated_paper_runs;
CREATE TRIGGER trg_generated_paper_runs_immutable
  BEFORE UPDATE OR DELETE ON public.generated_paper_runs
  FOR EACH ROW
  EXECUTE FUNCTION public.prevent_generated_paper_runs_mutation();

-- ============================================================================
-- 5. Attempt Question/Option Order Immutability & Evaluation Pinning
-- ============================================================================
ALTER TABLE public.user_attempts
  ADD COLUMN IF NOT EXISTS question_order JSONB NULL,
  ADD COLUMN IF NOT EXISTS question_option_orders JSONB NULL;

CREATE OR REPLACE FUNCTION public.guard_user_attempts_lifecycle()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id
    OR NEW.user_id IS DISTINCT FROM OLD.user_id
    OR NEW.paper_id IS DISTINCT FROM OLD.paper_id
    OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'Attempt identity and ownership columns are immutable';
  END IF;

  IF OLD.status <> 'CREATED' AND (
    NEW.started_at IS DISTINCT FROM OLD.started_at
    OR NEW.expires_at IS DISTINCT FROM OLD.expires_at
    OR NEW.question_order IS DISTINCT FROM OLD.question_order
    OR NEW.question_option_orders IS DISTINCT FROM OLD.question_option_orders
  ) THEN
    RAISE EXCEPTION 'Attempt started_at, expires_at, question_order, and question_option_orders cannot be altered once started';
  END IF;

  IF OLD.status = 'CREATED' AND NEW.status NOT IN ('CREATED', 'IN_PROGRESS') THEN
    RAISE EXCEPTION 'Invalid attempt transition from CREATED to %', NEW.status;
  ELSIF OLD.status = 'IN_PROGRESS' AND NEW.status NOT IN ('IN_PROGRESS', 'SUBMITTED') THEN
    RAISE EXCEPTION 'Invalid attempt transition from IN_PROGRESS to %', NEW.status;
  ELSIF OLD.status = 'SUBMITTED' AND NEW.status NOT IN ('SUBMITTED', 'EVALUATED') THEN
    RAISE EXCEPTION 'Invalid attempt transition from SUBMITTED to %', NEW.status;
  ELSIF OLD.status = 'EVALUATED' AND NEW.status <> 'EVALUATED' THEN
    RAISE EXCEPTION 'Invalid attempt transition from EVALUATED to %', NEW.status;
  END IF;

  IF NOT (OLD.status = 'SUBMITTED' AND NEW.status = 'EVALUATED') THEN
    IF NEW.score IS DISTINCT FROM OLD.score
      OR NEW.max_score IS DISTINCT FROM OLD.max_score
      OR NEW.evaluated_at IS DISTINCT FROM OLD.evaluated_at THEN
      IF OLD.status = 'EVALUATED' THEN
        RAISE EXCEPTION 'Evaluated attempt result and legacy summary fields are immutable';
      ELSE
        RAISE EXCEPTION 'Result columns cannot be modified before SUBMITTED -> EVALUATED';
      END IF;
    END IF;
  END IF;

  IF NOT (OLD.status = 'IN_PROGRESS' AND NEW.status = 'SUBMITTED') THEN
    IF NEW.is_submitted IS DISTINCT FROM OLD.is_submitted
      OR NEW.completed_at IS DISTINCT FROM OLD.completed_at THEN
      IF OLD.status IN ('SUBMITTED', 'EVALUATED') THEN
        RAISE EXCEPTION 'Submitted attempt responses and submission metadata are immutable';
      ELSE
        RAISE EXCEPTION 'Completion fields cannot be modified outside IN_PROGRESS -> SUBMITTED';
      END IF;
    END IF;
  END IF;

  IF OLD.status IN ('SUBMITTED', 'EVALUATED') AND (
    NEW.responses IS DISTINCT FROM OLD.responses
    OR NEW.palette_status IS DISTINCT FROM OLD.palette_status
    OR NEW.submitted_at IS DISTINCT FROM OLD.submitted_at
    OR NEW.submission_reason IS DISTINCT FROM OLD.submission_reason
    OR NEW.last_sync_version IS DISTINCT FROM OLD.last_sync_version
    OR NEW.submit_idempotency_key IS DISTINCT FROM OLD.submit_idempotency_key
    OR NEW.submit_request_hash IS DISTINCT FROM OLD.submit_request_hash
    OR NEW.active_session_token IS DISTINCT FROM OLD.active_session_token
  ) THEN
    RAISE EXCEPTION 'Submitted attempt responses and submission metadata are immutable';
  END IF;

  RETURN NEW;
END;
$$;

ALTER TABLE public.attempt_evaluation_items
  ADD COLUMN IF NOT EXISTS question_version_id UUID NULL;

ALTER TABLE public.attempt_evaluation_items
  DROP CONSTRAINT IF EXISTS fk_attempt_eval_items_qv_q,
  ADD CONSTRAINT fk_attempt_eval_items_qv_q
    FOREIGN KEY (question_version_id, question_id)
    REFERENCES public.question_versions (id, question_id)
    ON DELETE RESTRICT;

-- ============================================================================
-- 6. RLS & Least-Privilege Table Grants
-- ============================================================================
ALTER TABLE public.mock_test_blueprints ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.test_paper_questions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.generated_paper_runs ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.mock_test_blueprints, public.generated_paper_runs
  FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.mock_test_blueprints, public.generated_paper_runs
  TO service_role;

REVOKE ALL ON public.test_paper_questions FROM PUBLIC, anon, authenticated;
GRANT SELECT (
  id,
  paper_id,
  question_id,
  question_version_id,
  question_number,
  section_id,
  section_name,
  subject_id,
  topic_label,
  difficulty,
  marks,
  negative_marks,
  created_at
) ON public.test_paper_questions TO anon, authenticated;
GRANT ALL ON public.test_paper_questions TO service_role;

DROP POLICY IF EXISTS "Allow read access to published paper questions" ON public.test_paper_questions;
CREATE POLICY "Allow read access to published paper questions"
  ON public.test_paper_questions
  FOR SELECT
  TO anon, authenticated
  USING (
    EXISTS (
      SELECT 1
      FROM public.test_papers tp
      WHERE tp.id = test_paper_questions.paper_id
        AND tp.is_published = true
        AND tp.is_student_visible = true
    )
  );

-- ============================================================================
-- 7. Student Catalog & Attempt Lifecycle RPC Integration
-- ============================================================================
CREATE OR REPLACE FUNCTION public.list_published_paper_summaries()
RETURNS TABLE (
  id UUID,
  exam_id UUID,
  exam_slug TEXT,
  exam_name TEXT,
  title TEXT,
  year INT,
  target_class INT,
  duration_minutes INT,
  total_marks NUMERIC,
  sections TEXT[],
  is_published BOOLEAN,
  question_count INT
)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
  SELECT
    tp.id,
    tp.exam_id,
    e.slug AS exam_slug,
    e.name AS exam_name,
    tp.title,
    tp.year,
    tp.target_class,
    tp.duration_minutes,
    tp.total_marks,
    tp.sections,
    tp.is_published,
    GREATEST(COUNT(DISTINCT q.id), COUNT(DISTINCT tpq.id))::INT AS question_count
  FROM public.test_papers tp
  LEFT JOIN public.exams e ON e.id = tp.exam_id
  LEFT JOIN public.questions q ON q.paper_id = tp.id
  LEFT JOIN public.test_paper_questions tpq ON tpq.paper_id = tp.id
  WHERE tp.is_published = true
    AND tp.is_student_visible = true
  GROUP BY
    tp.id,
    tp.exam_id,
    e.slug,
    e.name,
    tp.title,
    tp.year,
    tp.target_class,
    tp.duration_minutes,
    tp.total_marks,
    tp.sections,
    tp.is_published
  ORDER BY tp.year DESC, tp.created_at DESC;
$$;

REVOKE ALL ON FUNCTION public.list_published_paper_summaries() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.list_published_paper_summaries() TO anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.get_published_paper_questions(p_paper_id UUID)
RETURNS TABLE (
  id UUID,
  paper_id UUID,
  passage_id UUID,
  section TEXT,
  question_number INT,
  question_text TEXT,
  diagram_url TEXT,
  options JSONB,
  marks NUMERIC,
  negative_marks NUMERIC,
  created_at TIMESTAMPTZ
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT
    tpq.question_id AS id,
    tpq.paper_id,
    qv.passage_id,
    tpq.section_name AS section,
    tpq.question_number,
    qv.question_text,
    qv.diagram_url,
    qv.options,
    tpq.marks,
    tpq.negative_marks,
    qv.created_at
  FROM public.test_paper_questions tpq
  JOIN public.test_papers tp ON tp.id = tpq.paper_id
  JOIN public.question_versions qv
    ON qv.id = tpq.question_version_id
   AND qv.question_id = tpq.question_id
  WHERE tpq.paper_id = p_paper_id
    AND tp.is_published = true
    AND tp.is_student_visible = true
    AND qv.lifecycle_status = 'published'
  ORDER BY tpq.question_number ASC;
$$;

REVOKE ALL ON FUNCTION public.get_published_paper_questions(UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_published_paper_questions(UUID) TO anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.build_attempt_question_presentation_snapshot(
  p_paper_id UUID
)
RETURNS TABLE (
  question_order JSONB,
  question_option_orders JSONB
)
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
  v_paper RECORD;
  v_has_tpq BOOLEAN := false;
  v_q_order JSONB := '[]'::jsonb;
  v_opt_orders JSONB := '{}'::jsonb;
  v_rec RECORD;
  v_shuffled_opts JSONB;
BEGIN
  SELECT tp.id, tp.paper_origin, tp.shuffle_questions, tp.shuffle_options
  INTO v_paper
  FROM public.test_papers tp
  WHERE tp.id = p_paper_id;

  IF NOT FOUND THEN
    RETURN QUERY SELECT '[]'::jsonb, '{}'::jsonb;
    RETURN;
  END IF;

  SELECT EXISTS (
    SELECT 1 FROM public.test_paper_questions tpq WHERE tpq.paper_id = p_paper_id
  ) INTO v_has_tpq;

  IF v_has_tpq THEN
    IF v_paper.shuffle_questions AND v_paper.paper_origin <> 'HISTORICAL_OFFICIAL' THEN
      SELECT COALESCE(jsonb_agg(sub.question_id::text ORDER BY sub.rnd), '[]'::jsonb)
      INTO v_q_order
      FROM (
        SELECT tpq.question_id, gen_random_uuid() AS rnd
        FROM public.test_paper_questions tpq
        WHERE tpq.paper_id = p_paper_id
      ) sub;
    ELSE
      SELECT COALESCE(jsonb_agg(tpq.question_id::text ORDER BY tpq.question_number ASC), '[]'::jsonb)
      INTO v_q_order
      FROM public.test_paper_questions tpq
      WHERE tpq.paper_id = p_paper_id;
    END IF;

    FOR v_rec IN
      SELECT tpq.question_id, qv.options
      FROM public.test_paper_questions tpq
      JOIN public.question_versions qv
        ON qv.id = tpq.question_version_id
       AND qv.question_id = tpq.question_id
      WHERE tpq.paper_id = p_paper_id
      ORDER BY tpq.question_number ASC
    LOOP
      IF v_paper.shuffle_options AND v_paper.paper_origin <> 'HISTORICAL_OFFICIAL' THEN
        SELECT COALESCE(jsonb_agg(k ORDER BY gen_random_uuid()), '[]'::jsonb)
        INTO v_shuffled_opts
        FROM jsonb_object_keys(v_rec.options) AS k;
      ELSE
        SELECT COALESCE(jsonb_agg(k ORDER BY k), '[]'::jsonb)
        INTO v_shuffled_opts
        FROM jsonb_object_keys(v_rec.options) AS k;
      END IF;
      v_opt_orders := v_opt_orders || jsonb_build_object(v_rec.question_id::text, v_shuffled_opts);
    END LOOP;
  ELSE
    SELECT COALESCE(jsonb_agg(q.id::text ORDER BY q.question_number ASC), '[]'::jsonb)
    INTO v_q_order
    FROM public.questions q
    WHERE q.paper_id = p_paper_id;

    FOR v_rec IN
      SELECT q.id AS question_id, q.options
      FROM public.questions q
      WHERE q.paper_id = p_paper_id
      ORDER BY q.question_number ASC
    LOOP
      SELECT COALESCE(jsonb_agg(k ORDER BY k), '[]'::jsonb)
      INTO v_shuffled_opts
      FROM jsonb_object_keys(v_rec.options) AS k;
      v_opt_orders := v_opt_orders || jsonb_build_object(v_rec.question_id::text, v_shuffled_opts);
    END LOOP;
  END IF;

  RETURN QUERY SELECT v_q_order, v_opt_orders;
END;
$$;

REVOKE ALL ON FUNCTION public.build_attempt_question_presentation_snapshot(UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.build_attempt_question_presentation_snapshot(UUID) TO service_role;

-- Update start_or_resume_attempt_tx to preserve 11-column signature while freezing
-- per-attempt question_order and question_option_orders on start.
CREATE OR REPLACE FUNCTION public.start_or_resume_attempt_tx(
  p_user_id UUID,
  p_paper_identifier TEXT,
  p_new_attempt_id UUID,
  p_new_session_token TEXT
)
RETURNS TABLE (
  attempt_id UUID,
  paper_id UUID,
  status TEXT,
  started_at TIMESTAMPTZ,
  expires_at TIMESTAMPTZ,
  duration_minutes INT,
  active_session_token TEXT,
  responses JSONB,
  palette_status JSONB,
  last_sync_version INT,
  resumed BOOLEAN
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_db_now TIMESTAMPTZ;
  v_paper RECORD;
  v_paper_found BOOLEAN := false;
  v_existing public.user_attempts%ROWTYPE;
  v_expires_at TIMESTAMPTZ;
  v_session_token TEXT;
  v_pres RECORD;
BEGIN
  IF p_user_id IS NULL THEN
    RAISE EXCEPTION 'Authenticated user ID is required' USING ERRCODE = 'P0401';
  END IF;

  v_session_token := NULLIF(btrim(p_new_session_token), '');
  IF v_session_token IS NULL THEN
    RAISE EXCEPTION 'active_session_token must be non-null and non-empty' USING ERRCODE = 'P0400';
  END IF;

  IF p_paper_identifier ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
    SELECT tp.id, tp.duration_minutes, tp.total_marks
    INTO v_paper
    FROM public.test_papers tp
    WHERE tp.id = p_paper_identifier::uuid
      AND tp.is_published = true
      AND tp.is_student_visible = true
    LIMIT 1;
    v_paper_found := FOUND;
  END IF;

  IF NOT v_paper_found THEN
    SELECT tp.id, tp.duration_minutes, tp.total_marks
    INTO v_paper
    FROM public.exams e
    JOIN public.test_papers tp ON tp.exam_id = e.id
    WHERE e.slug = btrim(p_paper_identifier)
      AND tp.is_published = true
      AND tp.is_student_visible = true
    ORDER BY tp.created_at DESC
    LIMIT 1;
    v_paper_found := FOUND;
  END IF;

  IF NOT v_paper_found THEN
    RAISE EXCEPTION 'Published paper "%" not found', p_paper_identifier USING ERRCODE = 'P0404';
  END IF;

  PERFORM pg_advisory_xact_lock(
    hashtextextended(p_user_id::text || ':' || v_paper.id::text, 0)
  );

  SELECT ua.*
  INTO v_existing
  FROM public.user_attempts ua
  WHERE ua.user_id = p_user_id
    AND ua.paper_id = v_paper.id
    AND ua.status IN ('CREATED', 'IN_PROGRESS')
  ORDER BY ua.created_at DESC
  LIMIT 1
  FOR UPDATE;

  v_db_now := clock_timestamp();

  IF FOUND THEN
    IF v_existing.status = 'CREATED' THEN
      v_expires_at := v_db_now + make_interval(mins => GREATEST(v_paper.duration_minutes, 1));
      SELECT * INTO v_pres
      FROM public.build_attempt_question_presentation_snapshot(v_paper.id);

      UPDATE public.user_attempts
      SET
        status = 'IN_PROGRESS',
        started_at = v_db_now,
        expires_at = v_expires_at,
        active_session_token = v_session_token,
        question_order = COALESCE(question_order, v_pres.question_order),
        question_option_orders = COALESCE(question_option_orders, v_pres.question_option_orders)
      WHERE id = v_existing.id
      RETURNING * INTO v_existing;
    END IF;

    RETURN QUERY SELECT
      v_existing.id,
      v_existing.paper_id,
      v_existing.status,
      v_existing.started_at,
      v_existing.expires_at,
      v_paper.duration_minutes,
      v_existing.active_session_token,
      v_existing.responses,
      v_existing.palette_status,
      v_existing.last_sync_version,
      true;
    RETURN;
  END IF;

  v_expires_at := v_db_now + make_interval(mins => GREATEST(v_paper.duration_minutes, 1));
  SELECT * INTO v_pres
  FROM public.build_attempt_question_presentation_snapshot(v_paper.id);

  INSERT INTO public.user_attempts (
    id,
    user_id,
    paper_id,
    status,
    started_at,
    expires_at,
    active_session_token,
    responses,
    palette_status,
    question_order,
    question_option_orders,
    last_sync_version,
    score,
    max_score,
    is_submitted,
    created_at
  )
  VALUES (
    COALESCE(p_new_attempt_id, gen_random_uuid()),
    p_user_id,
    v_paper.id,
    'IN_PROGRESS',
    v_db_now,
    v_expires_at,
    v_session_token,
    '{}'::jsonb,
    '{}'::jsonb,
    v_pres.question_order,
    v_pres.question_option_orders,
    0,
    0,
    v_paper.total_marks,
    false,
    v_db_now
  )
  RETURNING * INTO v_existing;

  RETURN QUERY SELECT
    v_existing.id,
    v_existing.paper_id,
    v_existing.status,
    v_existing.started_at,
    v_existing.expires_at,
    v_paper.duration_minutes,
    v_existing.active_session_token,
    v_existing.responses,
    v_existing.palette_status,
    v_existing.last_sync_version,
    false;
END;
$$;

-- Update finalize_attempt_submission_and_evaluation_tx to populate question_version_id on items
CREATE OR REPLACE FUNCTION public.finalize_attempt_submission_and_evaluation_tx(
  p_attempt_id UUID,
  p_actor_user_id UUID,
  p_session_token TEXT,
  p_idempotency_key TEXT,
  p_request_hash TEXT,
  p_submission_reason TEXT,
  p_responses JSONB,
  p_palette_status JSONB,
  p_total_score NUMERIC,
  p_raw_score NUMERIC,
  p_max_score NUMERIC,
  p_percentage NUMERIC,
  p_accuracy NUMERIC,
  p_correct_count INT,
  p_incorrect_count INT,
  p_unanswered_count INT,
  p_section_breakdown JSONB,
  p_evaluation_items JSONB
)
RETURNS TABLE (
  outcome TEXT,
  evaluation_id UUID,
  attempt_id UUID,
  status TEXT,
  started_at TIMESTAMPTZ,
  expires_at TIMESTAMPTZ,
  submitted_at TIMESTAMPTZ,
  evaluated_at TIMESTAMPTZ,
  submission_reason TEXT,
  score NUMERIC,
  max_score NUMERIC
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_db_now TIMESTAMPTZ;
  v_attempt public.user_attempts%ROWTYPE;
  v_caller_token TEXT := NULLIF(btrim(p_session_token), '');
  v_eval_id UUID;
  v_effective_responses JSONB;
  v_effective_palette JSONB;
  v_eval_at TIMESTAMPTZ;
BEGIN
  IF NULLIF(btrim(p_idempotency_key), '') IS NULL OR NULLIF(btrim(p_request_hash), '') IS NULL THEN
    RAISE EXCEPTION 'idempotency_key and request_hash are required' USING ERRCODE = 'P0400';
  END IF;

  IF p_submission_reason IS NULL OR p_submission_reason NOT IN ('USER_SUBMITTED', 'TIME_EXPIRED') THEN
    RAISE EXCEPTION 'Invalid submission_reason: %', p_submission_reason USING ERRCODE = 'P0400';
  END IF;

  SELECT * INTO v_attempt
  FROM public.user_attempts
  WHERE id = p_attempt_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Attempt % not found', p_attempt_id USING ERRCODE = 'P0404';
  END IF;

  v_db_now := clock_timestamp();

  IF v_attempt.user_id IS NULL OR v_attempt.user_id IS DISTINCT FROM p_actor_user_id THEN
    RAISE EXCEPTION 'Attempt ownership verification failed' USING ERRCODE = 'P0403';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.user_attempts ua
    WHERE ua.user_id = p_actor_user_id
      AND ua.submit_idempotency_key = p_idempotency_key
      AND ua.id <> p_attempt_id
  ) THEN
    RAISE EXCEPTION 'Idempotency key already used on a different attempt' USING ERRCODE = 'P0409';
  END IF;

  IF v_attempt.status = 'EVALUATED' THEN
    IF v_attempt.submit_idempotency_key IS DISTINCT FROM p_idempotency_key THEN
      RAISE EXCEPTION 'Attempt already submitted and evaluated' USING ERRCODE = 'P0409';
    END IF;
    IF v_attempt.submit_request_hash IS DISTINCT FROM p_request_hash THEN
      RAISE EXCEPTION 'Idempotency key reused with a different payload' USING ERRCODE = 'P0409';
    END IF;

    SELECT ae.id INTO v_eval_id
    FROM public.attempt_evaluations ae
    WHERE ae.attempt_id = p_attempt_id AND ae.is_current = true
    LIMIT 1;

    RETURN QUERY SELECT
      'REPLAY_EVALUATED'::text,
      v_eval_id,
      v_attempt.id,
      v_attempt.status,
      v_attempt.started_at,
      v_attempt.expires_at,
      v_attempt.submitted_at,
      v_attempt.evaluated_at,
      v_attempt.submission_reason,
      v_attempt.score,
      v_attempt.max_score;
    RETURN;
  END IF;

  IF v_attempt.status = 'IN_PROGRESS' THEN
    IF v_attempt.expires_at IS NULL THEN
      RAISE EXCEPTION 'Attempt expires_at is missing' USING ERRCODE = 'P0422';
    END IF;

    IF p_submission_reason = 'USER_SUBMITTED' THEN
      IF NOT (v_db_now < v_attempt.expires_at) THEN
        RAISE EXCEPTION 'Manual submission rejected at or after authoritative database deadline'
          USING ERRCODE = 'P0422';
      END IF;

      IF NULLIF(btrim(v_attempt.active_session_token), '') IS NULL THEN
        RAISE EXCEPTION 'Attempt has no active session token' USING ERRCODE = 'P0409';
      END IF;

      IF v_caller_token IS NULL OR v_attempt.active_session_token IS DISTINCT FROM v_caller_token THEN
        RAISE EXCEPTION 'Session token mismatch' USING ERRCODE = 'P0409';
      END IF;

      v_effective_responses := COALESCE(p_responses, '{}'::jsonb);
      v_effective_palette := COALESCE(p_palette_status, '{}'::jsonb);
    ELSE
      IF NOT (v_db_now >= v_attempt.expires_at) THEN
        RAISE EXCEPTION 'Expiry submission rejected before authoritative database deadline'
          USING ERRCODE = 'P0422';
      END IF;

      v_effective_responses := COALESCE(v_attempt.responses, '{}'::jsonb);
      v_effective_palette := COALESCE(v_attempt.palette_status, '{}'::jsonb);
    END IF;

    UPDATE public.user_attempts
    SET
      status = 'SUBMITTED',
      submitted_at = v_db_now,
      submission_reason = p_submission_reason,
      submit_idempotency_key = p_idempotency_key,
      submit_request_hash = p_request_hash,
      responses = v_effective_responses,
      palette_status = v_effective_palette,
      is_submitted = true,
      completed_at = v_db_now
    WHERE id = p_attempt_id
    RETURNING * INTO v_attempt;
  ELSIF v_attempt.status = 'SUBMITTED' THEN
    IF v_attempt.submit_idempotency_key IS NOT NULL
       AND v_attempt.submit_idempotency_key IS DISTINCT FROM p_idempotency_key THEN
      RAISE EXCEPTION 'Attempt already submitted with different idempotency key'
        USING ERRCODE = 'P0409';
    END IF;
    IF v_attempt.submit_request_hash IS NOT NULL
       AND v_attempt.submit_request_hash IS DISTINCT FROM p_request_hash THEN
      RAISE EXCEPTION 'Idempotency key reused with a different payload'
        USING ERRCODE = 'P0409';
    END IF;
  ELSE
    RAISE EXCEPTION 'Cannot submit attempt from status %', v_attempt.status
      USING ERRCODE = 'P0422';
  END IF;

  v_eval_at := GREATEST(clock_timestamp(), v_attempt.submitted_at);

  INSERT INTO public.attempt_evaluations (
    attempt_id,
    evaluation_revision,
    is_current,
    evaluation_reason,
    scoring_algorithm_version,
    total_score,
    raw_score,
    max_score,
    percentage,
    accuracy,
    correct_count,
    incorrect_count,
    unanswered_count,
    section_breakdown,
    triggered_by,
    evaluated_at
  )
  VALUES (
    p_attempt_id,
    1,
    true,
    'INITIAL_SUBMISSION',
    'assessment-v1',
    p_total_score,
    p_raw_score,
    p_max_score,
    p_percentage,
    p_accuracy,
    p_correct_count,
    p_incorrect_count,
    p_unanswered_count,
    COALESCE(p_section_breakdown, '[]'::jsonb),
    p_actor_user_id,
    v_eval_at
  )
  RETURNING id INTO v_eval_id;

  INSERT INTO public.attempt_evaluation_items (
    evaluation_id,
    question_id,
    question_version_id,
    answer_key_id,
    answer_key_revision,
    selected_option,
    status,
    is_correct,
    marks_awarded,
    max_marks
  )
  SELECT
    v_eval_id,
    x.question_id,
    tpq.question_version_id,
    x.answer_key_id,
    x.answer_key_revision,
    x.selected_option,
    x.status,
    x.is_correct,
    x.marks_awarded,
    x.max_marks
  FROM jsonb_to_recordset(COALESCE(p_evaluation_items, '[]'::jsonb)) AS x(
    question_id UUID,
    answer_key_id UUID,
    answer_key_revision INT,
    selected_option VARCHAR(10),
    status TEXT,
    is_correct BOOLEAN,
    marks_awarded NUMERIC,
    max_marks NUMERIC
  )
  LEFT JOIN public.test_paper_questions tpq
    ON tpq.paper_id = v_attempt.paper_id
   AND tpq.question_id = x.question_id;

  UPDATE public.user_attempts
  SET
    status = 'EVALUATED',
    score = p_total_score,
    max_score = p_max_score,
    evaluated_at = v_eval_at
  WHERE id = p_attempt_id
  RETURNING * INTO v_attempt;

  RETURN QUERY SELECT
    'EVALUATED'::text,
    v_eval_id,
    v_attempt.id,
    v_attempt.status,
    v_attempt.started_at,
    v_attempt.expires_at,
    v_attempt.submitted_at,
    v_attempt.evaluated_at,
    v_attempt.submission_reason,
    v_attempt.score,
    v_attempt.max_score;
END;
$$;

-- ============================================================================
-- 8. Admin Mock Generation & Lifecycle RPCs (service_role only)
-- ============================================================================
CREATE OR REPLACE FUNCTION public.admin_upsert_mock_blueprint_tx(
  p_actor_user_id UUID,
  p_actor_role TEXT,
  p_blueprint_id UUID,
  p_exam_id UUID,
  p_target_class INT,
  p_title TEXT,
  p_description TEXT,
  p_status TEXT,
  p_total_questions INT,
  p_total_marks NUMERIC,
  p_duration_minutes INT,
  p_marks_per_question NUMERIC,
  p_negative_marks_per_question NUMERIC,
  p_negative_marking_enabled BOOLEAN,
  p_language_code TEXT,
  p_shuffle_questions BOOLEAN,
  p_shuffle_options BOOLEAN,
  p_recent_exclusion_limit INT,
  p_strict_recency_exclusion BOOLEAN,
  p_allow_cross_pool_override BOOLEAN,
  p_sections_config_json JSONB,
  p_topic_distribution_json JSONB,
  p_difficulty_distribution_json JSONB
)
RETURNS public.mock_test_blueprints
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
  v_now TIMESTAMPTZ := clock_timestamp();
  v_blueprint public.mock_test_blueprints%ROWTYPE;
BEGIN
  IF p_actor_user_id IS NULL OR p_actor_role NOT IN ('admin', 'content_manager') THEN
    RAISE EXCEPTION 'Unauthorized actor role % for mock blueprint operation', p_actor_role
      USING ERRCODE = '42501';
  END IF;

  IF p_blueprint_id IS NULL THEN
    INSERT INTO public.mock_test_blueprints (
      exam_id,
      target_class,
      blueprint_version,
      title,
      description,
      status,
      total_questions,
      total_marks,
      duration_minutes,
      marks_per_question,
      negative_marks_per_question,
      negative_marking_enabled,
      language_code,
      shuffle_questions,
      shuffle_options,
      recent_exclusion_limit,
      strict_recency_exclusion,
      allow_cross_pool_override,
      sections_config_json,
      topic_distribution_json,
      difficulty_distribution_json,
      created_by,
      updated_by,
      created_at,
      updated_at
    )
    VALUES (
      p_exam_id,
      p_target_class,
      1,
      btrim(p_title),
      NULLIF(btrim(COALESCE(p_description, '')), ''),
      COALESCE(NULLIF(btrim(p_status), ''), 'active'),
      p_total_questions,
      p_total_marks,
      p_duration_minutes,
      p_marks_per_question,
      COALESCE(p_negative_marks_per_question, 0),
      COALESCE(p_negative_marking_enabled, false),
      COALESCE(NULLIF(btrim(p_language_code), ''), 'en'),
      COALESCE(p_shuffle_questions, true),
      COALESCE(p_shuffle_options, true),
      COALESCE(p_recent_exclusion_limit, 3),
      COALESCE(p_strict_recency_exclusion, false),
      COALESCE(p_allow_cross_pool_override, false),
      COALESCE(p_sections_config_json, '[]'::jsonb),
      COALESCE(p_topic_distribution_json, '[]'::jsonb),
      p_difficulty_distribution_json,
      p_actor_user_id,
      p_actor_user_id,
      v_now,
      v_now
    )
    RETURNING * INTO v_blueprint;

    INSERT INTO public.admin_audit_logs (
      actor_user_id, actor_role, action, target_type, target_id, metadata_json, created_at
    ) VALUES (
      p_actor_user_id,
      p_actor_role,
      'MOCK_BLUEPRINT_CREATED',
      'mock_test_blueprint',
      v_blueprint.id::text,
      jsonb_build_object(
        'examId', v_blueprint.exam_id,
        'targetClass', v_blueprint.target_class,
        'blueprintVersion', v_blueprint.blueprint_version,
        'totalQuestions', v_blueprint.total_questions
      ),
      v_now
    );

    RETURN v_blueprint;
  END IF;

  SELECT * INTO v_blueprint
  FROM public.mock_test_blueprints
  WHERE id = p_blueprint_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Mock blueprint % not found', p_blueprint_id USING ERRCODE = 'P0404';
  END IF;

  UPDATE public.mock_test_blueprints
  SET
    exam_id = p_exam_id,
    target_class = p_target_class,
    blueprint_version = blueprint_version + 1,
    title = btrim(p_title),
    description = NULLIF(btrim(COALESCE(p_description, '')), ''),
    status = COALESCE(NULLIF(btrim(p_status), ''), status),
    total_questions = p_total_questions,
    total_marks = p_total_marks,
    duration_minutes = p_duration_minutes,
    marks_per_question = p_marks_per_question,
    negative_marks_per_question = COALESCE(p_negative_marks_per_question, 0),
    negative_marking_enabled = COALESCE(p_negative_marking_enabled, false),
    language_code = COALESCE(NULLIF(btrim(p_language_code), ''), 'en'),
    shuffle_questions = COALESCE(p_shuffle_questions, true),
    shuffle_options = COALESCE(p_shuffle_options, true),
    recent_exclusion_limit = COALESCE(p_recent_exclusion_limit, 3),
    strict_recency_exclusion = COALESCE(p_strict_recency_exclusion, false),
    allow_cross_pool_override = COALESCE(p_allow_cross_pool_override, false),
    sections_config_json = COALESCE(p_sections_config_json, '[]'::jsonb),
    topic_distribution_json = COALESCE(p_topic_distribution_json, '[]'::jsonb),
    difficulty_distribution_json = p_difficulty_distribution_json,
    updated_by = p_actor_user_id,
    updated_at = v_now
  WHERE id = p_blueprint_id
  RETURNING * INTO v_blueprint;

  INSERT INTO public.admin_audit_logs (
    actor_user_id, actor_role, action, target_type, target_id, metadata_json, created_at
  ) VALUES (
    p_actor_user_id,
    p_actor_role,
    'MOCK_BLUEPRINT_UPDATED',
    'mock_test_blueprint',
    v_blueprint.id::text,
    jsonb_build_object(
      'blueprintVersion', v_blueprint.blueprint_version,
      'totalQuestions', v_blueprint.total_questions,
      'status', v_blueprint.status
    ),
    v_now
  );

  RETURN v_blueprint;
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_create_generated_mock_tx(
  p_actor_user_id UUID,
  p_actor_role TEXT,
  p_blueprint_id UUID,
  p_title TEXT,
  p_year INT,
  p_random_seed TEXT,
  p_selected_items_json JSONB,
  p_excluded_recent_question_ids UUID[],
  p_selection_metadata_json JSONB
)
RETURNS JSONB
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
  v_now TIMESTAMPTZ := clock_timestamp();
  v_bp public.mock_test_blueprints%ROWTYPE;
  v_paper public.test_papers%ROWTYPE;
  v_run public.generated_paper_runs%ROWTYPE;
  v_selected_count INT;
  v_distinct_q_count INT;
  v_ineligible_count INT;
  v_sections TEXT[];
  v_item JSONB;
BEGIN
  IF p_actor_user_id IS NULL OR p_actor_role NOT IN ('admin', 'content_manager') THEN
    RAISE EXCEPTION 'Unauthorized actor role % for mock generation', p_actor_role
      USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_bp
  FROM public.mock_test_blueprints
  WHERE id = p_blueprint_id
  FOR SHARE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Mock blueprint % not found', p_blueprint_id USING ERRCODE = 'P0404';
  END IF;

  IF v_bp.status <> 'active' THEN
    RAISE EXCEPTION 'Archived blueprint % cannot generate new mock tests', p_blueprint_id
      USING ERRCODE = '22023';
  END IF;

  IF p_selected_items_json IS NULL OR jsonb_typeof(p_selected_items_json) <> 'array' THEN
    RAISE EXCEPTION 'p_selected_items_json must be a JSON array' USING ERRCODE = '22023';
  END IF;

  SELECT COUNT(*), COUNT(DISTINCT x.question_id)
  INTO v_selected_count, v_distinct_q_count
  FROM jsonb_to_recordset(p_selected_items_json) AS x(question_id UUID);

  IF v_selected_count <> v_bp.total_questions THEN
    RAISE EXCEPTION 'Selected question count (%) must equal blueprint total_questions (%)',
      v_selected_count, v_bp.total_questions USING ERRCODE = '22023';
  END IF;

  IF v_distinct_q_count <> v_selected_count THEN
    RAISE EXCEPTION 'Duplicate logical question_id detected in mock selection' USING ERRCODE = '23505';
  END IF;

  -- Authoritative DB verification: every selected question_version MUST be published,
  -- mock-eligible, match pool unless cross-pool override is enabled, and have an approved current key.
  SELECT COUNT(*) INTO v_ineligible_count
  FROM jsonb_to_recordset(p_selected_items_json) AS x(
    question_id UUID,
    question_version_id UUID
  )
  LEFT JOIN public.question_versions qv
    ON qv.id = x.question_version_id
   AND qv.question_id = x.question_id
  LEFT JOIN public.question_answer_keys qak
    ON qak.question_version_id = qv.id
   AND qak.question_id = qv.question_id
   AND qak.is_current = true
  WHERE qv.id IS NULL
     OR qv.lifecycle_status <> 'published'
     OR qv.is_mock_eligible <> true
     OR qak.id IS NULL
     OR (
       v_bp.allow_cross_pool_override = false
       AND (qv.exam_id IS DISTINCT FROM v_bp.exam_id OR qv.target_class IS DISTINCT FROM v_bp.target_class)
     );

  IF v_ineligible_count > 0 THEN
    RAISE EXCEPTION '% selected question version(s) failed published/key/pool eligibility checks', v_ineligible_count
      USING ERRCODE = '22023';
  END IF;

  SELECT ARRAY_AGG(DISTINCT x.section_name ORDER BY x.section_name)
  INTO v_sections
  FROM jsonb_to_recordset(p_selected_items_json) AS x(section_name TEXT)
  WHERE NULLIF(btrim(x.section_name), '') IS NOT NULL;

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
    language_code,
    official_source,
    provenance_notes,
    origin_provenance_type,
    lifecycle_status,
    prepared_by,
    blueprint_id,
    blueprint_version,
    shuffle_questions,
    shuffle_options,
    negative_marking_enabled,
    is_student_visible,
    created_at,
    updated_at
  )
  VALUES (
    v_bp.exam_id,
    btrim(p_title),
    p_year,
    v_bp.target_class,
    v_bp.duration_minutes,
    v_bp.total_marks,
    COALESCE(v_sections, '{}'::text[]),
    false,
    'GENERATED_MOCK',
    v_bp.language_code,
    'Blueprint Mock Generator',
    v_bp.description,
    'ADMIN_CURATED',
    'draft',
    p_actor_user_id,
    v_bp.id,
    v_bp.blueprint_version,
    v_bp.shuffle_questions,
    v_bp.shuffle_options,
    v_bp.negative_marking_enabled,
    true,
    v_now,
    v_now
  )
  RETURNING * INTO v_paper;

  INSERT INTO public.test_paper_questions (
    paper_id,
    question_id,
    question_version_id,
    question_number,
    section_id,
    section_name,
    subject_id,
    topic_label,
    difficulty,
    marks,
    negative_marks,
    created_at
  )
  SELECT
    v_paper.id,
    x.question_id,
    x.question_version_id,
    x.question_number,
    x.section_id,
    x.section_name,
    x.subject_id,
    NULLIF(btrim(COALESCE(x.topic_label, '')), ''),
    x.difficulty,
    x.marks,
    x.negative_marks,
    v_now
  FROM jsonb_to_recordset(p_selected_items_json) AS x(
    question_id UUID,
    question_version_id UUID,
    question_number INT,
    section_id UUID,
    section_name TEXT,
    subject_id UUID,
    topic_label TEXT,
    difficulty TEXT,
    marks NUMERIC,
    negative_marks NUMERIC
  );

  INSERT INTO public.generated_paper_runs (
    blueprint_id,
    blueprint_version,
    paper_id,
    exam_id,
    target_class,
    status,
    requested_question_count,
    selected_question_count,
    random_seed,
    blueprint_snapshot_json,
    shortfall_diagnostics_json,
    excluded_recent_question_ids,
    selection_metadata_json,
    generated_by,
    created_at
  )
  VALUES (
    v_bp.id,
    v_bp.blueprint_version,
    v_paper.id,
    v_bp.exam_id,
    v_bp.target_class,
    'SUCCEEDED',
    v_bp.total_questions,
    v_selected_count,
    btrim(p_random_seed),
    jsonb_build_object(
      'blueprintId', v_bp.id,
      'blueprintVersion', v_bp.blueprint_version,
      'title', v_bp.title,
      'totalQuestions', v_bp.total_questions,
      'totalMarks', v_bp.total_marks,
      'durationMinutes', v_bp.duration_minutes,
      'negativeMarkingEnabled', v_bp.negative_marking_enabled,
      'shuffleQuestions', v_bp.shuffle_questions,
      'shuffleOptions', v_bp.shuffle_options,
      'sectionsConfig', v_bp.sections_config_json,
      'difficultyDistribution', v_bp.difficulty_distribution_json
    ),
    NULL,
    COALESCE(p_excluded_recent_question_ids, '{}'::UUID[]),
    COALESCE(p_selection_metadata_json, '{}'::jsonb),
    p_actor_user_id,
    v_now
  )
  RETURNING * INTO v_run;

  INSERT INTO public.admin_audit_logs (
    actor_user_id, actor_role, action, target_type, target_id, metadata_json, created_at
  ) VALUES (
    p_actor_user_id,
    p_actor_role,
    'GENERATED_MOCK_CREATED',
    'test_paper',
    v_paper.id::text,
    jsonb_build_object(
      'runId', v_run.id,
      'blueprintId', v_bp.id,
      'blueprintVersion', v_bp.blueprint_version,
      'selectedQuestionCount', v_selected_count
    ),
    v_now
  );

  RETURN jsonb_build_object(
    'paper', to_jsonb(v_paper),
    'run', to_jsonb(v_run)
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_record_mock_shortfall_run_tx(
  p_actor_user_id UUID,
  p_actor_role TEXT,
  p_blueprint_id UUID,
  p_random_seed TEXT,
  p_selected_count INT,
  p_shortfall_diagnostics_json JSONB,
  p_excluded_recent_question_ids UUID[]
)
RETURNS public.generated_paper_runs
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
  v_now TIMESTAMPTZ := clock_timestamp();
  v_bp public.mock_test_blueprints%ROWTYPE;
  v_run public.generated_paper_runs%ROWTYPE;
BEGIN
  IF p_actor_user_id IS NULL OR p_actor_role NOT IN ('admin', 'content_manager') THEN
    RAISE EXCEPTION 'Unauthorized actor role % for mock shortfall log', p_actor_role
      USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_bp FROM public.mock_test_blueprints WHERE id = p_blueprint_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Mock blueprint % not found', p_blueprint_id USING ERRCODE = 'P0404';
  END IF;

  INSERT INTO public.generated_paper_runs (
    blueprint_id,
    blueprint_version,
    paper_id,
    exam_id,
    target_class,
    status,
    requested_question_count,
    selected_question_count,
    random_seed,
    blueprint_snapshot_json,
    shortfall_diagnostics_json,
    excluded_recent_question_ids,
    selection_metadata_json,
    generated_by,
    created_at
  )
  VALUES (
    v_bp.id,
    v_bp.blueprint_version,
    NULL,
    v_bp.exam_id,
    v_bp.target_class,
    'FAILED_SHORTFALL',
    v_bp.total_questions,
    p_selected_count,
    btrim(p_random_seed),
    jsonb_build_object(
      'blueprintId', v_bp.id,
      'blueprintVersion', v_bp.blueprint_version,
      'title', v_bp.title,
      'totalQuestions', v_bp.total_questions,
      'sectionsConfig', v_bp.sections_config_json,
      'difficultyDistribution', v_bp.difficulty_distribution_json
    ),
    p_shortfall_diagnostics_json,
    COALESCE(p_excluded_recent_question_ids, '{}'::UUID[]),
    '{}'::jsonb,
    p_actor_user_id,
    v_now
  )
  RETURNING * INTO v_run;

  INSERT INTO public.admin_audit_logs (
    actor_user_id, actor_role, action, target_type, target_id, metadata_json, created_at
  ) VALUES (
    p_actor_user_id,
    p_actor_role,
    'GENERATED_MOCK_SHORTFALL',
    'mock_test_blueprint',
    v_bp.id::text,
    jsonb_build_object(
      'runId', v_run.id,
      'requestedQuestionCount', v_bp.total_questions,
      'selectedQuestionCount', p_selected_count
    ),
    v_now
  );

  RETURN v_run;
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_transition_generated_mock_lifecycle_tx(
  p_actor_user_id UUID,
  p_actor_role TEXT,
  p_paper_id UUID,
  p_expected_status TEXT,
  p_action TEXT,
  p_review_notes TEXT DEFAULT NULL
)
RETURNS public.test_papers
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
  v_now TIMESTAMPTZ := clock_timestamp();
  v_curr public.test_papers%ROWTYPE;
  v_next_status TEXT;
  v_q_count INT;
  v_pinned RECORD;
  v_pinned_qv public.question_versions%ROWTYPE;
  v_valid_key_count INT;
  v_next public.test_papers%ROWTYPE;
BEGIN
  IF p_actor_user_id IS NULL THEN
    RAISE EXCEPTION 'Authenticated actorUserId is required' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_curr
  FROM public.test_papers
  WHERE id = p_paper_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Paper % not found', p_paper_id USING ERRCODE = 'P0404';
  END IF;

  IF v_curr.paper_origin <> 'GENERATED_MOCK' THEN
    RAISE EXCEPTION 'Paper % is % and cannot transition through generated mock workflows', p_paper_id, v_curr.paper_origin
      USING ERRCODE = '22023';
  END IF;

  IF v_curr.lifecycle_status IS DISTINCT FROM p_expected_status THEN
    RAISE EXCEPTION 'Generated mock % changed concurrently (expected %, actual %)',
      p_paper_id, p_expected_status, v_curr.lifecycle_status USING ERRCODE = '40001';
  END IF;

  IF p_action = 'submit_for_review' THEN
    IF p_actor_role NOT IN ('admin', 'content_manager') THEN
      RAISE EXCEPTION 'Role % cannot submit generated mock for review', p_actor_role USING ERRCODE = '42501';
    END IF;
    v_next_status := 'in_review';
  ELSIF p_action = 'approve' THEN
    IF p_actor_role NOT IN ('admin', 'reviewer') THEN
      RAISE EXCEPTION 'Role % cannot approve generated mock', p_actor_role USING ERRCODE = '42501';
    END IF;
    IF v_curr.prepared_by = p_actor_user_id THEN
      RAISE EXCEPTION 'Four-eyes violation: preparer cannot approve own generated mock' USING ERRCODE = '22023';
    END IF;
    v_next_status := 'approved';
  ELSIF p_action = 'reject' THEN
    IF p_actor_role NOT IN ('admin', 'reviewer') THEN
      RAISE EXCEPTION 'Role % cannot reject generated mock', p_actor_role USING ERRCODE = '42501';
    END IF;
    IF NULLIF(btrim(COALESCE(p_review_notes, '')), '') IS NULL THEN
      RAISE EXCEPTION 'Rejection notes are required' USING ERRCODE = '22023';
    END IF;
    v_next_status := 'rejected';
  ELSIF p_action = 'return_to_draft' THEN
    IF p_actor_role NOT IN ('admin', 'content_manager') THEN
      RAISE EXCEPTION 'Role % cannot return generated mock to draft', p_actor_role USING ERRCODE = '42501';
    END IF;
    v_next_status := 'draft';
  ELSIF p_action = 'publish' THEN
    IF p_actor_role NOT IN ('admin', 'reviewer') THEN
      RAISE EXCEPTION 'Role % cannot publish generated mock', p_actor_role USING ERRCODE = '42501';
    END IF;
    v_next_status := 'published';
  ELSIF p_action = 'archive' THEN
    IF p_actor_role <> 'admin' THEN
      RAISE EXCEPTION 'Only admin can archive generated mock' USING ERRCODE = '42501';
    END IF;
    v_next_status := 'archived';
  ELSE
    RAISE EXCEPTION 'Unsupported generated mock lifecycle action: %', p_action USING ERRCODE = '22023';
  END IF;

  IF v_next_status IN ('approved', 'published') THEN
    SELECT COUNT(*)::INT INTO v_q_count
    FROM public.test_paper_questions tpq
    WHERE tpq.paper_id = p_paper_id;

    IF v_q_count <= 0 THEN
      RAISE EXCEPTION 'Cannot approve or publish generated mock % with zero questions', p_paper_id
        USING ERRCODE = '22023';
    END IF;

    -- Canonical lock-order invariant matching Migration 012:
    --   public.test_papers (FOR UPDATE)
    --   -> public.test_paper_questions (ORDER BY question_id ASC)
    --   -> public.questions (ORDER BY id ASC)
    --   -> public.question_versions (ORDER BY id ASC)
    --   -> public.question_answer_keys (ORDER BY id ASC)
    -- Acquire FOR SHARE on the pinned questions, versions, and answer keys before validating
    -- so concurrent question retirement or answer-key supersession serializes cleanly.
    FOR v_pinned IN
      SELECT tpq.id, tpq.question_id, tpq.question_version_id
      FROM public.test_paper_questions tpq
      WHERE tpq.paper_id = p_paper_id
      ORDER BY tpq.question_id ASC, tpq.question_version_id ASC
      FOR SHARE OF tpq
    LOOP
      PERFORM 1
      FROM public.questions q
      WHERE q.id = v_pinned.question_id
      ORDER BY q.id ASC
      FOR SHARE OF q;

      PERFORM 1
      FROM public.question_versions qv
      WHERE qv.question_id = v_pinned.question_id
      ORDER BY qv.id ASC
      FOR SHARE;

      PERFORM 1
      FROM public.question_answer_keys k
      WHERE k.question_id = v_pinned.question_id
      ORDER BY k.id ASC
      FOR SHARE;

      SELECT * INTO v_pinned_qv
      FROM public.question_versions qv
      WHERE qv.id = v_pinned.question_version_id
        AND qv.question_id = v_pinned.question_id;

      IF NOT FOUND
         OR v_pinned_qv.lifecycle_status IS DISTINCT FROM 'published'
         OR v_pinned_qv.is_mock_eligible IS NOT TRUE THEN
        RAISE EXCEPTION 'Generated mock % cannot be %: pinned question % version % is not published and mock-eligible',
          p_paper_id, v_next_status, v_pinned.question_id, v_pinned.question_version_id
          USING ERRCODE = '22023';
      END IF;

      SELECT COUNT(*)::INT INTO v_valid_key_count
      FROM public.question_answer_keys k
      WHERE k.question_id = v_pinned.question_id
        AND k.question_version_id = v_pinned.question_version_id
        AND k.is_current = true
        AND (
          v_pinned_qv.origin_source = 'SEED_IMPORT'
          OR (k.approved_by IS NOT NULL AND k.approved_at IS NOT NULL)
        );

      IF v_valid_key_count <> 1 THEN
        RAISE EXCEPTION 'Generated mock % cannot be %: pinned question % version % lacks an active approved current answer key (found %)',
          p_paper_id, v_next_status, v_pinned.question_id, v_pinned.question_version_id, v_valid_key_count
          USING ERRCODE = '22023';
      END IF;
    END LOOP;
  END IF;

  UPDATE public.test_papers
  SET
    lifecycle_status = v_next_status,
    is_published = (v_next_status = 'published'),
    reviewed_by = CASE WHEN v_next_status IN ('approved', 'rejected') THEN p_actor_user_id ELSE reviewed_by END,
    approved_by = CASE WHEN v_next_status = 'approved' THEN p_actor_user_id ELSE approved_by END,
    published_by = CASE WHEN v_next_status = 'published' THEN p_actor_user_id ELSE published_by END,
    archived_by = CASE WHEN v_next_status = 'archived' THEN p_actor_user_id ELSE archived_by END,
    review_notes = COALESCE(NULLIF(btrim(COALESCE(p_review_notes, '')), ''), review_notes),
    submitted_for_review_at = CASE WHEN v_next_status = 'in_review' THEN v_now ELSE submitted_for_review_at END,
    approved_at = CASE WHEN v_next_status = 'approved' THEN v_now ELSE approved_at END,
    published_at = CASE WHEN v_next_status = 'published' THEN v_now ELSE published_at END,
    archived_at = CASE WHEN v_next_status = 'archived' THEN v_now ELSE archived_at END,
    updated_at = v_now
  WHERE id = p_paper_id
    AND lifecycle_status = p_expected_status
  RETURNING * INTO v_next;

  INSERT INTO public.admin_audit_logs (
    actor_user_id, actor_role, action, target_type, target_id, metadata_json, created_at
  ) VALUES (
    p_actor_user_id,
    p_actor_role,
    'GENERATED_MOCK_LIFECYCLE_' || upper(p_action),
    'test_paper',
    p_paper_id::text,
    jsonb_build_object(
      'fromStatus', v_curr.lifecycle_status,
      'toStatus', v_next.lifecycle_status,
      'isPublished', v_next.is_published
    ),
    v_now
  );

  RETURN v_next;
END;
$$;

REVOKE ALL ON FUNCTION public.admin_upsert_mock_blueprint_tx(
  UUID, TEXT, UUID, UUID, INT, TEXT, TEXT, TEXT, INT, NUMERIC, INT, NUMERIC, NUMERIC, BOOLEAN, TEXT, BOOLEAN, BOOLEAN, INT, BOOLEAN, BOOLEAN, JSONB, JSONB, JSONB
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_upsert_mock_blueprint_tx(
  UUID, TEXT, UUID, UUID, INT, TEXT, TEXT, TEXT, INT, NUMERIC, INT, NUMERIC, NUMERIC, BOOLEAN, TEXT, BOOLEAN, BOOLEAN, INT, BOOLEAN, BOOLEAN, JSONB, JSONB, JSONB
) TO service_role;

REVOKE ALL ON FUNCTION public.admin_create_generated_mock_tx(
  UUID, TEXT, UUID, TEXT, INT, TEXT, JSONB, UUID[], JSONB
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_create_generated_mock_tx(
  UUID, TEXT, UUID, TEXT, INT, TEXT, JSONB, UUID[], JSONB
) TO service_role;

REVOKE ALL ON FUNCTION public.admin_record_mock_shortfall_run_tx(
  UUID, TEXT, UUID, TEXT, INT, JSONB, UUID[]
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_record_mock_shortfall_run_tx(
  UUID, TEXT, UUID, TEXT, INT, JSONB, UUID[]
) TO service_role;

REVOKE ALL ON FUNCTION public.admin_transition_generated_mock_lifecycle_tx(
  UUID, TEXT, UUID, TEXT, TEXT, TEXT
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_transition_generated_mock_lifecycle_tx(
  UUID, TEXT, UUID, TEXT, TEXT, TEXT
) TO service_role;

COMMIT;
