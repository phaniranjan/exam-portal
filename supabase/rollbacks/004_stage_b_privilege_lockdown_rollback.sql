-- Pre-live-data rollback for 004_stage_b_privilege_lockdown.sql
-- Restores Stage A transitional privileges and RLS policies.

BEGIN;

-- 1. Restore catalog grants
GRANT SELECT, INSERT, UPDATE, DELETE ON public.exams, public.test_papers, public.passages TO anon, authenticated;

-- 2. Restore Stage A policies and grants on public.user_attempts
GRANT SELECT, INSERT, UPDATE, DELETE ON public.user_attempts TO anon, authenticated;

DROP POLICY IF EXISTS "Allow candidates to insert attempts" ON public.user_attempts;
CREATE POLICY "Allow candidates to insert attempts"
  ON public.user_attempts
  FOR INSERT
  WITH CHECK (true);

DROP POLICY IF EXISTS "Allow candidates to update their own attempts" ON public.user_attempts;
CREATE POLICY "Allow candidates to update their own attempts"
  ON public.user_attempts
  FOR UPDATE
  USING (user_id IS NOT NULL AND auth.uid() = user_id);

-- 3. Restore table-level SELECT on public.questions
GRANT SELECT ON public.questions TO anon, authenticated;

COMMIT;
