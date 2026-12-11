import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type {
  AttemptEvaluation,
  AttemptEvaluationItem,
  Database,
  QuestionAnswerKey,
  UserAttempt,
} from '@/types/database';

const repoRoot = process.cwd();
const migrationPath = path.join(
  repoRoot,
  'supabase/migrations/002_security_and_evaluation_hardening.sql'
);
const rollbackPath = path.join(
  repoRoot,
  'supabase/rollbacks/002_security_and_evaluation_hardening_rollback.sql'
);

function readMigrationSql(): string {
  return readFileSync(migrationPath, 'utf8');
}

function readRollbackSql(): string {
  return readFileSync(rollbackPath, 'utf8');
}

describe('Phase 1 PR 4 migration 002 verification', () => {
  it('provides migration 002 and non-destructive rollback SQL files', () => {
    expect(existsSync(migrationPath)).toBe(true);
    expect(existsSync(rollbackPath)).toBe(true);
  });

  describe('answer-key separation and immutability', () => {
    it('creates question_answer_keys with approval consistency and one-current-revision guarantees', () => {
      const sql = readMigrationSql();

      expect(sql).toMatch(/CREATE TABLE IF NOT EXISTS public\.question_answer_keys/i);
      expect(sql).toMatch(/uq_question_answer_keys_revision\s+UNIQUE\s*\(\s*question_id,\s*revision_number\s*\)/i);
      expect(sql).toMatch(/uq_question_answer_keys_current\s+ON\s+public\.question_answer_keys\s*\(\s*question_id\s*\)\s+WHERE\s+is_current\s*=\s*true/i);
      expect(sql).toMatch(/chk_question_answer_keys_approval_consistency/i);
      expect(sql).toMatch(/\(approved_by IS NULL\)\s*=\s*\(approved_at IS NULL\)/i);
      expect(sql).toMatch(/prepared_by IS DISTINCT FROM approved_by/i);
      expect(sql).toMatch(/prevent_answer_key_mutation/i);
      expect(sql).toMatch(/ensure_one_current_answer_key/i);
      expect(sql).toMatch(/ensure_question_has_current_answer_key/i);
      expect(sql).toMatch(/trg_questions_require_current_answer_key[\s\S]*AFTER INSERT OR UPDATE OF id ON public\.questions[\s\S]*DEFERRABLE INITIALLY DEFERRED/i);
      expect(sql).toMatch(/prevent_question_id_mutation/i);
      expect(sql).toMatch(/trg_questions_id_immutable[\s\S]*BEFORE UPDATE ON public\.questions/i);
      expect(sql).toMatch(/DEFERRABLE INITIALLY DEFERRED/i);
      expect(readRollbackSql()).toMatch(/DROP TRIGGER IF EXISTS trg_questions_require_current_answer_key ON public\.questions/i);
      expect(readRollbackSql()).toMatch(/DROP TRIGGER IF EXISTS trg_questions_id_immutable ON public\.questions/i);
    });

    it('backfills revision 1 answer keys idempotently from public.questions', () => {
      const sql = readMigrationSql();

      expect(sql).toMatch(/INSERT INTO public\.question_answer_keys/i);
      expect(sql).toMatch(/ON CONFLICT\s*\(\s*question_id,\s*revision_number\s*\)\s*DO NOTHING/i);
    });
  });

  describe('Stage A transitional compatibility and security boundaries', () => {
    it('does not implement Stage B final drops or revocations on public.questions prematurely', () => {
      const sql = readMigrationSql();

      expect(sql).not.toMatch(/DROP COLUMN[^;]*correct_option/i);
      expect(sql).not.toMatch(/DROP COLUMN[^;]*explanation/i);
      expect(sql).not.toMatch(/REVOKE SELECT ON public\.questions/i);
      expect(sql).not.toMatch(/DROP POLICY IF EXISTS\s*"Allow public read access to questions of published papers"/i);
    });

    it('locks down question_answer_keys and removes OR user_id IS NULL from user_attempts SELECT/UPDATE RLS', () => {
      const sql = readMigrationSql();

      expect(sql).toMatch(/ALTER TABLE public\.question_answer_keys ENABLE ROW LEVEL SECURITY/i);
      expect(sql).toMatch(/REVOKE ALL ON public\.question_answer_keys FROM anon,\s*authenticated/i);
      expect(sql).toMatch(/DROP POLICY IF EXISTS\s*"Allow candidates to read their own attempts"/i);
      expect(sql).toMatch(/DROP POLICY IF EXISTS\s*"Allow candidates to update their own attempts"/i);
      expect(sql).toMatch(/user_id IS NOT NULL\s+AND\s+auth\.uid\(\)\s*=\s*user_id/i);
      expect(sql).not.toMatch(/CREATE POLICY[^;]*user_attempts[^;]*OR user_id IS NULL/i);
    });
  });

  describe('attempt lifecycle schema, idempotency, and backfill fidelity', () => {
    it('evolves user_attempts with lifecycle columns without generating placeholder session tokens', () => {
      const sql = readMigrationSql();

      expect(sql).toMatch(/ALTER TABLE public\.user_attempts\s+ALTER COLUMN started_at DROP NOT NULL/i);
      expect(sql).toMatch(/ADD COLUMN IF NOT EXISTS status/i);
      expect(sql).toMatch(/ADD COLUMN IF NOT EXISTS submission_reason/i);
      expect(sql).toMatch(/ADD COLUMN IF NOT EXISTS expires_at/i);
      expect(sql).toMatch(/ADD COLUMN IF NOT EXISTS submitted_at/i);
      expect(sql).toMatch(/ADD COLUMN IF NOT EXISTS evaluated_at/i);
      expect(sql).toMatch(/ADD COLUMN IF NOT EXISTS submit_idempotency_key/i);
      expect(sql).toMatch(/ADD COLUMN IF NOT EXISTS submit_request_hash/i);
      expect(sql).toMatch(/ADD COLUMN IF NOT EXISTS last_sync_version/i);
      expect(sql).toMatch(/ADD COLUMN IF NOT EXISTS active_session_token/i);
      expect(sql).not.toMatch(/legacy-backfill/i);
      expect(sql).not.toMatch(/UNIQUE\s*\(\s*id,\s*submit_idempotency_key\s*\)/i);
      expect(sql).toMatch(/uq_user_attempts_user_submit_key/i);
    });

    it('guards submitted/evaluated score, legacy result fields, and concurrency assumptions', () => {
      const sql = readMigrationSql();

      expect(sql).toMatch(/LOCK TABLE public\.questions IN SHARE ROW EXCLUSIVE MODE/i);
      expect(sql).toMatch(/NOT EXISTS\s*\(\s*SELECT 1 FROM public\.questions q/i);
      expect(sql).toMatch(/NEW\.score IS DISTINCT FROM OLD\.score/i);
      expect(sql).toMatch(/NEW\.max_score IS DISTINCT FROM OLD\.max_score/i);
      expect(sql).toMatch(/NEW\.completed_at IS DISTINCT FROM OLD\.completed_at/i);
      expect(sql).toMatch(/NEW\.is_submitted IS DISTINCT FROM OLD\.is_submitted/i);
      expect(sql).toMatch(/NEW\.evaluated_at IS DISTINCT FROM OLD\.evaluated_at/i);
      expect(sql).toMatch(/NEW\.palette_status IS DISTINCT FROM OLD\.palette_status/i);
    });

    it('synchronizes expired unsubmitted legacy attempts with TIME_EXPIRED and legacy flags', () => {
      const sql = readMigrationSql();

      expect(sql).toMatch(/submission_reason\s*=\s*'TIME_EXPIRED'/i);
      expect(sql).toMatch(/is_submitted\s*=\s*true/i);
      expect(sql).toMatch(/completed_at\s*=/i);
    });
  });

  describe('evaluation versioning, historical backfill, and deletion restrictions', () => {
    it('creates attempt_evaluations and attempt_evaluation_items without orphan question_version_id in Phase 1', () => {
      const sql = readMigrationSql();

      expect(sql).toMatch(/CREATE TABLE IF NOT EXISTS public\.attempt_evaluations/i);
      expect(sql).toMatch(/CREATE TABLE IF NOT EXISTS public\.attempt_evaluation_items/i);
      expect(sql).toMatch(/uq_attempt_evaluations_current/i);
      expect(sql).toMatch(/uq_attempt_evaluations_initial/i);
      expect(sql).toMatch(/legacy-001-recomputed-match/);
      expect(sql).toMatch(/legacy-001-aggregate-only/);
      expect(sql).toMatch(/legacy-001-unrecoverable/);
      expect(sql).not.toMatch(/legacy-001-reconciled/);
      expect(sql).not.toMatch(/CREATE TABLE[^;]*attempt_evaluation_items[^;]*question_version_id/i);
      expect(sql).toMatch(/UNIQUE\s*\(\s*id,\s*question_id\s*\)/i);
    });

    it('replaces cascading historical deletes with ON DELETE RESTRICT and forbids caller GUC erasure auth', () => {
      const sql = readMigrationSql();

      expect(sql).toMatch(/ON DELETE RESTRICT/i);
      expect(sql).not.toMatch(/app\.erasure_mode/i);
      expect(sql).toMatch(/SECURITY DEFINER/i);
    });
  });

  describe('operational safety and non-destructive rollback', () => {
    it('sets explicit lock/statement timeouts and guards rollback against lifecycle, session, idempotency, and evaluation data', () => {
      const sql = readMigrationSql();
      const rollbackSql = readRollbackSql();
      const integrationSql = readFileSync(
        path.join(repoRoot, 'tests/db/migration_002_postgres_integration.sql'),
        'utf8'
      );

      expect(sql).toMatch(/SET LOCAL lock_timeout/i);
      expect(sql).toMatch(/SET LOCAL statement_timeout/i);
      expect(rollbackSql).toMatch(/legacy-001-%/);
      expect(rollbackSql).toMatch(/active_session_token IS NOT NULL/i);
      expect(rollbackSql).toMatch(/submit_idempotency_key IS NOT NULL/i);
      expect(rollbackSql).toMatch(/submit_request_hash IS NOT NULL/i);
      expect(rollbackSql).toMatch(/last_sync_version\s*>\s*0/i);
      expect(rollbackSql).toMatch(/revision_number\s*>\s*1/i);
      expect(rollbackSql).toMatch(/RAISE EXCEPTION/i);
      expect(integrationSql).not.toMatch(/EXCEPTION\s+WHEN\s+OTHERS/i);
      expect(integrationSql).toMatch(/SET LOCAL ROLE service_role/i);
    });
  });

  describe('additive TypeScript database contract parity', () => {
    it('exposes typed Supabase table definitions for new tables and user_attempts lifecycle fields', () => {
      type Tables = Database['public']['Tables'];
      const keySample: Pick<QuestionAnswerKey, 'question_id' | 'revision_number' | 'is_current' | 'correct_option'> = {
        question_id: 'q-1',
        revision_number: 1,
        is_current: true,
        correct_option: 'A',
      };
      const evalSample: Pick<AttemptEvaluation, 'attempt_id' | 'evaluation_revision' | 'scoring_algorithm_version' | 'total_score'> = {
        attempt_id: 'a-1',
        evaluation_revision: 1,
        scoring_algorithm_version: 'assessment-v1',
        total_score: 10,
      };
      const itemSample: Pick<AttemptEvaluationItem, 'evaluation_id' | 'question_id' | 'answer_key_id' | 'answer_key_revision'> = {
        evaluation_id: 'e-1',
        question_id: 'q-1',
        answer_key_id: 'k-1',
        answer_key_revision: 1,
      };
      const attemptLifecycleSample: Pick<
        UserAttempt,
        'status' | 'submission_reason' | 'expires_at' | 'submit_idempotency_key' | 'last_sync_version' | 'active_session_token'
      > = {
        status: 'IN_PROGRESS',
        submission_reason: null,
        expires_at: null,
        submit_idempotency_key: null,
        last_sync_version: 0,
        active_session_token: null,
      };

      const checkTables: keyof Tables = 'question_answer_keys';
      const checkEvalTable: keyof Tables = 'attempt_evaluations';
      const checkItemTable: keyof Tables = 'attempt_evaluation_items';

      expect(keySample.revision_number).toBe(1);
      expect(evalSample.scoring_algorithm_version).toBe('assessment-v1');
      expect(itemSample.answer_key_revision).toBe(1);
      expect(attemptLifecycleSample.last_sync_version).toBe(0);
      expect([checkTables, checkEvalTable, checkItemTable]).toHaveLength(3);
    });
  });
});
