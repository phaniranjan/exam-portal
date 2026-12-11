import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type {
  AccountRecoveryEvent,
  AuthSession,
  ConsentRecord,
  Database,
  GuardianStudentLink,
  Profile,
  StudentCredential,
  UserRole,
} from '@/types/database';

type AssertDatabaseIncludesIdentityTables = Database['public']['Tables'] extends {
  profiles: { Row: Profile };
  user_roles: { Row: UserRole };
  guardian_student_links: { Row: GuardianStudentLink };
  consent_records: { Row: ConsentRecord };
  student_credentials: { Row: StudentCredential };
  auth_sessions: { Row: AuthSession };
  account_recovery_events: { Row: AccountRecoveryEvent };
}
  ? true
  : never;

const _dbSyncCheck: AssertDatabaseIncludesIdentityTables = true;
void _dbSyncCheck;

const repoRoot = process.cwd();
const migrationPath = path.join(
  repoRoot,
  'supabase/migrations/005_identity_and_consent_foundation.sql'
);
const rollbackPath = path.join(
  repoRoot,
  'supabase/rollbacks/005_identity_and_consent_foundation_rollback.sql'
);

describe('Phase 2.1 migration 005 identity & consent foundation', () => {
  it('defines migration 005 and its clean rollback script', () => {
    expect(existsSync(migrationPath)).toBe(true);
    expect(existsSync(rollbackPath)).toBe(true);

    const sql = readFileSync(migrationPath, 'utf8');
    const rollbackSql = readFileSync(rollbackPath, 'utf8');

    for (const table of [
      'profiles',
      'user_roles',
      'guardian_student_links',
      'consent_records',
      'student_credentials',
      'auth_sessions',
      'account_recovery_events',
    ]) {
      expect(sql).toMatch(new RegExp(`CREATE TABLE IF NOT EXISTS public\\.${table}\\b`, 'i'));
      expect(sql).toMatch(new RegExp(`ALTER TABLE public\\.${table} ENABLE ROW LEVEL SECURITY`, 'i'));
      expect(sql).toMatch(new RegExp(`REVOKE ALL ON public\\.${table} FROM PUBLIC,\\s*anon,\\s*authenticated`, 'i'));
      expect(sql).toMatch(new RegExp(`GRANT ALL ON public\\.${table} TO service_role`, 'i'));
      expect(rollbackSql).toMatch(new RegExp(`DROP TABLE IF EXISTS public\\.${table}`, 'i'));
    }

    // No permissive policies or student email/phone collection
    expect(sql).not.toMatch(/CREATE POLICY[^;]+ON public\.(student_credentials|auth_sessions|consent_records|account_recovery_events)/i);
    expect(sql).not.toMatch(/\bemail\b|\bphone\b/i);

    // Legal assurance defaults & constraints
    expect(sql).toMatch(/DEFAULT\s+'provisional_non_statutory'/i);
    expect(sql).toMatch(/email_possession_attestation/i);
    expect(sql).toMatch(/statutory_dpdp_verified/i);

    // PIN hash and token hash safeguards + recursive SQL secret-key check
    expect(sql).toMatch(/argon2id\|scrypt/i);
    expect(sql).toMatch(/token_hash/i);
    expect(sql).toMatch(/prevent_profile_account_type_change/i);
    expect(sql).toMatch(/jsonb_contains_sensitive_metadata_key/i);
    expect(sql).toMatch(/AFTER INSERT OR UPDATE ON public\.guardian_student_links/i);
    expect(sql).toMatch(/AFTER INSERT OR UPDATE ON public\.consent_records/i);
    expect(sql).toMatch(/AFTER INSERT OR UPDATE ON public\.student_credentials/i);
    expect(sql).toMatch(/AFTER INSERT OR UPDATE ON public\.auth_sessions/i);
  });
});
