import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { AuthRateLimit, Database } from '@/types/database';

type AssertDatabaseIncludesAuthRateLimits = Database['public']['Tables'] extends {
  auth_rate_limits: { Row: AuthRateLimit };
}
  ? true
  : never;

const _dbRateLimitSync: AssertDatabaseIncludesAuthRateLimits = true;
void _dbRateLimitSync;

const repoRoot = process.cwd();
const migrationPath = path.join(
  repoRoot,
  'supabase/migrations/007_student_auth_and_pin_rpcs.sql'
);
const rollbackPath = path.join(
  repoRoot,
  'supabase/rollbacks/007_student_auth_and_pin_rpcs_rollback.sql'
);

describe('Phase 2.3a migration 007 student auth & rate-limit RPCs', () => {
  it('defines least-privilege auth_rate_limits table, transactional RPCs, and guarded rollback', () => {
    expect(existsSync(migrationPath)).toBe(true);
    expect(existsSync(rollbackPath)).toBe(true);

    const sql = readFileSync(migrationPath, 'utf8');
    const rollbackSql = readFileSync(rollbackPath, 'utf8');

    expect(sql).toMatch(/CREATE TABLE IF NOT EXISTS public\.auth_rate_limits/i);
    expect(sql).toMatch(/ALTER TABLE public\.auth_rate_limits ENABLE ROW LEVEL SECURITY/i);
    expect(sql).toMatch(/REVOKE ALL ON public\.auth_rate_limits FROM PUBLIC,\s*anon,\s*authenticated/i);
    expect(sql).toMatch(/GRANT ALL ON public\.auth_rate_limits TO service_role/i);
    expect(sql).toMatch(/\^\(ip\|acct\|pair\):\[0-9a-f\]\{64\}\$/i);

    for (const fn of [
      'consume_auth_rate_limit_tx',
      'set_student_credentials_tx',
      'guardian_unlock_student_tx',
      'record_student_login_outcome_tx',
      'issue_student_session_tx',
      'validate_student_session_by_hash_tx',
      'rotate_student_session_tx',
      'revoke_student_session_by_hash_tx',
    ]) {
      expect(sql).toMatch(new RegExp(`CREATE OR REPLACE FUNCTION public\\.${fn}\\b`, 'i'));
      expect(sql).toMatch(
        new RegExp(
          `REVOKE ALL ON FUNCTION public\\.${fn}[\\s\\S]*?FROM PUBLIC,\\s*anon,\\s*authenticated`,
          'i'
        )
      );
      expect(sql).toMatch(
        new RegExp(`GRANT EXECUTE ON FUNCTION public\\.${fn}[\\s\\S]*?TO service_role`, 'i')
      );
      expect(rollbackSql).toMatch(new RegExp(`DROP FUNCTION IF EXISTS public\\.${fn}`, 'i'));
    }

    expect(sql).toMatch(/SECURITY DEFINER/i);
    expect(sql).toMatch(/SET search_path = public, pg_temp/i);
    expect(sql).not.toMatch(/UPDATE\s+public\.user_attempts|DELETE\s+FROM\s+public\.user_attempts/i);
    expect(rollbackSql).toMatch(/DROP TABLE IF EXISTS public\.auth_rate_limits/i);
    expect(rollbackSql).toMatch(/public\.account_recovery_events/i);
    expect(rollbackSql).toMatch(/PIN_RESET/i);
    expect(rollbackSql).toMatch(/UNLOCK/i);
  });
});
