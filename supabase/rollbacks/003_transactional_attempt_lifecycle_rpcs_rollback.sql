-- Non-destructive rollback for 003_transactional_attempt_lifecycle_rpcs.sql
-- Drops only the three transactional RPC functions introduced in migration 003.

BEGIN;

DROP FUNCTION IF EXISTS public.finalize_attempt_submission_and_evaluation_tx(
  UUID, UUID, TEXT, TEXT, TEXT, TIMESTAMPTZ, TEXT, JSONB, JSONB, TIMESTAMPTZ,
  NUMERIC, NUMERIC, NUMERIC, NUMERIC, NUMERIC, INT, INT, INT, JSONB, JSONB
);

DROP FUNCTION IF EXISTS public.sync_attempt_responses_tx(
  UUID, UUID, TEXT, INT, JSONB, JSONB, TIMESTAMPTZ
);

DROP FUNCTION IF EXISTS public.start_or_resume_attempt_tx(
  UUID, TEXT, UUID, TEXT, TIMESTAMPTZ
);

COMMIT;
