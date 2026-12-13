import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const migrationPath = join(
  process.cwd(),
  'supabase/migrations/016_mock_start_resume_hardening.sql'
);
const rollbackPath = join(
  process.cwd(),
  'supabase/rollbacks/016_mock_start_resume_hardening_rollback.sql'
);

describe('Migration 016 mock start/resume hardening static guarantees', () => {
  it('enforces post-lock FOR SHARE paper checks, post-lock clock_timestamp() expiry, resume_existing_attempt_tx, least-privilege grants, and clean rollback', () => {
    const sql = readFileSync(migrationPath, 'utf8');
    const rollbackSql = readFileSync(rollbackPath, 'utf8');

    expect(sql).toMatch(/CREATE OR REPLACE FUNCTION public\.start_or_resume_attempt_tx/i);
    expect(sql).toMatch(/CREATE OR REPLACE FUNCTION public\.resume_existing_attempt_tx/i);
    expect(sql).toMatch(/SET search_path = public, pg_temp/i);
    expect(sql).toMatch(/FOR SHARE/i);
    expect(sql).toMatch(/v_db_now := clock_timestamp\(\)/i);
    expect(sql).toMatch(/v_db_now >= v_existing\.expires_at/i);
    expect(sql).toMatch(/USING ERRCODE = 'P0422'/i);
    expect(sql).toMatch(/REVOKE ALL ON FUNCTION public\.start_or_resume_attempt_tx\(/i);
    expect(sql).toMatch(/REVOKE ALL ON FUNCTION public\.resume_existing_attempt_tx\(/i);
    expect(sql).toMatch(/GRANT EXECUTE ON FUNCTION public\.resume_existing_attempt_tx\([\s\S]*?TO service_role/i);

    expect(rollbackSql).toMatch(/DROP FUNCTION IF EXISTS public\.resume_existing_attempt_tx/i);
    expect(rollbackSql).toMatch(/CREATE OR REPLACE FUNCTION public\.start_or_resume_attempt_tx/i);
  });
});
