import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const repoRoot = process.cwd();
const migrationPath = path.join(
  repoRoot,
  'supabase/migrations/003_transactional_attempt_lifecycle_rpcs.sql'
);
const rollbackPath = path.join(
  repoRoot,
  'supabase/rollbacks/003_transactional_attempt_lifecycle_rpcs_rollback.sql'
);

describe('Phase 1 PR 6 migration 003 transactional RPC verification', () => {
  it('provides migration 003 and clean rollback SQL files without Stage B lockdown scope creep', () => {
    expect(existsSync(migrationPath)).toBe(true);
    expect(existsSync(rollbackPath)).toBe(true);

    const sql = readFileSync(migrationPath, 'utf8');
    const rollbackSql = readFileSync(rollbackPath, 'utf8');

    // Required transactional functions
    expect(sql).toMatch(/CREATE OR REPLACE FUNCTION public\.start_or_resume_attempt_tx/i);
    expect(sql).toMatch(/CREATE OR REPLACE FUNCTION public\.sync_attempt_responses_tx/i);
    expect(sql).toMatch(
      /CREATE OR REPLACE FUNCTION public\.finalize_attempt_submission_and_evaluation_tx/i
    );

    // Database-authoritative time only: no caller timestamp parameters allowed
    expect(sql).not.toMatch(/\bp_now\b/i);
    expect(sql).not.toMatch(/\bp_submitted_at\b/i);
    expect(sql).not.toMatch(/\bp_evaluated_at\b/i);
    expect(sql).toMatch(/clock_timestamp\(\)/i);

    // Must NOT initialize v_db_now in DECLARE prior to acquiring advisory/row locks
    expect(sql).not.toMatch(/v_db_now\s+TIMESTAMPTZ\s*:=\s*clock_timestamp\(\)/i);
    const syncBody = sql.slice(
      sql.indexOf('CREATE OR REPLACE FUNCTION public.sync_attempt_responses_tx'),
      sql.indexOf('CREATE OR REPLACE FUNCTION public.finalize_attempt_submission_and_evaluation_tx')
    );
    expect(syncBody.indexOf('FOR UPDATE')).toBeGreaterThan(-1);
    expect(syncBody.indexOf('v_db_now := clock_timestamp()')).toBeGreaterThan(
      syncBody.indexOf('FOR UPDATE')
    );

    const finalizeBody = sql.slice(
      sql.indexOf('CREATE OR REPLACE FUNCTION public.finalize_attempt_submission_and_evaluation_tx')
    );
    expect(finalizeBody.indexOf('FOR UPDATE')).toBeGreaterThan(-1);
    expect(finalizeBody.indexOf('v_db_now := clock_timestamp()')).toBeGreaterThan(
      finalizeBody.indexOf('FOR UPDATE')
    );

    const startBody = sql.slice(
      sql.indexOf('CREATE OR REPLACE FUNCTION public.start_or_resume_attempt_tx'),
      sql.indexOf('CREATE OR REPLACE FUNCTION public.sync_attempt_responses_tx')
    );
    expect(startBody.indexOf('pg_advisory_xact_lock')).toBeGreaterThan(-1);
    expect(startBody.indexOf('v_db_now := clock_timestamp()')).toBeGreaterThan(
      startBody.indexOf('pg_advisory_xact_lock')
    );

    // Explicit session token, reason, and deadline validation
    expect(sql).toMatch(/p_submission_reason NOT IN \('USER_SUBMITTED', 'TIME_EXPIRED'\)/i);
    expect(sql).toMatch(/v_db_now < v_attempt\.expires_at/i);
    expect(sql).toMatch(/v_db_now >= v_attempt\.expires_at/i);
    expect(sql).toMatch(/NULLIF\(btrim\(v_attempt\.active_session_token\), ''\) IS NULL/i);

    // Concurrency & security hygiene
    expect(sql).toMatch(/pg_advisory_xact_lock/i);
    expect(sql).toMatch(/FOR UPDATE/i);
    expect(sql).toMatch(/REVOKE ALL ON FUNCTION public\.start_or_resume_attempt_tx/i);
    expect(sql).toMatch(/REVOKE ALL ON FUNCTION public\.sync_attempt_responses_tx/i);
    expect(sql).toMatch(
      /REVOKE ALL ON FUNCTION public\.finalize_attempt_submission_and_evaluation_tx/i
    );
    expect(sql).toMatch(/GRANT EXECUTE ON FUNCTION .* TO service_role/i);

    // Preserve scope: do NOT apply Stage B RLS lockdown prematurely
    expect(sql).not.toMatch(/REVOKE SELECT ON public\.questions/i);
    expect(sql).not.toMatch(/DROP POLICY IF EXISTS\s*"Allow candidates to insert attempts"/i);
    expect(sql).not.toMatch(/DROP COLUMN/i);

    // Clean rollback coverage
    expect(rollbackSql).toMatch(/DROP FUNCTION IF EXISTS public\.start_or_resume_attempt_tx/i);
    expect(rollbackSql).toMatch(/DROP FUNCTION IF EXISTS public\.sync_attempt_responses_tx/i);
    expect(rollbackSql).toMatch(
      /DROP FUNCTION IF EXISTS public\.finalize_attempt_submission_and_evaluation_tx/i
    );
  });
});
