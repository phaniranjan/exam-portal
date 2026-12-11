-- Migration: 002_security_and_evaluation_hardening.sql
-- Description: Expand-and-Contract Phase 1 migration:
--   - Separates protected answer keys into public.question_answer_keys with immutability & four-eyes checks
--   - Hardens historical deletion semantics to ON DELETE RESTRICT (DPDP erasure deferred to Phase 2 SECURITY DEFINER procedure)
--   - Expands public.user_attempts with server-authoritative lifecycle, expiry, sync, and submit idempotency fields
--   - Adds immutable public.attempt_evaluations and public.attempt_evaluation_items with honest legacy backfill
--   - Activates Stage A transitional RLS (blocks anon/cross-user attempt access without breaking Stage A prototype reads)
--
-- Deferred Phase 2-3 Versioning Requirement:
--   When immutable question_versions and test_paper_versions tables are introduced in Phase 2-3,
--   question_versions MUST declare CONSTRAINT uq_question_versions_id_question UNIQUE (id, question_id),
--   and version-pinned references MUST use a composite FOREIGN KEY (question_version_id, question_id)
--   referencing public.question_versions (id, question_id) so a version always belongs to the same question.
--
-- Operational Note:
--   Wrapped for atomic Small-MVP rollout with bounded lock_timeout/statement_timeout.
--   For high-volume production tables, create indexes CONCURRENTLY outside transactions, add CHECK
--   constraints as NOT VALID before validating separately, and run backfills in keyset-paginated batches.

BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

-- ============================================================================
-- 1. Replace cascading historical deletes with ON DELETE RESTRICT
--    DPDP child privacy erasure will be implemented separately in Phase 2+
--    as a restricted SECURITY DEFINER procedure (never via caller-settable GUCs).
-- ============================================================================

ALTER TABLE public.test_papers
  DROP CONSTRAINT IF EXISTS test_papers_exam_id_fkey,
  ADD CONSTRAINT test_papers_exam_id_fkey
    FOREIGN KEY (exam_id) REFERENCES public.exams(id) ON DELETE RESTRICT;

ALTER TABLE public.passages
  DROP CONSTRAINT IF EXISTS passages_paper_id_fkey,
  ADD CONSTRAINT passages_paper_id_fkey
    FOREIGN KEY (paper_id) REFERENCES public.test_papers(id) ON DELETE RESTRICT;

ALTER TABLE public.questions
  DROP CONSTRAINT IF EXISTS questions_paper_id_fkey,
  ADD CONSTRAINT questions_paper_id_fkey
    FOREIGN KEY (paper_id) REFERENCES public.test_papers(id) ON DELETE RESTRICT;

ALTER TABLE public.user_attempts
  DROP CONSTRAINT IF EXISTS user_attempts_paper_id_fkey,
  ADD CONSTRAINT user_attempts_paper_id_fkey
    FOREIGN KEY (paper_id) REFERENCES public.test_papers(id) ON DELETE RESTRICT;

