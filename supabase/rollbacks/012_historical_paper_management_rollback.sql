-- Rollback: 012_historical_paper_management_rollback.sql
-- Refuses rollback if non-seed historical papers or historical paper audit records exist.

BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM public.test_papers
    WHERE origin_provenance_type <> 'SEED_IMPORT'
       OR paper_origin <> 'HISTORICAL_OFFICIAL'
       OR prepared_by IS NOT NULL
       OR approved_by IS NOT NULL
    LIMIT 1
  ) THEN
    RAISE EXCEPTION 'Refusing destructive rollback: manually managed or approved historical papers exist.';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.admin_audit_logs
    WHERE action LIKE 'HISTORICAL_PAPER_%'
    LIMIT 1
  ) THEN
    RAISE EXCEPTION 'Refusing destructive rollback: historical paper audit records exist in admin_audit_logs.';
  END IF;
END $$;

DROP FUNCTION IF EXISTS public.admin_list_historical_papers_tx(
  UUID, INT, INT, TEXT, TEXT, TEXT, INT, INT
);
DROP FUNCTION IF EXISTS public.admin_link_question_to_historical_paper_tx(
  UUID, TEXT, UUID, UUID, INT
);
DROP FUNCTION IF EXISTS public.admin_transition_historical_paper_lifecycle_tx(
  UUID, TEXT, TEXT, UUID, TEXT, TEXT
);
DROP FUNCTION IF EXISTS public.admin_update_historical_paper_tx(
  UUID, TEXT, UUID, TIMESTAMPTZ, UUID, INT, TEXT, INT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, INT, NUMERIC, TEXT[]
);
DROP FUNCTION IF EXISTS public.admin_create_historical_paper_tx(
  UUID, TEXT, UUID, INT, TEXT, INT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, INT, NUMERIC, TEXT[]
);

DROP TRIGGER IF EXISTS trg_questions_paper_link_guard ON public.questions;
DROP FUNCTION IF EXISTS public.guard_question_paper_link();

DROP TRIGGER IF EXISTS trg_test_papers_lifecycle_guard ON public.test_papers;
DROP TRIGGER IF EXISTS trg_test_papers_exam_class_guard ON public.test_papers;
DROP FUNCTION IF EXISTS public.guard_test_papers_lifecycle();

-- Restore 011 ensure_question_has_current_answer_key
CREATE OR REPLACE FUNCTION public.ensure_question_has_current_answer_key()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_current_count INT;
BEGIN
  IF EXISTS (
    SELECT 1 FROM public.questions WHERE id = NEW.id AND paper_id IS NOT NULL
  ) THEN
    SELECT COUNT(*) INTO v_current_count
    FROM public.question_answer_keys
    WHERE question_id = NEW.id AND is_current = true;

    IF v_current_count <> 1 THEN
      RAISE EXCEPTION 'Question % must have a current question_answer_keys revision (found %)',
        NEW.id, v_current_count;
    END IF;
  END IF;

  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION public.ensure_question_has_current_answer_key() FROM PUBLIC;

DROP INDEX IF EXISTS public.idx_test_papers_admin_filters;
DROP INDEX IF EXISTS public.uq_test_papers_source_checksum;
DROP INDEX IF EXISTS public.uq_test_papers_historical_identity;

ALTER TABLE public.test_papers
  DROP CONSTRAINT IF EXISTS chk_test_papers_publication_metadata,
  DROP CONSTRAINT IF EXISTS chk_test_papers_four_eyes,
  DROP CONSTRAINT IF EXISTS chk_test_papers_published_sync,
  DROP CONSTRAINT IF EXISTS chk_test_papers_lifecycle_status,
  DROP CONSTRAINT IF EXISTS chk_test_papers_total_marks_positive,
  DROP CONSTRAINT IF EXISTS chk_test_papers_duration_positive,
  DROP CONSTRAINT IF EXISTS chk_test_papers_year_range,
  DROP CONSTRAINT IF EXISTS chk_test_papers_source_checksum,
  DROP CONSTRAINT IF EXISTS chk_test_papers_origin_provenance_type,
  DROP CONSTRAINT IF EXISTS chk_test_papers_language_code,
  DROP CONSTRAINT IF EXISTS chk_test_papers_paper_origin;

ALTER TABLE public.test_papers
  DROP COLUMN IF EXISTS updated_at,
  DROP COLUMN IF EXISTS archived_at,
  DROP COLUMN IF EXISTS published_at,
  DROP COLUMN IF EXISTS approved_at,
  DROP COLUMN IF EXISTS submitted_for_review_at,
  DROP COLUMN IF EXISTS review_notes,
  DROP COLUMN IF EXISTS archived_by,
  DROP COLUMN IF EXISTS published_by,
  DROP COLUMN IF EXISTS approved_by,
  DROP COLUMN IF EXISTS reviewed_by,
  DROP COLUMN IF EXISTS prepared_by,
  DROP COLUMN IF EXISTS lifecycle_status,
  DROP COLUMN IF EXISTS origin_provenance_type,
  DROP COLUMN IF EXISTS source_checksum_sha256,
  DROP COLUMN IF EXISTS provenance_notes,
  DROP COLUMN IF EXISTS official_source_url,
  DROP COLUMN IF EXISTS official_source,
  DROP COLUMN IF EXISTS language_code,
  DROP COLUMN IF EXISTS paper_set_code,
  DROP COLUMN IF EXISTS session_label,
  DROP COLUMN IF EXISTS paper_origin;

COMMIT;
