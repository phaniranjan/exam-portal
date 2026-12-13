-- Rollback: 018_student_subject_analytics_rollback.sql
-- Removes Phase 3.3.2 subject analytics RPCs and covering index cleanly.

BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

DROP FUNCTION IF EXISTS public.get_student_subject_trends(UUID, TEXT, INT, TIMESTAMPTZ, TIMESTAMPTZ, INT);
DROP FUNCTION IF EXISTS public.get_student_subject_analytics_summary(UUID, TEXT, INT, TIMESTAMPTZ, TIMESTAMPTZ);
DROP INDEX IF EXISTS public.idx_attempt_eval_items_eval_qv;

COMMIT;
