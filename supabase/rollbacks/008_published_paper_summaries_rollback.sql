-- Clean rollback for 008_published_paper_summaries.sql
BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

DROP FUNCTION IF EXISTS public.list_published_paper_summaries();

COMMIT;
