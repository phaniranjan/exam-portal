-- Rollback: 024_phase4_2_verification_boundary_hardening_rollback.sql
-- Guarded rollback for Migration 024 (Phase 4.2 verification-boundary hardening).
-- Refuses destructive rollback if any source-PDF comparison attestation evidence or
-- Migration 024 audit metadata exists. In clean pre-data environments (CI verification),
-- drops 024 columns/helpers and restores Migration 023 RPCs & trigger functions.

BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

DO $$
DECLARE
  v_attested_count INT := 0;
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'source_documents'
      AND column_name = 'expected_question_count_pdf_compared'
  ) THEN
    SELECT COUNT(*)::INT INTO v_attested_count
    FROM public.source_documents
    WHERE expected_question_count_pdf_compared IS TRUE
       OR expected_question_count_attested_by IS NOT NULL;
    IF v_attested_count > 0 THEN
      RAISE EXCEPTION 'Refusing rollback 024: % source_documents row(s) have source-PDF comparison attestation recorded',
        v_attested_count
        USING ERRCODE = '22023';
    END IF;
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.admin_audit_logs
    WHERE action = 'INGESTION_DOCUMENT_EXPECTED_COUNT_UPDATED'
      AND (metadata_json ? 'sourcePdfCompared' OR metadata_json ? 'attestedBy')
  ) THEN
    RAISE EXCEPTION 'Refusing rollback 024: source-PDF comparison attestation audit records exist'
      USING ERRCODE = '22023';
  END IF;
END $$;

REVOKE ALL ON FUNCTION public.admin_set_source_document_expected_questions_tx(
  UUID, TEXT, UUID, INT, BOOLEAN
) FROM PUBLIC, anon, authenticated, service_role;
DROP FUNCTION IF EXISTS public.admin_set_source_document_expected_questions_tx(
  UUID, TEXT, UUID, INT, BOOLEAN
);

REVOKE ALL ON FUNCTION public.assert_active_staff_role(UUID, TEXT, TEXT[])
  FROM PUBLIC, anon, authenticated, service_role;
DROP FUNCTION IF EXISTS public.assert_active_staff_role(UUID, TEXT, TEXT[]);

-- Restore Migration 023 trigger functions & 4-argument expected-questions RPC
CREATE OR REPLACE FUNCTION public.clear_stale_expected_question_count_verification()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  IF OLD.expected_question_count_verified_by IS NOT NULL
     OR OLD.expected_question_count IS NOT NULL THEN
    IF NEW.sha256_checksum IS DISTINCT FROM OLD.sha256_checksum
       OR NEW.storage_object_path IS DISTINCT FROM OLD.storage_object_path
       OR NEW.storage_bucket IS DISTINCT FROM OLD.storage_bucket
       OR NEW.file_size_bytes IS DISTINCT FROM OLD.file_size_bytes
       OR NEW.reprocess_revision IS DISTINCT FROM OLD.reprocess_revision
       OR NEW.exam_id IS DISTINCT FROM OLD.exam_id
       OR NEW.target_class IS DISTINCT FROM OLD.target_class
       OR NEW.year IS DISTINCT FROM OLD.year
       OR (OLD.page_count IS NOT NULL AND NEW.page_count IS DISTINCT FROM OLD.page_count)
       OR (OLD.pdf_kind <> 'UNKNOWN' AND NEW.pdf_kind IS DISTINCT FROM OLD.pdf_kind) THEN
      NEW.expected_question_count := NULL;
      NEW.expected_question_count_verified_by := NULL;
      NEW.expected_question_count_verified_at := NULL;
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.clear_stale_expected_question_count_verification() FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.clear_stale_expected_count_on_job_reprocess()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
  v_should_clear BOOLEAN := false;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF OLD.status IN ('FAILED', 'DEAD_LETTER', 'CANCELLED') AND NEW.status = 'QUEUED' THEN
      v_should_clear := true;
    END IF;
  ELSIF TG_OP = 'INSERT' THEN
    IF EXISTS (
      SELECT 1
      FROM public.ingestion_jobs ij
      WHERE ij.source_document_id = NEW.source_document_id
        AND ij.id <> NEW.id
    ) THEN
      v_should_clear := true;
    END IF;
  END IF;

  IF v_should_clear THEN
    UPDATE public.source_documents
    SET
      expected_question_count = NULL,
      expected_question_count_verified_by = NULL,
      expected_question_count_verified_at = NULL,
      updated_at = clock_timestamp()
    WHERE id = NEW.source_document_id
      AND (
        expected_question_count IS NOT NULL
        OR expected_question_count_verified_by IS NOT NULL
      );
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.clear_stale_expected_count_on_job_reprocess() FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.admin_set_source_document_expected_questions_tx(
  p_actor_user_id UUID,
  p_actor_role TEXT,
  p_source_document_id UUID,
  p_expected_question_count INT DEFAULT NULL
)
RETURNS SETOF public.source_documents
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
  v_now TIMESTAMPTZ;
  v_curr public.source_documents%ROWTYPE;
  v_updated public.source_documents%ROWTYPE;