-- ============================================================================
-- 2. Protected public.question_answer_keys + Immutability & Supersession Guards
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.question_answer_keys (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  question_id UUID NOT NULL REFERENCES public.questions(id) ON DELETE RESTRICT,
  revision_number INT NOT NULL DEFAULT 1 CHECK (revision_number >= 1),
  is_current BOOLEAN NOT NULL DEFAULT true,
  correct_option VARCHAR(10) NOT NULL CHECK (btrim(correct_option) <> ''),
  marks NUMERIC NOT NULL DEFAULT 1 CHECK (marks >= 0),
  negative_marks NUMERIC NOT NULL DEFAULT 0 CHECK (negative_marks >= 0),
  explanation TEXT,
  prepared_by UUID NULL,
  approved_by UUID NULL,
  approved_at TIMESTAMPTZ NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT uq_question_answer_keys_revision UNIQUE (question_id, revision_number),
  CONSTRAINT chk_question_answer_keys_approval_consistency CHECK (
    (approved_by IS NULL) = (approved_at IS NULL)
    AND (
      approved_by IS NULL
      OR (prepared_by IS NOT NULL AND prepared_by IS DISTINCT FROM approved_by)
    )
    AND (NOT is_current OR approved_by IS NOT NULL OR prepared_by IS NULL)
  )
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_question_answer_keys_current
  ON public.question_answer_keys (question_id)
  WHERE is_current = true;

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

DROP TRIGGER IF EXISTS trg_question_answer_keys_immutable ON public.question_answer_keys;
CREATE TRIGGER trg_question_answer_keys_immutable
  BEFORE UPDATE OR DELETE ON public.question_answer_keys
  FOR EACH ROW
  EXECUTE FUNCTION public.prevent_answer_key_mutation();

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

DROP TRIGGER IF EXISTS trg_question_answer_keys_exactly_one_current ON public.question_answer_keys;
CREATE CONSTRAINT TRIGGER trg_question_answer_keys_exactly_one_current
  AFTER INSERT OR UPDATE OR DELETE ON public.question_answer_keys
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW
  EXECUTE FUNCTION public.ensure_one_current_answer_key();

-- Lock down privileges & RLS immediately before backfill (avoids ALTER TABLE with pending deferred trigger events)
ALTER TABLE public.question_answer_keys ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.question_answer_keys FROM anon, authenticated;

-- Write-freeze assumption for question-to-answer-key backfill:
-- Acquire SHARE ROW EXCLUSIVE lock on public.questions (allows concurrent SELECT reads while blocking
-- concurrent INSERT/UPDATE/DELETE writes during backfill) so no question can be added mid-backfill
-- without receiving its initial current revision in public.question_answer_keys.
LOCK TABLE public.questions IN SHARE ROW EXCLUSIVE MODE;

-- Idempotent backfill of revision 1 from public.questions (system backfill: NULL actor fields)
INSERT INTO public.question_answer_keys (
  question_id,
  revision_number,
  is_current,
  correct_option,
  marks,
  negative_marks,
  explanation,
  created_at
)
SELECT
  q.id,
  1,
  true,
  q.correct_option,
  q.marks,
  q.negative_marks,
  q.explanation,
  q.created_at
FROM public.questions q
ON CONFLICT (question_id, revision_number) DO NOTHING;

-- Enforce that all future committed questions have exactly one current answer key revision.
-- Deferred until COMMIT so multi-statement transactions (INSERT question -> INSERT initial key) succeed atomically,
-- while committing a question without a current key fails at COMMIT.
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

DROP TRIGGER IF EXISTS trg_questions_require_current_answer_key ON public.questions;
CREATE CONSTRAINT TRIGGER trg_questions_require_current_answer_key
  AFTER INSERT OR UPDATE OF id ON public.questions
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW
  EXECUTE FUNCTION public.ensure_question_has_current_answer_key();

CREATE OR REPLACE FUNCTION public.prevent_question_id_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id THEN
    RAISE EXCEPTION 'questions.id is immutable and cannot be changed';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_questions_id_immutable ON public.questions;
CREATE TRIGGER trg_questions_id_immutable
  BEFORE UPDATE ON public.questions
  FOR EACH ROW
  EXECUTE FUNCTION public.prevent_question_id_mutation();

-- ============================================================================
-- 3. Expand public.user_attempts & Backfill Lifecycle State
-- ============================================================================

ALTER TABLE public.user_attempts
  ALTER COLUMN started_at DROP NOT NULL,
  ALTER COLUMN started_at DROP DEFAULT;

ALTER TABLE public.user_attempts
  ADD COLUMN IF NOT EXISTS status TEXT NULL,
  ADD COLUMN IF NOT EXISTS submission_reason TEXT NULL,
  ADD COLUMN IF NOT EXISTS expires_at TIMESTAMPTZ NULL,
  ADD COLUMN IF NOT EXISTS submitted_at TIMESTAMPTZ NULL,
  ADD COLUMN IF NOT EXISTS evaluated_at TIMESTAMPTZ NULL,
  ADD COLUMN IF NOT EXISTS submit_idempotency_key TEXT NULL,
  ADD COLUMN IF NOT EXISTS submit_request_hash TEXT NULL,
  ADD COLUMN IF NOT EXISTS last_sync_version INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS active_session_token TEXT NULL;

-- Backfill existing 001 user_attempts deterministically without placeholder session tokens.
-- Legacy expired unsubmitted rows transition directly to SUBMITTED / TIME_EXPIRED with
-- legacy is_submitted = true and completed_at = expires_at synchronized in this transaction.
DO $$
DECLARE
  v_row RECORD;
  v_started_at TIMESTAMPTZ;
  v_expires_at TIMESTAMPTZ;
  v_submitted_at TIMESTAMPTZ;
BEGIN
  FOR v_row IN
    SELECT
      ua.id,
      ua.started_at,
      ua.completed_at,
      ua.created_at,
      ua.is_submitted,
      COALESCE(tp.duration_minutes, 150) AS paper_duration_minutes
    FROM public.user_attempts ua
    LEFT JOIN public.test_papers tp ON tp.id = ua.paper_id
    WHERE ua.status IS NULL
  LOOP
    v_started_at := COALESCE(v_row.started_at, v_row.created_at, v_row.completed_at, now());
    v_expires_at := v_started_at + make_interval(mins => GREATEST(v_row.paper_duration_minutes, 1));

    IF v_row.is_submitted THEN
      v_submitted_at := GREATEST(COALESCE(v_row.completed_at, v_started_at), v_started_at);

      UPDATE public.user_attempts
      SET
        status = 'EVALUATED',
        submission_reason = 'USER_SUBMITTED',
        started_at = v_started_at,
        expires_at = v_expires_at,
        submitted_at = v_submitted_at,
        evaluated_at = v_submitted_at
      WHERE id = v_row.id;
    ELSIF v_expires_at <= now() THEN
      UPDATE public.user_attempts
      SET
        status = 'SUBMITTED',
        submission_reason = 'TIME_EXPIRED',
        started_at = v_started_at,
        expires_at = v_expires_at,
        submitted_at = v_expires_at,
        evaluated_at = NULL,
        is_submitted = true,
        completed_at = v_expires_at
      WHERE id = v_row.id;
    ELSE
      UPDATE public.user_attempts
      SET
        status = 'IN_PROGRESS',
        submission_reason = NULL,
        started_at = v_started_at,
        expires_at = v_expires_at,
        submitted_at = NULL,
        evaluated_at = NULL
      WHERE id = v_row.id;
    END IF;
  END LOOP;
END $$;

ALTER TABLE public.user_attempts
  ALTER COLUMN status SET DEFAULT 'CREATED',
  ALTER COLUMN status SET NOT NULL;

ALTER TABLE public.user_attempts
  DROP CONSTRAINT IF EXISTS chk_user_attempts_status_enum,
  ADD CONSTRAINT chk_user_attempts_status_enum
    CHECK (status IN ('CREATED', 'IN_PROGRESS', 'SUBMITTED', 'EVALUATED')) NOT VALID;
ALTER TABLE public.user_attempts VALIDATE CONSTRAINT chk_user_attempts_status_enum;

ALTER TABLE public.user_attempts
  DROP CONSTRAINT IF EXISTS chk_user_attempts_submission_reason_enum,
  ADD CONSTRAINT chk_user_attempts_submission_reason_enum
    CHECK (submission_reason IS NULL OR submission_reason IN ('USER_SUBMITTED', 'TIME_EXPIRED')) NOT VALID;
ALTER TABLE public.user_attempts VALIDATE CONSTRAINT chk_user_attempts_submission_reason_enum;

ALTER TABLE public.user_attempts
  DROP CONSTRAINT IF EXISTS chk_user_attempts_lifecycle_state,
  ADD CONSTRAINT chk_user_attempts_lifecycle_state CHECK (
    (
      status = 'CREATED'
      AND started_at IS NULL
      AND expires_at IS NULL
      AND submitted_at IS NULL
      AND evaluated_at IS NULL
      AND submission_reason IS NULL
    ) OR (
      status = 'IN_PROGRESS'
      AND started_at IS NOT NULL
      AND expires_at IS NOT NULL
      AND expires_at > started_at
      AND submitted_at IS NULL
      AND evaluated_at IS NULL
      AND submission_reason IS NULL
    ) OR (
      status = 'SUBMITTED'
      AND started_at IS NOT NULL
      AND expires_at IS NOT NULL
      AND expires_at > started_at
      AND submitted_at IS NOT NULL
      AND submitted_at >= started_at
      AND submission_reason IN ('USER_SUBMITTED', 'TIME_EXPIRED')
      AND evaluated_at IS NULL
    ) OR (
      status = 'EVALUATED'
      AND started_at IS NOT NULL
      AND expires_at IS NOT NULL
      AND expires_at > started_at
      AND submitted_at IS NOT NULL
      AND submitted_at >= started_at
      AND submission_reason IN ('USER_SUBMITTED', 'TIME_EXPIRED')
      AND evaluated_at IS NOT NULL
      AND evaluated_at >= submitted_at
    )
  ) NOT VALID;
ALTER TABLE public.user_attempts VALIDATE CONSTRAINT chk_user_attempts_lifecycle_state;

ALTER TABLE public.user_attempts
  DROP CONSTRAINT IF EXISTS chk_user_attempts_last_sync_version_nonneg,
  ADD CONSTRAINT chk_user_attempts_last_sync_version_nonneg
    CHECK (last_sync_version >= 0) NOT VALID;
ALTER TABLE public.user_attempts VALIDATE CONSTRAINT chk_user_attempts_last_sync_version_nonneg;

ALTER TABLE public.user_attempts
  DROP CONSTRAINT IF EXISTS chk_user_attempts_submit_idem_pair,
  ADD CONSTRAINT chk_user_attempts_submit_idem_pair CHECK (
    (submit_idempotency_key IS NULL) = (submit_request_hash IS NULL)
    AND (
      submit_idempotency_key IS NULL
      OR (btrim(submit_idempotency_key) <> '' AND btrim(submit_request_hash) <> '')
    )
  ) NOT VALID;
ALTER TABLE public.user_attempts VALIDATE CONSTRAINT chk_user_attempts_submit_idem_pair;

ALTER TABLE public.user_attempts
  DROP CONSTRAINT IF EXISTS chk_user_attempts_active_session_nonempty,
  ADD CONSTRAINT chk_user_attempts_active_session_nonempty
    CHECK (active_session_token IS NULL OR btrim(active_session_token) <> '') NOT VALID;
ALTER TABLE public.user_attempts VALIDATE CONSTRAINT chk_user_attempts_active_session_nonempty;

CREATE INDEX IF NOT EXISTS idx_user_attempts_active_expiry
  ON public.user_attempts (status, expires_at)
  WHERE status = 'IN_PROGRESS';

CREATE UNIQUE INDEX IF NOT EXISTS uq_user_attempts_user_submit_key
  ON public.user_attempts (user_id, submit_idempotency_key)
  WHERE user_id IS NOT NULL AND submit_idempotency_key IS NOT NULL;

-- Approved DEC-03: enforce at most one active attempt per authenticated (user_id, paper_id)
CREATE UNIQUE INDEX IF NOT EXISTS uq_user_attempts_active_per_user_paper
  ON public.user_attempts (user_id, paper_id)
  WHERE user_id IS NOT NULL AND status IN ('CREATED', 'IN_PROGRESS');

CREATE OR REPLACE FUNCTION public.guard_user_attempts_lifecycle()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  -- Always immutable across all lifecycle states
  IF NEW.id IS DISTINCT FROM OLD.id
    OR NEW.user_id IS DISTINCT FROM OLD.user_id
    OR NEW.paper_id IS DISTINCT FROM OLD.paper_id
    OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'Attempt identity and ownership columns are immutable';
  END IF;

  -- Once started (beyond CREATED), started_at and expires_at are permanently frozen
  IF OLD.status <> 'CREATED' AND (
    NEW.started_at IS DISTINCT FROM OLD.started_at
    OR NEW.expires_at IS DISTINCT FROM OLD.expires_at
  ) THEN
    RAISE EXCEPTION 'Attempt started_at and expires_at cannot be altered once started';
  END IF;

  -- Monotonic lifecycle transition graph
  IF OLD.status = 'CREATED' AND NEW.status NOT IN ('CREATED', 'IN_PROGRESS') THEN
    RAISE EXCEPTION 'Invalid attempt transition from CREATED to %', NEW.status;
  ELSIF OLD.status = 'IN_PROGRESS' AND NEW.status NOT IN ('IN_PROGRESS', 'SUBMITTED') THEN
    RAISE EXCEPTION 'Invalid attempt transition from IN_PROGRESS to %', NEW.status;
  ELSIF OLD.status = 'SUBMITTED' AND NEW.status NOT IN ('SUBMITTED', 'EVALUATED') THEN
    RAISE EXCEPTION 'Invalid attempt transition from SUBMITTED to %', NEW.status;
  ELSIF OLD.status = 'EVALUATED' AND NEW.status <> 'EVALUATED' THEN
    RAISE EXCEPTION 'Invalid attempt transition from EVALUATED to %', NEW.status;
  END IF;

  -- Score, max_score, and evaluated_at may ONLY change during SUBMITTED -> EVALUATED.
  -- Subsequent re-evaluations append revisions to attempt_evaluations without mutating user_attempts.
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

  -- Legacy completion fields (is_submitted, completed_at) may ONLY change during IN_PROGRESS -> SUBMITTED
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

  -- Once SUBMITTED or EVALUATED, all responses, palette state, sync counters, session tokens,
  -- idempotency keys, and submission timestamps/reasons are permanently immutable.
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

DROP TRIGGER IF EXISTS trg_user_attempts_lifecycle_guard ON public.user_attempts;
CREATE TRIGGER trg_user_attempts_lifecycle_guard
  BEFORE UPDATE ON public.user_attempts
  FOR EACH ROW
  EXECUTE FUNCTION public.guard_user_attempts_lifecycle();

-- ============================================================================
-- 4. Evaluation Revision Tables + Immutability Guards
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.attempt_evaluations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  attempt_id UUID NOT NULL REFERENCES public.user_attempts(id) ON DELETE RESTRICT,
  evaluation_revision INT NOT NULL DEFAULT 1 CHECK (evaluation_revision >= 1),
  is_current BOOLEAN NOT NULL DEFAULT true,
  supersedes_evaluation_id UUID NULL REFERENCES public.attempt_evaluations(id) ON DELETE RESTRICT,
  evaluation_reason TEXT NOT NULL DEFAULT 'INITIAL_SUBMISSION'
    CHECK (evaluation_reason IN ('INITIAL_SUBMISSION', 'ANSWER_KEY_REVISION', 'ADMINISTRATIVE_CORRECTION')),
  scoring_algorithm_version TEXT NOT NULL DEFAULT 'assessment-v1'
    CHECK (btrim(scoring_algorithm_version) <> ''),
  total_score NUMERIC NOT NULL CHECK (
    total_score >= 0 OR scoring_algorithm_version = 'legacy-001-unrecoverable'
  ),
  raw_score NUMERIC NOT NULL,
  max_score NUMERIC NOT NULL CHECK (
    max_score >= 0 OR scoring_algorithm_version = 'legacy-001-unrecoverable'
  ),
  percentage NUMERIC NOT NULL DEFAULT 0 CHECK (percentage >= 0),
  accuracy NUMERIC NOT NULL DEFAULT 0 CHECK (accuracy >= 0),
  correct_count INT NULL CHECK (correct_count IS NULL OR correct_count >= 0),
  incorrect_count INT NULL CHECK (incorrect_count IS NULL OR incorrect_count >= 0),
  unanswered_count INT NULL CHECK (unanswered_count IS NULL OR unanswered_count >= 0),
  section_breakdown JSONB NOT NULL DEFAULT '[]'::jsonb,
  triggered_by UUID NULL,
  evaluated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT uq_attempt_evaluations_revision UNIQUE (attempt_id, evaluation_revision),
  CONSTRAINT chk_attempt_eval_supersedes_distinct CHECK (supersedes_evaluation_id IS DISTINCT FROM id),
  CONSTRAINT chk_attempt_eval_counts_required_non_legacy CHECK (
    scoring_algorithm_version LIKE 'legacy-001-%'
    OR (correct_count IS NOT NULL AND incorrect_count IS NOT NULL AND unanswered_count IS NOT NULL)
  )
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_attempt_evaluations_current
  ON public.attempt_evaluations (attempt_id)
  WHERE is_current = true;

CREATE UNIQUE INDEX IF NOT EXISTS uq_attempt_evaluations_initial
  ON public.attempt_evaluations (attempt_id)
  WHERE evaluation_revision = 1;

CREATE TABLE IF NOT EXISTS public.attempt_evaluation_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  evaluation_id UUID NOT NULL REFERENCES public.attempt_evaluations(id) ON DELETE RESTRICT,
  question_id UUID NOT NULL REFERENCES public.questions(id) ON DELETE RESTRICT,
  answer_key_id UUID NOT NULL REFERENCES public.question_answer_keys(id) ON DELETE RESTRICT,
  answer_key_revision INT NOT NULL CHECK (answer_key_revision >= 1),
  selected_option VARCHAR(10) NULL,
  status TEXT NOT NULL CHECK (status IN ('correct', 'incorrect', 'unanswered')),
  is_correct BOOLEAN NOT NULL,
  marks_awarded NUMERIC NOT NULL,
  max_marks NUMERIC NOT NULL CHECK (max_marks >= 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT uq_attempt_evaluation_items_question UNIQUE (evaluation_id, question_id)
);

CREATE INDEX IF NOT EXISTS idx_attempt_evaluation_items_eval_id
  ON public.attempt_evaluation_items(evaluation_id);
CREATE INDEX IF NOT EXISTS idx_attempt_evaluation_items_answer_key_id
  ON public.attempt_evaluation_items(answer_key_id);

CREATE OR REPLACE FUNCTION public.prevent_attempt_evaluation_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'attempt_evaluations records are immutable and cannot be deleted directly';
  END IF;

  IF NEW.id IS DISTINCT FROM OLD.id
    OR NEW.attempt_id IS DISTINCT FROM OLD.attempt_id
    OR NEW.evaluation_revision IS DISTINCT FROM OLD.evaluation_revision
    OR NEW.supersedes_evaluation_id IS DISTINCT FROM OLD.supersedes_evaluation_id
    OR NEW.evaluation_reason IS DISTINCT FROM OLD.evaluation_reason
    OR NEW.scoring_algorithm_version IS DISTINCT FROM OLD.scoring_algorithm_version
    OR NEW.total_score IS DISTINCT FROM OLD.total_score
    OR NEW.raw_score IS DISTINCT FROM OLD.raw_score
    OR NEW.max_score IS DISTINCT FROM OLD.max_score
    OR NEW.percentage IS DISTINCT FROM OLD.percentage
    OR NEW.accuracy IS DISTINCT FROM OLD.accuracy
    OR NEW.correct_count IS DISTINCT FROM OLD.correct_count
    OR NEW.incorrect_count IS DISTINCT FROM OLD.incorrect_count
    OR NEW.unanswered_count IS DISTINCT FROM OLD.unanswered_count
    OR NEW.section_breakdown IS DISTINCT FROM OLD.section_breakdown
    OR NEW.triggered_by IS DISTINCT FROM OLD.triggered_by
    OR NEW.evaluated_at IS DISTINCT FROM OLD.evaluated_at THEN
    RAISE EXCEPTION 'attempt_evaluations content is immutable; create a superseding revision instead';
  END IF;

  IF NOT (OLD.is_current = true AND NEW.is_current = false) AND NEW.is_current IS DISTINCT FROM OLD.is_current THEN
    RAISE EXCEPTION 'Only is_current transition true -> false is permitted on attempt_evaluations';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_attempt_evaluations_immutable ON public.attempt_evaluations;
CREATE TRIGGER trg_attempt_evaluations_immutable
  BEFORE UPDATE OR DELETE ON public.attempt_evaluations
  FOR EACH ROW
  EXECUTE FUNCTION public.prevent_attempt_evaluation_mutation();

CREATE OR REPLACE FUNCTION public.ensure_one_current_evaluation()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
  v_attempt_id UUID;
  v_current_count INT;
BEGIN
  v_attempt_id := COALESCE(NEW.attempt_id, OLD.attempt_id);

  IF EXISTS (
    SELECT 1 FROM public.attempt_evaluations WHERE attempt_id = v_attempt_id
  ) THEN
    SELECT COUNT(*) INTO v_current_count
    FROM public.attempt_evaluations
    WHERE attempt_id = v_attempt_id AND is_current = true;

    IF v_current_count <> 1 THEN
      RAISE EXCEPTION 'Attempt % must maintain exactly one current evaluation revision (found %)',
        v_attempt_id, v_current_count;
    END IF;
  END IF;

  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS trg_attempt_evaluations_exactly_one_current ON public.attempt_evaluations;
CREATE CONSTRAINT TRIGGER trg_attempt_evaluations_exactly_one_current
  AFTER INSERT OR UPDATE OR DELETE ON public.attempt_evaluations
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW
  EXECUTE FUNCTION public.ensure_one_current_evaluation();

CREATE OR REPLACE FUNCTION public.prevent_attempt_evaluation_item_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'attempt_evaluation_items rows are strictly append-only';
END;
$$;

DROP TRIGGER IF EXISTS trg_attempt_evaluation_items_append_only ON public.attempt_evaluation_items;
CREATE TRIGGER trg_attempt_evaluation_items_append_only
  BEFORE UPDATE OR DELETE ON public.attempt_evaluation_items
  FOR EACH ROW
  EXECUTE FUNCTION public.prevent_attempt_evaluation_item_mutation();

-- Enable RLS & policies before backfill so deferred constraint triggers do not block ALTER TABLE
ALTER TABLE public.attempt_evaluations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.attempt_evaluation_items ENABLE ROW LEVEL SECURITY;

REVOKE INSERT, UPDATE, DELETE ON public.attempt_evaluations, public.attempt_evaluation_items FROM anon, authenticated;
GRANT SELECT ON public.attempt_evaluations, public.attempt_evaluation_items TO authenticated;

DROP POLICY IF EXISTS "Allow users to read own attempt evaluations" ON public.attempt_evaluations;
CREATE POLICY "Allow users to read own attempt evaluations"
  ON public.attempt_evaluations
  FOR SELECT
  TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.user_attempts ua
      WHERE ua.id = attempt_evaluations.attempt_id
        AND ua.user_id IS NOT NULL
        AND auth.uid() = ua.user_id
    )
  );

