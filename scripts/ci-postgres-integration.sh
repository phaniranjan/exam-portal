#!/usr/bin/env bash
set -euo pipefail

PG_HOST="${PG_HOST:-127.0.0.1}"
export PGPASSWORD="${PGPASSWORD:-postgres}"

psql -h "$PG_HOST" -U postgres -d exam_portal_test -v ON_ERROR_STOP=1 \
  -f tests/db/fixtures/000_supabase_auth_shim.sql \
  -f supabase/migrations/001_initial_schema.sql \
  -f supabase/seed.sql \
  -f tests/db/fixtures/001_legacy_attempts.sql \
  -f supabase/migrations/002_security_and_evaluation_hardening.sql \
  -f tests/db/migration_002_postgres_integration.sql \
  -f supabase/seed.sql \
  -f supabase/migrations/003_transactional_attempt_lifecycle_rpcs.sql \
  -f tests/db/migration_003_postgres_integration.sql

bash tests/db/test_migration_003_lock_races.sh

psql -h "$PG_HOST" -U postgres -d exam_portal_test -v ON_ERROR_STOP=1 \
  -f supabase/migrations/004_stage_b_privilege_lockdown.sql \
  -f tests/db/migration_004_postgres_integration.sql \
  -f supabase/migrations/005_identity_and_consent_foundation.sql \
  -f tests/db/migration_005_postgres_integration.sql \
  -f supabase/migrations/006_guardian_onboarding_rpcs.sql \
  -f tests/db/migration_006_postgres_integration.sql \
  -f supabase/migrations/007_student_auth_and_pin_rpcs.sql \
  -f tests/db/migration_007_postgres_integration.sql \
  -f supabase/migrations/008_published_paper_summaries.sql \
  -f tests/db/migration_008_postgres_integration.sql \
  -f supabase/migrations/009_bookmarked_questions.sql \
  -f tests/db/migration_009_postgres_integration.sql \
  -f supabase/migrations/010_admin_question_lifecycle_foundation.sql \
  -f tests/db/migration_010_postgres_integration.sql \
  -f supabase/migrations/011_question_authoring_and_versioning.sql \
  -f tests/db/migration_011_postgres_integration.sql \
  -f supabase/migrations/012_historical_paper_management.sql \
  -f tests/db/migration_012_postgres_integration.sql \
  -f supabase/migrations/013_pdf_ingestion_pipeline.sql \
  -f tests/db/migration_013_postgres_integration.sql \
  -f supabase/migrations/014_mock_test_generation.sql \
  -f tests/db/migration_014_postgres_integration.sql \
  -f supabase/migrations/015_student_published_mock_listing.sql \
  -f tests/db/migration_015_postgres_integration.sql \
  -f supabase/migrations/016_mock_start_resume_hardening.sql \
  -f tests/db/migration_016_postgres_integration.sql \
  -f supabase/migrations/017_student_performance_summary.sql \
  -f tests/db/migration_017_postgres_integration.sql \
  -f supabase/migrations/018_student_subject_analytics.sql \
  -f tests/db/migration_018_postgres_integration.sql \
  -f supabase/migrations/019_student_learning_priorities.sql \
  -f tests/db/migration_019_postgres_integration.sql \
  -f supabase/migrations/020_student_practice_sessions.sql \
  -f tests/db/migration_020_postgres_integration.sql \
  -f supabase/migrations/021_unified_student_analytics.sql \
  -f tests/db/migration_021_postgres_integration.sql \
  -f supabase/migrations/022_ingestion_quality_audit_and_review_hardening.sql \
  -f tests/db/migration_022_postgres_integration.sql \
  -f supabase/migrations/023_content_coverage_and_readiness.sql \
  -f tests/db/migration_023_postgres_integration.sql \
  -f supabase/migrations/024_phase4_2_verification_boundary_hardening.sql \
  -f tests/db/migration_024_postgres_integration.sql

bash tests/db/test_load_seed_collision_guard.sh
bash tests/db/test_migration_007_session_rotation_race.sh
bash tests/db/test_migration_012_publish_locks.sh
bash tests/db/test_migration_013_queue_locks.sh
bash tests/db/test_migration_014_mock_publish_locks.sh
bash tests/db/test_migration_014_mock_start_races.sh
bash tests/db/test_migration_016_mock_start_races.sh
bash tests/db/test_migration_020_practice_races.sh
bash tests/db/test_migration_022_review_locks.sh

psql -h "$PG_HOST" -U postgres -d exam_portal_test -v ON_ERROR_STOP=1 \
  -f tests/db/test_phase5_3_rls_and_integrity.sql
