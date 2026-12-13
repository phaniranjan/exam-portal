-- Migration: 013_pdf_ingestion_pipeline.sql
-- Description: Phase 3.0 PDF Ingestion Pipeline Foundation —
--   1. Private object-storage bucket definitions (when Supabase storage schema is present) for
--      source PDFs and rendered page/diagram review artifacts.
--   2. Durable batch, source document (SHA-256 non-unique index + scoped duplicate uniqueness),
--      and SKIP LOCKED ingestion job queue tables (ingestion_batches, source_documents, ingestion_jobs).
--   3. Untrusted draft pool (extracted_questions) and append-only audit log (content_review_history)
--      with mandatory four-eyes approval, copyright verification, and ZERO auto-publication.
--   4. Atomic worker & admin RPCs with least-privilege service_role-only execution grants.

BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

-- ============================================================================
-- 1. Optional Private Storage Buckets (Supabase Storage Environments)
-- ============================================================================
DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM information_schema.tables
    WHERE table_schema = 'storage' AND table_name = 'buckets'
  ) THEN
    INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
    VALUES
      ('exam-source-pdfs', 'exam-source-pdfs', false, 52428800, ARRAY['application/pdf']),
      ('exam-ingestion-artifacts', 'exam-ingestion-artifacts', false, 20971520, ARRAY['image/png', 'image/jpeg', 'image/webp'])
    ON CONFLICT (id) DO UPDATE SET
      public = false;
  END IF;
END $$;

-- ============================================================================
-- 2. Ingestion Batches, Source Documents, and Durable Job Queue
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.ingestion_batches (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL CHECK (btrim(name) <> '' AND char_length(name) <= 180),
  description TEXT NULL CHECK (description IS NULL OR char_length(description) <= 2000),
  total_documents INT NOT NULL CHECK (total_documents >= 1 AND total_documents <= 500),
  status TEXT NOT NULL DEFAULT 'QUEUED' CHECK (
    status IN ('QUEUED', 'IN_PROGRESS', 'COMPLETED', 'COMPLETED_WITH_FAILURES', 'CANCELLED', 'FAILED')
  ),
  created_by UUID NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  cancelled_by UUID NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  cancelled_at TIMESTAMPTZ NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  completed_at TIMESTAMPTZ NULL
);

CREATE INDEX IF NOT EXISTS idx_ingestion_batches_status_created
  ON public.ingestion_batches (status, created_at DESC);

CREATE TABLE IF NOT EXISTS public.source_documents (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  batch_id UUID NOT NULL REFERENCES public.ingestion_batches(id) ON DELETE RESTRICT,
  exam_id UUID NOT NULL REFERENCES public.exams(id) ON DELETE RESTRICT,
  target_class INT NOT NULL CHECK (target_class IN (6, 9)),
  year INT NOT NULL CHECK (year >= 1990 AND year <= 2100),
  language_code TEXT NOT NULL DEFAULT 'en' CHECK (language_code IN ('en', 'hi', 'bilingual_en_hi')),
  historical_paper_id UUID NULL REFERENCES public.test_papers(id) ON DELETE RESTRICT,
  original_filename TEXT NOT NULL CHECK (btrim(original_filename) <> '' AND char_length(original_filename) <= 255),
  storage_bucket TEXT NOT NULL DEFAULT 'exam-source-pdfs' CHECK (btrim(storage_bucket) <> ''),
  storage_object_path TEXT NOT NULL UNIQUE CHECK (btrim(storage_object_path) <> ''),
  mime_type TEXT NOT NULL CHECK (mime_type = 'application/pdf'),
  file_size_bytes BIGINT NOT NULL CHECK (file_size_bytes > 0 AND file_size_bytes <= 52428800),
  sha256_checksum TEXT NOT NULL CHECK (sha256_checksum ~ '^[0-9a-f]{64}$'),
  reprocess_revision INT NOT NULL DEFAULT 1 CHECK (reprocess_revision >= 1),
  page_count INT NULL CHECK (page_count IS NULL OR (page_count >= 1 AND page_count <= 300)),
  pdf_kind TEXT NOT NULL DEFAULT 'UNKNOWN' CHECK (pdf_kind IN ('DIGITAL', 'SCANNED', 'MIXED', 'UNKNOWN')),
  official_source TEXT NOT NULL CHECK (btrim(official_source) <> '' AND char_length(official_source) <= 180),
  official_source_url TEXT NULL CHECK (official_source_url IS NULL OR char_length(official_source_url) <= 500),
  copyright_verified BOOLEAN NOT NULL DEFAULT false,
  rights_notes TEXT NULL CHECK (rights_notes IS NULL OR char_length(rights_notes) <= 2000),
  duplicate_resolution TEXT NOT NULL DEFAULT 'UNIQUE' CHECK (
    duplicate_resolution IN ('UNIQUE', 'LINKED_REUSE', 'EXPLICIT_REPROCESS', 'METADATA_CONFLICT_RESOLVED')
  ),
  uploaded_by UUID NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT uq_source_documents_checksum_paper_rev UNIQUE (
    sha256_checksum,
    exam_id,
    target_class,
    year,
    reprocess_revision
  )
);

-- Non-unique SHA-256 index enables fast duplicate binary detection across batches/years
CREATE INDEX IF NOT EXISTS idx_source_documents_sha256
  ON public.source_documents (sha256_checksum);

CREATE INDEX IF NOT EXISTS idx_source_documents_exam_class_year
  ON public.source_documents (exam_id, target_class, year DESC);

CREATE INDEX IF NOT EXISTS idx_source_documents_batch
  ON public.source_documents (batch_id, created_at ASC);

DROP TRIGGER IF EXISTS trg_source_documents_exam_class_guard ON public.source_documents;
CREATE TRIGGER trg_source_documents_exam_class_guard
  BEFORE INSERT OR UPDATE OF exam_id, target_class ON public.source_documents
  FOR EACH ROW
  EXECUTE FUNCTION public.guard_taxonomy_exam_class_membership();

CREATE TABLE IF NOT EXISTS public.ingestion_jobs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  batch_id UUID NOT NULL REFERENCES public.ingestion_batches(id) ON DELETE RESTRICT,
  source_document_id UUID NOT NULL REFERENCES public.source_documents(id) ON DELETE RESTRICT,
  status TEXT NOT NULL DEFAULT 'QUEUED' CHECK (
    status IN ('QUEUED', 'PROCESSING', 'EXTRACTED', 'FAILED', 'CANCELLED', 'DEAD_LETTER')
  ),
  attempt_count INT NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  max_attempts INT NOT NULL DEFAULT 3 CHECK (max_attempts >= 1 AND max_attempts <= 10),
  next_retry_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  worker_id TEXT NULL CHECK (worker_id IS NULL OR btrim(worker_id) <> ''),
  lease_expires_at TIMESTAMPTZ NULL,
  last_heartbeat_at TIMESTAMPTZ NULL,
  cancelled_by UUID NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  cancelled_at TIMESTAMPTZ NULL,
  error_code TEXT NULL,
  error_message TEXT NULL,
  extraction_summary_json JSONB NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(extraction_summary_json) = 'object'),
  started_at TIMESTAMPTZ NULL,
  completed_at TIMESTAMPTZ NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_ingestion_jobs_active_doc
  ON public.ingestion_jobs (source_document_id)
  WHERE status IN ('QUEUED', 'PROCESSING');

CREATE INDEX IF NOT EXISTS idx_ingestion_jobs_claimable
  ON public.ingestion_jobs (next_retry_at ASC, created_at ASC)
  WHERE status = 'QUEUED';

