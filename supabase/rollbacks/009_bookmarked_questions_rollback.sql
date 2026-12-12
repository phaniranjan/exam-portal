-- Rollback: 009_bookmarked_questions_rollback.sql
-- Safely rolls back bookmarked_questions when no persisted bookmark rows exist.

BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM information_schema.tables
    WHERE table_schema = 'public'
      AND table_name = 'bookmarked_questions'
  ) AND EXISTS (SELECT 1 FROM public.bookmarked_questions LIMIT 1) THEN
    RAISE EXCEPTION 'Refusing destructive rollback: persisted bookmarked_questions data exists. Archive or export bookmarks before rolling back.';
  END IF;
END $$;

DROP POLICY IF EXISTS "Authenticated user can read own bookmarks" ON public.bookmarked_questions;
DROP TRIGGER IF EXISTS trg_bookmarked_questions_immutable ON public.bookmarked_questions;
DROP TRIGGER IF EXISTS trg_bookmarked_questions_student_profile ON public.bookmarked_questions;

DROP TABLE IF EXISTS public.bookmarked_questions;

DROP FUNCTION IF EXISTS public.guard_bookmarked_questions_immutable();
DROP FUNCTION IF EXISTS public.verify_bookmark_student_profile();

COMMIT;
