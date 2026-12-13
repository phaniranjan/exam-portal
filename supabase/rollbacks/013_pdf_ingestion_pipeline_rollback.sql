-- Rollback: 013_pdf_ingestion_pipeline_rollback.sql
-- Refuses destructive rollback if persisted ingestion batches, source documents,
-- jobs, extracted drafts, review history, or INGESTION_* audit logs exist.

BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.ingestion_batches LIMIT 1)
     OR EXISTS (SELECT 1 FROM public.source_documents LIMIT 1)
     OR EXISTS (SELECT 1 FROM public.ingestion_jobs LIMIT 1)
     OR EXISTS (SELECT 1 FROM public.extracted_questions LIMIT 1)
     OR EXISTS (SELECT 1 FROM public.content_review_history LIMIT 1) THEN
    RAISE EXCEPTION 'Refusing destructive rollback: persisted PDF ingestion records exist. Archive or export ingestion data before rolling back.';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.admin_audit_logs
    WHERE action LIKE 'INGESTION_%'
    LIMIT 1
  ) THEN
    RAISE EXCEPTION 'Refusing destructive rollback: PDF ingestion audit records exist in admin_audit_logs.';
  END IF;
END $$;

DROP FUNCTION IF EXISTS public.admin_promote_extracted_question_tx(
  UUID, TEXT, UUID, UUID, UUID, TEXT, TEXT
);
DROP FUNCTION IF EXISTS public.admin_review_extracted_question_tx(
  UUID, TEXT, UUID, TEXT, JSONB, TEXT
);
DROP FUNCTION IF EXISTS public.ingestion_retry_or_cancel_job_tx(
  UUID, TEXT, UUID, TEXT
);
DROP FUNCTION IF EXISTS public.ingestion_fail_job_tx(
  UUID, TEXT, TEXT, TEXT, BOOLEAN, INT
);
DROP FUNCTION IF EXISTS public.ingestion_complete_job_tx(
  UUID, TEXT, INT, TEXT, JSONB, JSONB
);
DROP FUNCTION IF EXISTS public.ingestion_heartbeat_job_tx(UUID, TEXT, INT);
DROP FUNCTION IF EXISTS public.ingestion_reclaim_expired_leases_tx(INT);
DROP FUNCTION IF EXISTS public.ingestion_claim_next_job_tx(TEXT, INT);
DROP FUNCTION IF EXISTS public.ingestion_create_batch_document_and_job_tx(
  UUID, TEXT, UUID, TEXT, INT, UUID, INT, INT, TEXT, UUID, TEXT, TEXT, TEXT, BIGINT, TEXT, INT, TEXT, TEXT, TEXT, BOOLEAN, TEXT, TEXT, BOOLEAN
);
DROP FUNCTION IF EXISTS public.recompute_ingestion_batch_status(UUID);

DROP TRIGGER IF EXISTS trg_content_review_history_immutable ON public.content_review_history;
DROP FUNCTION IF EXISTS public.prevent_content_review_history_mutation();
DROP TABLE IF EXISTS public.content_review_history;

DROP TRIGGER IF EXISTS trg_extracted_questions_lifecycle_guard ON public.extracted_questions;
DROP FUNCTION IF EXISTS public.guard_extracted_questions_lifecycle();
DROP TABLE IF EXISTS public.extracted_questions;

DROP TABLE IF EXISTS public.ingestion_jobs;

DROP TRIGGER IF EXISTS trg_source_documents_exam_class_guard ON public.source_documents;
DROP TABLE IF EXISTS public.source_documents;

DROP TABLE IF EXISTS public.ingestion_batches;

COMMIT;