CREATE INDEX IF NOT EXISTS idx_ingestion_jobs_lease_expiry
  ON public.ingestion_jobs (lease_expires_at ASC)
  WHERE status = 'PROCESSING';

CREATE INDEX IF NOT EXISTS idx_ingestion_jobs_batch_status
  ON public.ingestion_jobs (batch_id, status);

-- ============================================================================
-- 3. Untrusted Extracted Draft Pool & Immutable Review Audit Trail
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.extracted_questions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  batch_id UUID NOT NULL REFERENCES public.ingestion_batches(id) ON DELETE RESTRICT,
  source_document_id UUID NOT NULL REFERENCES public.source_documents(id) ON DELETE RESTRICT,
  ingestion_job_id UUID NULL REFERENCES public.ingestion_jobs(id) ON DELETE RESTRICT,
  extraction_origin TEXT NOT NULL CHECK (extraction_origin IN ('AUTO_EXTRACTED', 'MANUAL_FALLBACK')),
  source_page INT NOT NULL CHECK (source_page >= 1),
  question_number INT NOT NULL CHECK (question_number >= 1),
  page_image_path TEXT NULL,
  bbox_json JSONB NULL CHECK (bbox_json IS NULL OR jsonb_typeof(bbox_json) = 'object'),
  cropped_diagram_path TEXT NULL,
  raw_extraction_json JSONB NULL,
  question_text TEXT NOT NULL CHECK (btrim(question_text) <> ''),
  options JSONB NOT NULL CHECK (jsonb_typeof(options) = 'object'),
  suggested_correct_option VARCHAR(10) NULL CHECK (
    suggested_correct_option IS NULL OR suggested_correct_option IN ('A', 'B', 'C', 'D')
  ),
  suggested_marks NUMERIC NOT NULL DEFAULT 1 CHECK (suggested_marks >= 0),
  suggested_negative_marks NUMERIC NOT NULL DEFAULT 0 CHECK (suggested_negative_marks >= 0),
  suggested_explanation TEXT NULL,
  passage_text TEXT NULL,
  language_code TEXT NOT NULL DEFAULT 'en' CHECK (language_code IN ('en', 'hi', 'bilingual_en_hi')),
  suggested_subject_id UUID NULL REFERENCES public.subjects(id) ON DELETE RESTRICT,
  suggested_section_id UUID NULL REFERENCES public.exam_sections(id) ON DELETE RESTRICT,
  suggested_topic_label TEXT NULL,
  suggested_difficulty TEXT NULL CHECK (
    suggested_difficulty IS NULL OR suggested_difficulty IN ('easy', 'medium', 'difficult')
  ),
  confidence_score NUMERIC NULL CHECK (
    confidence_score IS NULL OR (confidence_score >= 0 AND confidence_score <= 1)
  ),
  text_fingerprint TEXT NULL,
  near_duplicate_candidate_ids JSONB NOT NULL DEFAULT '[]'::jsonb CHECK (
    jsonb_typeof(near_duplicate_candidate_ids) = 'array'
  ),
  extraction_flags TEXT[] NOT NULL DEFAULT '{}'::TEXT[],
  validation_errors JSONB NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(validation_errors) = 'array'),
  review_status TEXT NOT NULL DEFAULT 'PENDING' CHECK (
    review_status IN ('PENDING', 'EDITED', 'IN_REVIEW', 'APPROVED', 'REJECTED', 'PROMOTED')
  ),
  prepared_by UUID NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  reviewed_by UUID NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  approved_by UUID NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  review_notes TEXT NULL,
  reviewed_at TIMESTAMPTZ NULL,
  approved_at TIMESTAMPTZ NULL,
  promoted_question_id UUID NULL REFERENCES public.questions(id) ON DELETE RESTRICT,
  promoted_question_version_id UUID NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT fk_extracted_questions_promoted_qv
    FOREIGN KEY (promoted_question_version_id, promoted_question_id)
    REFERENCES public.question_versions (id, question_id)
    ON DELETE RESTRICT,
  CONSTRAINT chk_extracted_questions_four_eyes CHECK (
    approved_by IS NULL
    OR (prepared_by IS NOT NULL AND prepared_by IS DISTINCT FROM approved_by)
  ),
  CONSTRAINT chk_extracted_questions_auto_raw_json CHECK (
    extraction_origin <> 'AUTO_EXTRACTED' OR raw_extraction_json IS NOT NULL
  ),
  CONSTRAINT chk_extracted_questions_promotion_requires_approval CHECK (
    (promoted_question_version_id IS NULL) = (review_status <> 'PROMOTED')
    AND (promoted_question_id IS NULL) = (review_status <> 'PROMOTED')
    AND (
      review_status NOT IN ('APPROVED', 'PROMOTED')
      OR (
        approved_by IS NOT NULL
        AND approved_at IS NOT NULL
        AND prepared_by IS DISTINCT FROM approved_by
      )
    )
  )
);

CREATE INDEX IF NOT EXISTS idx_extracted_questions_review_queue
  ON public.extracted_questions (review_status, confidence_score ASC NULLS FIRST, created_at ASC);

CREATE INDEX IF NOT EXISTS idx_extracted_questions_source_doc_page
  ON public.extracted_questions (source_document_id, source_page ASC, question_number ASC);

CREATE INDEX IF NOT EXISTS idx_extracted_questions_fingerprint
  ON public.extracted_questions (text_fingerprint)
  WHERE text_fingerprint IS NOT NULL;

CREATE OR REPLACE FUNCTION public.guard_extracted_questions_lifecycle()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'extracted_questions preserve provenance history and cannot be deleted directly'
      USING ERRCODE = '22023';
  END IF;

  IF NEW.id IS DISTINCT FROM OLD.id
     OR NEW.batch_id IS DISTINCT FROM OLD.batch_id
     OR NEW.source_document_id IS DISTINCT FROM OLD.source_document_id
     OR NEW.ingestion_job_id IS DISTINCT FROM OLD.ingestion_job_id
     OR NEW.extraction_origin IS DISTINCT FROM OLD.extraction_origin
     OR NEW.raw_extraction_json IS DISTINCT FROM OLD.raw_extraction_json
     OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'Cannot mutate immutable extracted_questions provenance fields'
      USING ERRCODE = '22023';
  END IF;

  IF OLD.review_status = 'PROMOTED' THEN
    RAISE EXCEPTION 'Promoted extracted_questions records are terminal and immutable'
      USING ERRCODE = '22023';
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.guard_extracted_questions_lifecycle() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_extracted_questions_lifecycle_guard ON public.extracted_questions;
CREATE TRIGGER trg_extracted_questions_lifecycle_guard
  BEFORE UPDATE OR DELETE ON public.extracted_questions
  FOR EACH ROW
  EXECUTE FUNCTION public.guard_extracted_questions_lifecycle();