DROP POLICY IF EXISTS "Allow users to read own attempt evaluation items" ON public.attempt_evaluation_items;
CREATE POLICY "Allow users to read own attempt evaluation items"
  ON public.attempt_evaluation_items
  FOR SELECT
  TO authenticated
  USING (
    EXISTS (
      SELECT 1
      FROM public.attempt_evaluations ae
      JOIN public.user_attempts ua ON ua.id = ae.attempt_id
      WHERE ae.id = attempt_evaluation_items.evaluation_id
        AND ua.user_id IS NOT NULL
        AND auth.uid() = ua.user_id
    )
  );

-- ============================================================================
-- 5. Honest Historical Evaluation Backfill (Aggregate Only, Zero Fabricated Items)
-- ============================================================================

DO $$
DECLARE
  v_ua RECORD;
  v_has_questions BOOLEAN;
  v_responses_valid BOOLEAN;
  v_calc_max NUMERIC;
  v_calc_raw NUMERIC;
  v_calc_floored NUMERIC;
  v_correct INT;
  v_incorrect INT;
  v_unanswered INT;
  v_algo TEXT;
  v_percentage NUMERIC;
  v_accuracy NUMERIC;
BEGIN
  FOR v_ua IN
    SELECT ua.*
    FROM public.user_attempts ua
    WHERE ua.status = 'EVALUATED'
      AND NOT EXISTS (
        SELECT 1 FROM public.attempt_evaluations ae
        WHERE ae.attempt_id = ua.id AND ae.evaluation_revision = 1
      )
  LOOP
    SELECT EXISTS (
      SELECT 1 FROM public.questions q WHERE q.paper_id = v_ua.paper_id
    ) INTO v_has_questions;

    IF v_ua.responses IS NULL
      OR jsonb_typeof(v_ua.responses) <> 'object'
      OR v_ua.score < 0
      OR v_ua.max_score < 0
      OR NOT v_has_questions THEN
      v_algo := 'legacy-001-unrecoverable';
      v_correct := NULL;
      v_incorrect := NULL;
      v_unanswered := NULL;
      v_calc_raw := v_ua.score;
      v_percentage := 0;
      v_accuracy := 0;
    ELSE
      SELECT NOT EXISTS (
        SELECT 1
        FROM jsonb_each(v_ua.responses) r
        WHERE jsonb_typeof(r.value) NOT IN ('string', 'null')
          OR NOT EXISTS (
            SELECT 1 FROM public.questions q
            WHERE q.paper_id = v_ua.paper_id AND q.id::text = r.key
          )
      ) INTO v_responses_valid;

      SELECT
        COALESCE(SUM(k.marks), 0),
        COALESCE(SUM(
          CASE
            WHEN NULLIF(btrim(v_ua.responses ->> q.id::text), '') IS NULL THEN 0
            WHEN UPPER(btrim(v_ua.responses ->> q.id::text)) = UPPER(btrim(k.correct_option)) THEN k.marks
            ELSE -k.negative_marks
          END
        ), 0),
        COUNT(*) FILTER (
          WHERE NULLIF(btrim(v_ua.responses ->> q.id::text), '') IS NOT NULL
            AND UPPER(btrim(v_ua.responses ->> q.id::text)) = UPPER(btrim(k.correct_option))
        ),
        COUNT(*) FILTER (
          WHERE NULLIF(btrim(v_ua.responses ->> q.id::text), '') IS NOT NULL
            AND UPPER(btrim(v_ua.responses ->> q.id::text)) <> UPPER(btrim(k.correct_option))
        ),
        COUNT(*) FILTER (
          WHERE NULLIF(btrim(v_ua.responses ->> q.id::text), '') IS NULL
        )
      INTO v_calc_max, v_calc_raw, v_correct, v_incorrect, v_unanswered
      FROM public.questions q
      JOIN public.question_answer_keys k
        ON k.question_id = q.id AND k.is_current = true
      WHERE q.paper_id = v_ua.paper_id;

      v_calc_floored := GREATEST(0, v_calc_raw);

      IF v_responses_valid AND v_calc_floored = v_ua.score AND v_calc_max = v_ua.max_score THEN
        v_algo := 'legacy-001-recomputed-match';
        v_percentage := CASE
          WHEN v_ua.max_score > 0 AND v_ua.score > 0 THEN ROUND((v_ua.score / v_ua.max_score) * 100, 2)
          ELSE 0
        END;
        v_accuracy := CASE
          WHEN (v_correct + v_incorrect) > 0
            THEN ROUND((v_correct::numeric / (v_correct + v_incorrect)) * 100, 2)
          ELSE 0
        END;
      ELSE
        v_algo := 'legacy-001-aggregate-only';
        v_correct := NULL;
        v_incorrect := NULL;
        v_unanswered := NULL;
        v_calc_raw := v_ua.score;
        v_percentage := CASE
          WHEN v_ua.max_score > 0 AND v_ua.score > 0 THEN ROUND((v_ua.score / v_ua.max_score) * 100, 2)
          ELSE 0
        END;
        v_accuracy := 0;
      END IF;
    END IF;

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
      evaluated_at
    )
    VALUES (
      v_ua.id,
      1,
      true,
      'INITIAL_SUBMISSION',
      v_algo,
      v_ua.score,
      v_calc_raw,
      v_ua.max_score,
      v_percentage,
      v_accuracy,
      v_correct,
      v_incorrect,
      v_unanswered,
      v_ua.evaluated_at
    )
    ON CONFLICT (attempt_id, evaluation_revision) DO NOTHING;
  END LOOP;