bash tests/db/test_phase5_3_recovery_drill.sh
bash tests/db/test_phase5_4_migrations_and_config.sh

set +e
stderr_output=$(psql -h "$PG_HOST" -U postgres -d exam_portal_test -v ON_ERROR_STOP=1 \
  -f tests/db/test_commit_question_without_key_fails.sql 2>&1)
commit_exit=$?
set -e
echo "$stderr_output"
if [ "$commit_exit" -eq 0 ]; then
  echo "Expected committing question without answer key to fail at COMMIT"
  exit 1
fi
echo "$stderr_output" | grep -q "^INSERT 0 1$"
echo "$stderr_output" | grep -q "test_commit_question_without_key_fails\.sql:16: ERROR:.*must have a current question_answer_keys revision (found 0)"
missing_row_cnt=$(psql -h "$PG_HOST" -U postgres -d exam_portal_test -tAc \
  "SELECT COUNT(*) FROM public.questions WHERE id = 'd0000000-0000-0000-0000-000000000097';")
if [ "$missing_row_cnt" != "0" ]; then
  echo "Expected failed question commit to leave 0 persisted rows, got $missing_row_cnt"
  exit 1
fi

if psql -h "$PG_HOST" -U postgres -d exam_portal_test -v ON_ERROR_STOP=1 \
  -f supabase/rollbacks/002_security_and_evaluation_hardening_rollback.sql; then
  echo "Rollback should have refused because live assessment-v1 evaluation data exists"
  exit 1
fi

if psql -h "$PG_HOST" -U postgres -d exam_portal_test -v ON_ERROR_STOP=1 \
  -f supabase/rollbacks/005_identity_and_consent_foundation_rollback.sql; then
  echo "Rollback 005 should have refused because persisted identity/audit data exists"
  exit 1
fi

if psql -h "$PG_HOST" -U postgres -d exam_portal_test -v ON_ERROR_STOP=1 \
  -f supabase/rollbacks/007_student_auth_and_pin_rpcs_rollback.sql; then
  echo "Rollback 007 should have refused because persisted rate-limit data exists"
  exit 1
fi

bash tests/db/test_migration_007_rollback_guards.sh

psql -h "$PG_HOST" -U postgres -d exam_portal_test -v ON_ERROR_STOP=1 \
  -c "INSERT INTO public.profiles (id, account_type, auth_provider, display_name, target_class, account_status) VALUES ('44444444-4444-4444-4444-444444444444', 'student', 'local_pin', 'Guard Bookmark Student', 6, 'active') ON CONFLICT (id) DO NOTHING; INSERT INTO public.bookmarked_questions (user_id, question_id) VALUES ('44444444-4444-4444-4444-444444444444', 'd0000000-0000-0000-0000-000000000001') ON CONFLICT (user_id, question_id) DO NOTHING;"
if psql -h "$PG_HOST" -U postgres -d exam_portal_test -v ON_ERROR_STOP=1 \
  -f supabase/rollbacks/009_bookmarked_questions_rollback.sql; then
  echo "Rollback 009 should have refused because persisted bookmarked_questions data exists"
  exit 1
fi

psql -h "$PG_HOST" -U postgres -d exam_portal_test -v ON_ERROR_STOP=1 \
  -c "INSERT INTO public.profiles (id, account_type, auth_provider, external_subject_id, display_name, account_status) VALUES ('44444444-4444-4444-4444-444444440010', 'staff', 'supabase_auth', 'sub-guard-010', 'Guard Staff', 'active') ON CONFLICT (id) DO NOTHING; INSERT INTO public.admin_audit_logs (actor_user_id, actor_role, action, target_type, target_id, metadata_json) VALUES ('44444444-4444-4444-4444-444444440010', 'admin', 'GUARD_CHECK', 'exam', 'a0000000-0000-0000-0000-000000000001', '{}'::jsonb);"
if psql -h "$PG_HOST" -U postgres -d exam_portal_test -v ON_ERROR_STOP=1 \
  -f supabase/rollbacks/010_admin_question_lifecycle_foundation_rollback.sql; then
  echo "Rollback 010 should have refused because admin_audit_logs data exists"
  exit 1
fi

