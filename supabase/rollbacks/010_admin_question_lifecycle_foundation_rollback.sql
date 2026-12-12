-- Rollback: 010_admin_question_lifecycle_foundation_rollback.sql
-- Safely rolls back admin taxonomy, question_versions, and admin_audit_logs when no
-- live admin audit logs or authored/AI question_versions exist.

BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.tables
    WHERE table_schema = 'public' AND table_name = 'admin_audit_logs'
  ) AND EXISTS (SELECT 1 FROM public.admin_audit_logs LIMIT 1) THEN
    RAISE EXCEPTION 'Refusing destructive rollback: persisted admin_audit_logs records exist.';
  END IF;

  IF EXISTS (
    SELECT 1 FROM information_schema.tables
    WHERE table_schema = 'public' AND table_name = 'question_versions'
  ) AND EXISTS (
    SELECT 1 FROM public.question_versions
    WHERE origin_source <> 'SEED_IMPORT'
       OR prepared_by IS NOT NULL
       OR approved_by IS NOT NULL
       OR version_number > 1
    LIMIT 1
  ) THEN
    RAISE EXCEPTION 'Refusing destructive rollback: non-seed authored or approved question_versions exist.';
  END IF;
END $$;

DROP POLICY IF EXISTS "Allow authenticated read access to published question versions only" ON public.question_versions;
DROP POLICY IF EXISTS "Allow public read access to active exam sections" ON public.exam_sections;
DROP POLICY IF EXISTS "Allow public read access to active subjects" ON public.subjects;

DROP TRIGGER IF EXISTS trg_question_versions_section_subject_guard ON public.question_versions;
DROP TRIGGER IF EXISTS trg_question_versions_exam_class_guard ON public.question_versions;
DROP TRIGGER IF EXISTS trg_exam_sections_exam_class_guard ON public.exam_sections;
DROP TRIGGER IF EXISTS trg_subjects_exam_class_guard ON public.subjects;

DROP FUNCTION IF EXISTS public.admin_transition_question_version_lifecycle_tx(UUID, TEXT, TEXT, UUID, TEXT, TEXT);
DROP FUNCTION IF EXISTS public.admin_set_exam_section_active_with_audit(UUID, TEXT, UUID, BOOLEAN);
DROP FUNCTION IF EXISTS public.admin_create_exam_section_with_audit(UUID, TEXT, UUID, INT, UUID, TEXT, TEXT, INT, INT, NUMERIC);
DROP FUNCTION IF EXISTS public.admin_set_subject_active_with_audit(UUID, TEXT, UUID, BOOLEAN);
DROP FUNCTION IF EXISTS public.admin_create_subject_with_audit(UUID, TEXT, UUID, INT, TEXT, TEXT, INT);
DROP FUNCTION IF EXISTS public.admin_update_exam_classes_with_audit(UUID, TEXT, UUID, INT[]);
DROP FUNCTION IF EXISTS public.admin_create_exam_with_audit(UUID, TEXT, TEXT, TEXT, INT[]);

DROP TRIGGER IF EXISTS trg_admin_audit_logs_immutable ON public.admin_audit_logs;
DROP TRIGGER IF EXISTS trg_question_versions_lifecycle_guard ON public.question_versions;

DROP TABLE IF EXISTS public.admin_audit_logs;
DROP TABLE IF EXISTS public.question_versions;
DROP TABLE IF EXISTS public.exam_sections;
DROP TABLE IF EXISTS public.subjects;

DROP FUNCTION IF EXISTS public.guard_question_versions_section_subject_match();
DROP FUNCTION IF EXISTS public.guard_taxonomy_exam_class_membership();
DROP FUNCTION IF EXISTS public.prevent_admin_audit_log_mutation();
DROP FUNCTION IF EXISTS public.guard_question_versions_lifecycle();

COMMIT;