END $$;

-- ============================================================================
-- 6. Post-Backfill Verification Assertions
-- ============================================================================

CREATE OR REPLACE FUNCTION public.assert_all_questions_have_current_answer_key()
RETURNS void
LANGUAGE plpgsql
AS $$
DECLARE
  v_q_count INT;
  v_k_count INT;
BEGIN
  IF EXISTS (
    SELECT 1 FROM public.questions q
    WHERE NOT EXISTS (
      SELECT 1 FROM public.question_answer_keys k
      WHERE k.question_id = q.id AND k.is_current = true
    )
  ) THEN
    RAISE EXCEPTION 'Question-to-answer-key invariant violated: one or more questions are missing a current question_answer_keys revision';
  END IF;

  SELECT COUNT(*) INTO v_q_count FROM public.questions;
  SELECT COUNT(*) INTO v_k_count FROM public.question_answer_keys WHERE is_current = true;
  IF v_q_count <> v_k_count THEN
    RAISE EXCEPTION 'Backfill mismatch: % questions vs % current question_answer_keys', v_q_count, v_k_count;
  END IF;
END;
$$;

DO $$
DECLARE
  v_null_status INT;
BEGIN
  PERFORM public.assert_all_questions_have_current_answer_key();

  SELECT COUNT(*) INTO v_null_status FROM public.user_attempts WHERE status IS NULL;
  IF v_null_status <> 0 THEN
    RAISE EXCEPTION 'Found % user_attempts rows with NULL status after backfill', v_null_status;
  END IF;
END $$;

-- ============================================================================
-- 7. Stage A Transitional RLS on user_attempts (Stage B deferred until PR 5 & PR 6)
-- ============================================================================

-- Harden user_attempts SELECT/UPDATE to eliminate anonymous user_id IS NULL exposure.
-- Note: transitional INSERT policy stays intact until PR 6 introduces server-side submission.
DROP POLICY IF EXISTS "Allow candidates to read their own attempts" ON public.user_attempts;
CREATE POLICY "Allow candidates to read their own attempts"
  ON public.user_attempts
  FOR SELECT
  USING (user_id IS NOT NULL AND auth.uid() = user_id);

DROP POLICY IF EXISTS "Allow candidates to update their own attempts" ON public.user_attempts;
CREATE POLICY "Allow candidates to update their own attempts"
  ON public.user_attempts
  FOR UPDATE
  USING (user_id IS NOT NULL AND auth.uid() = user_id);

COMMIT;