psql -h "$PG_HOST" -U postgres -d exam_portal_test -v ON_ERROR_STOP=1 \
  -c "INSERT INTO public.profiles (id, account_type, auth_provider, external_subject_id, display_name, account_status) VALUES ('44444444-4444-4444-4444-444444440010', 'staff', 'supabase_auth', 'sub-guard-010', 'Guard Staff', 'active') ON CONFLICT (id) DO NOTHING; INSERT INTO public.admin_audit_logs (actor_user_id, actor_role, action, target_type, target_id, metadata_json) VALUES ('44444444-4444-4444-4444-444444440010', 'admin', 'QUESTION_CREATED', 'question_version', 'guard-011', '{}'::jsonb);"
if psql -h "$PG_HOST" -U postgres -d exam_portal_test -v ON_ERROR_STOP=1 \
  -f supabase/rollbacks/011_question_authoring_and_versioning_rollback.sql; then
  echo "Rollback 011 should have refused because authoring audit data exists"
  exit 1
fi

psql -h "$PG_HOST" -U postgres -d exam_portal_test -v ON_ERROR_STOP=1 \
  -c "INSERT INTO public.profiles (id, account_type, auth_provider, external_subject_id, display_name, account_status) VALUES ('44444444-4444-4444-4444-444444440010', 'staff', 'supabase_auth', 'sub-guard-010', 'Guard Staff', 'active') ON CONFLICT (id) DO NOTHING; INSERT INTO public.admin_audit_logs (actor_user_id, actor_role, action, target_type, target_id, metadata_json) VALUES ('44444444-4444-4444-4444-444444440010', 'admin', 'HISTORICAL_PAPER_CREATED', 'test_paper', 'guard-012', '{}'::jsonb);"
if psql -h "$PG_HOST" -U postgres -d exam_portal_test -v ON_ERROR_STOP=1 \
  -f supabase/rollbacks/012_historical_paper_management_rollback.sql; then
  echo "Rollback 012 should have refused because historical paper audit data exists"
  exit 1
fi

psql -h "$PG_HOST" -U postgres -d exam_portal_test -v ON_ERROR_STOP=1 \
  -c "INSERT INTO public.profiles (id, account_type, auth_provider, external_subject_id, display_name, account_status) VALUES ('44444444-4444-4444-4444-444444440010', 'staff', 'supabase_auth', 'sub-guard-010', 'Guard Staff', 'active') ON CONFLICT (id) DO NOTHING; INSERT INTO public.admin_audit_logs (actor_user_id, actor_role, action, target_type, target_id, metadata_json) VALUES ('44444444-4444-4444-4444-444444440010', 'admin', 'INGESTION_DOCUMENT_REGISTERED', 'source_document', 'guard-013', '{}'::jsonb);"
if psql -h "$PG_HOST" -U postgres -d exam_portal_test -v ON_ERROR_STOP=1 \
  -f supabase/rollbacks/013_pdf_ingestion_pipeline_rollback.sql; then
  echo "Rollback 013 should have refused because ingestion audit/queue data exists"
  exit 1
fi

psql -h "$PG_HOST" -U postgres -d exam_portal_test -v ON_ERROR_STOP=1 \
  -c "INSERT INTO public.profiles (id, account_type, auth_provider, external_subject_id, display_name, account_status) VALUES ('44444444-4444-4444-4444-444444440010', 'staff', 'supabase_auth', 'sub-guard-010', 'Guard Staff', 'active') ON CONFLICT (id) DO NOTHING; INSERT INTO public.admin_audit_logs (actor_user_id, actor_role, action, target_type, target_id, metadata_json) VALUES ('44444444-4444-4444-4444-444444440010', 'admin', 'GENERATED_MOCK_CREATED', 'test_paper', 'guard-014', '{}'::jsonb);"
if psql -h "$PG_HOST" -U postgres -d exam_portal_test -v ON_ERROR_STOP=1 \
  -f supabase/rollbacks/014_mock_test_generation_rollback.sql; then
  echo "Rollback 014 should have refused because mock generation audit data exists"
  exit 1
fi

if psql -h "$PG_HOST" -U postgres -d exam_portal_test -v ON_ERROR_STOP=1 \
  -f supabase/rollbacks/020_student_practice_sessions_rollback.sql; then
  echo "Rollback 020 should have refused because live student_practice_sessions data exists"
  exit 1
fi

if psql -h "$PG_HOST" -U postgres -d exam_portal_test -v ON_ERROR_STOP=1 \
  -f supabase/rollbacks/022_ingestion_quality_audit_and_review_hardening_rollback.sql; then
  echo "Rollback 022 should have refused because Phase 4.1.2 verification/audit metadata exists"
  exit 1
fi