BEGIN
  IF p_actor_user_id IS NULL OR NOT EXISTS (
    SELECT 1
    FROM public.profiles p
    WHERE p.id = p_actor_user_id
      AND p.account_type = 'staff'
      AND p.account_status = 'active'
  ) THEN
    RAISE EXCEPTION 'Authenticated active staff actor profile is required'
      USING ERRCODE = '22023';
  END IF;

  IF p_actor_role NOT IN ('admin', 'content_manager') THEN
    RAISE EXCEPTION 'Insufficient role % to update source document expected question count', p_actor_role
      USING ERRCODE = '22023';
  END IF;

  IF p_expected_question_count IS NOT NULL AND (p_expected_question_count < 1 OR p_expected_question_count > 500) THEN
    RAISE EXCEPTION 'expected_question_count must be between 1 and 500 (or NULL)'
      USING ERRCODE = '23514';
  END IF;

  SELECT * INTO v_curr
  FROM public.source_documents
  WHERE id = p_source_document_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Source document % not found', p_source_document_id USING ERRCODE = 'P0002';
  END IF;

  v_now := clock_timestamp();

  UPDATE public.source_documents
  SET
    expected_question_count = p_expected_question_count,
    expected_question_count_verified_by = CASE WHEN p_expected_question_count IS NULL THEN NULL ELSE p_actor_user_id END,
    expected_question_count_verified_at = CASE WHEN p_expected_question_count IS NULL THEN NULL ELSE v_now END,
    updated_at = v_now
  WHERE id = p_source_document_id
  RETURNING * INTO v_updated;

  INSERT INTO public.admin_audit_logs (
    actor_user_id, actor_role, action, target_type, target_id, metadata_json
  ) VALUES (
    p_actor_user_id, p_actor_role, 'INGESTION_DOCUMENT_EXPECTED_COUNT_UPDATED',
    'source_document', p_source_document_id::text,
    jsonb_build_object(
      'previousExpectedQuestionCount', v_curr.expected_question_count,
      'expectedQuestionCount', v_updated.expected_question_count
    )
  );

  RETURN NEXT v_updated;
END;
$$;

REVOKE ALL ON FUNCTION public.admin_set_source_document_expected_questions_tx(
  UUID, TEXT, UUID, INT
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_set_source_document_expected_questions_tx(
  UUID, TEXT, UUID, INT
) TO service_role;

ALTER TABLE public.source_documents
  DROP CONSTRAINT IF EXISTS chk_source_documents_expected_count_attestation,
  DROP COLUMN IF EXISTS expected_question_count_attested_at,
  DROP COLUMN IF EXISTS expected_question_count_attested_by,
  DROP COLUMN IF EXISTS expected_question_count_pdf_compared;

COMMIT;
