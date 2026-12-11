-- Rollback Runbook: 002_security_and_evaluation_hardening_rollback.sql
-- WARNING: Strictly non-destructive. Refuses to execute if any non-legacy post-002
-- evaluation records or evaluation items exist.

BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM public.attempt_evaluations
    WHERE scoring_algorithm_version NOT LIKE 'legacy-001-%'
  ) OR EXISTS (
    SELECT 1 FROM public.attempt_evaluation_items
  ) OR EXISTS (
    SELECT 1 FROM public.question_answer_keys
    WHERE revision_number > 1
      OR prepared_by IS NOT NULL
      OR approved_by IS NOT NULL
  ) OR EXISTS (
    SELECT 1 FROM public.user_attempts
    WHERE status = 'CREATED'
      OR started_at IS NULL
      OR active_session_token IS NOT NULL
      OR submit_idempotency_key IS NOT NULL
      OR submit_request_hash IS NOT NULL
      OR last_sync_version > 0
      OR submission_reason IS NOT NULL
      OR submitted_at IS NOT NULL
      OR evaluated_at IS NOT NULL
      OR expires_at IS NOT NULL
  ) THEN
    RAISE EXCEPTION 'Refusing destructive rollback: non-reconstructable post-migration lifecycle, session, idempotency, answer-key, or evaluation data exists. Recover forward or restore from PITR snapshot.';
  END IF;
END $$;

-- 1. Restore 001 RLS policies on user_attempts
DROP POLICY IF EXISTS "Allow users to read own attempt evaluation items" ON public.attempt_evaluation_items;
DROP POLICY IF EXISTS "Allow users to read own attempt evaluations" ON public.attempt_evaluations;

DROP POLICY IF EXISTS "Allow candidates to read their own attempts" ON public.user_attempts;
CREATE POLICY "Allow candidates to read their own attempts"
  ON public.user_attempts
  FOR SELECT
  USING (auth.uid() = user_id OR user_id IS NULL);

DROP POLICY IF EXISTS "Allow candidates to update their own attempts" ON public.user_attempts;
CREATE POLICY "Allow candidates to update their own attempts"
  ON public.user_attempts
  FOR UPDATE
  USING (auth.uid() = user_id OR user_id IS NULL);

-- 2. Drop triggers & functions introduced by 002
DROP TRIGGER IF EXISTS trg_questions_id_immutable ON public.questions;
DROP FUNCTION IF EXISTS public.prevent_question_id_mutation();
DROP TRIGGER IF EXISTS trg_questions_require_current_answer_key ON public.questions;
DROP FUNCTION IF EXISTS public.ensure_question_has_current_answer_key();
DROP FUNCTION IF EXISTS public.assert_all_questions_have_current_answer_key();
DROP TRIGGER IF EXISTS trg_attempt_evaluation_items_append_only ON public.attempt_evaluation_items;
DROP FUNCTION IF EXISTS public.prevent_attempt_evaluation_item_mutation();

DROP TRIGGER IF EXISTS trg_attempt_evaluations_exactly_one_current ON public.attempt_evaluations;
DROP FUNCTION IF EXISTS public.ensure_one_current_evaluation();

DROP TRIGGER IF EXISTS trg_attempt_evaluations_immutable ON public.attempt_evaluations;
DROP FUNCTION IF EXISTS public.prevent_attempt_evaluation_mutation();

DROP TRIGGER IF EXISTS trg_user_attempts_lifecycle_guard ON public.user_attempts;
DROP FUNCTION IF EXISTS public.guard_user_attempts_lifecycle();

DROP TRIGGER IF EXISTS trg_question_answer_keys_exactly_one_current ON public.question_answer_keys;
DROP FUNCTION IF EXISTS public.ensure_one_current_answer_key();

DROP TRIGGER IF EXISTS trg_question_answer_keys_immutable ON public.question_answer_keys;
DROP FUNCTION IF EXISTS public.prevent_answer_key_mutation();

-- 3. Drop newly added tables (empty of live data per guard above)
DROP TABLE IF EXISTS public.attempt_evaluation_items;
DROP TABLE IF EXISTS public.attempt_evaluations;
DROP TABLE IF EXISTS public.question_answer_keys;

-- 4. Drop lifecycle indexes, constraints, and columns on user_attempts
DROP INDEX IF EXISTS public.uq_user_attempts_active_per_user_paper;
DROP INDEX IF EXISTS public.uq_user_attempts_user_submit_key;
DROP INDEX IF EXISTS public.idx_user_attempts_active_expiry;

ALTER TABLE public.user_attempts
  DROP CONSTRAINT IF EXISTS chk_user_attempts_active_session_nonempty,
  DROP CONSTRAINT IF EXISTS chk_user_attempts_submit_idem_pair,
  DROP CONSTRAINT IF EXISTS chk_user_attempts_last_sync_version_nonneg,
  DROP CONSTRAINT IF EXISTS chk_user_attempts_lifecycle_state,
  DROP CONSTRAINT IF EXISTS chk_user_attempts_submission_reason_enum,
  DROP CONSTRAINT IF EXISTS chk_user_attempts_status_enum;

ALTER TABLE public.user_attempts
  DROP COLUMN IF EXISTS active_session_token,
  DROP COLUMN IF EXISTS last_sync_version,
  DROP COLUMN IF EXISTS submit_request_hash,
  DROP COLUMN IF EXISTS submit_idempotency_key,
  DROP COLUMN IF EXISTS evaluated_at,
  DROP COLUMN IF EXISTS submitted_at,
  DROP COLUMN IF EXISTS expires_at,
  DROP COLUMN IF EXISTS submission_reason,
  DROP COLUMN IF EXISTS status;

UPDATE public.user_attempts
SET started_at = COALESCE(started_at, created_at, now())
WHERE started_at IS NULL;

ALTER TABLE public.user_attempts
  ALTER COLUMN started_at SET DEFAULT now(),
  ALTER COLUMN started_at SET NOT NULL;

-- 5. Restore 001 foreign key ON DELETE CASCADE definitions
ALTER TABLE public.user_attempts
  DROP CONSTRAINT IF EXISTS user_attempts_paper_id_fkey,
  ADD CONSTRAINT user_attempts_paper_id_fkey
    FOREIGN KEY (paper_id) REFERENCES public.test_papers(id) ON DELETE CASCADE;

ALTER TABLE public.questions
  DROP CONSTRAINT IF EXISTS questions_paper_id_fkey,
  ADD CONSTRAINT questions_paper_id_fkey
    FOREIGN KEY (paper_id) REFERENCES public.test_papers(id) ON DELETE CASCADE;

ALTER TABLE public.passages
  DROP CONSTRAINT IF EXISTS passages_paper_id_fkey,
  ADD CONSTRAINT passages_paper_id_fkey
    FOREIGN KEY (paper_id) REFERENCES public.test_papers(id) ON DELETE CASCADE;

ALTER TABLE public.test_papers
  DROP CONSTRAINT IF EXISTS test_papers_exam_id_fkey,
  ADD CONSTRAINT test_papers_exam_id_fkey
    FOREIGN KEY (exam_id) REFERENCES public.exams(id) ON DELETE CASCADE;

COMMIT;