psql -h "$PG_HOST" -U postgres -d exam_portal_test -v ON_ERROR_STOP=1 \
  -c "INSERT INTO public.profiles (id, account_type, auth_provider, external_subject_id, display_name, account_status) VALUES ('44444444-4444-4444-4444-444444440023', 'staff', 'supabase_auth', 'sub-guard-023', 'Guard Staff 023', 'active') ON CONFLICT (id) DO NOTHING; INSERT INTO public.admin_audit_logs (actor_user_id, actor_role, action, target_type, target_id, metadata_json) VALUES ('44444444-4444-4444-4444-444444440023', 'admin', 'INGESTION_DOCUMENT_EXPECTED_COUNT_UPDATED', 'source_document', 'guard-023', '{\"sourcePdfCompared\": true}'::jsonb);"
if psql -h "$PG_HOST" -U postgres -d exam_portal_test -v ON_ERROR_STOP=1 \
  -f supabase/rollbacks/024_phase4_2_verification_boundary_hardening_rollback.sql; then
  echo "Rollback 024 should have refused because Phase 4.2 attestation audit metadata exists"
  exit 1
fi
if psql -h "$PG_HOST" -U postgres -d exam_portal_test -v ON_ERROR_STOP=1 \
  -f supabase/rollbacks/023_content_coverage_and_readiness_rollback.sql; then
  echo "Rollback 023 should have refused because Phase 4.2 expected-count audit metadata exists"
  exit 1
fi

psql -h "$PG_HOST" -U postgres -d postgres -v ON_ERROR_STOP=1 \
  -c "DROP DATABASE IF EXISTS exam_portal_lifecycle_guard_test;" \
  -c "CREATE DATABASE exam_portal_lifecycle_guard_test;"
psql -h "$PG_HOST" -U postgres -d exam_portal_lifecycle_guard_test -v ON_ERROR_STOP=1 \
  -f tests/db/fixtures/000_supabase_auth_shim.sql \
  -f supabase/migrations/001_initial_schema.sql \
  -f supabase/seed.sql \
  -f supabase/migrations/002_security_and_evaluation_hardening.sql \
  -c "INSERT INTO public.user_attempts (user_id, paper_id, status, started_at, expires_at, last_sync_version, active_session_token) VALUES ('55555555-5555-5555-5555-555555555555', 'b0000000-0000-0000-0000-000000000001', 'IN_PROGRESS', now(), now() + interval '25 minutes', 2, 'live-session-tok');"
if psql -h "$PG_HOST" -U postgres -d exam_portal_lifecycle_guard_test -v ON_ERROR_STOP=1 \
  -f supabase/rollbacks/002_security_and_evaluation_hardening_rollback.sql; then
  echo "Rollback should have refused because post-migration lifecycle/session/sync data exists"
  exit 1
fi

psql -h "$PG_HOST" -U postgres -d postgres -v ON_ERROR_STOP=1 \
  -c "DROP DATABASE IF EXISTS exam_portal_rollback_test;" \
  -c "CREATE DATABASE exam_portal_rollback_test;"
