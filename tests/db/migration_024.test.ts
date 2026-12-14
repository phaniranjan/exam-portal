import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const migrationPath = path.join(
  process.cwd(),
  'supabase/migrations/024_phase4_2_verification_boundary_hardening.sql'
);
const rollbackPath = path.join(
  process.cwd(),
  'supabase/rollbacks/024_phase4_2_verification_boundary_hardening_rollback.sql'
);

describe('Migration 024 Phase 4.2 Verification-Boundary Hardening contract', () => {
  it('enforces DB-side public.user_roles checks, source-PDF comparison attestation, stale clearing, and guarded rollback', () => {
    const sql = readFileSync(migrationPath, 'utf8');
    const rollback = readFileSync(rollbackPath, 'utf8');

    expect(sql).toMatch(/CREATE OR REPLACE FUNCTION public\.assert_active_staff_role\(/i);
    expect(sql).toMatch(/FROM public\.user_roles ur/i);
    expect(sql).toMatch(/expected_question_count_pdf_compared\s+BOOLEAN\s+NOT\s+NULL\s+DEFAULT\s+false/i);
    expect(sql).toMatch(/expected_question_count_attested_by\s+UUID\s+NULL/i);
    expect(sql).toMatch(/expected_question_count_attested_at\s+TIMESTAMPTZ\s+NULL/i);
    expect(sql).toMatch(/p_source_pdf_compared\s+BOOLEAN\s+DEFAULT\s+false/i);
    expect(sql).toMatch(/REVOKE ALL ON FUNCTION public\.assert_active_staff_role[\s\S]*FROM PUBLIC, anon, authenticated/i);
    expect(sql).toMatch(/GRANT EXECUTE ON FUNCTION public\.assert_active_staff_role[\s\S]*TO service_role/i);
    expect(rollback).toMatch(/Refusing rollback 024/i);
    expect(rollback).toMatch(/DROP FUNCTION IF EXISTS public\.assert_active_staff_role/i);
    expect(rollback).toMatch(/CREATE OR REPLACE FUNCTION public\.admin_verify_extracted_classification_tx\(/i);
    expect(rollback).toMatch(/CREATE OR REPLACE FUNCTION public\.admin_get_content_coverage_raw\(/i);
    expect(rollback).toMatch(/CREATE OR REPLACE FUNCTION public\.admin_get_paper_readiness_detail_raw\(/i);
    expect(rollback).toMatch(/GRANT EXECUTE ON FUNCTION public\.admin_verify_extracted_classification_tx[\s\S]*TO service_role/i);
    expect(rollback).toMatch(/REVOKE ALL ON FUNCTION public\.admin_verify_extracted_classification_tx[\s\S]*FROM PUBLIC, anon, authenticated/i);
    // Restored Migration 023 RPC definitions must not reference Migration 024 helpers or columns
    const restoredRpcSection =
      (rollback.split('-- Restore Migration 023')[1] ?? '').split(
        'REVOKE ALL ON FUNCTION public.assert_active_staff_role'
      )[0] ?? '';
    expect(restoredRpcSection).not.toMatch(/assert_active_staff_role/i);
    expect(restoredRpcSection).not.toMatch(/expected_question_count_pdf_compared/i);
    expect(restoredRpcSection).not.toMatch(/expected_question_count_attested/i);
  });
});
