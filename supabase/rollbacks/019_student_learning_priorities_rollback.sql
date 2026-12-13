-- Rollback: 019_student_learning_priorities_rollback.sql
-- Removes Phase 3.3.3.1 learning priorities RPCs and covering index cleanly.

BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

DROP FUNCTION IF EXISTS public.list_learning_plan_paper_actions(TEXT, INT);
DROP FUNCTION IF EXISTS public.get_student_learning_plan_subject_context(UUID, TEXT, INT);
DROP INDEX IF EXISTS public.idx_test_paper_questions_paper_subj;

COMMIT;
