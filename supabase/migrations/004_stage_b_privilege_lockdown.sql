-- Phase 1 Stage B Privilege Lockdown
-- Now that PR #9 (safe PUBLIC_QUESTION_COLUMNS DTO boundary) and PR #10 (authenticated
-- server-side start/sync/submit RPCs via service_role) are in place, remove Stage A
-- transitional broad privileges:
--   1. Enforce column-level SELECT on public.questions so anon/authenticated cannot read
--      legacy correct_option or explanation columns (including via SELECT *).
--   2. Remove guest/direct INSERT and UPDATE RLS policies and table mutations on
--      public.user_attempts; authenticated retains SELECT on own attempts via RLS.
--   3. Revoke write privileges on catalog tables (exams, test_papers, passages) from
--      PUBLIC, anon, and authenticated while preserving public read SELECT.

BEGIN;

-- ============================================================================
-- 1. Column-level SELECT privilege enforcement on public.questions
-- ============================================================================
REVOKE ALL ON public.questions FROM PUBLIC, anon, authenticated;

GRANT SELECT (
  id,
  paper_id,
  passage_id,
  section,
  question_number,
  question_text,
  diagram_url,
  options,
  marks,
  negative_marks,
  created_at
) ON public.questions TO anon, authenticated;

GRANT ALL ON public.questions TO service_role;

-- ============================================================================
-- 2. Lockdown public.user_attempts against direct client mutations & anon reads
-- ============================================================================
DROP POLICY IF EXISTS "Allow candidates to insert attempts" ON public.user_attempts;
DROP POLICY IF EXISTS "Allow candidates to update their own attempts" ON public.user_attempts;

REVOKE INSERT, UPDATE, DELETE ON public.user_attempts FROM PUBLIC, anon, authenticated;
REVOKE SELECT ON public.user_attempts FROM PUBLIC, anon;

GRANT SELECT ON public.user_attempts TO authenticated;
GRANT ALL ON public.user_attempts TO service_role;

-- ============================================================================
-- 3. Revoke client write privileges on catalog tables (exams, test_papers, passages)
-- ============================================================================
REVOKE INSERT, UPDATE, DELETE ON public.exams, public.test_papers, public.passages FROM PUBLIC, anon, authenticated;

GRANT SELECT ON public.exams, public.test_papers, public.passages TO anon, authenticated;
GRANT ALL ON public.exams, public.test_papers, public.passages TO service_role;

COMMIT;
