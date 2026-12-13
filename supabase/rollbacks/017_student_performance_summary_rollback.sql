-- Rollback: 017_student_performance_summary_rollback.sql
-- Removes Phase 3.3.1 performance summary RPC and additive indexes cleanly.

BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

DROP FUNCTION IF EXISTS public.get_student_performance_summary(UUID, TEXT, INT);

DROP INDEX IF EXISTS public.idx_test_papers_target_class_id;
DROP INDEX IF EXISTS public.idx_exams_slug_lower;
DROP INDEX IF EXISTS public.idx_attempt_evaluation_items_eval_status;
DROP INDEX IF EXISTS public.idx_user_attempts_user_status_submitted;

COMMIT;