psql -h "$PG_HOST" -U postgres -d exam_portal_rollback_test -v ON_ERROR_STOP=1 \
  -f tests/db/fixtures/000_supabase_auth_shim.sql \
  -f supabase/migrations/001_initial_schema.sql \
  -f supabase/seed.sql \
  -f supabase/migrations/002_security_and_evaluation_hardening.sql \
  -f supabase/rollbacks/002_security_and_evaluation_hardening_rollback.sql \
  -f supabase/migrations/002_security_and_evaluation_hardening.sql \
  -f supabase/migrations/003_transactional_attempt_lifecycle_rpcs.sql \
  -f supabase/rollbacks/003_transactional_attempt_lifecycle_rpcs_rollback.sql \
  -f supabase/migrations/003_transactional_attempt_lifecycle_rpcs.sql \
  -f supabase/migrations/004_stage_b_privilege_lockdown.sql \
  -f supabase/rollbacks/004_stage_b_privilege_lockdown_rollback.sql \
  -f supabase/migrations/004_stage_b_privilege_lockdown.sql \
  -f supabase/migrations/005_identity_and_consent_foundation.sql \
  -f supabase/rollbacks/005_identity_and_consent_foundation_rollback.sql \
  -f supabase/migrations/005_identity_and_consent_foundation.sql \
  -f supabase/migrations/006_guardian_onboarding_rpcs.sql \
  -f supabase/rollbacks/006_guardian_onboarding_rpcs_rollback.sql \
  -f supabase/migrations/006_guardian_onboarding_rpcs.sql \
  -f supabase/migrations/007_student_auth_and_pin_rpcs.sql \
  -f supabase/rollbacks/007_student_auth_and_pin_rpcs_rollback.sql \
  -f supabase/migrations/007_student_auth_and_pin_rpcs.sql \
  -f supabase/migrations/008_published_paper_summaries.sql \
  -f supabase/rollbacks/008_published_paper_summaries_rollback.sql \
  -f supabase/migrations/008_published_paper_summaries.sql \
  -f supabase/migrations/009_bookmarked_questions.sql \
  -f supabase/rollbacks/009_bookmarked_questions_rollback.sql \
  -f supabase/migrations/009_bookmarked_questions.sql \
  -f supabase/migrations/010_admin_question_lifecycle_foundation.sql \
  -f supabase/rollbacks/010_admin_question_lifecycle_foundation_rollback.sql \
  -f supabase/migrations/010_admin_question_lifecycle_foundation.sql \
  -f supabase/migrations/011_question_authoring_and_versioning.sql \
  -f supabase/rollbacks/011_question_authoring_and_versioning_rollback.sql \
  -f supabase/migrations/011_question_authoring_and_versioning.sql \
  -f supabase/migrations/012_historical_paper_management.sql \
  -f supabase/rollbacks/012_historical_paper_management_rollback.sql \
  -f supabase/migrations/012_historical_paper_management.sql \
  -f supabase/migrations/013_pdf_ingestion_pipeline.sql \
  -f supabase/rollbacks/013_pdf_ingestion_pipeline_rollback.sql \
  -f supabase/migrations/013_pdf_ingestion_pipeline.sql \
  -f supabase/migrations/014_mock_test_generation.sql \
  -f supabase/rollbacks/014_mock_test_generation_rollback.sql \
  -f supabase/migrations/014_mock_test_generation.sql \
  -f supabase/migrations/015_student_published_mock_listing.sql \
  -f supabase/rollbacks/015_student_published_mock_listing_rollback.sql \
  -f supabase/migrations/015_student_published_mock_listing.sql \
  -f supabase/migrations/016_mock_start_resume_hardening.sql \
  -f supabase/rollbacks/016_mock_start_resume_hardening_rollback.sql \
  -f supabase/migrations/016_mock_start_resume_hardening.sql \
  -f supabase/migrations/017_student_performance_summary.sql \
  -f supabase/rollbacks/017_student_performance_summary_rollback.sql \
  -f supabase/migrations/017_student_performance_summary.sql \
  -f supabase/migrations/018_student_subject_analytics.sql \
  -f supabase/rollbacks/018_student_subject_analytics_rollback.sql \
  -f supabase/migrations/018_student_subject_analytics.sql \
  -f supabase/migrations/019_student_learning_priorities.sql \
  -f supabase/rollbacks/019_student_learning_priorities_rollback.sql \
  -f supabase/migrations/019_student_learning_priorities.sql \
  -f supabase/migrations/020_student_practice_sessions.sql \
  -f supabase/rollbacks/020_student_practice_sessions_rollback.sql \
  -f supabase/migrations/020_student_practice_sessions.sql \
  -f supabase/migrations/021_unified_student_analytics.sql \
  -f supabase/rollbacks/021_unified_student_analytics_rollback.sql \
  -f supabase/migrations/021_unified_student_analytics.sql \
  -f supabase/migrations/022_ingestion_quality_audit_and_review_hardening.sql \
  -f supabase/rollbacks/022_ingestion_quality_audit_and_review_hardening_rollback.sql \
  -f tests/db/migration_013_postgres_integration.sql \
  -f supabase/migrations/022_ingestion_quality_audit_and_review_hardening.sql \
  -f tests/db/migration_022_postgres_integration.sql \
  -f supabase/migrations/023_content_coverage_and_readiness.sql \
  -f supabase/rollbacks/023_content_coverage_and_readiness_rollback.sql \
  -f supabase/migrations/023_content_coverage_and_readiness.sql \
  -f tests/db/migration_023_postgres_integration.sql \
  -f supabase/migrations/024_phase4_2_verification_boundary_hardening.sql \
  -f supabase/rollbacks/024_phase4_2_verification_boundary_hardening_rollback.sql \
  -f tests/db/test_migration_024_rollback_restores_023.sql \
  -f supabase/migrations/024_phase4_2_verification_boundary_hardening.sql \
  -f tests/db/migration_024_postgres_integration.sql

PGDATABASE=exam_portal_rollback_test bash tests/db/test_load_seed_collision_guard.sh
