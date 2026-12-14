-- Rollback: 021_unified_student_analytics_rollback.sql
-- Drops Phase 3.3.4.1 read-only unified student analytics RPCs and covering index cleanly.

BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

DROP FUNCTION IF EXISTS public.get_student_unified_subject_trends(UUID, TEXT, INT, TEXT, TIMESTAMPTZ, TIMESTAMPTZ, INT);
DROP FUNCTION IF EXISTS public.list_student_unified_activity_history(UUID, TEXT, INT, UUID, TEXT, TIMESTAMPTZ, TIMESTAMPTZ, TIMESTAMPTZ, TEXT, UUID, INT);
DROP FUNCTION IF EXISTS public.get_student_unified_analytics_summary(UUID, TEXT, INT, UUID, TEXT, TIMESTAMPTZ, TIMESTAMPTZ);

DROP INDEX IF EXISTS public.idx_sps_user_evaluated_cursor;

COMMIT;
