-- Migration: 009_bookmarked_questions.sql
-- Description: Phase 2.6 student-specific question bookmarks for practice and review.
-- Security & Boundaries:
--   - Bookmarks reference student profiles (ON DELETE CASCADE for DPDP erasure) and
--     public.questions (ON DELETE RESTRICT so bookmarks never alter or delete paper content).
--   - Does NOT modify immutable historical papers, user_attempts, or attempt_evaluations.
--   - Opaque PIN student sessions have auth.uid() = NULL and route exclusively through
--     authenticated Next.js APIs/RSCs via service_role with explicit application ownership checks.
--   - Defense-in-depth Stage B RLS blocks anon completely, revokes client INSERT/UPDATE/DELETE,
--     and restricts authenticated SELECT strictly to auth.uid() IS NOT NULL AND auth.uid() = user_id.

BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

CREATE TABLE IF NOT EXISTS public.bookmarked_questions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  question_id UUID NOT NULL REFERENCES public.questions(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT uq_bookmarked_questions_user_question UNIQUE (user_id, question_id)
);

CREATE INDEX IF NOT EXISTS idx_bookmarked_questions_user_created
  ON public.bookmarked_questions (user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_bookmarked_questions_question_id
  ON public.bookmarked_questions (question_id);

CREATE OR REPLACE FUNCTION public.verify_bookmark_student_profile()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
  v_account_type TEXT;
BEGIN
  SELECT account_type INTO v_account_type
  FROM public.profiles
  WHERE id = NEW.user_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Missing student profile % for bookmarked_questions', NEW.user_id
      USING ERRCODE = '23503';
  END IF;

  IF v_account_type IS DISTINCT FROM 'student' THEN
    RAISE EXCEPTION 'bookmarked_questions user_id % must reference a student profile (got %)', NEW.user_id, v_account_type
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.verify_bookmark_student_profile() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_bookmarked_questions_student_profile ON public.bookmarked_questions;
CREATE TRIGGER trg_bookmarked_questions_student_profile
  AFTER INSERT OR UPDATE ON public.bookmarked_questions
  FOR EACH ROW
  EXECUTE FUNCTION public.verify_bookmark_student_profile();

CREATE OR REPLACE FUNCTION public.guard_bookmarked_questions_immutable()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  RAISE EXCEPTION 'bookmarked_questions rows are immutable; delete and insert instead of updating'
    USING ERRCODE = '22023';
END;
$$;

REVOKE ALL ON FUNCTION public.guard_bookmarked_questions_immutable() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_bookmarked_questions_immutable ON public.bookmarked_questions;
CREATE TRIGGER trg_bookmarked_questions_immutable
  BEFORE UPDATE ON public.bookmarked_questions
  FOR EACH ROW
  EXECUTE FUNCTION public.guard_bookmarked_questions_immutable();

ALTER TABLE public.bookmarked_questions ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.bookmarked_questions FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.bookmarked_questions TO authenticated;
GRANT ALL ON public.bookmarked_questions TO service_role;

DROP POLICY IF EXISTS "Authenticated user can read own bookmarks" ON public.bookmarked_questions;
CREATE POLICY "Authenticated user can read own bookmarks"
  ON public.bookmarked_questions
  FOR SELECT
  TO authenticated
  USING (auth.uid() IS NOT NULL AND auth.uid() = user_id);

COMMIT;
