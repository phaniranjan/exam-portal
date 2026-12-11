import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const repoRoot = process.cwd();
const migrationPath = path.join(
  repoRoot,
  'supabase/migrations/006_guardian_onboarding_rpcs.sql'
);
const rollbackPath = path.join(
  repoRoot,
  'supabase/rollbacks/006_guardian_onboarding_rpcs_rollback.sql'
);

describe('Phase 2.2 migration 006 guardian onboarding RPCs', () => {
  it('defines transactional guardian profile, provisioning, consent, and withdrawal RPCs with least-privilege execution', () => {
    expect(existsSync(migrationPath)).toBe(true);
    expect(existsSync(rollbackPath)).toBe(true);

    const sql = readFileSync(migrationPath, 'utf8');
    const rollbackSql = readFileSync(rollbackPath, 'utf8');

    for (const fn of [
      'ensure_guardian_profile_tx',
      'provision_guardian_student_tx',
      'capture_provisional_consent_tx',
      'withdraw_child_consent_tx',
    ]) {
      expect(sql).toMatch(new RegExp(`CREATE OR REPLACE FUNCTION public\\.${fn}\\b`, 'i'));
      expect(sql).toMatch(
        new RegExp(
          `REVOKE ALL ON FUNCTION public\\.${fn}[\\s\\S]*?FROM PUBLIC,\\s*anon,\\s*authenticated`,
          'i'
        )
      );
      expect(sql).toMatch(
        new RegExp(
          `GRANT EXECUTE ON FUNCTION public\\.${fn}[\\s\\S]*?TO service_role`,
          'i'
        )
      );
      expect(rollbackSql).toMatch(new RegExp(`DROP FUNCTION IF EXISTS public\\.${fn}`, 'i'));
    }

    expect(sql).toMatch(/SECURITY DEFINER/i);
    expect(sql).toMatch(/SET search_path = public, pg_temp/i);
    expect(sql).toMatch(/provisional_non_statutory/i);
    expect(sql).toMatch(/pending_consent/i);
  });
});