CREATE TABLE IF NOT EXISTS public.content_review_history (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  extracted_question_id UUID NOT NULL REFERENCES public.extracted_questions(id) ON DELETE RESTRICT,
  actor_user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  actor_role TEXT NOT NULL CHECK (actor_role IN ('admin', 'content_manager', 'reviewer', 'system_worker')),
  action TEXT NOT NULL CHECK (
    action IN (
      'AUTO_EXTRACTED',
      'MANUAL_FALLBACK_CREATED',
      'EDITED',
      'SUBMITTED_FOR_REVIEW',
      'APPROVED',
      'REJECTED',
      'PROMOTED'
    )
  ),
  diff_json JSONB NOT NULL DEFAULT '{}'::jsonb CHECK (
    jsonb_typeof(diff_json) = 'object'
    AND NOT public.jsonb_contains_sensitive_metadata_key(diff_json)
  ),
  notes TEXT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_content_review_history_draft
  ON public.content_review_history (extracted_question_id, created_at DESC);

CREATE OR REPLACE FUNCTION public.prevent_content_review_history_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  RAISE EXCEPTION 'content_review_history is append-only and cannot be updated or deleted'
    USING ERRCODE = '22023';
END;
$$;

REVOKE ALL ON FUNCTION public.prevent_content_review_history_mutation() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_content_review_history_immutable ON public.content_review_history;
CREATE TRIGGER trg_content_review_history_immutable
  BEFORE UPDATE OR DELETE ON public.content_review_history
  FOR EACH ROW
  EXECUTE FUNCTION public.prevent_content_review_history_mutation();

-- ============================================================================
-- 4. Least-Privilege RLS & Grants (Zero anon/authenticated Access)
-- ============================================================================
ALTER TABLE public.ingestion_batches ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.source_documents ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ingestion_jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.extracted_questions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.content_review_history ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.ingestion_batches,
  public.source_documents,
  public.ingestion_jobs,
  public.extracted_questions,
  public.content_review_history
  FROM PUBLIC, anon, authenticated;

GRANT ALL ON public.ingestion_batches,
  public.source_documents,
  public.ingestion_jobs,
  public.extracted_questions,
  public.content_review_history
  TO service_role;

-- ============================================================================
-- 5. Batch Status Aggregation Helper & Atomic Ingestion RPCs
-- ============================================================================
CREATE OR REPLACE FUNCTION public.recompute_ingestion_batch_status(p_batch_id UUID)
RETURNS public.ingestion_batches
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
  v_batch public.ingestion_batches%ROWTYPE;
  v_total INT := 0;
  v_queued INT := 0;
  v_processing INT := 0;
  v_extracted INT := 0;
  v_failed INT := 0;
  v_cancelled INT := 0;
  v_next_status TEXT;
  v_now TIMESTAMPTZ := clock_timestamp();
BEGIN
  SELECT * INTO v_batch
  FROM public.ingestion_batches
  WHERE id = p_batch_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Ingestion batch % not found', p_batch_id USING ERRCODE = 'P0002';
  END IF;

  SELECT
    COUNT(*)::INT,
    COUNT(*) FILTER (WHERE status = 'QUEUED')::INT,
    COUNT(*) FILTER (WHERE status = 'PROCESSING')::INT,
    COUNT(*) FILTER (WHERE status = 'EXTRACTED')::INT,
    COUNT(*) FILTER (WHERE status IN ('FAILED', 'DEAD_LETTER'))::INT,
    COUNT(*) FILTER (WHERE status = 'CANCELLED')::INT
  INTO v_total, v_queued, v_processing, v_extracted, v_failed, v_cancelled
  FROM public.ingestion_jobs
  WHERE batch_id = p_batch_id;

  IF v_total = 0 THEN
    v_next_status := v_batch.status;
  ELSIF (v_queued + v_processing) > 0 THEN
    IF v_processing > 0 OR v_extracted > 0 OR v_failed > 0 OR v_cancelled > 0 THEN
      v_next_status := 'IN_PROGRESS';
    ELSE
      v_next_status := 'QUEUED';
    END IF;
  ELSE
    IF v_extracted = v_total THEN
      v_next_status := 'COMPLETED';
    ELSIF v_extracted > 0 THEN
      v_next_status := 'COMPLETED_WITH_FAILURES';
    ELSIF v_cancelled = v_total THEN
      v_next_status := 'CANCELLED';
    ELSE
      v_next_status := 'FAILED';
    END IF;
  END IF;

  UPDATE public.ingestion_batches
  SET
    status = v_next_status,
    completed_at = CASE
      WHEN v_next_status IN ('COMPLETED', 'COMPLETED_WITH_FAILURES', 'CANCELLED', 'FAILED')
        THEN COALESCE(completed_at, v_now)
      ELSE NULL
    END,
    updated_at = v_now
  WHERE id = p_batch_id
  RETURNING * INTO v_batch;

  RETURN v_batch;
END;
$$;

CREATE OR REPLACE FUNCTION public.ingestion_create_batch_document_and_job_tx(
  p_actor_user_id UUID,
  p_actor_role TEXT,
  p_batch_id UUID,
  p_batch_name TEXT,
  p_total_documents INT,
  p_exam_id UUID,
  p_target_class INT,
  p_year INT,
  p_language_code TEXT,
  p_historical_paper_id UUID,
  p_original_filename TEXT,
  p_storage_bucket TEXT,
  p_storage_object_path TEXT,
  p_file_size_bytes BIGINT,
  p_sha256_checksum TEXT,
  p_reprocess_revision INT,
  p_pdf_kind TEXT,
  p_official_source TEXT,
  p_official_source_url TEXT,
  p_copyright_verified BOOLEAN,
  p_rights_notes TEXT,
  p_duplicate_resolution TEXT,
  p_enqueue_job BOOLEAN DEFAULT true
)
RETURNS JSONB
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
  v_batch_id UUID := COALESCE(p_batch_id, gen_random_uuid());
  v_batch public.ingestion_batches%ROWTYPE;
  v_doc public.source_documents%ROWTYPE;
  v_job public.ingestion_jobs%ROWTYPE;
  v_paper public.test_papers%ROWTYPE;
  v_now TIMESTAMPTZ := clock_timestamp();
BEGIN
  IF p_actor_role NOT IN ('admin', 'content_manager') THEN
    RAISE EXCEPTION 'Role % is not authorized to register ingestion PDFs', p_actor_role
      USING ERRCODE = '22023';
  END IF;

  IF p_historical_paper_id IS NOT NULL THEN
    SELECT * INTO v_paper
    FROM public.test_papers
    WHERE id = p_historical_paper_id;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Referenced historical paper % not found', p_historical_paper_id
        USING ERRCODE = 'P0002';
    END IF;
    IF v_paper.exam_id IS DISTINCT FROM p_exam_id OR v_paper.target_class IS DISTINCT FROM p_target_class THEN
      RAISE EXCEPTION 'Source document exam/class conflicts with historical paper %', p_historical_paper_id
        USING ERRCODE = '23514';
    END IF;
  END IF;

  INSERT INTO public.ingestion_batches (
    id, name, total_documents, status, created_by, created_at, updated_at
  ) VALUES (
    v_batch_id, btrim(p_batch_name), p_total_documents, 'QUEUED', p_actor_user_id, v_now, v_now
  )
  ON CONFLICT (id) DO NOTHING;

  INSERT INTO public.source_documents (
    batch_id,
    exam_id,
    target_class,
    year,
    language_code,
    historical_paper_id,
    original_filename,
    storage_bucket,
    storage_object_path,
    mime_type,
    file_size_bytes,
    sha256_checksum,
    reprocess_revision,
    pdf_kind,
    official_source,
    official_source_url,
    copyright_verified,
    rights_notes,
    duplicate_resolution,
    uploaded_by,
    created_at,
    updated_at
  ) VALUES (
    v_batch_id,
    p_exam_id,
    p_target_class,
    p_year,
    p_language_code,
    p_historical_paper_id,
    btrim(p_original_filename),
    COALESCE(NULLIF(btrim(COALESCE(p_storage_bucket, '')), ''), 'exam-source-pdfs'),
    btrim(p_storage_object_path),
    'application/pdf',
    p_file_size_bytes,
    lower(btrim(p_sha256_checksum)),
    COALESCE(p_reprocess_revision, 1),
    COALESCE(NULLIF(btrim(COALESCE(p_pdf_kind, '')), ''), 'UNKNOWN'),
    btrim(p_official_source),
    NULLIF(btrim(COALESCE(p_official_source_url, '')), ''),
    COALESCE(p_copyright_verified, false),
    NULLIF(btrim(COALESCE(p_rights_notes, '')), ''),
    COALESCE(NULLIF(btrim(COALESCE(p_duplicate_resolution, '')), ''), 'UNIQUE'),
    p_actor_user_id,
    v_now,
    v_now
  )
  RETURNING * INTO v_doc;

  IF p_enqueue_job THEN
    INSERT INTO public.ingestion_jobs (
      batch_id, source_document_id, status, attempt_count, max_attempts, next_retry_at, created_at, updated_at
    ) VALUES (
      v_batch_id, v_doc.id, 'QUEUED', 0, 3, v_now, v_now, v_now
    )
    RETURNING * INTO v_job;
  END IF;

  SELECT * INTO v_batch FROM public.recompute_ingestion_batch_status(v_batch_id);

  INSERT INTO public.admin_audit_logs (
    actor_user_id, actor_role, action, target_type, target_id, metadata_json
  ) VALUES (
    p_actor_user_id,
    p_actor_role,
    'INGESTION_DOCUMENT_REGISTERED',
    'source_document',
    v_doc.id::text,
    jsonb_build_object(
      'batchId', v_batch.id,
      'examId', v_doc.exam_id,
      'targetClass', v_doc.target_class,
      'year', v_doc.year,
      'reprocessRevision', v_doc.reprocess_revision,
      'sha256Checksum', v_doc.sha256_checksum,
      'enqueueJob', p_enqueue_job
    )
  );

  RETURN jsonb_build_object(
    'batch', to_jsonb(v_batch),
    'sourceDocument', to_jsonb(v_doc),
    'job', CASE WHEN v_job.id IS NOT NULL THEN to_jsonb(v_job) ELSE NULL END
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.ingestion_claim_next_job_tx(
  p_worker_id TEXT,
  p_lease_seconds INT DEFAULT 300
)
RETURNS JSONB
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
  v_worker TEXT := NULLIF(btrim(COALESCE(p_worker_id, '')), '');
  v_now TIMESTAMPTZ := clock_timestamp();
  v_job public.ingestion_jobs%ROWTYPE;
  v_doc public.source_documents%ROWTYPE;
BEGIN
  IF v_worker IS NULL THEN
    RAISE EXCEPTION 'worker_id is required to claim an ingestion job' USING ERRCODE = '23514';
  END IF;
  IF p_lease_seconds IS NULL OR p_lease_seconds < 30 OR p_lease_seconds > 3600 THEN
    RAISE EXCEPTION 'lease_seconds must be between 30 and 3600' USING ERRCODE = '23514';
  END IF;

  SELECT j.* INTO v_job
  FROM public.ingestion_jobs j
  WHERE j.status = 'QUEUED'
    AND j.next_retry_at <= v_now
  ORDER BY j.next_retry_at ASC, j.created_at ASC
  FOR UPDATE OF j SKIP LOCKED
  LIMIT 1;

  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  UPDATE public.ingestion_jobs
  SET
    status = 'PROCESSING',
    attempt_count = attempt_count + 1,
    worker_id = v_worker,
    lease_expires_at = v_now + make_interval(secs => p_lease_seconds),
    last_heartbeat_at = v_now,
    started_at = COALESCE(started_at, v_now),
    error_code = NULL,
    error_message = NULL,
    updated_at = v_now
  WHERE id = v_job.id
  RETURNING * INTO v_job;

  SELECT * INTO v_doc
  FROM public.source_documents
  WHERE id = v_job.source_document_id;

  PERFORM public.recompute_ingestion_batch_status(v_job.batch_id);

  RETURN jsonb_build_object(
    'job', to_jsonb(v_job),
    'sourceDocument', to_jsonb(v_doc)
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.ingestion_reclaim_expired_leases_tx(
  p_backoff_base_seconds INT DEFAULT 60
)
RETURNS INT
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
  v_now TIMESTAMPTZ := clock_timestamp();
  v_job RECORD;
  v_reclaimed INT := 0;
  v_affected_batches UUID[] := ARRAY[]::UUID[];
  v_batch_id UUID;
BEGIN
  FOR v_job IN
    SELECT id, batch_id, attempt_count, max_attempts
    FROM public.ingestion_jobs
    WHERE status = 'PROCESSING'
      AND lease_expires_at < v_now
    ORDER BY lease_expires_at ASC
    FOR UPDATE SKIP LOCKED
  LOOP
    IF v_job.attempt_count >= v_job.max_attempts THEN
      UPDATE public.ingestion_jobs
      SET
        status = 'DEAD_LETTER',
        worker_id = NULL,
        lease_expires_at = NULL,
        error_code = 'LEASE_EXPIRED_MAX_ATTEMPTS',
        error_message = 'Worker lease expired after reaching max_attempts.',
        completed_at = v_now,
        updated_at = v_now
      WHERE id = v_job.id;
    ELSE
      UPDATE public.ingestion_jobs
      SET
        status = 'QUEUED',
        worker_id = NULL,
        lease_expires_at = NULL,
        next_retry_at = v_now + make_interval(
          secs => GREATEST(10, COALESCE(p_backoff_base_seconds, 60) * POWER(2, GREATEST(0, v_job.attempt_count - 1))::INT)
        ),
        error_code = 'LEASE_EXPIRED',
        error_message = 'Worker lease expired; job requeued for retry.',
        updated_at = v_now
      WHERE id = v_job.id;
    END IF;

    v_reclaimed := v_reclaimed + 1;
    IF NOT (v_job.batch_id = ANY(v_affected_batches)) THEN
      v_affected_batches := array_append(v_affected_batches, v_job.batch_id);
    END IF;
  END LOOP;

  FOREACH v_batch_id IN ARRAY v_affected_batches
  LOOP
    PERFORM public.recompute_ingestion_batch_status(v_batch_id);
  END LOOP;

  RETURN v_reclaimed;
END;
$$;

CREATE OR REPLACE FUNCTION public.ingestion_heartbeat_job_tx(
  p_job_id UUID,
  p_worker_id TEXT,
  p_lease_seconds INT DEFAULT 300
)
RETURNS JSONB
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
  v_now TIMESTAMPTZ := clock_timestamp();
  v_job public.ingestion_jobs%ROWTYPE;
BEGIN
  SELECT * INTO v_job
  FROM public.ingestion_jobs
  WHERE id = p_job_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Ingestion job % not found', p_job_id USING ERRCODE = 'P0002';
  END IF;

  IF v_job.status <> 'PROCESSING' OR v_job.worker_id IS DISTINCT FROM p_worker_id THEN
    RETURN jsonb_build_object('ok', false, 'status', v_job.status);
  END IF;

  UPDATE public.ingestion_jobs
  SET
    lease_expires_at = v_now + make_interval(secs => GREATEST(30, COALESCE(p_lease_seconds, 300))),
    last_heartbeat_at = v_now,
    updated_at = v_now
  WHERE id = p_job_id
  RETURNING * INTO v_job;

  RETURN jsonb_build_object('ok', true, 'status', v_job.status, 'leaseExpiresAt', v_job.lease_expires_at);
END;
$$;

CREATE OR REPLACE FUNCTION public.ingestion_complete_job_tx(
  p_job_id UUID,
  p_worker_id TEXT,
  p_page_count INT,
  p_pdf_kind TEXT,
  p_extracted_questions JSONB,
  p_extraction_summary JSONB DEFAULT '{}'::jsonb
)
RETURNS JSONB
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
  v_now TIMESTAMPTZ := clock_timestamp();
  v_job public.ingestion_jobs%ROWTYPE;
  v_doc public.source_documents%ROWTYPE;
  v_batch public.ingestion_batches%ROWTYPE;
  v_item JSONB;
  v_inserted public.extracted_questions%ROWTYPE;
  v_inserted_count INT := 0;
BEGIN
  SELECT * INTO v_job
  FROM public.ingestion_jobs
  WHERE id = p_job_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Ingestion job % not found', p_job_id USING ERRCODE = 'P0002';
  END IF;

  IF v_job.status <> 'PROCESSING' OR v_job.worker_id IS DISTINCT FROM p_worker_id THEN
    RAISE EXCEPTION 'Job % cannot be completed by worker % in status %',
      p_job_id, p_worker_id, v_job.status
      USING ERRCODE = '40001';
  END IF;

  IF p_extracted_questions IS NULL OR jsonb_typeof(p_extracted_questions) <> 'array' THEN
    RAISE EXCEPTION 'p_extracted_questions must be a JSON array' USING ERRCODE = '23514';
  END IF;

  SELECT * INTO v_doc
  FROM public.source_documents
  WHERE id = v_job.source_document_id
  FOR UPDATE;

  UPDATE public.source_documents
  SET
    page_count = COALESCE(p_page_count, page_count),
    pdf_kind = COALESCE(NULLIF(btrim(COALESCE(p_pdf_kind, '')), ''), pdf_kind),
    updated_at = v_now
  WHERE id = v_doc.id
  RETURNING * INTO v_doc;

  FOR v_item IN SELECT value FROM jsonb_array_elements(p_extracted_questions)
  LOOP
    -- Advisory AI drafts ALWAYS land as PENDING in extracted_questions (zero auto-publish / zero question_versions write)
    INSERT INTO public.extracted_questions (
      batch_id,
      source_document_id,
      ingestion_job_id,
      extraction_origin,
      source_page,
      question_number,
      page_image_path,
      bbox_json,
      cropped_diagram_path,
      raw_extraction_json,
      question_text,
      options,
      suggested_correct_option,
      suggested_marks,
      suggested_negative_marks,
      suggested_explanation,
      passage_text,
      language_code,
      suggested_topic_label,
      suggested_difficulty,
      confidence_score,
      text_fingerprint,
      near_duplicate_candidate_ids,
      extraction_flags,
      validation_errors,
      review_status,
      prepared_by,
      approved_by,
      approved_at,
      created_at,
      updated_at
    ) VALUES (
      v_job.batch_id,
      v_doc.id,
      v_job.id,
      'AUTO_EXTRACTED',
      (v_item ->> 'sourcePage')::INT,
      (v_item ->> 'questionNumber')::INT,
      NULLIF(v_item ->> 'pageImagePath', ''),
      CASE WHEN v_item ? 'bbox' AND jsonb_typeof(v_item -> 'bbox') = 'object' THEN v_item -> 'bbox' ELSE NULL END,
      NULLIF(v_item ->> 'croppedDiagramPath', ''),
      COALESCE(v_item -> 'rawExtraction', v_item),
      v_item ->> 'questionText',
      COALESCE(v_item -> 'options', '{}'::jsonb),
      NULLIF(upper(btrim(COALESCE(v_item ->> 'suggestedCorrectOption', ''))), ''),
      COALESCE((v_item ->> 'suggestedMarks')::NUMERIC, 1),
      COALESCE((v_item ->> 'suggestedNegativeMarks')::NUMERIC, 0),
      NULLIF(v_item ->> 'suggestedExplanation', ''),
      NULLIF(v_item ->> 'passageText', ''),
      COALESCE(NULLIF(v_item ->> 'languageCode', ''), v_doc.language_code),
      NULLIF(v_item ->> 'suggestedTopicLabel', ''),
      NULLIF(v_item ->> 'suggestedDifficulty', ''),
      CASE WHEN v_item ? 'confidenceScore' AND (v_item ->> 'confidenceScore') IS NOT NULL
        THEN (v_item ->> 'confidenceScore')::NUMERIC ELSE NULL END,
      NULLIF(v_item ->> 'textFingerprint', ''),
      COALESCE(v_item -> 'nearDuplicateCandidateIds', '[]'::jsonb),
      COALESCE(ARRAY(SELECT jsonb_array_elements_text(COALESCE(v_item -> 'extractionFlags', '[]'::jsonb))), '{}'::TEXT[]),
      COALESCE(v_item -> 'validationErrors', '[]'::jsonb),
      'PENDING',
      v_doc.uploaded_by,
      NULL,
      NULL,
      v_now,
      v_now
    )
    RETURNING * INTO v_inserted;

    INSERT INTO public.content_review_history (
      extracted_question_id, actor_user_id, actor_role, action, diff_json, notes, created_at
    ) VALUES (
      v_inserted.id,
      v_doc.uploaded_by,
      'system_worker',
      'AUTO_EXTRACTED',
      jsonb_build_object(
        'sourcePage', v_inserted.source_page,
        'questionNumber', v_inserted.question_number,
        'confidenceScore', v_inserted.confidence_score
      ),
      'Extracted asynchronously by Python Gemini worker as untrusted draft.',
      v_now
    );

    v_inserted_count := v_inserted_count + 1;
  END LOOP;

  UPDATE public.ingestion_jobs
  SET
    status = 'EXTRACTED',
    worker_id = NULL,
    lease_expires_at = NULL,
    extraction_summary_json = COALESCE(p_extraction_summary, '{}'::jsonb),
    completed_at = v_now,
    updated_at = v_now
  WHERE id = p_job_id
  RETURNING * INTO v_job;

  SELECT * INTO v_batch FROM public.recompute_ingestion_batch_status(v_job.batch_id);

  RETURN jsonb_build_object(
    'job', to_jsonb(v_job),
    'batch', to_jsonb(v_batch),
    'insertedCount', v_inserted_count
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.ingestion_fail_job_tx(
  p_job_id UUID,
  p_worker_id TEXT,
  p_error_code TEXT,
  p_error_message TEXT,
  p_retryable BOOLEAN DEFAULT true,
  p_backoff_seconds INT DEFAULT 60
)
RETURNS JSONB
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
  v_now TIMESTAMPTZ := clock_timestamp();
  v_job public.ingestion_jobs%ROWTYPE;
  v_batch public.ingestion_batches%ROWTYPE;
  v_next_status TEXT;
BEGIN
  SELECT * INTO v_job
  FROM public.ingestion_jobs
  WHERE id = p_job_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Ingestion job % not found', p_job_id USING ERRCODE = 'P0002';
  END IF;

  IF v_job.status <> 'PROCESSING' OR v_job.worker_id IS DISTINCT FROM p_worker_id THEN
    RAISE EXCEPTION 'Job % cannot be marked failed by worker % in status %',
      p_job_id, p_worker_id, v_job.status
      USING ERRCODE = '40001';
  END IF;

  IF NOT COALESCE(p_retryable, true) THEN
    v_next_status := 'FAILED';
  ELSIF v_job.attempt_count >= v_job.max_attempts THEN
    v_next_status := 'DEAD_LETTER';
  ELSE
    v_next_status := 'QUEUED';
  END IF;

  UPDATE public.ingestion_jobs
  SET
    status = v_next_status,
    worker_id = NULL,
    lease_expires_at = NULL,
    next_retry_at = CASE
      WHEN v_next_status = 'QUEUED'
        THEN v_now + make_interval(secs => GREATEST(10, COALESCE(p_backoff_seconds, 60)))
      ELSE next_retry_at
    END,
    error_code = NULLIF(btrim(COALESCE(p_error_code, '')), ''),
    error_message = NULLIF(btrim(COALESCE(p_error_message, '')), ''),
    completed_at = CASE WHEN v_next_status IN ('FAILED', 'DEAD_LETTER') THEN v_now ELSE NULL END,
    updated_at = v_now
  WHERE id = p_job_id
  RETURNING * INTO v_job;

  SELECT * INTO v_batch FROM public.recompute_ingestion_batch_status(v_job.batch_id);

  RETURN jsonb_build_object('job', to_jsonb(v_job), 'batch', to_jsonb(v_batch));
END;
$$;

CREATE OR REPLACE FUNCTION public.ingestion_retry_or_cancel_job_tx(
  p_actor_user_id UUID,
  p_actor_role TEXT,
  p_job_id UUID,
  p_action TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
  v_now TIMESTAMPTZ := clock_timestamp();
  v_job public.ingestion_jobs%ROWTYPE;
  v_batch public.ingestion_batches%ROWTYPE;
BEGIN
  IF p_actor_role NOT IN ('admin', 'content_manager') THEN
    RAISE EXCEPTION 'Role % is not authorized to control ingestion jobs', p_actor_role
      USING ERRCODE = '22023';
  END IF;

  IF p_action NOT IN ('retry', 'cancel') THEN
    RAISE EXCEPTION 'Invalid job control action: %', p_action USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_job
  FROM public.ingestion_jobs
  WHERE id = p_job_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Ingestion job % not found', p_job_id USING ERRCODE = 'P0002';
  END IF;

  IF p_action = 'retry' THEN
    IF v_job.status NOT IN ('FAILED', 'DEAD_LETTER', 'CANCELLED') THEN
      RAISE EXCEPTION 'Only FAILED, DEAD_LETTER, or CANCELLED jobs can be retried (found %)', v_job.status
        USING ERRCODE = '22023';
    END IF;
    UPDATE public.ingestion_jobs
    SET
      status = 'QUEUED',
      max_attempts = GREATEST(max_attempts, attempt_count + 1),
      next_retry_at = v_now,
      worker_id = NULL,
      lease_expires_at = NULL,
      cancelled_by = NULL,
      cancelled_at = NULL,
      error_code = NULL,
      error_message = NULL,
      completed_at = NULL,
      updated_at = v_now
    WHERE id = p_job_id
    RETURNING * INTO v_job;
  ELSE
    IF v_job.status NOT IN ('QUEUED', 'PROCESSING') THEN
      RAISE EXCEPTION 'Only QUEUED or PROCESSING jobs can be cancelled (found %)', v_job.status
        USING ERRCODE = '22023';
    END IF;
    UPDATE public.ingestion_jobs
    SET
      status = 'CANCELLED',
      worker_id = NULL,
      lease_expires_at = NULL,
      cancelled_by = p_actor_user_id,
      cancelled_at = v_now,
      completed_at = v_now,
      updated_at = v_now
    WHERE id = p_job_id
    RETURNING * INTO v_job;
  END IF;

  SELECT * INTO v_batch FROM public.recompute_ingestion_batch_status(v_job.batch_id);

  INSERT INTO public.admin_audit_logs (
    actor_user_id, actor_role, action, target_type, target_id, metadata_json
  ) VALUES (
    p_actor_user_id,
    p_actor_role,
    'INGESTION_JOB_' || upper(p_action),
    'ingestion_job',
    v_job.id::text,
    jsonb_build_object('batchId', v_job.batch_id, 'status', v_job.status)
  );

  RETURN jsonb_build_object('job', to_jsonb(v_job), 'batch', to_jsonb(v_batch));
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_review_extracted_question_tx(
  p_actor_user_id UUID,
  p_actor_role TEXT,
  p_draft_id UUID,
  p_action TEXT,
  p_edits JSONB DEFAULT NULL,
  p_review_notes TEXT DEFAULT NULL
)
RETURNS SETOF public.extracted_questions
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
  v_now TIMESTAMPTZ := clock_timestamp();
  v_curr public.extracted_questions%ROWTYPE;
  v_updated public.extracted_questions%ROWTYPE;
  v_trimmed_notes TEXT := NULLIF(btrim(COALESCE(p_review_notes, '')), '');
  v_opt_val TEXT;
BEGIN
  IF p_actor_role NOT IN ('admin', 'content_manager', 'reviewer') THEN
    RAISE EXCEPTION 'Invalid admin actor_role: %', p_actor_role USING ERRCODE = '22023';
  END IF;

  IF p_action NOT IN ('edit', 'submit_for_review', 'approve', 'reject') THEN
    RAISE EXCEPTION 'Invalid draft review action: %', p_action USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_curr
  FROM public.extracted_questions
  WHERE id = p_draft_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Extracted question draft % not found', p_draft_id USING ERRCODE = 'P0002';
  END IF;

  IF v_curr.review_status = 'PROMOTED' THEN
    RAISE EXCEPTION 'Promoted draft % cannot be modified', p_draft_id USING ERRCODE = '22023';
  END IF;

  CASE p_action
    WHEN 'edit' THEN
      IF p_actor_role NOT IN ('admin', 'content_manager') THEN
        RAISE EXCEPTION 'Role % is not authorized to edit extracted drafts', p_actor_role
          USING ERRCODE = '22023';
      END IF;
      UPDATE public.extracted_questions
      SET
        question_text = COALESCE(NULLIF(btrim(COALESCE(p_edits ->> 'questionText', '')), ''), question_text),
        options = COALESCE(p_edits -> 'options', options),
        suggested_correct_option = CASE
          WHEN p_edits ? 'suggestedCorrectOption'
            THEN NULLIF(upper(btrim(COALESCE(p_edits ->> 'suggestedCorrectOption', ''))), '')
          ELSE suggested_correct_option
        END,
        suggested_marks = COALESCE((p_edits ->> 'suggestedMarks')::NUMERIC, suggested_marks),
        suggested_negative_marks = COALESCE((p_edits ->> 'suggestedNegativeMarks')::NUMERIC, suggested_negative_marks),
        suggested_explanation = CASE
          WHEN p_edits ? 'suggestedExplanation'
            THEN NULLIF(btrim(COALESCE(p_edits ->> 'suggestedExplanation', '')), '')
          ELSE suggested_explanation
        END,
        passage_text = CASE
          WHEN p_edits ? 'passageText'
            THEN NULLIF(btrim(COALESCE(p_edits ->> 'passageText', '')), '')
          ELSE passage_text
        END,
        suggested_subject_id = COALESCE((p_edits ->> 'suggestedSubjectId')::UUID, suggested_subject_id),
        suggested_section_id = COALESCE((p_edits ->> 'suggestedSectionId')::UUID, suggested_section_id),
        suggested_topic_label = CASE
          WHEN p_edits ? 'suggestedTopicLabel'
            THEN NULLIF(btrim(COALESCE(p_edits ->> 'suggestedTopicLabel', '')), '')
          ELSE suggested_topic_label
        END,
        suggested_difficulty = CASE
          WHEN p_edits ? 'suggestedDifficulty'
            THEN NULLIF(btrim(COALESCE(p_edits ->> 'suggestedDifficulty', '')), '')
          ELSE suggested_difficulty
        END,
        review_status = 'EDITED',
        prepared_by = p_actor_user_id,
        approved_by = NULL,
        approved_at = NULL,
        review_notes = COALESCE(v_trimmed_notes, review_notes),
        updated_at = v_now
      WHERE id = p_draft_id
      RETURNING * INTO v_updated;

      INSERT INTO public.content_review_history (
        extracted_question_id, actor_user_id, actor_role, action, diff_json, notes, created_at
      ) VALUES (
        p_draft_id, p_actor_user_id, p_actor_role, 'EDITED',
        jsonb_build_object('previousStatus', v_curr.review_status, 'nextStatus', 'EDITED'),
        v_trimmed_notes,
        v_now
      );

    WHEN 'submit_for_review' THEN
      IF p_actor_role NOT IN ('admin', 'content_manager') THEN
        RAISE EXCEPTION 'Role % is not authorized to submit extracted drafts', p_actor_role
          USING ERRCODE = '22023';
      END IF;
      IF v_curr.review_status NOT IN ('PENDING', 'EDITED', 'REJECTED') THEN
        RAISE EXCEPTION 'Only PENDING, EDITED, or REJECTED drafts can be submitted for review (found %)', v_curr.review_status
          USING ERRCODE = '22023';
      END IF;
      UPDATE public.extracted_questions
      SET
        review_status = 'IN_REVIEW',
        prepared_by = p_actor_user_id,
        approved_by = NULL,
        approved_at = NULL,
        review_notes = COALESCE(v_trimmed_notes, review_notes),
        updated_at = v_now
      WHERE id = p_draft_id
      RETURNING * INTO v_updated;

      INSERT INTO public.content_review_history (
        extracted_question_id, actor_user_id, actor_role, action, diff_json, notes, created_at
      ) VALUES (
        p_draft_id, p_actor_user_id, p_actor_role, 'SUBMITTED_FOR_REVIEW',
        jsonb_build_object('previousStatus', v_curr.review_status, 'nextStatus', 'IN_REVIEW'),
        v_trimmed_notes,
        v_now
      );

    WHEN 'approve' THEN
      IF p_actor_role NOT IN ('admin', 'reviewer') THEN
        RAISE EXCEPTION 'Role % is not authorized to approve extracted drafts', p_actor_role
          USING ERRCODE = '22023';
      END IF;
      IF v_curr.review_status NOT IN ('PENDING', 'EDITED', 'IN_REVIEW') THEN
        RAISE EXCEPTION 'Draft in % status cannot be approved', v_curr.review_status
          USING ERRCODE = '22023';
      END IF;
      IF v_curr.prepared_by = p_actor_user_id THEN
        RAISE EXCEPTION 'four_eyes violation: preparer cannot self-approve extracted question draft'
          USING ERRCODE = '23514';
      END IF;
      IF v_curr.suggested_correct_option NOT IN ('A', 'B', 'C', 'D') THEN
        RAISE EXCEPTION 'A verified suggested_correct_option (A/B/C/D) is required before approving draft'
          USING ERRCODE = '23514';
      END IF;
      v_opt_val := btrim(COALESCE(v_curr.options ->> v_curr.suggested_correct_option, ''));
      IF v_opt_val = '' THEN
        RAISE EXCEPTION 'Option text for verified answer option "%" cannot be empty', v_curr.suggested_correct_option
          USING ERRCODE = '23514';
      END IF;

      UPDATE public.extracted_questions
      SET
        review_status = 'APPROVED',
        reviewed_by = p_actor_user_id,
        approved_by = p_actor_user_id,
        reviewed_at = v_now,
        approved_at = v_now,
        review_notes = COALESCE(v_trimmed_notes, review_notes),
        updated_at = v_now
      WHERE id = p_draft_id
      RETURNING * INTO v_updated;

      INSERT INTO public.content_review_history (
        extracted_question_id, actor_user_id, actor_role, action, diff_json, notes, created_at
      ) VALUES (
        p_draft_id, p_actor_user_id, p_actor_role, 'APPROVED',
        jsonb_build_object('previousStatus', v_curr.review_status, 'nextStatus', 'APPROVED'),
        v_trimmed_notes,
        v_now
      );

      INSERT INTO public.admin_audit_logs (
        actor_user_id, actor_role, action, target_type, target_id, metadata_json
      ) VALUES (
        p_actor_user_id,
        p_actor_role,
        'INGESTION_DRAFT_APPROVED',
        'extracted_question',
        p_draft_id::text,
        jsonb_build_object('sourceDocumentId', v_curr.source_document_id, 'questionNumber', v_curr.question_number)
      );

    WHEN 'reject' THEN
      IF p_actor_role NOT IN ('admin', 'reviewer') THEN
        RAISE EXCEPTION 'Role % is not authorized to reject extracted drafts', p_actor_role
          USING ERRCODE = '22023';
      END IF;
      IF v_trimmed_notes IS NULL THEN
        RAISE EXCEPTION 'Review notes are required when rejecting an extracted draft'
          USING ERRCODE = '22023';
      END IF;
      UPDATE public.extracted_questions
      SET
        review_status = 'REJECTED',
        reviewed_by = p_actor_user_id,
        approved_by = NULL,
        approved_at = NULL,
        reviewed_at = v_now,
        review_notes = v_trimmed_notes,
        updated_at = v_now
      WHERE id = p_draft_id
      RETURNING * INTO v_updated;

      INSERT INTO public.content_review_history (
        extracted_question_id, actor_user_id, actor_role, action, diff_json, notes, created_at
      ) VALUES (
        p_draft_id, p_actor_user_id, p_actor_role, 'REJECTED',
        jsonb_build_object('previousStatus', v_curr.review_status, 'nextStatus', 'REJECTED'),
        v_trimmed_notes,
        v_now
      );
  END CASE;

  RETURN NEXT v_updated;
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_promote_extracted_question_tx(
  p_actor_user_id UUID,
  p_actor_role TEXT,
  p_draft_id UUID,
  p_subject_id UUID,
  p_section_id UUID,
  p_topic_label TEXT DEFAULT NULL,
  p_difficulty TEXT DEFAULT NULL
)
RETURNS SETOF public.question_versions
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
  v_now TIMESTAMPTZ := clock_timestamp();
  v_curr public.extracted_questions%ROWTYPE;
  v_doc public.source_documents%ROWTYPE;
  v_section_name TEXT;
  v_question_id UUID;
  v_version public.question_versions%ROWTYPE;
  v_origin_source TEXT;
  v_difficulty TEXT;
BEGIN
  IF p_actor_role NOT IN ('admin', 'reviewer') THEN
    RAISE EXCEPTION 'Role % is not authorized to promote approved drafts', p_actor_role
      USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_curr
  FROM public.extracted_questions
  WHERE id = p_draft_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Extracted question draft % not found', p_draft_id USING ERRCODE = 'P0002';
  END IF;

  SELECT * INTO v_doc
  FROM public.source_documents
  WHERE id = v_curr.source_document_id
  FOR SHARE;

  IF v_curr.review_status <> 'APPROVED' THEN
    RAISE EXCEPTION 'Draft % must be APPROVED before promotion (found %)', p_draft_id, v_curr.review_status
      USING ERRCODE = '22023';
  END IF;

  IF v_curr.approved_by IS NULL OR v_curr.approved_at IS NULL OR v_curr.prepared_by = v_curr.approved_by OR v_curr.prepared_by = p_actor_user_id THEN
    RAISE EXCEPTION 'four_eyes violation: independent approval is required before promotion'
      USING ERRCODE = '23514';
  END IF;

  IF NOT v_doc.copyright_verified THEN
    RAISE EXCEPTION 'Source document copyright/rights verification is required before promoting extracted questions'
      USING ERRCODE = '22023';
  END IF;

  SELECT name INTO v_section_name
  FROM public.exam_sections
  WHERE id = p_section_id
    AND exam_id = v_doc.exam_id
    AND target_class = v_doc.target_class
    AND (subject_id IS NULL OR subject_id = p_subject_id);

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Section % does not match exam %, class %, and subject %',
      p_section_id, v_doc.exam_id, v_doc.target_class, p_subject_id
      USING ERRCODE = '23503';
  END IF;

  v_origin_source := CASE
    WHEN v_curr.extraction_origin = 'AUTO_EXTRACTED' THEN 'AI_EXTRACTED'
    ELSE 'MANUAL_AUTHORED'
  END;
  v_difficulty := COALESCE(NULLIF(btrim(COALESCE(p_difficulty, '')), ''), v_curr.suggested_difficulty, 'medium');

  INSERT INTO public.questions (
    paper_id,
    passage_id,
    section,
    question_number,
    question_text,
    diagram_url,
    options,
    correct_option,
    marks,
    negative_marks,
    explanation
  ) VALUES (
    NULL,
    NULL,
    v_section_name,
    NULL,
    v_curr.question_text,
    v_curr.cropped_diagram_path,
    v_curr.options,
    NULL,
    v_curr.suggested_marks,
    v_curr.suggested_negative_marks,
    NULL
  )
  RETURNING id INTO v_question_id;

  -- Promoted versions ALWAYS enter the Question Bank as 'draft' with non-current answer key revision 1
  -- (requires explicit Phase 2.8 four-eyes submit -> approve -> publish before students can ever see it).
  INSERT INTO public.question_versions (
    question_id,
    version_number,
    exam_id,
    target_class,
    subject_id,
    section_id,
    section_name,
    topic_label,
    difficulty,
    question_type,
    origin_source,
    ai_confidence_score,
    lifecycle_status,
    question_text,
    options,
    diagram_url,
    origin_year,
    prepared_by
  ) VALUES (
    v_question_id,
    1,
    v_doc.exam_id,
    v_doc.target_class,
    p_subject_id,
    p_section_id,
    v_section_name,
    COALESCE(NULLIF(btrim(COALESCE(p_topic_label, '')), ''), v_curr.suggested_topic_label),
    v_difficulty,
    'single_choice',
    v_origin_source,
    v_curr.confidence_score,
    'draft',
    v_curr.question_text,
    v_curr.options,
    v_curr.cropped_diagram_path,
    v_doc.year,
    v_curr.prepared_by
  )
  RETURNING * INTO v_version;

  INSERT INTO public.question_answer_keys (
    question_id,
    question_version_id,
    revision_number,
    is_current,
    correct_option,
    marks,
    negative_marks,
    explanation,
    prepared_by,
    approved_by,
    approved_at
  ) VALUES (
    v_question_id,
    v_version.id,
    1,
    false,
    v_curr.suggested_correct_option,
    v_curr.suggested_marks,
    v_curr.suggested_negative_marks,
    v_curr.suggested_explanation,
    v_curr.prepared_by,
    NULL,
    NULL
  );

  UPDATE public.extracted_questions
  SET
    review_status = 'PROMOTED',
    suggested_subject_id = p_subject_id,
    suggested_section_id = p_section_id,
    suggested_difficulty = v_difficulty,
    promoted_question_id = v_question_id,
    promoted_question_version_id = v_version.id,
    updated_at = v_now
  WHERE id = p_draft_id;

  INSERT INTO public.content_review_history (
    extracted_question_id, actor_user_id, actor_role, action, diff_json, notes, created_at
  ) VALUES (
    p_draft_id, p_actor_user_id, p_actor_role, 'PROMOTED',
    jsonb_build_object('questionId', v_question_id, 'questionVersionId', v_version.id),
    'Promoted to Question Bank as unapproved draft version 1.',
    v_now
  );

  INSERT INTO public.admin_audit_logs (
    actor_user_id, actor_role, action, target_type, target_id, metadata_json
  ) VALUES (
    p_actor_user_id,
    p_actor_role,
    'INGESTION_DRAFT_PROMOTED',
    'extracted_question',
    p_draft_id::text,
    jsonb_build_object(
      'questionId', v_question_id,
      'questionVersionId', v_version.id,
      'originSource', v_origin_source
    )
  );

  RETURN NEXT v_version;
END;
$$;

REVOKE ALL ON FUNCTION public.recompute_ingestion_batch_status(UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.ingestion_create_batch_document_and_job_tx(
  UUID, TEXT, UUID, TEXT, INT, UUID, INT, INT, TEXT, UUID, TEXT, TEXT, TEXT, BIGINT, TEXT, INT, TEXT, TEXT, TEXT, BOOLEAN, TEXT, TEXT, BOOLEAN
) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.ingestion_claim_next_job_tx(TEXT, INT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.ingestion_reclaim_expired_leases_tx(INT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.ingestion_heartbeat_job_tx(UUID, TEXT, INT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.ingestion_complete_job_tx(UUID, TEXT, INT, TEXT, JSONB, JSONB) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.ingestion_fail_job_tx(UUID, TEXT, TEXT, TEXT, BOOLEAN, INT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.ingestion_retry_or_cancel_job_tx(UUID, TEXT, UUID, TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.admin_review_extracted_question_tx(UUID, TEXT, UUID, TEXT, JSONB, TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.admin_promote_extracted_question_tx(UUID, TEXT, UUID, UUID, UUID, TEXT, TEXT) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.recompute_ingestion_batch_status(UUID) TO service_role;
GRANT EXECUTE ON FUNCTION public.ingestion_create_batch_document_and_job_tx(
  UUID, TEXT, UUID, TEXT, INT, UUID, INT, INT, TEXT, UUID, TEXT, TEXT, TEXT, BIGINT, TEXT, INT, TEXT, TEXT, TEXT, BOOLEAN, TEXT, TEXT, BOOLEAN
) TO service_role;
GRANT EXECUTE ON FUNCTION public.ingestion_claim_next_job_tx(TEXT, INT) TO service_role;
GRANT EXECUTE ON FUNCTION public.ingestion_reclaim_expired_leases_tx(INT) TO service_role;
GRANT EXECUTE ON FUNCTION public.ingestion_heartbeat_job_tx(UUID, TEXT, INT) TO service_role;
GRANT EXECUTE ON FUNCTION public.ingestion_complete_job_tx(UUID, TEXT, INT, TEXT, JSONB, JSONB) TO service_role;
GRANT EXECUTE ON FUNCTION public.ingestion_fail_job_tx(UUID, TEXT, TEXT, TEXT, BOOLEAN, INT) TO service_role;
GRANT EXECUTE ON FUNCTION public.ingestion_retry_or_cancel_job_tx(UUID, TEXT, UUID, TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.admin_review_extracted_question_tx(UUID, TEXT, UUID, TEXT, JSONB, TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.admin_promote_extracted_question_tx(UUID, TEXT, UUID, UUID, UUID, TEXT, TEXT) TO service_role;

COMMIT;
