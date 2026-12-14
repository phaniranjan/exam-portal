-- Rollback: 023_content_coverage_and_readiness_rollback.sql
-- Guarded rollback for Migration 023 (Phase 4.2 Content Coverage & Readiness).

BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

DO $$
DECLARE
  v_live_count INT := 0;
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'source_documents' AND column_name = 'expected_question_count'
  ) THEN
    SELECT COUNT(*)::INT INTO v_live_count
    FROM public.source_documents
    WHERE expected_question_count IS NOT NULL;
    IF v_live_count > 0 THEN
      RAISE EXCEPTION 'Refusing rollback 023: % source_documents row(s) have expected_question_count populated', v_live_count
        USING ERRCODE = '22023';
    END IF;
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.admin_audit_logs
    WHERE action IN ('INGESTION_DOCUMENT_EXPECTED_COUNT_UPDATED', 'INGESTION_CLASSIFICATION_VERIFIED')
  ) THEN
    RAISE EXCEPTION 'Refusing rollback 023: Phase 4.2 verification or expected-count audit records exist'
      USING ERRCODE = '22023';
  END IF;
END $$;

REVOKE ALL ON FUNCTION public.admin_get_paper_readiness_detail_raw(TEXT, UUID) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.admin_get_content_coverage_raw(UUID, INT, INT, INT, INT, TEXT, TEXT) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.admin_verify_extracted_classification_tx(UUID, TEXT, UUID, UUID, UUID, TEXT, TEXT) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.admin_set_source_document_expected_questions_tx(UUID, TEXT, UUID, INT) FROM PUBLIC, anon, authenticated, service_role;

DROP FUNCTION IF EXISTS public.admin_get_paper_readiness_detail_raw(TEXT, UUID);
DROP FUNCTION IF EXISTS public.admin_get_content_coverage_raw(UUID, INT, INT, INT, INT, TEXT, TEXT);
DROP FUNCTION IF EXISTS public.admin_verify_extracted_classification_tx(UUID, TEXT, UUID, UUID, UUID, TEXT, TEXT);
DROP FUNCTION IF EXISTS public.admin_set_source_document_expected_questions_tx(UUID, TEXT, UUID, INT);

DROP TRIGGER IF EXISTS trg_ingestion_jobs_clear_stale_expected_count ON public.ingestion_jobs;
DROP FUNCTION IF EXISTS public.clear_stale_expected_count_on_job_reprocess();

DROP TRIGGER IF EXISTS trg_source_documents_clear_stale_expected_count ON public.source_documents;
DROP FUNCTION IF EXISTS public.clear_stale_expected_question_count_verification();

DROP TRIGGER IF EXISTS trg_extracted_questions_clear_stale_classification ON public.extracted_questions;
DROP FUNCTION IF EXISTS public.clear_stale_classification_verification();

DROP INDEX IF EXISTS public.idx_source_documents_historical_paper;

ALTER TABLE public.extracted_questions
  DROP CONSTRAINT IF EXISTS chk_extracted_questions_classification_verified_consistency,
  DROP COLUMN IF EXISTS classification_verified_at,
  DROP COLUMN IF EXISTS classification_verified_by;

ALTER TABLE public.source_documents
  DROP CONSTRAINT IF EXISTS chk_source_documents_expected_count_meta,
  DROP COLUMN IF EXISTS expected_question_count_verified_at,
  DROP COLUMN IF EXISTS expected_question_count_verified_by,
  DROP COLUMN IF EXISTS expected_question_count;

COMMIT;
